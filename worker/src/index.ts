/**
 * 리포트 서버 (api.ohsangplay.com/report).
 * 데이터 원본은 각 서버(앱 서버, 홈페이지 서버의 주식 리포트)에 있다. 이 서버는
 *   1) 비밀번호 하나로 각 서버의 데이터를 받아서 리포트 사이트에 보여 주고
 *   2) 매일 새벽 4시(한국 시간)에 백업을 받아 둔다. 앱 서버가 안 되면 백업으로 보여 준다.
 */
import { BackupStore, type SnapItem } from './backup';
import { AuthStore, sha256 } from './auth';
import { approvePage, approveSubmit, authStore, loginStatus, requestLogin } from './login';
import { exportReports, linkPoll, linkRequest, linkStatus, listKinds, reportRoute, restoreReports, setKindLabel, unlink, type ReportRow } from './site';
import { APPS, findApp, type AppDef } from './apps';
import { HttpError, json, readJson } from './http';
import { withoutPrefix } from './routing';
import { kstDay, splitByDay, type StatsData } from './days';

export { BackupStore, AuthStore };

export interface Env {
  BACKUP: DurableObjectNamespace<BackupStore>;
  /** 메일 허용 로그인 */
  AUTH: DurableObjectNamespace<AuthStore>;
  /** 메일 보내기 (Cloudflare Email Routing) */
  MAIL?: SendEmail;
  /** 로그인 허용 메일을 받을 주소 (secret, Email Routing에서 인증한 주소) */
  LOGIN_EMAIL?: string;
  /** 보내는 주소 (ohsangplay.com 주소) */
  MAIL_FROM?: string;
  /** 메일 링크에 쓸 이 서버 공개 주소 */
  PUBLIC_API?: string;
  /** 1이면 메일 대신 로그에 링크를 남긴다 (내 컴퓨터에서 시험할 때) */
  MAIL_DEV?: string;
  /** 홈페이지 서버 ohsangplay-site-api (서비스 바인딩, 리포트 원본. kind=카테고리) */
  SITE?: Fetcher;
  ALLOWED_ORIGINS?: string;
  /** 비상용·프로그램용 비밀번호 (화면은 메일 허용 로그인) */
  REPORT_KEY?: string;
  /** 앱 서버(서비스 바인딩)와 앱별 기록 비밀번호(KEY_*)는 apps.ts 목록대로 들어온다 */
  [name: string]: unknown;
}

export function isAllowedOrigin(origin: string, env: Env): boolean {
  const allowed = (env.ALLOWED_ORIGINS ?? '').split(',').map((s) => s.trim()).filter(Boolean);
  return allowed.some(
    (entry) => origin === entry || ((entry.endsWith('://localhost') || entry.endsWith('://127.0.0.1')) && origin.startsWith(`${entry}:`)),
  );
}

function corsHeaders(request: Request, env: Env): Record<string, string> {
  const origin = request.headers.get('Origin');
  if (!origin || !isAllowedOrigin(origin, env)) return {};
  return {
    'Access-Control-Allow-Origin': origin,
    'Access-Control-Allow-Methods': 'GET, POST, PUT, PATCH, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
    'Access-Control-Max-Age': '86400',
    Vary: 'Origin',
  };
}

async function digest(s: string): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)));
}

export type Auth = { via: 'key' } | { via: 'session'; hash: string; id: string };

/** 로그인 확인: 메일로 허용된 기기 토큰, 또는 비상용 비밀번호 */
export async function checkAuth(request: Request, env: Env, now: number): Promise<Auth> {
  const auth = request.headers.get('Authorization') ?? '';
  const given = auth.startsWith('Bearer ') ? auth.slice(7) : '';
  if (!given) throw new HttpError(401, '로그인이 필요해요');
  const hash = await sha256(given);
  if (env.REPORT_KEY) {
    const [a, b] = await Promise.all([digest(given), digest(env.REPORT_KEY)]);
    let diff = 0;
    for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
    if (diff === 0) return { via: 'key' };
  }
  const id = await authStore(env).checkSession(hash, now);
  if (id) return { via: 'session', hash, id };
  throw new HttpError(401, '로그인이 끝났어요. 다시 로그인해 주세요');
}

