/** 메일 원문(MIME) 만들기. Cloudflare send_email은 원문을 받는다. */
const b64 = (s: string) => {
  const bytes = new TextEncoder().encode(s);
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin);
};
const wrap = (s: string) => s.replace(/.{1,76}/g, (m) => `${m}\r\n`);
export const encodeHeader = (s: string) => (/^[\x20-\x7e]*$/.test(s) ? s : `=?UTF-8?B?${b64(s)}?=`);

export interface Mail {
  fromName: string;
  from: string;
  to: string;
  subject: string;
  text: string;
  html: string;
  messageId: string;
  date: Date;
}

export function buildMime(m: Mail): string {
  const boundary = `b-${m.messageId.replace(/[^A-Za-z0-9]/g, '').slice(0, 24)}`;
  return [
    `From: ${encodeHeader(m.fromName)} <${m.from}>`,
    `To: ${m.to}`,
    `Subject: ${encodeHeader(m.subject)}`,
    `Message-ID: <${m.messageId}>`,
    `Date: ${m.date.toUTCString()}`,
    'MIME-Version: 1.0',
    `Content-Type: multipart/alternative; boundary="${boundary}"`,
    '',
    `--${boundary}`,
    'Content-Type: text/plain; charset=UTF-8',
    'Content-Transfer-Encoding: base64',
    '',
    wrap(b64(m.text)),
    `--${boundary}`,
    'Content-Type: text/html; charset=UTF-8',
    'Content-Transfer-Encoding: base64',
    '',
    wrap(b64(m.html)),
    `--${boundary}--`,
    '',
  ].join('\r\n');
}

/** 화면에 보여 줄 가린 주소: abcdefg@example.com → ab••••g@example.com */
export function maskEmail(e: string): string {
  const [u, d] = e.split('@');
  if (!d) return '•••';
  if (u.length <= 2) return `${u[0]}•@${d}`;
  return `${u.slice(0, 2)}${'•'.repeat(Math.max(1, u.length - 3))}${u.slice(-1)}@${d}`;
}

/** User-Agent에서 "iPhone · Safari" 같은 짧은 이름 */
export function deviceName(ua: string): string {
  const os = /iPhone/.test(ua) ? 'iPhone' : /iPad/.test(ua) ? 'iPad' : /Android/.test(ua) ? 'Android' : /Mac OS X|Macintosh/.test(ua) ? 'Mac' : /Windows/.test(ua) ? 'Windows' : /Linux/.test(ua) ? 'Linux' : '알 수 없는 기기';
  const br = /SamsungBrowser/.test(ua) ? '삼성 인터넷' : /KAKAOTALK/i.test(ua) ? '카카오톡' : /NAVER/.test(ua) ? '네이버' : /Edg\//.test(ua) ? 'Edge' : /CriOS|Chrome\//.test(ua) ? 'Chrome' : /FxiOS|Firefox\//.test(ua) ? 'Firefox' : /Safari\//.test(ua) ? 'Safari' : '';
  return br ? `${os} · ${br}` : os;
}
