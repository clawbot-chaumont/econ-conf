import "server-only";

/**
 * Postgrest failures that indicate the deployed runtime is misconfigured —
 * typically a missing or wrong `SUPABASE_SERVICE_ROLE_KEY` so requests reach
 * Supabase as `anon`, whose reads were revoked by migration 0041.
 *
 * These used to surface as silent "0 rows" pages (empty conference/institution
 * lists, 404 JEL pages). Failing loudly instead makes the misconfiguration
 * obvious in the Vercel logs and in the UI error boundary rather than looking
 * like an empty database.
 */
const CONFIG_ERROR_CODES = new Set(["42501", "401", "PGRST301", "PGRST302"]);

type DbError = {
  message: string;
  code?: string | null;
  details?: string | null;
  hint?: string | null;
};

/** Minimal shape every Postgrest call resolves to; `data` is `unknown` so any
 * typed query builder is accepted without fighting the generated row types. */
type ResponseLike = PromiseLike<{ data: unknown; error: DbError | null }>;

/**
 * Raised when a read exceeds its request budget (see `lib/supabase.ts`) or
 * PostgREST is unreachable. Distinguishing this from a generic failure lets the
 * route render a transient-load boundary (and lets crawler-facing routes avoid
 * caching a hard error) instead of surfacing Cloudflare's upstream HTML.
 */
export class SupabaseTimeoutError extends Error {
  constructor(
    public readonly context: string,
    public readonly cause?: unknown,
  ) {
    super(`${context}: Supabase request timed out`);
    this.name = "SupabaseTimeoutError";
  }
}

export type D1QuotaKind = "read" | "write";

/**
 * Raised when D1 rejects a statement because the account has exhausted the
 * free-tier daily row-read or row-write allowance. The message is a stable,
 * non-sensitive sentinel (`D1_QUOTA_READ` / `D1_QUOTA_WRITE`) so the error
 * boundary can render an accurate user-facing message without ever echoing
 * Cloudflare's raw error text. Server logs carry the raw code + query name.
 */
export class D1QuotaError extends Error {
  readonly kind: D1QuotaKind;
  readonly query?: string;
  readonly rawCode?: string | null;

  constructor(kind: D1QuotaKind, query?: string, rawCode?: string | null, cause?: unknown) {
    super(`D1_QUOTA_${kind.toUpperCase()}${query ? ` (${query})` : ""}`);
    this.name = "D1QuotaError";
    this.kind = kind;
    this.query = query;
    this.rawCode = rawCode ?? null;
    (this as Error & { cause?: unknown }).cause = cause;
  }
}

function errorChain(err: unknown): { text: string; code: string | null } {
  const parts: string[] = [];
  let code: string | null = null;
  let current: unknown = err;
  for (let depth = 0; depth < 5 && current != null; depth += 1) {
    if (typeof current === "string") {
      parts.push(current);
      break;
    }
    if (typeof current === "object") {
      const obj = current as { message?: unknown; name?: unknown; code?: unknown; cause?: unknown; error?: unknown };
      if (typeof obj.message === "string") parts.push(obj.message);
      else if (typeof obj.name === "string") parts.push(obj.name);
      if (code === null && (typeof obj.code === "string" || typeof obj.code === "number")) {
        code = String(obj.code);
      }
      current = obj.cause ?? obj.error ?? null;
    } else {
      parts.push(String(current));
      break;
    }
  }
  return { text: parts.join(" | "), code };
}

/** Detect both D1 free-tier quota error variants (row reads and row writes). */
export function detectD1Quota(err: unknown): { kind: D1QuotaKind; rawCode: string | null; message: string } | null {
  const { text, code } = errorChain(err);
  const message = text || (typeof err === "string" ? err : "");
  if (!message) return null;
  // Cloudflare wording: "Your account has exceeded D1's free tier daily row
  // read limit." / "… daily row write limit." Also accept the shorter variants
  // surfaced through D1 bindings / http errors.
  const read = /daily\s+row\s+read\s+limit|row\s+read\s+limit|rows?\s+read.*(exceed|limit)|exceed(?:ed|s)?.{0,40}row\s+read/i.test(message);
  const write = /daily\s+row\s+write\s+limit|row\s+write\s+limit|rows?\s+written.*(exceed|limit)|exceed(?:ed|s)?.{0,40}row\s+write/i.test(message);
  if (read) return { kind: "read", rawCode: code, message };
  if (write) return { kind: "write", rawCode: code, message };
  return null;
}

