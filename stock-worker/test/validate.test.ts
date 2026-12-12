import { describe, expect, it } from 'vitest';
import { kstDay, parseReport, parseTickers } from '../src/validate';
import { stripPathPrefix } from '../src/routing';
import { HttpError } from '../src/http';

const NOW = Date.UTC(2026, 11, 10, 22, 0); // 한국 2026-12-11 07:00

describe('리포트 입력 검사', () => {
  it('날짜가 없으면 오늘(한국 시간)', () => {
    const r = parseReport({ title: ' 아침 브리핑 ', tickers: 'spym, qqqm qqqm' }, NOW);
    expect(r).toEqual({ day: '2026-12-11', title: '아침 브리핑', tickers: ['SPYM', 'QQQM'], mood: '', summary: '', body: '' });
  });
  it('제목이 없거나 날짜가 이상하면 거절', () => {
    expect(() => parseReport({ title: '' }, NOW)).toThrow(HttpError);
    expect(() => parseReport({ title: 'a', day: '2026-02-30' }, NOW)).toThrow('날짜');
    expect(() => parseReport({ title: 'a', mood: 'moon' }, NOW)).toThrow('흐름');
  });
  it('수정은 들어온 칸만', () => {
    expect(parseReport({ summary: '좋음', mood: 'up' }, NOW, true)).toEqual({ summary: '좋음', mood: 'up' });
    expect(() => parseReport({ title: '  ' }, NOW, true)).toThrow('제목');
  });
  it('종목 이름 검사', () => {
    expect(parseTickers(['cpng', '스페이스X'])).toEqual(['CPNG', '스페이스X']);
    expect(() => parseTickers('<b>')).toThrow(HttpError);
    expect(() => parseTickers(Array.from({ length: 13 }, (_, i) => `T${i}`))).toThrow('12개');
  });
  it('본문 길이 제한', () => {
    expect(() => parseReport({ title: 'a', body: 'x'.repeat(60_001) }, NOW)).toThrow('본문');
  });
  it('한국 날짜·경로', () => {
    expect(kstDay(Date.UTC(2026, 11, 1, 15, 0))).toBe('2026-12-02');
    expect(stripPathPrefix('/stock/api/stocks')).toBe('/api/stocks');
    expect(stripPathPrefix('/api/health')).toBe('/api/health');
  });
});

import { parseBackupItem } from '../src/validate';
describe('복원 검사', () => {
  it('id·시각을 그대로 살린다', () => {
    const r = parseBackupItem({ id: 'abcdef12', day: '2026-12-01', title: 't', tickers: ['SPYM'], mood: 'up', summary: '', body: 'b', created: 1, updated: 2 }, NOW);
    expect(r).toMatchObject({ id: 'abcdef12', created: 1, updated: 2, tickers: ['SPYM'] });
  });
  it('id가 이상하면 거절', () => {
    expect(() => parseBackupItem({ id: '../x', title: 't' }, NOW)).toThrow('id');
  });
});
