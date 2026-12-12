import { DurableObject } from 'cloudflare:workers';
import type { Env } from './index';
import type { Report, ReportInput } from './validate';

type Row = Record<string, SqlStorageValue>;

function toReport(r: Row, withBody = true): Report {
  return {
    id: String(r.id),
    day: String(r.day),
    title: String(r.title),
    tickers: String(r.tickers || '').split(',').filter(Boolean),
    mood: String(r.mood || '') as Report['mood'],
    summary: String(r.summary || ''),
    body: withBody ? String(r.body || '') : '',
    created: Number(r.created),
    updated: Number(r.updated),
  };
}

export interface ListQuery {
  q?: string;
  ticker?: string;
  offset?: number;
  limit?: number;
}

/** 주식 분석 리포트 저장소 (하나만 쓴다) */
export class StockStore extends DurableObject<Env> {
  private sql: SqlStorage;
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.sql.exec(`CREATE TABLE IF NOT EXISTS stock_reports (
      id TEXT PRIMARY KEY, day TEXT NOT NULL, title TEXT NOT NULL, tickers TEXT NOT NULL DEFAULT '',
      mood TEXT NOT NULL DEFAULT '', summary TEXT NOT NULL DEFAULT '', body TEXT NOT NULL DEFAULT '',
      created INTEGER NOT NULL, updated INTEGER NOT NULL)`);
    this.sql.exec('CREATE INDEX IF NOT EXISTS stock_reports_day ON stock_reports (day DESC, created DESC)');
  }

  async list(q: ListQuery): Promise<{ items: Report[]; total: number; tickers: string[] }> {
    const where: string[] = [];
    const args: SqlStorageValue[] = [];
    if (q.ticker) {
      where.push("(',' || tickers || ',') LIKE ?");
      args.push(`%,${q.ticker},%`);
    }
    if (q.q) {
      where.push('(title LIKE ? OR summary LIKE ? OR body LIKE ?)');
      const like = `%${q.q.replace(/[%_]/g, '')}%`;
      args.push(like, like, like);
    }
    const w = where.length ? `WHERE ${where.join(' AND ')}` : '';
    const limit = Math.min(50, Math.max(1, q.limit ?? 20));
    const offset = Math.max(0, q.offset ?? 0);
    const rows = this.sql
      .exec(`SELECT id, day, title, tickers, mood, summary, created, updated FROM stock_reports ${w} ORDER BY day DESC, created DESC LIMIT ? OFFSET ?`, ...args, limit, offset)
      .toArray();
    const total = Number(this.sql.exec(`SELECT COUNT(*) AS n FROM stock_reports ${w}`, ...args).one().n);
    const all = new Set<string>();
    for (const r of this.sql.exec('SELECT tickers FROM stock_reports').toArray()) String(r.tickers || '').split(',').forEach((t) => t && all.add(t));
    return { items: rows.map((r) => toReport(r, false)), total, tickers: [...all].sort() };
  }

  async get(id: string): Promise<Report | null> {
    const rows = this.sql.exec('SELECT * FROM stock_reports WHERE id = ?', id).toArray();
    return rows.length ? toReport(rows[0]) : null;
  }

  async create(input: ReportInput, id: string, now: number): Promise<Report> {
    this.sql.exec(
      'INSERT INTO stock_reports (id, day, title, tickers, mood, summary, body, created, updated) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
      id, input.day, input.title, input.tickers.join(','), input.mood, input.summary, input.body, now, now,
    );
    return (await this.get(id))!;
  }

  async update(id: string, patch: Partial<ReportInput>, now: number): Promise<Report | null> {
    const cur = await this.get(id);
    if (!cur) return null;
    const n = { ...cur, ...patch };
    this.sql.exec(
      'UPDATE stock_reports SET day = ?, title = ?, tickers = ?, mood = ?, summary = ?, body = ?, updated = ? WHERE id = ?',
      n.day, n.title, n.tickers.join(','), n.mood, n.summary, n.body, now, id,
    );
    return this.get(id);
  }

  /** 백업용: 전부 (본문 포함) */
  async exportAll(): Promise<Report[]> {
    return this.sql.exec('SELECT * FROM stock_reports ORDER BY day, created').toArray().map((r) => toReport(r));
  }

  /**
   * 복원: 백업의 리포트를 id 그대로 넣는다. replace면 지금 있는 것을 다 지우고 백업 내용만 남긴다.
   */
  async importAll(items: Report[], replace: boolean): Promise<number> {
    this.ctx.storage.transactionSync(() => {
      if (replace) this.sql.exec('DELETE FROM stock_reports');
      for (const r of items) {
        this.sql.exec(
          `INSERT INTO stock_reports (id, day, title, tickers, mood, summary, body, created, updated) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT (id) DO UPDATE SET day = excluded.day, title = excluded.title, tickers = excluded.tickers, mood = excluded.mood,
             summary = excluded.summary, body = excluded.body, created = excluded.created, updated = excluded.updated`,
          r.id, r.day, r.title, r.tickers.join(','), r.mood, r.summary, r.body, r.created, r.updated,
        );
      }
    });
    return items.length;
  }

  async remove(id: string): Promise<boolean> {
    const before = Number(this.sql.exec('SELECT COUNT(*) AS n FROM stock_reports WHERE id = ?', id).one().n);
    this.sql.exec('DELETE FROM stock_reports WHERE id = ?', id);
    return before > 0;
  }
}
