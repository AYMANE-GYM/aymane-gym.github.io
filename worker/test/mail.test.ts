import { describe, expect, it } from 'vitest';
import { buildMime, deviceName, encodeHeader, maskEmail } from '../src/mail';

describe('메일', () => {
  it('한글 제목은 인코딩', () => {
    expect(encodeHeader('abc')).toBe('abc');
    expect(encodeHeader('로그인')).toMatch(/^=\?UTF-8\?B\?.+\?=$/);
  });
  it('원문에 필요한 머리글이 다 있다', () => {
    const raw = buildMime({ fromName: '리포트', from: 'report@example.com', to: 'me@example.com', subject: '로그인 요청', text: '본문', html: '<b>본문</b>', messageId: 'abc@example.com', date: new Date(0) });
    for (const h of ['From: ', 'To: me@example.com', 'Subject: =?UTF-8?B?', 'Message-ID: <abc@example.com>', 'MIME-Version: 1.0', 'multipart/alternative']) expect(raw).toContain(h);
    expect(raw.split('\r\n').every((l) => l.length <= 998)).toBe(true);
  });
  it('주소 가리기', () => {
    expect(maskEmail('abcdefg@example.com')).toBe('ab••••g@example.com');
    expect(maskEmail('ab@x.com')).toBe('a•@x.com');
  });
  it('기기 이름', () => {
    expect(deviceName('Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Version/18.0 Mobile/15E148 Safari/604.1')).toBe('iPhone · Safari');
    expect(deviceName('Mozilla/5.0 (Linux; Android 15; SM-F956N) AppleWebKit/537.36 SamsungBrowser/27.0 Chrome/125 Mobile Safari/537.36')).toBe('Android · 삼성 인터넷');
    expect(deviceName('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131 Safari/537.36')).toBe('Windows · Chrome');
  });
});