const backup = (env: Env) => env.BACKUP.get(env.BACKUP.idFromName('all'));
const appReady = (env: Env, a: AppDef) => !!env[a.binding] && typeof env[a.key] === 'string' && !!env[a.key];
const DAY = 86400_000;

// ---------- 앱 기록 ----------
async function fetchAppStats(env: Env, app: AppDef, days: number): Promise<StatsData> {
  if (!appReady(env, app)) throw new HttpError(503, '이 앱은 아직 연결되지 않았어요');
  const svc = env[app.binding] as Fetcher;
  let r: Response;
  try {
    r = await svc.fetch(`https://${app.id}/api/stats?days=${days}`, { headers: { Authorization: `Bearer ${env[app.key] as string}` } });
  } catch {
    throw new HttpError(502, '앱 서버에 연결하지 못했어요');
  }
  if (r.status === 401) throw new HttpError(502, '앱 서버 기록 비밀번호가 맞지 않아요');
  if (!r.ok) throw new HttpError(502, `앱 서버가 응답하지 않아요 (${r.status})`);
  return (await r.json()) as StatsData;
}

/** 앱 서버에서 받아 온다. 안 되면 백업으로 보여 준다. */
async function appStats(env: Env, id: string, url: URL, now: number): Promise<Response> {
  const app = findApp(id);
  if (!app) throw new HttpError(404, '없는 앱이에요');
  const days = Math.min(90, Math.max(1, Number(url.searchParams.get('days')) || 14));
  try {
    return json(await fetchAppStats(env, app, days));
  } catch (err) {
    const from = kstDay(now - (days - 1) * DAY), to = kstDay(now);
    const saved = await backup(env).readApp(app.id, from, to);
    if (!saved) throw err;
    return json({ ...saved, backup: true, reason: err instanceof HttpError ? err.message : '앱 서버 오류' });
  }
}

// ---------- 백업 ----------
export interface RunResult { source: string; ok: boolean; msg: string }

export async function runBackup(env: Env, now = Date.now()): Promise<RunResult[]> {
  const store = backup(env);
  const results: RunResult[] = [];
  for (const app of APPS) {
    if (!appReady(env, app)) continue;
    try {
      // 처음에는 앱 서버가 주는 만큼(90일), 그 뒤로는 최근 3일만 다시 받아 덮어쓴다
      const days = (await store.hasApp(app.id)) ? 3 : 90;
      const data = await fetchAppStats(env, app, days);
      const n = await store.saveAppDays(app.id, [...splitByDay(data).entries()], now);
      results.push({ source: app.id, ok: true, msg: `${n}일 저장 (${data.from} ~ ${data.to})` });
    } catch (err) {
      results.push({ source: app.id, ok: false, msg: err instanceof Error ? err.message : String(err) });
    }
  }
  if ((await authStore(env).getLink()).token) {
    try {
      const items = await exportReports(env);
      await store.saveStockSnap(kstDay(now), items as unknown as SnapItem[], now);
      const kinds = new Set(items.map((x) => x.kind)).size;
      results.push({ source: 'stocks', ok: true, msg: `리포트 ${items.length}개 저장 (카테고리 ${kinds}개)` });
    } catch (err) {
      results.push({ source: 'stocks', ok: false, msg: err instanceof Error ? err.message : String(err) });
    }
  }
  for (const r of results) await store.logRun(r.source, r.ok, r.msg, now);
  return results;
}

function download(data: unknown, name: string): Response {
  return new Response(JSON.stringify(data, null, 1), {
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Content-Disposition': `attachment; filename="${name}"` },
  });
}

