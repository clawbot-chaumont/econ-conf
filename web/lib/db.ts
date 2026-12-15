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
