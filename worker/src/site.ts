/**
 * 홈페이지 서버(ohsangplay-site-api, api.ohsangplay.com/site) 연결.
 * 리포트 원본은 그 서버의 reports에 있다. kind가 카테고리(예: stock=주식), key는 보통 날짜(YYYY-MM-DD).
 * 그 서버는 미리 나눠 준 비밀번호 대신 "메일 승인 토큰"을 쓴다:
 *   리포트 서버가 /site/auth/request → 주인 메일에서 확인 코드를 보고 [허용] → /site/auth/token으로 토큰을 받아 보관 (최대 90일)
 * 토큰이 끝나면 백업 화면에서 다시 연결하면 된다.
 */
import type { Env } from './index';
import { HttpError, json } from './http';
import { authStore } from './login';

const SITE = 'https://api.ohsangplay.com/site';

async function raw(env: Env, path: string, init: RequestInit = {}): Promise<Response> {
  if (!env.SITE) throw new HttpError(503, '홈페이지 서버가 아직 연결되지 않았어요');
  try {
    // 서비스 바인딩으로 바로 부른다. 주소는 실제 주소 그대로 넘겨야 그 서버가 메일 링크를 제대로 만든다.
    return await env.SITE.fetch(`${SITE}${path}`, init);
  } catch {
    throw new HttpError(502, '홈페이지 서버에 연결하지 못했어요');
  }
}

/** 토큰을 붙여 부른다. 토큰이 끝났으면 지우고 다시 연결하라고 알려 준다. */
export async function siteFetch(env: Env, path: string, init: RequestInit = {}): Promise<Response> {
  const link = await authStore(env).getLink();
  if (!link.token) throw new HttpError(503, '리포트가 아직 연결되지 않았어요. 백업 화면에서 연결해 주세요');
  const headers = new Headers(init.headers);
  headers.set('Authorization', `Bearer ${link.token}`);
  const r = await raw(env, path, { ...init, headers });
  if (r.status === 401) {
    await authStore(env).clearLinkToken();
    throw new HttpError(503, '리포트 연결이 끝났어요. 백업 화면에서 다시 연결해 주세요');
  }
  return r;
}

const pass = async (r: Response) => new Response(r.status === 204 ? null : await r.text(), { status: r.status, headers: { 'Content-Type': 'application/json; charset=utf-8' } });

// ---------- 연결 ----------
export async function linkStatus(env: Env, now: number): Promise<Response> {
  const l = await authStore(env).getLink();
  const pending = l.reqId && l.reqExpires && l.reqExpires > now ? { code: l.reqCode, expiresAt: l.reqExpires } : null;
  const connected = !!l.token && (!l.expiresAt || Date.parse(l.expiresAt) > now);
  return json({ connected, expiresAt: connected ? l.expiresAt : null, scopes: connected ? l.scopes.split(' ').filter(Boolean) : [], pending });
}

export async function linkRequest(env: Env, now: number): Promise<Response> {
  const r = await raw(env, '/auth/request', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'User-Agent': 'osp-report (report.ohsangplay.com)' },
    body: JSON.stringify({ agent: '오상플레이 리포트 사이트', scopes: ['reports', 'stats'], days: 90 }),
  });
  const j = (await r.json().catch(() => ({}))) as { request_id?: string; poll_secret?: string; user_code?: string; expires_in?: number; error?: string; review_url?: string };
  if (env.MAIL_DEV === '1' && j.review_url) console.log(`[site review] ${j.review_url}`); // 내 컴퓨터에서 시험할 때만
  if (!r.ok || !j.request_id || !j.poll_secret) throw new HttpError(r.status === 429 ? 429 : 502, j.error ?? `연결 요청을 보내지 못했어요 (${r.status})`);
  const expires = now + (j.expires_in ?? 900) * 1000;
  await authStore(env).setLinkRequest(j.request_id, j.poll_secret, j.user_code ?? '', expires);
  return json({ pending: { code: j.user_code, expiresAt: expires } });
}

/** 허용됐는지 묻는다. 허용됐으면 토큰을 보관한다. */
export async function linkPoll(env: Env, now: number): Promise<Response> {
  const store = authStore(env);
  const l = await store.getLink();
  if (!l.reqId || !l.reqPoll) return linkStatus(env, now);
  const r = await raw(env, '/auth/token', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ request_id: l.reqId, poll_secret: l.reqPoll }) });
  const j = (await r.json().catch(() => ({}))) as { access_token?: string; expires_at?: string; scopes?: string[]; error?: string };
  if (r.status === 200 && j.access_token) {
    await store.setLinkToken(j.access_token, j.expires_at ?? '', (j.scopes ?? []).join(' '));
  } else if (r.status === 403 || r.status === 410 || r.status === 404) {
    await store.clearLinkRequest();
    const res = (await linkStatus(env, now).then((x) => x.json())) as Record<string, unknown>;
    return json({ ...res, ended: r.status === 403 ? 'denied' : 'expired' });
  }
  return linkStatus(env, now);
}

export async function unlink(env: Env): Promise<Response> {
  try { await siteFetch(env, '/auth/me', { method: 'DELETE' }); } catch { /* 이미 끝났어도 지운다 */ }
  await authStore(env).clearLinkToken();
  await authStore(env).clearLinkRequest();
  return json({ ok: true });
}

// ---------- 리포트 (카테고리 = 홈페이지 서버의 kind) ----------
const KEY_RE = /^[A-Za-z0-9_.:-]{1,128}$/;
export const KIND_RE = /^[A-Za-z0-9_.-]{1,64}$/;
const DEFAULT_LABELS: Record<string, string> = { stock: '주식' };

