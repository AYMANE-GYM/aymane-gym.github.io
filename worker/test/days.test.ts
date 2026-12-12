import { describe, expect, it } from 'vitest';
import { isEmptyDay, kstDay, mergeDays, splitByDay } from '../src/days';
import { stripPathPrefix } from '../src/routing';

describe('앱 기록 날짜별 백업', () => {
  const data = {
    from: '2026-12-09', to: '2026-12-11',
    counts: [{ day: '2026-12-09', ev: 'open', n: 3 }, { day: '2026-12-11', ev: 'open', n: 1 }],
    devices: [{ day: '2026-12-11', plat: 'ios', ver: '1', n: 1 }],
  };
  it('기간 안의 날을 모두 나눈다 (빈 날 포함)', () => {
    const m = splitByDay(data);
    expect([...m.keys()]).toEqual(['2026-12-09', '2026-12-10', '2026-12-11']);
    expect(isEmptyDay(m.get('2026-12-10')!)).toBe(true);
    expect(m.get('2026-12-11')!.devices).toHaveLength(1);
  });
  it('다시 합치면 원래 모양', () => {
    const m = splitByDay(data);
    const back = mergeDays([...m.entries()].reverse().map(([day, d]) => ({ day, data: d })), data.from, data.to);
    expect(back).toEqual(data);
  });
  it('한국 날짜·경로', () => {
    expect(kstDay(Date.UTC(2026, 11, 1, 15, 0))).toBe('2026-12-02');
    expect(stripPathPrefix('/report/api/stocks')).toBe('/api/stocks');
  });
});
