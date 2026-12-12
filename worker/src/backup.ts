import { DurableObject } from 'cloudflare:workers';
import type { Env } from './index';
import { isEmptyDay, mergeDays, type DayData, type StatsData } from './days';

/** 주식 리포트 한 개 (모양은 주식 리포트 서버가 정한다) */
export type SnapItem = Record<string, string | number | boolean | null | string[]>;

const KEEP_STOCK_SNAPS = 90;
const KEEP_RUNS = 200;

/**
 * 백업 저장소 (하나만 쓴다). 원본은 각 서버에 있고 여기는 복사본만 둔다.
 *  - app_days:    앱 기록을 날짜별로 (계속 보관)
 *  - stock_snaps: 주식 리포트 전체를 하루 한 벌 (최근 90벌)
 *  - runs:        백업 실행 기록
 */
export class BackupStore extends DurableObject<Env> {
  private sql: SqlStorage;
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.sql.exec(`CREATE TABLE IF NOT EXISTS app_days (source TEXT, day TEXT, data TEXT NOT NULL, saved INTEGER NOT NULL, PRIMARY KEY (source, day))`);
    this.sql.exec(`CREATE TABLE IF NOT EXISTS stock_snaps (day TEXT PRIMARY KEY, data TEXT NOT NULL, count INTEGER NOT NULL, saved INTEGER NOT NULL)`);
    this.sql.exec(`CREATE TABLE IF NOT EXISTS runs (at INTEGER, source TEXT, ok INTEGER, msg TEXT)`);
  }

  async hasApp(source: string): Promise<boolean> {
    return this.sql.exec('SELECT 1 FROM app_days WHERE source = ? LIMIT 1', source).toArray().length > 0;
  }

  /** 날짜별로 덮어쓴다. 이미 내용이 있는 날을 빈 내용으로 덮지는 않는다 (앱 서버가 기록을 지웠을 때 대비). */
  async saveAppDays(source: string, days: [string, DayData][], now: number): Promise<number> {
    let n = 0;
    this.ctx.storage.transactionSync(() => {
      for (const [day, data] of days) {
        if (isEmptyDay(data)) {
          const cur = this.sql.exec('SELECT data FROM app_days WHERE source = ? AND day = ?', source, day).toArray();
          if (cur.length && !isEmptyDay(JSON.parse(String(cur[0].data)))) continue;
        }
        this.sql.exec(
          'INSERT INTO app_days (source, day, data, saved) VALUES (?, ?, ?, ?) ON CONFLICT (source, day) DO UPDATE SET data = excluded.data, saved = excluded.saved',
          source, day, JSON.stringify(data), now,
        );
        n++;
      }
    });
    return n;
  }

  async readApp(source: string, from: string, to: string): Promise<(StatsData & { savedAt: number | null }) | null> {
    const rows = this.sql.exec('SELECT day, data, saved FROM app_days WHERE source = ? AND day >= ? AND day <= ?', source, from, to).toArray();
    if (!rows.length) return null;
    const savedAt = Math.max(...rows.map((r) => Number(r.saved)));
    return { ...mergeDays(rows.map((r) => ({ day: String(r.day), data: JSON.parse(String(r.data)) as DayData })), from, to), savedAt };
  }

  async saveStockSnap(day: string, items: SnapItem[], now: number): Promise<void> {
    this.sql.exec(
      'INSERT INTO stock_snaps (day, data, count, saved) VALUES (?, ?, ?, ?) ON CONFLICT (day) DO UPDATE SET data = excluded.data, count = excluded.count, saved = excluded.saved',
      day, JSON.stringify(items), items.length, now,
    );
    this.sql.exec(`DELETE FROM stock_snaps WHERE day NOT IN (SELECT day FROM stock_snaps ORDER BY day DESC LIMIT ${KEEP_STOCK_SNAPS})`);
  }

  async getStockSnap(day: string): Promise<{ day: string; saved: number; items: SnapItem[] } | null> {
    const rows = this.sql.exec('SELECT day, data, saved FROM stock_snaps WHERE day = ?', day).toArray();
    return rows.length ? { day: String(rows[0].day), saved: Number(rows[0].saved), items: JSON.parse(String(rows[0].data)) } : null;
  }

  async logRun(source: string, ok: boolean, msg: string, now: number): Promise<void> {
    this.sql.exec('INSERT INTO runs (at, source, ok, msg) VALUES (?, ?, ?, ?)', now, source, ok ? 1 : 0, msg.slice(0, 300));
    this.sql.exec(`DELETE FROM runs WHERE rowid NOT IN (SELECT rowid FROM runs ORDER BY at DESC LIMIT ${KEEP_RUNS})`);
  }

  async summary() {
    const apps = this.sql
      .exec(`SELECT source, COUNT(*) AS days, MIN(day) AS first, MAX(day) AS last, MAX(saved) AS saved FROM app_days GROUP BY source`)
      .toArray();
    const snaps = this.sql.exec('SELECT day, count, saved FROM stock_snaps ORDER BY day DESC').toArray();
    const runs = this.sql.exec('SELECT at, source, ok, msg FROM runs ORDER BY at DESC LIMIT 12').toArray();
    return { apps, snaps, runs };
  }
}