/** 카테고리 목록 (리포트 수·최근 수정 + 화면 이름) */
export async function listKinds(env: Env): Promise<Response> {
  const r = await siteFetch(env, '/reports');
  if (!r.ok) return pass(r);
  const j = (await r.json()) as { kinds: { kind: string; count: number; updated_at: string }[] };
  const labels = { ...DEFAULT_LABELS, ...(await authStore(env).kindLabels()) };
  const kinds = j.kinds.map((k) => ({ ...k, label: labels[k.kind] || k.kind }));
  // 리포트가 아직 없는 카테고리도 이름을 정해 뒀으면 보여 준다
  for (const [kind, label] of Object.entries(labels)) if (!kinds.some((k) => k.kind === kind) && kind !== 'stock') kinds.push({ kind, label, count: 0, updated_at: '' });
  return json({ kinds });
}

export async function setKindLabel(request: Request, env: Env, kind: string, now: number): Promise<Response> {
  if (!KIND_RE.test(kind)) throw new HttpError(400, '카테고리 영문 이름은 영문·숫자·_.- 로 64자까지예요');
  const body = (await request.json().catch(() => ({}))) as { label?: unknown };
  const label = typeof body.label === 'string' ? body.label.trim().slice(0, 30) : '';
  await authStore(env).setKindLabel(kind, label, now);
  return json({ ok: true, kind, label });
}

export async function reportRoute(request: Request, env: Env, url: URL, path: string): Promise<Response> {
  const m = /^\/api\/reports\/([^/]+)(?:\/([^/]+))?$/.exec(path);
  if (!m) throw new HttpError(404, '없는 주소예요');
  const kind = decodeURIComponent(m[1]);
  const key = m[2] ? decodeURIComponent(m[2]) : null;
  if (!KIND_RE.test(kind)) throw new HttpError(400, '카테고리 이름이 올바르지 않아요');
  const base = `/reports/${encodeURIComponent(kind)}`;
  if (!key) {
    if (request.method !== 'GET') throw new HttpError(405, '지원하지 않는 요청이에요');
    const qs = new URLSearchParams({ data: '1', limit: String(Math.min(50, Math.max(1, Number(url.searchParams.get('limit')) || 20))) });
    for (const k of ['before', 'prefix']) { const v = url.searchParams.get(k); if (v) qs.set(k, v); }
    return pass(await siteFetch(env, `${base}?${qs}`));
  }
  if (!KEY_RE.test(key)) throw new HttpError(400, '리포트 키는 영문·숫자·_.:- 로 128자까지예요 (예: 2026-12-12)');
  const k = encodeURIComponent(key);
  if (request.method === 'GET' || request.method === 'DELETE') return pass(await siteFetch(env, `${base}/${k}`, { method: request.method }));
  if (request.method === 'PATCH' || request.method === 'PUT') {
    // 새로 만들 때(?new=1)는 같은 키가 있으면 덮어쓰지 않는다
    if (request.method === 'PUT' && url.searchParams.get('new') === '1') {
      const ex = await siteFetch(env, `${base}/${k}`);
      if (ex.ok) throw new HttpError(409, '이 카테고리에 같은 날짜(키) 리포트가 이미 있어요. 그 리포트를 고쳐 주세요');
    }
    return pass(await siteFetch(env, `${base}/${k}`, { method: request.method, headers: { 'Content-Type': 'application/json' }, body: await request.text() }));
  }
  throw new HttpError(405, '지원하지 않는 요청이에요');
}

export interface ReportRow { kind: string; key: string; data: unknown; created_at: string; updated_at: string }

/** 백업용: 모든 카테고리의 리포트 전부 */
export async function exportReports(env: Env): Promise<ReportRow[]> {
  const kr = await siteFetch(env, '/reports');
  if (!kr.ok) throw new Error(`홈페이지 서버가 응답하지 않아요 (${kr.status})`);
  const { kinds } = (await kr.json()) as { kinds: { kind: string }[] };
  const out: ReportRow[] = [];
  for (const { kind } of kinds) {
    let before: string | null = null;
    for (let i = 0; i < 200; i++) {
      const qs = new URLSearchParams({ data: '1', limit: '50' });
      if (before) qs.set('before', before);
      const r = await siteFetch(env, `/reports/${encodeURIComponent(kind)}?${qs}`);
      if (!r.ok) throw new Error(`홈페이지 서버가 응답하지 않아요 (${r.status})`);
      const j = (await r.json()) as { items: ReportRow[]; next_before: string | null };
      out.push(...j.items.map((x) => ({ kind, key: x.key, data: x.data, created_at: x.created_at, updated_at: x.updated_at })));
      if (!j.next_before) break;
      before = j.next_before;
    }
  }
  return out;
}

/** 복원: 백업에 있는 리포트를 그 내용으로 덮어쓴다 (백업 뒤에 새로 만든 리포트는 그대로). 예전 백업은 kind가 없어서 주식으로 본다. */
export async function restoreReports(env: Env, items: Partial<ReportRow>[]): Promise<number> {
  let n = 0;
  for (const it of items) {
    const kind = it.kind || 'stock';
    if (!it.key || !KEY_RE.test(it.key) || !KIND_RE.test(kind)) continue;
    const r = await siteFetch(env, `/reports/${encodeURIComponent(kind)}/${encodeURIComponent(it.key)}`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(it.data) });
    if (!r.ok) throw new HttpError(502, `${kind}/${it.key} 복원 실패 (${r.status})`);
    n++;
  }
  return n;
}
