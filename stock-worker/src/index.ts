/**
 * 주식 분석 리포트 서버 (api.ohsangplay.com/stock).
 * 리포트를 저장하는 곳은 여기 하나. 리포트 사이트는 리포트 서버(report-api)를 거쳐서 쓴다.
 * 모든 요청은 STOCK_KEY 비밀번호가 필요하다 (리포트 서버, 아침 브리핑 자동 올리기 등).
 */
import { StockStore } from './store';
import { HttpError, json, readJson } from './http';
import { withoutPrefix } from './routing';
import { kstDay, parseBackupItem, parseReport, parseTickers, type ReportInput } from './validate';

export { StockStore };

export interface Env {
  STORE: DurableObjectNamespace<StockStore>;
  /** 이 서버 비밀번호 (wrangler secret) */
  STOCK_KEY?: string;
}

async function digest(s: string): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)));
}

export async function checkAuth(request: Request, key: string | undefined): Promise<void> {
  if (!key) throw new HttpError(503, '아직 비밀번호가 설정되지 않았어요');
  const auth = request.headers.get('Authorization') ?? '';
  const given = auth.startsWith('Bearer ') ? auth.slice(7) : '';
  const [a, b] = await Promise.all([digest(given), digest(key)]);
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  if (!given || diff !== 0) throw new HttpError(401, '비밀번호가 맞지 않아요');
}

const store = (env: Env) => env.STORE.get(env.STORE.idFromName('all'));

function newId(): string {
  const b = crypto.getRandomValues(new Uint8Array(9));
  return btoa(String.fromCharCode(...b)).replace(/\+/g, '-').replace(/\//g, '_');
}

async function route(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url);
  const key = `${request.method} ${url.pathname.replace(/\/+$/, '')}`;
  if (key === 'GET /api/health') return json({ ok: true });
  await checkAuth(request, env.STOCK_KEY);
  const now = Date.now();

  switch (key) {
    case 'GET /api/stocks': {
      const q = (url.searchParams.get('q') ?? '').trim().slice(0, 50);
      const t = url.searchParams.get('ticker');
      const ticker = t ? parseTickers(t)[0] : undefined;
      return json(await store(env).list({ q, ticker, offset: Number(url.searchParams.get('offset')) || 0, limit: Number(url.searchParams.get('limit')) || 20 }));
    }
    case 'POST /api/stocks': {
      const input = parseReport(await readJson(request), now) as ReportInput;
      return json(await store(env).create(input, newId(), now), 201);
    }
    case 'GET /api/stocks/export': {
      const items = await store(env).exportAll();
      return json({ exportedAt: now, day: kstDay(now), count: items.length, items });
    }
    case 'POST /api/stocks/import': {
      const body = await readJson(request);
      if (!Array.isArray(body.items)) throw new HttpError(400, '백업 형식이 올바르지 않아요');
      if (body.items.length > 20_000) throw new HttpError(413, '너무 커요');
      const items = body.items.map((r) => parseBackupItem(r, now));
      const n = await store(env).importAll(items, body.replace === true);
      return json({ ok: true, count: n });
    }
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
    response.headers.set('Cache-Control', 'no-store');
    return response;
  },
} satisfies ExportedHandler<Env>;
