/**
 * 메일 허용 로그인.
 *  1) 사이트에서 POST /api/login/request → 등록된 메일로 "로그인 허용" 메일
 *  2) 메일 링크(GET /api/login/approve)에서 요청 기기·지역·시각을 보고 [허용] 또는 [거절] (POST)
 *     링크를 여는 것만으로는 허용되지 않는다 (메일 앱이 미리 열어 봐도 안전).
 *  3) 사이트는 GET /api/login/status로 결과를 묻다가 허용되면 기기 토큰을 받아 저장
 */
import type { Env } from './index';
import { HttpError, json } from './http';
import { MAX_REQUESTS, REQUEST_TTL, randomToken, sha256 } from './auth';
import { buildMime, deviceName, maskEmail } from './mail';

export const authStore = (env: Env) => env.AUTH.get(env.AUTH.idFromName('all'));

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
const kstTime = (ms: number) => {
  const d = new Date(ms + 9 * 3600_000);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getUTCMonth() + 1}월 ${d.getUTCDate()}일 ${p(d.getUTCHours())}:${p(d.getUTCMinutes())}`;
};

function placeOf(request: Request): string {
  const cf = (request as Request & { cf?: { city?: string; country?: string } }).cf;
  return [cf?.city, cf?.country].filter(Boolean).join(', ');
}

async function sendLoginMail(env: Env, link: string, device: string, place: string, now: number): Promise<void> {
  const to = env.LOGIN_EMAIL!;
  const from = env.MAIL_FROM || 'report@ohsangplay.com';
  const subject = `[오상플레이 리포트] 로그인 요청 · ${device}`;
  const text = `오상플레이 리포트에 로그인 요청이 왔어요.\n\n기기: ${device}\n지역: ${place || '알 수 없음'}\n시각: ${kstTime(now)}\n\n본인이 요청했다면 아래 링크를 열고 [허용]을 눌러 주세요. 10분 동안만 쓸 수 있어요.\n${link}\n\n요청한 적이 없다면 이 메일은 무시하세요.`;
  const html = `<!doctype html><html><body style="margin:0;background:#f5f6f8;font-family:-apple-system,'Apple SD Gothic Neo','Noto Sans KR',sans-serif;color:#191c21">
<div style="max-width:440px;margin:0 auto;padding:28px 18px">
<div style="background:#fff;border:1px solid #e3e6eb;border-radius:14px;padding:22px">
<div style="font-size:18px;font-weight:800;margin-bottom:6px">로그인 요청</div>
<div style="font-size:14px;color:#6b7380;margin-bottom:16px">오상플레이 리포트에 로그인하려는 기기가 있어요.</div>
<table style="font-size:14px;border-collapse:collapse;margin-bottom:18px">
<tr><td style="color:#6b7380;padding:3px 14px 3px 0">기기</td><td style="font-weight:700">${esc(device)}</td></tr>
<tr><td style="color:#6b7380;padding:3px 14px 3px 0">지역</td><td>${esc(place || '알 수 없음')}</td></tr>
<tr><td style="color:#6b7380;padding:3px 14px 3px 0">시각</td><td>${esc(kstTime(now))}</td></tr></table>
<a href="${esc(link)}" style="display:block;text-align:center;background:#1f5fbf;color:#fff;text-decoration:none;font-weight:700;font-size:15px;padding:13px;border-radius:11px">확인하고 허용하기</a>
<div style="font-size:12.5px;color:#6b7380;margin-top:14px;line-height:1.5">링크는 10분 동안만 쓸 수 있어요. 요청한 적이 없다면 이 메일은 무시하세요.</div>
</div></div></body></html>`;
  const raw = buildMime({ fromName: '오상플레이 리포트', from, to, subject, text, html, messageId: `${randomToken(12)}@ohsangplay.com`, date: new Date(now) });

  if (env.MAIL_DEV === '1') {
    console.log(`[메일 대신 로그] ${subject}\n${link}`);
    return;
  }
  if (!env.MAIL) throw new HttpError(503, '메일 보내기가 아직 설정되지 않았어요');
  const { EmailMessage } = await import('cloudflare:email');
  await env.MAIL.send(new EmailMessage(from, to, raw));
}

/** 1) 로그인 요청 */
export async function requestLogin(request: Request, env: Env, now: number): Promise<Response> {
  if (!env.LOGIN_EMAIL) throw new HttpError(503, '로그인 메일 주소가 아직 설정되지 않았어요');
  const store = authStore(env);
  if ((await store.recentCount(now)) >= MAX_REQUESTS) throw new HttpError(429, '요청이 너무 많아요. 10분 뒤에 다시 해 주세요');
  const id = randomToken(12), poll = randomToken(24), approve = randomToken(24);
  const device = deviceName(request.headers.get('User-Agent') ?? '');
  const place = placeOf(request);
  await store.createRequest(id, await sha256(poll), await sha256(approve), device, place, now);
  const base = (env.PUBLIC_API || new URL(request.url).origin).replace(/\/+$/, '');
  const link = `${base}/api/login/approve?id=${encodeURIComponent(id)}&t=${encodeURIComponent(approve)}`;
  try {
    await sendLoginMail(env, link, device, place, now);
  } catch (err) {
    await store.dropRequest(id);
    if (err instanceof HttpError) throw err;
    console.error('mail', err);
    throw new HttpError(502, '메일을 보내지 못했어요. 잠시 뒤 다시 해 주세요');
  }
  return json({ id, poll, email: maskEmail(env.LOGIN_EMAIL), expiresIn: REQUEST_TTL / 1000 });
}

/** 3) 결과 묻기 */
export async function loginStatus(env: Env, url: URL, now: number): Promise<Response> {
  const id = url.searchParams.get('id') ?? '', poll = url.searchParams.get('poll') ?? '';
  if (!id || !poll) throw new HttpError(400, '요청 형식이 올바르지 않아요');
  return json(await authStore(env).poll(id, await sha256(poll), now));
}

// ---------- 2) 메일 링크 화면 ----------
function page(title: string, body: string, status = 200): Response {
  return new Response(`<!doctype html><html lang="ko"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex"><title>${esc(title)}</title>
