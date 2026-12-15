/**
 * Shared helpers for the D1 RPC dispatch layer (replaces Supabase/PostgREST
 * RPCs). All functions return the same JSON shapes the web app expects.
 */
export type AnyRow = Record<string, any>;
export type D1Statement = {
  bind(...values: unknown[]): D1Statement;
  all<T = AnyRow>(): Promise<{ results: T[] }>;
  first<T = AnyRow>(): Promise<T | null>;
  run(): Promise<{ meta?: { changes?: number } }>;
};
export type DB = {
  prepare(sql: string): D1Statement;
  batch<T = AnyRow>(stmts: D1Statement[]): Promise<Array<{ results?: T[] }>>;
};

const FOLD_FROM =
  "áàâäãåéèêëíìîïóòôöõúùûüñçÁÀÂÄÃÅÉÈÊËÍÌÎÏÓÒÔÖÕÚÙÛÜÑÇýÿÝ";
const FOLD_TO = "aaaaaaeeeeiiiiooooouuuuncAAAAAAEEEEIIIIOOOOOUUUUNCyyY";

const TRANSLATE: Record<string, string> = {};
for (let i = 0; i < FOLD_FROM.length; i += 1) TRANSLATE[FOLD_FROM[i]] = FOLD_TO[i];

/** Equivalent to Postgres `public.search_fold(text)`. */
export function searchFold(input: unknown): string {
  const text = String(input ?? "");
  let out = "";
  for (const ch of text) out += TRANSLATE[ch] ?? ch;
  return out
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

const STOPWORDS = new Set([
  "a", "an", "and", "or", "of", "the", "to", "in", "on", "for", "at", "by",
  "with", "from", "as", "is", "are", "be", "this", "that", "these", "those",
  "it", "its", "into", "via", "per", "vs", "v", "et", "al",
]);

/** `search_words(p_q)` + stopword filtering (matches v0074 semantics). */
export function searchWords(input: unknown): string[] {
  const raw = searchFold(input).split(" ").filter(Boolean);
  const kept = raw.filter((w) => !STOPWORDS.has(w));
  return kept.length ? [...new Set(kept)] : [...new Set(raw)];
}

export function chunk<T>(items: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

export function placeholders(n: number): string {
  return new Array(n).fill("?").join(", ");
}

export function int(value: unknown, fallback: number): number {
  const n = Number(value);
  return Number.isFinite(n) ? Math.trunc(n) : fallback;
}

export function clamp(value: unknown, fallback: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, int(value, fallback)));
}

export function todayIso(now = new Date()): string {
  return now.toISOString().slice(0, 10);
}

export function daysBetween(fromIso: string, toIso: string): number {
  const a = Date.parse(`${fromIso.slice(0, 10)}T00:00:00Z`);
  const b = Date.parse(`${toIso.slice(0, 10)}T00:00:00Z`);
  return Math.round((a - b) / 86_400_000);
}

export function normDate(value: unknown): string | null {
  if (value === null || value === undefined || value === "") return null;
  return String(value).slice(0, 10);
}

export function normTs(value: unknown): string | null {
  if (value === null || value === undefined || value === "") return null;
  const s = String(value);
  // SQLite build store uses ISO-ish `YYYY-MM-DD HH:MM:SS` without timezone.
  return s.includes("T") ? s : s.replace(" ", "T") + (s.endsWith("Z") || /[+-]\d\d:?\d\d$/.test(s) ? "" : "Z");
}

/** Parse a JSON-array TEXT column (SQLite aggregate arrays). */
export function parseJsonArray(value: unknown): any[] | null {
  if (value === null || value === undefined || value === "") return null;
  if (Array.isArray(value)) return value;
  try {
    const parsed = JSON.parse(String(value));
    return Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

export function parseJson(value: unknown): unknown {
  if (value === null || value === undefined || value === "") return null;
  try {
    return JSON.parse(String(value));
  } catch {
    return value;
  }
}

/** LIKE substring pattern escaped for `?` bindings (no wildcard injection). */
export function likeContains(term: string): string {
  return `%${term.replace(/[\\%_]/g, (m) => `\\${m}`)}%`;
}

/** Trigram similarity (pg_trgm-compatible: 2 shared trigrams / total). */
export function trigrams(text: string): Map<string, number> {
  const map = new Map<string, number>();
  const s = `  ${text.toLowerCase()} `;
  for (let i = 0; i + 3 <= s.length; i += 1) {
    const g = s.slice(i, i + 3);
    map.set(g, (map.get(g) ?? 0) + 1);
  }
  return map;
}

export function trigramSimilarity(a: string, b: string): number {
  const ta = trigrams(a);
  const tb = trigrams(b);
  let totalA = 0;
  let totalB = 0;
  let shared = 0;
  for (const n of ta.values()) totalA += n;
  for (const n of tb.values()) totalB += n;
  for (const [g, n] of ta) shared += Math.min(n, tb.get(g) ?? 0);
  const denom = totalA + totalB;
  return denom === 0 ? 0 : (2 * shared) / denom;
}
