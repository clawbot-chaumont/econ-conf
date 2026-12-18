import type { AnyRow, D1Statement, DB } from "./shared";

export type QueryStat = {
  sql: string;
  rows: number;
  rowsRead?: number;
  bytes: number;
  ms: number;
  op: "all" | "first" | "run";
};

export type D1Stats = {
  queries: number;
  rows: number;
  /** Actual D1 engine rows_read when the binding exposes result.meta (falls back to rows). */
  rowsRead: number;
  bytes: number;
  ms: number;
  statements: QueryStat[];
  /** A D1 statement failed during this request: its response must not be cached. */
  failed?: boolean;
};

export function emptyStats(): D1Stats {
  return { queries: 0, rows: 0, rowsRead: 0, bytes: 0, ms: 0, statements: [] };
}

function approxBytes(value: unknown): number {
  if (value === null || value === undefined) return 0;
  try {
    return JSON.stringify(value).length;
  } catch {
    return 0;
  }
}

function summarizeSql(sql: string): string {
  return sql.replace(/\s+/g, " ").trim().slice(0, 160);
}

/**
 * Wrap a D1 binding/DB so every prepare/all/first/run records query count,
 * returned rows, approximate JSON bytes and wall time. Used only for Phase 1
 * baseline instrumentation and parity/performance tests.
 */
export function instrumentDB(db: DB, stats: D1Stats = emptyStats()): { db: DB; stats: D1Stats } {
  const wrapStatement = (sql: string, bound: D1Statement): D1Statement => {
    const record = (op: QueryStat["op"], started: number, result: unknown) => {
      const rows =
        op === "all" && result && typeof result === "object" && "results" in result
          ? ((result as { results?: unknown[] }).results?.length ?? 0)
          : op === "first"
            ? Math.min(1, (result as { results?: unknown[] } | null)?.results?.length ?? 0)
            : 0;
      const bytes = approxBytes(op === "run" ? result ?? null : (result as { results?: unknown })?.results ?? []);
      const meta = result && typeof result === "object" ? (result as { meta?: { rows_read?: number } }).meta : undefined;
      const rowsRead = meta && typeof meta.rows_read === "number" ? meta.rows_read : rows;
      const q: QueryStat = {
        sql: summarizeSql(sql),
        rows,
        rowsRead,
        bytes,
        ms: Math.round((performance.now() - started) * 100) / 100,
        op,
      };
      stats.queries += 1;
      stats.rows += q.rows;
      stats.rowsRead += rowsRead;
      stats.bytes += q.bytes;
      stats.ms += q.ms;
      stats.statements.push(q);
    };

    const make = (values: unknown[] | null): D1Statement => ({
      bind(...next: unknown[]) {
        return make(next);
      },
      async all<T = AnyRow>() {
        const t0 = performance.now();
        const target = values === null ? bound : bound.bind(...values);
        const result = await target.all<T>();
        record("all", t0, result);
        return result;
      },
      async first<T = AnyRow>() {
        const t0 = performance.now();
        const target = values === null ? bound : bound.bind(...values);
        // D1's first() returns no `meta`, so read the same row through all().
        const result = await target.all<T>();
        const row = (result.results?.[0] ?? null) as T | null;
        record("first", t0, result);
        return row;
      },
      async run() {
        const t0 = performance.now();
        const target = values === null ? bound : bound.bind(...values);
        const result = await target.run();
        record("run", t0, result);
        return result;
      },
    });
    return make(null);
  };

  const wrapped: DB = {
    prepare(sql: string) {
      return wrapStatement(sql, db.prepare(sql));
    },
    async batch(stmts: D1Statement[]) {
      return db.batch(stmts);
    },
  };
  return { db: wrapped, stats };
}