<style>body{margin:0;background:#f5f6f8;color:#191c21;font:15px/1.55 -apple-system,"Apple SD Gothic Neo","Noto Sans KR",system-ui,sans-serif}
.w{max-width:420px;margin:0 auto;padding:40px 18px}.c{background:#fff;border:1px solid #e3e6eb;border-radius:14px;padding:22px}
h1{font-size:20px;margin:0 0 6px}p{margin:0 0 14px;color:#6b7380}table{font-size:14.5px;border-collapse:collapse;margin:0 0 18px}td{padding:4px 14px 4px 0}td:first-child{color:#6b7380}
.b{display:flex;gap:8px}button{flex:1;font:inherit;font-weight:700;font-size:15.5px;min-height:48px;border-radius:12px;border:1px solid #e3e6eb;background:#fff;cursor:pointer}
button.ok{background:#1f5fbf;border-color:#1f5fbf;color:#fff}.big{font-size:40px;margin-bottom:6px}
@media (prefers-color-scheme:dark){body{background:#14171c;color:#eceff3}.c{background:#1c2027;border-color:#2e3440}p,td:first-child{color:#98a1ae}button{background:#252a33;border-color:#2e3440;color:#eceff3}}</style></head>
<body><div class="w"><div class="c">${body}</div></div></body></html>`, { status, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'X-Frame-Options': 'DENY', 'Referrer-Policy': 'no-referrer' } });
}

const STATUS_PAGE: Record<string, [string, string, string]> = {
  approved: ['✅', '허용했어요', '요청한 기기에서 자동으로 로그인돼요. 이 창은 닫아도 돼요.'],
  done: ['✅', '이미 로그인됐어요', '이 요청으로 이미 로그인했어요.'],
  denied: ['🚫', '거절했어요', '그 기기는 로그인하지 못해요.'],
  expired: ['⏱️', '시간이 지났어요', '요청한 지 10분이 지났어요. 사이트에서 다시 요청해 주세요.'],
  missing: ['❓', '없는 요청이에요', '링크가 올바르지 않거나 오래된 요청이에요.'],
};
const statusPage = (s: string) => {
  const [icon, title, msg] = STATUS_PAGE[s] ?? STATUS_PAGE.missing;
  return page(title, `<div class="big">${icon}</div><h1>${title}</h1><p style="margin:0">${msg}</p>`);
};

export async function approvePage(env: Env, url: URL, now: number): Promise<Response> {
  const id = url.searchParams.get('id') ?? '', t = url.searchParams.get('t') ?? '';
  const req = id && t ? await authStore(env).viewRequest(id, await sha256(t), now) : null;
  if (!req) return statusPage('missing');
  if (req.status !== 'pending') return statusPage(req.status);
  return page('로그인 요청', `<h1>로그인 요청</h1><p>이 기기의 로그인을 허용할까요?</p>
<table><tr><td>기기</td><td><b>${esc(req.device)}</b></td></tr><tr><td>지역</td><td>${esc(req.place || '알 수 없음')}</td></tr><tr><td>시각</td><td>${esc(kstTime(req.created))}</td></tr></table>
<form method="post" class="b"><input type="hidden" name="id" value="${esc(id)}"><input type="hidden" name="t" value="${esc(t)}">
<button type="submit" name="do" value="deny">거절</button><button class="ok" type="submit" name="do" value="approve">허용</button></form>`);
}

export async function approveSubmit(request: Request, env: Env, now: number): Promise<Response> {
  const form = await request.formData().catch(() => null);
  const id = String(form?.get('id') ?? ''), t = String(form?.get('t') ?? ''), action = String(form?.get('do') ?? '');
  if (!id || !t || (action !== 'approve' && action !== 'deny')) return statusPage('missing');
  const token = randomToken(32);
  const result = await authStore(env).decide(id, await sha256(t), action === 'approve', token, await sha256(token), now);
  return statusPage(result);
}
