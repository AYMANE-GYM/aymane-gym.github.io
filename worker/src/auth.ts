import { DurableObject } from 'cloudflare:workers';
import type { Env } from './index';

export const REQUEST_TTL = 10 * 60_000; // 로그인 요청은 10분 안에 허용
export const SESSION_TTL = 60 * 86400_000; // 로그인 유지 60일
export const MAX_REQUESTS = 5; // 10분에 메일 5통까지

export function randomToken(bytes = 32): string {
  const b = crypto.getRandomValues(new Uint8Array(bytes));
  return btoa(String.fromCharCode(...b)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
export async function sha256(s: string): Promise<string> {
  const d = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)));
  return [...d].map((x) => x.toString(16).padStart(2, '0')).join('');
}

export interface LoginRequest { id: string; status: string; device: string; place: string; created: number }
export interface SessionInfo { id: string; device: string; place: string; created: number; lastUsed: number; expires: number }

/**
 * 메일 허용 로그인 (하나만 쓴다).
 *  requests: 로그인 요청. 기기는 poll 토큰으로 결과를 묻고, 메일 링크는 approve 토큰으로 허용·거절한다.
 *  sessions: 로그인된 기기. 토큰 원문은 저장하지 않고 해시만 둔다.
 */
export class AuthStore extends DurableObject<Env> {
  private sql: SqlStorage;
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.sql.exec(`CREATE TABLE IF NOT EXISTS requests (id TEXT PRIMARY KEY, poll_hash TEXT NOT NULL, approve_hash TEXT NOT NULL,
      status TEXT NOT NULL, device TEXT, place TEXT, created INTEGER NOT NULL, decided INTEGER, token TEXT)`);
    this.sql.exec(`CREATE TABLE IF NOT EXISTS sessions (hash TEXT PRIMARY KEY, id TEXT NOT NULL, device TEXT, place TEXT,
      created INTEGER NOT NULL, last_used INTEGER NOT NULL, expires INTEGER NOT NULL)`);
  }

  private cleanup(now: number) {
    this.sql.exec('DELETE FROM requests WHERE created < ?', now - 86400_000);
    this.sql.exec('DELETE FROM sessions WHERE expires < ?', now);
  }

  async recentCount(now: number): Promise<number> {
    return Number(this.sql.exec('SELECT COUNT(*) AS n FROM requests WHERE created > ?', now - REQUEST_TTL).one().n);
  }

  async createRequest(id: string, pollHash: string, approveHash: string, device: string, place: string, now: number): Promise<void> {
    this.cleanup(now);
    this.sql.exec('INSERT INTO requests (id, poll_hash, approve_hash, status, device, place, created) VALUES (?, ?, ?, ?, ?, ?, ?)',
      id, pollHash, approveHash, 'pending', device, place, now);
  }

  /** 메일을 못 보냈을 때 요청을 지운다 (보낸 횟수에서도 빠진다) */
  async dropRequest(id: string): Promise<void> {
    this.sql.exec('DELETE FROM requests WHERE id = ?', id);
  }

  private find(id: string, col: 'poll_hash' | 'approve_hash', hash: string, now: number) {
    const rows = this.sql.exec(`SELECT * FROM requests WHERE id = ? AND ${col} = ?`, id, hash).toArray();
    if (!rows.length) return null;
    const r = rows[0];
    let status = String(r.status);
    if (status === 'pending' && Number(r.created) < now - REQUEST_TTL) status = 'expired';
    return { r, status };
  }

  /** 메일 링크에서 볼 요청 정보 */
  async viewRequest(id: string, approveHash: string, now: number): Promise<LoginRequest | null> {
    const f = this.find(id, 'approve_hash', approveHash, now);
    if (!f) return null;
    return { id, status: f.status, device: String(f.r.device || ''), place: String(f.r.place || ''), created: Number(f.r.created) };
  }

  /** 허용·거절. 허용이면 기기 토큰을 만들어 둔다 (기기가 받아 가면 지운다). */
  async decide(id: string, approveHash: string, approve: boolean, sessionToken: string, sessionHash: string, now: number): Promise<string> {
    const f = this.find(id, 'approve_hash', approveHash, now);
    if (!f) return 'missing';
    if (f.status !== 'pending') return f.status;
    if (!approve) {
      this.sql.exec("UPDATE requests SET status = 'denied', decided = ? WHERE id = ?", now, id);
      return 'denied';
    }
    this.sql.exec("UPDATE requests SET status = 'approved', decided = ?, token = ? WHERE id = ?", now, sessionToken, id);
    this.sql.exec('INSERT INTO sessions (hash, id, device, place, created, last_used, expires) VALUES (?, ?, ?, ?, ?, ?, ?)',
      sessionHash, randomToken(9), f.r.device, f.r.place, now, now, now + SESSION_TTL);
    return 'approved';
  }

  /** 기기가 결과를 묻는다. 허용됐으면 토큰을 한 번만 돌려준다. */
  async poll(id: string, pollHash: string, now: number): Promise<{ status: string; token?: string }> {
    const f = this.find(id, 'poll_hash', pollHash, now);
    if (!f) return { status: 'missing' };
    if (f.status === 'approved' && f.r.token) {
      this.sql.exec("UPDATE requests SET status = 'done', token = NULL WHERE id = ?", id);
      return { status: 'approved', token: String(f.r.token) };
    }
    return { status: f.status === 'done' ? 'missing' : f.status };
  }

  /** 로그인된 기기면 그 기기 id */
  async checkSession(hash: string, now: number): Promise<string | null> {
    const rows = this.sql.exec('SELECT id, last_used, expires FROM sessions WHERE hash = ?', hash).toArray();
    if (!rows.length || Number(rows[0].expires) < now) return null;
    if (now - Number(rows[0].last_used) > 3600_000) this.sql.exec('UPDATE sessions SET last_used = ? WHERE hash = ?', now, hash);
    return String(rows[0].id);
  }

  async listSessions(now: number): Promise<SessionInfo[]> {
    this.cleanup(now);
    return this.sql.exec('SELECT id, device, place, created, last_used, expires FROM sessions ORDER BY last_used DESC').toArray().map((r) => ({
      id: String(r.id), device: String(r.device || ''), place: String(r.place || ''), created: Number(r.created), lastUsed: Number(r.last_used), expires: Number(r.expires),
    }));
  }

  async revokeHash(hash: string): Promise<void> {
    this.sql.exec('DELETE FROM sessions WHERE hash = ?', hash);
  }
  async revokeId(id: string): Promise<boolean> {
    const n = Number(this.sql.exec('SELECT COUNT(*) AS n FROM sessions WHERE id = ?', id).one().n);
    this.sql.exec('DELETE FROM sessions WHERE id = ?', id);
    return n > 0;
  }
  /** keepHash 기기만 남기고 모두 로그아웃 (비밀번호로 들어왔으면 null → 전부) */
  async revokeOthers(keepHash: string | null): Promise<number> {
    const n = Number(this.sql.exec('SELECT COUNT(*) AS n FROM sessions WHERE hash != ?', keepHash ?? '').one().n);
    this.sql.exec('DELETE FROM sessions WHERE hash != ?', keepHash ?? '');
    return n;
  }
}