async function route(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url);
  const path = url.pathname.replace(/\/+$/, '');
  const key = `${request.method} ${path}`;
  const now = Date.now();
  if (key === 'GET /api/health') return json({ ok: true });

  // 로그인 (로그인 전에 쓰는 것)
  if (key === 'POST /api/login/request') return requestLogin(request, env, now);
  if (key === 'GET /api/login/status') return loginStatus(env, url, now);
  if (key === 'GET /api/login/approve') return approvePage(env, url, now);
  if (key === 'POST /api/login/approve') return approveSubmit(request, env, now);

  // 여기부터는 로그인이 필요하다
  const me = await checkAuth(request, env, now);

  if (key === 'GET /api/me') return json({ ok: true, today: kstDay(now), via: me.via });
  if (key === 'POST /api/logout') {
    if (me.via === 'session') await authStore(env).revokeHash(me.hash);
    return json({ ok: true });
  }
  if (key === 'GET /api/sessions') {
    const list = await authStore(env).listSessions(now);
    return json({ sessions: list.map((x) => ({ ...x, current: me.via === 'session' && x.id === me.id })) });
  }
  if (key === 'POST /api/sessions/revoke-others') return json({ count: await authStore(env).revokeOthers(me.via === 'session' ? me.hash : null) });
  const ds = /^DELETE \/api\/sessions\/([A-Za-z0-9_-]{6,20})$/.exec(key);
  if (ds) {
    if (!(await authStore(env).revokeId(ds[1]))) throw new HttpError(404, '없는 기기예요');
    return new Response(null, { status: 204 });
  }
  if (key === 'GET /api/apps') return json({ apps: APPS.map((a) => ({ id: a.id, ready: appReady(env, a) })) });
  const st = /^GET \/api\/apps\/([a-z0-9-]+)\/stats$/.exec(key);
  if (st) return appStats(env, st[1], url, now);

  if (key === 'GET /api/reports') return listKinds(env);
  const kl = /^PUT \/api\/report-kinds\/([^/]+)$/.exec(key);
  if (kl) return setKindLabel(request, env, decodeURIComponent(kl[1]), now);
  if (path.startsWith('/api/reports/')) return reportRoute(request, env, url, path);

  // 홈페이지 서버 연결 (메일 승인 토큰)
  if (key === 'GET /api/site-link') return linkStatus(env, now);
  if (key === 'POST /api/site-link') return linkRequest(env, now);
  if (key === 'POST /api/site-link/poll') return linkPoll(env, now);
  if (key === 'DELETE /api/site-link') return unlink(env);

  if (key === 'GET /api/backups') {
    const s = await backup(env).summary();
    return json({ ...s, appsReady: APPS.filter((a) => appReady(env, a)).map((a) => a.id), stockReady: !!(await authStore(env).getLink()).token });
  }
  if (key === 'POST /api/backups/run') return json({ results: await runBackup(env, now) });
  const ba = /^GET \/api\/backups\/apps\/([a-z0-9-]+)$/.exec(key);
  if (ba) {
    const data = await backup(env).readApp(ba[1], '0000-00-00', '9999-99-99');
    if (!data) throw new HttpError(404, '이 앱의 백업이 아직 없어요');
    return download(data, `${ba[1]}-backup-${kstDay(now)}.json`);
  }
  const bs = /^(GET|POST) \/api\/backups\/stocks\/(\d{4}-\d{2}-\d{2})(\/restore)?$/.exec(key);
  if (bs) {
    const snap = await backup(env).getStockSnap(bs[2]);
    if (!snap) throw new HttpError(404, '그날 백업이 없어요');
    if (bs[1] === 'GET' && !bs[3]) return download(snap, `reports-backup-${snap.day}.json`);
    if (bs[1] === 'POST' && bs[3]) {
      return json({ ok: true, count: await restoreReports(env, snap.items as unknown as Partial<ReportRow>[]) });
    }
  }
  throw new HttpError(404, '없는 주소예요');
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    request = withoutPrefix(request);
    const cors = corsHeaders(request, env);
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
    let response: Response;
    try {
      response = await route(request, env);
    } catch (err) {
      if (err instanceof HttpError) response = json({ error: err.message }, err.status);
      else {
        console.error(err);
        response = json({ error: '잠시 후 다시 시도해 주세요' }, 500);
      }
    }
    response = new Response(response.body, response);
    for (const [k, v] of Object.entries(cors)) response.headers.set(k, v);
    response.headers.set('Cache-Control', 'no-store');
    return response;
  },
  async scheduled(_event: ScheduledController, env: Env, ctx: ExecutionContext): Promise<void> {
    ctx.waitUntil(runBackup(env).then((r) => console.log('backup', JSON.stringify(r))));
  },
} satisfies ExportedHandler<Env>;
