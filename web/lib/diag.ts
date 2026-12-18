import "server-only";
import { AsyncLocalStorage } from "node:async_hooks";
import { emptyStats, instrumentDB, type D1Stats } from "../../shared/d1/functions/instrument";

/**
 * Phase 1 per-request D1 diagnostics via AsyncLocalStorage. The custom Worker
 * entry (`web/worker-entry.ts`) wraps every fetch in `runWithDiag` and appends
 * `x-d1-queries/rows/bytes/ms` headers when D1_DIAGNOSTICS=1. Overhead is zero
 * when disabled.
 */
// The Worker entry and the app are bundled as separate module graphs, so each
// gets its own copy of this file. Sharing the store through globalThis is what
// lets the entry see the queries the app ran.
const als = ((globalThis as { __d1DiagStore?: AsyncLocalStorage<D1Stats> }).__d1DiagStore ??=
  new AsyncLocalStorage<D1Stats>());
let lastStats: D1Stats = emptyStats();

export async function runWithDiag<T>(fn: () => Promise<T>): Promise<{ result: T; stats: D1Stats }> {
  const stats = emptyStats();
  try {
    const result = await als.run(stats, fn);
    lastStats = stats;
    return { result, stats };
  } catch (err) {
    lastStats = stats;
    throw err;
  }
}

export function markD1Failure(): void {
  const store = als.getStore();
  if (store) store.failed = true;
}

export function resetD1Diag(): void {
  lastStats = emptyStats();
}

export function snapshotD1Diag(): D1Stats & { statements: D1Stats["statements"] } {
  const s = als.getStore() ?? lastStats;
  return {
    queries: s.queries,
    rows: s.rows,
    rowsRead: s.rowsRead,
    bytes: s.bytes,
    ms: Math.round(s.ms * 100) / 100,
    statements: s.statements.slice(-200),
  };
}

export function instrumentForDiag<T extends { prepare(sql: string): any; batch?(stmts: any[]): Promise<unknown> }>(
  db: T,
  enabled: boolean,
): T {
  if (!enabled) return db;
  const store = als.getStore();
  if (!store) return db;
  const { db: wrapped } = instrumentDB(db as never, store);
  return wrapped as unknown as T;
}
