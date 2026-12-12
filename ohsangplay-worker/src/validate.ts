import { HttpError } from './http';

export const MOODS = ['up', 'flat', 'down', ''] as const;
export type Mood = (typeof MOODS)[number];

export interface ReportInput {
  day: string;
  title: string;
  tickers: string[];
  mood: Mood;
  summary: string;
  body: string;
}

export interface Report extends ReportInput {
  id: string;
  created: number;
  updated: number;
}

/** 한국 시간 날짜 (YYYY-MM-DD) */
export function kstDay(now: number): string {
  return new Date(now + 9 * 3600_000).toISOString().slice(0, 10);
}

function isDay(s: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}

const text = (v: unknown, max: number, name: string): string => {
  if (v == null) return '';
  if (typeof v !== 'string') throw new HttpError(400, `${name} 형식이 올바르지 않아요`);
  const s = v.replace(/\r\n?/g, '\n').trim();
  if (s.length > max) throw new HttpError(400, `${name}은(는) ${max.toLocaleString('ko-KR')}자까지 쓸 수 있어요`);
  return s;
};

/** 종목: "SPYM, QQQM" 또는 ["SPYM","QQQM"]. 대문자로 맞추고 겹치면 하나만. */
export function parseTickers(v: unknown): string[] {
  if (v == null || v === '') return [];
  const raw = Array.isArray(v) ? v : typeof v === 'string' ? v.split(/[,\s]+/) : null;
  if (!raw) throw new HttpError(400, '종목 형식이 올바르지 않아요');
  const out: string[] = [];
  for (const t of raw) {
    if (typeof t !== 'string') continue;
    const s = t.trim().toUpperCase();
    if (!s) continue;
    if (!/^[A-Z0-9.\-가-힣]{1,20}$/.test(s)) throw new HttpError(400, `종목 이름이 올바르지 않아요: ${s.slice(0, 20)}`);
    if (!out.includes(s)) out.push(s);
  }
  if (out.length > 12) throw new HttpError(400, '종목은 12개까지 넣을 수 있어요');
  return out;
}

/**
 * 리포트 입력 검사. partial이면 들어온 칸만 검사해서 돌려준다(수정용).
 */
export function parseReport(body: Record<string, unknown>, now: number, partial = false): Partial<ReportInput> {
  const out: Partial<ReportInput> = {};
  const has = (k: string) => Object.prototype.hasOwnProperty.call(body, k);

  if (has('day') || !partial) {
    const day = body.day == null || body.day === '' ? kstDay(now) : String(body.day);
    if (!isDay(day)) throw new HttpError(400, '날짜는 2026-12-11 같은 형식으로 넣어 주세요');
    out.day = day;
  }
  if (has('title') || !partial) {
    const title = text(body.title, 120, '제목');
    if (!title) throw new HttpError(400, '제목을 넣어 주세요');
    out.title = title;
  }
  if (has('tickers') || !partial) out.tickers = parseTickers(body.tickers);
  if (has('mood') || !partial) {
    const mood = (body.mood ?? '') as string;
    if (!(MOODS as readonly string[]).includes(mood)) throw new HttpError(400, '흐름 값이 올바르지 않아요');
    out.mood = mood as Mood;
  }
  if (has('summary') || !partial) out.summary = text(body.summary, 400, '한 줄 요약');
  if (has('body') || !partial) out.body = text(body.body, 60_000, '본문');
  return out;
}

/** 복원할 백업 한 줄 검사 (id·시각 포함) */
export function parseBackupItem(raw: unknown, now: number): Report {
  if (!raw || typeof raw !== 'object') throw new HttpError(400, '백업 형식이 올바르지 않아요');
  const r = raw as Record<string, unknown>;
  const id = typeof r.id === 'string' && /^[A-Za-z0-9_-]{6,20}$/.test(r.id) ? r.id : null;
  if (!id) throw new HttpError(400, '백업에 올바르지 않은 id가 있어요');
  const input = parseReport(r, now) as ReportInput;
  const created = Number.isFinite(r.created) ? Number(r.created) : now;
  const updated = Number.isFinite(r.updated) ? Number(r.updated) : created;
  return { ...input, id, created, updated };
}
