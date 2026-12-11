import { ReportStore } from './store';
import { APPS, findApp } from './apps';
import { HttpError, json, readJson } from './http';
import { withoutPrefix } from './routing';
import { kstDay, parseReport, parseTickers, type ReportInput } from './validate';

export { ReportStore };

export interface Env {
  STORE: DurableObjectNamespace<ReportStore>;
  ALLOWED_ORIGINS?: string;
  /** 리포트 사이트 비밀번호 (wrangler secret) */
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
    'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
    'Access-Control-Max-Age': '86400',
    Vary: 'Origin',
  };
}

async function digest(s: string): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)));
}

/** 비밀번호 확인 (길이와 상관없이 같은 시간) */
export async function checkAuth(request: Request, env: Env): Promise<void> {
  if (!env.REPORT_KEY) throw new HttpError(503, '아직 비밀번호가 설정되지 않았어요');
  const auth = request.headers.get('Authorization') ?? '';
  const given = auth.startsWith('Bearer ') ? auth.slice(7) : '';
  const [a, b] = await Promise.all([digest(given), digest(env.REPORT_KEY)]);
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  if (!given || diff !== 0) throw new HttpError(401, '비밀번호가 맞지 않아요');
}

const store = (env: Env) => env.STORE.get(env.STORE.idFromName('all'));

function appState(env: Env) {
  return APPS.map((a) => ({
    id: a.id,
    ready: !!env[a.binding] && typeof env[a.key] === 'string' && !!env[a.key],
  }));
}

/** 앱 서버의 기록을 대신 받아 온다 */
async function appStats(env: Env, id: string, url: URL): Promise<Response> {
  const app = findApp(id);
  if (!app) throw new HttpError(404, '없는 앱이에요');
  const svc = env[app.binding] as Fetcher | undefined;
  const key = env[app.key] as string | undefined;
  if (!svc || !key) throw new HttpError(503, '이 앱은 아직 연결되지 않았어요');
  const days = Math.min(90, Math.max(1, Number(url.searchParams.get('days')) || 14));
  let r: Response;
  try {
    r = await svc.fetch(`https://${app.id}/api/stats?days=${days}`, { headers: { Authorization: `Bearer ${key}` } });
  } catch {
    throw new HttpError(502, '앱 서버에 연결하지 못했어요');
  }
  if (r.status === 401) throw new HttpError(502, '앱 서버 기록 비밀번호가 맞지 않아요');
  if (!r.ok) throw new HttpError(502, `앱 서버가 응답하지 않아요 (${r.status})`);
  return json(await r.json());
}

function newId(): string {
  const b = crypto.getRandomValues(new Uint8Array(9));
  return btoa(String.fromCharCode(...b)).replace(/\+/g, '-').replace(/\//g, '_');
}

async function route(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url);
  const path = url.pathname.replace(/\/+$/, '');
  const key = `${request.method} ${path}`;
  if (key === 'GET /api/health') return json({ ok: true });

  // 여기부터는 비밀번호가 필요하다
  await checkAuth(request, env);
  const now = Date.now();

  if (key === 'GET /api/me') return json({ ok: true, today: kstDay(now) });
  if (key === 'GET /api/apps') return json({ apps: appState(env) });
  const st = /^GET \/api\/apps\/([a-z0-9-]+)\/stats$/.exec(key);
  if (st) return appStats(env, st[1], url);

  if (key === 'GET /api/stocks') {
    const q = (url.searchParams.get('q') ?? '').trim().slice(0, 50);
    const t = url.searchParams.get('ticker');
    const ticker = t ? parseTickers(t)[0] : undefined;
    return json(await store(env).list({ q, ticker, offset: Number(url.searchParams.get('offset')) || 0, limit: Number(url.searchParams.get('limit')) || 20 }));
  }
  if (key === 'POST /api/stocks') {
    const input = parseReport(await readJson(request), now) as ReportInput;
    return json(await store(env).create(input, newId(), now), 201);
  }
  const one = /^(GET|PUT|DELETE) \/api\/stocks\/([A-Za-z0-9_-]{6,20})$/.exec(key);
  if (one) {
    const [, method, id] = one;
    if (method === 'GET') {
      const r = await store(env).get(id);
      if (!r) throw new HttpError(404, '리포트를 찾지 못했어요');
      return json(r);
    }
    if (method === 'PUT') {
      const r = await store(env).update(id, parseReport(await readJson(request), now, true), now);
      if (!r) throw new HttpError(404, '리포트를 찾지 못했어요');
      return json(r);
    }
    if (!(await store(env).remove(id))) throw new HttpError(404, '리포트를 찾지 못했어요');
    return new Response(null, { status: 204 });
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
    for (const [k, v] of Object.entries(cors)) response.headers.set(k, v);
    response.headers.set('Cache-Control', 'no-store');
    return response;
  },
} satisfies ExportedHandler<Env>;