/** Turn any D1 quota failure into the sanitized error, preserving the raw one as cause. */
export function asD1QuotaError(err: unknown, query?: string): D1QuotaError | null {
  if (err instanceof D1QuotaError) return err;
  const quota = detectD1Quota(err);
  if (!quota) return null;
  return new D1QuotaError(quota.kind, query, quota.rawCode, err);
}

/**
 * Structured server log for a D1 quota incident. Workers Logs captures this;
 * the query name (RPC name or SQL label) and error code make the next incident
 * diagnosable without exposing anything to the browser.
 */
export function logD1Quota(error: D1QuotaError, rawMessage?: string): void {
  const cause = (error as Error & { cause?: unknown }).cause;
  const payload = {
    event: "d1_quota_exceeded",
    classification: `D1_QUOTA_${error.kind.toUpperCase()}`,
    errorCode: error.rawCode ?? "D1_QUOTA",
    query: error.query ?? "unknown",
    raw: rawMessage ?? (cause instanceof Error ? cause.message : undefined),
  };
  console.error(JSON.stringify(payload));
}

function isTimeout(error: DbError): boolean {
  // PostgREST surfaces an aborted fetch as a fetch/abort error with no SQL code;
  // statements cancelled server-side come back as 57014.
  const message = error.message ?? "";
  return (
    error.code === "57014" ||
    /abort|timed? ?out|timeout|fetch failed|network ?error|econnreset|econnrefused/i.test(
      message,
    )
  );
}

function fail(context: string, error: DbError): never {
  if (isTimeout(error)) throw new SupabaseTimeoutError(context, error);
  const code = error.code ?? "";
  const misconfigured =
    CONFIG_ERROR_CODES.has(code) ||
    /permission denied|invalid api key|jwt|no api key/i.test(error.message);
  const prefix = misconfigured
    ? `${context}: Supabase rejected the read — check SUPABASE_SERVICE_ROLE_KEY is set in this environment`
    : `${context}: Supabase query failed`;
  throw new Error(`${prefix} (${code || "no code"}): ${error.message}`);
}

async function awaitFail(context: string, call: ResponseLike): Promise<{ data: unknown }> {
  let result: { data: unknown; error: DbError | null };
  try {
    result = await call;
  } catch (err) {
    // An uncaught throw from the client (aborted signal, DNS failure) is a
    // transient load signal, not a schema bug.
    throw new SupabaseTimeoutError(context, err);
  }
  if (result.error) fail(context, result.error);
  return result;
}

/**
 * Run a query and return its rows, throwing on any PostgREST error instead of
 * silently returning an empty list. Use this for reads whose emptiness would be
 * a bug (tables, matview indexes) rather than a legitimate "no matches".
 *
 * The request budget is chosen when the client is created (`supabase("heavy")`
 * vs `supabase()`, see `lib/supabase.ts`); this helper only normalises errors.
 */
export async function rowsOrThrow<T>(context: string, query: ResponseLike): Promise<T[]> {
  const { data } = await awaitFail(context, query);
  return (data ?? []) as T[];
}

/** RPC variant of {@link rowsOrThrow} for functions returning a row set. */
export async function rpcRowsOrThrow<T>(context: string, call: ResponseLike): Promise<T[]> {
  const { data } = await awaitFail(context, call);
  return (data ?? []) as T[];
}

/** Single-object variant (RPCs returning a composite/JSON row). */
export async function rpcObjectOrThrow<T>(context: string, call: ResponseLike): Promise<T | null> {
  const { data } = await awaitFail(context, call);
  return (data as T | null) ?? null;
}
