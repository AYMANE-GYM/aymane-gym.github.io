/** 한국 시간 날짜 (YYYY-MM-DD) */
export function kstDay(now: number): string {
  return new Date(now + 9 * 3600_000).toISOString().slice(0, 10);
}

export interface StatsRow { day: string; [k: string]: string | number | null }
export interface StatsData { counts: StatsRow[]; devices: StatsRow[]; from: string; to: string }
export interface DayData { counts: StatsRow[]; devices: StatsRow[] }

/** 앱 기록을 날짜별로 나눈다 (기간 안의 날은 비어 있어도 하나씩) */
export function splitByDay(data: StatsData): Map<string, DayData> {
  const out = new Map<string, DayData>();
  for (let d = new Date(`${data.from}T00:00:00Z`), end = new Date(`${data.to}T00:00:00Z`); d <= end; d.setUTCDate(d.getUTCDate() + 1)) {
    out.set(d.toISOString().slice(0, 10), { counts: [], devices: [] });
  }
  for (const c of data.counts) out.get(c.day)?.counts.push(c);
  for (const c of data.devices) out.get(c.day)?.devices.push(c);
  return out;
}

export const isEmptyDay = (d: DayData) => d.counts.length === 0 && d.devices.length === 0;

/** 날짜별 백업을 다시 앱 기록 모양으로 합친다 */
export function mergeDays(days: { day: string; data: DayData }[], from: string, to: string): StatsData {
  const counts: StatsRow[] = [], devices: StatsRow[] = [];
  for (const { data } of days.sort((a, b) => a.day.localeCompare(b.day))) {
    counts.push(...data.counts);
    devices.push(...data.devices);
  }
  return { counts, devices, from, to };
}
