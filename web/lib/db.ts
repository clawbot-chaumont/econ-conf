import "server-only";
import { supabase } from "@/lib/supabase";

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

function fail(context: string, error: DbError): never {
  const code = error.code ?? "";
  const misconfigured =
    CONFIG_ERROR_CODES.has(code) ||
    /permission denied|invalid api key|jwt|no api key/i.test(error.message);
  const prefix = misconfigured
    ? `${context}: Supabase rejected the read — check SUPABASE_SERVICE_ROLE_KEY is set in this environment`
    : `${context}: Supabase query failed`;
  throw new Error(`${prefix} (${code || "no code"}): ${error.message}`);
}

/**
 * Run a query and return its rows, throwing on any PostgREST error instead of
 * silently returning an empty list. Use this for reads whose emptiness would be
 * a bug (tables, matview indexes) rather than a legitimate "no matches".
 */
export async function rowsOrThrow<T>(
  context: string,
  query: ResponseLike,
): Promise<T[]> {
  const { data, error } = await query;
  if (error) fail(context, error);
  return (data ?? []) as T[];
}

/** RPC variant of {@link rowsOrThrow} for functions returning a row set. */
export async function rpcRowsOrThrow<T>(context: string, call: ResponseLike): Promise<T[]> {
  const { data, error } = await call;
  if (error) fail(context, error);
  return (data ?? []) as T[];
}

/** Single-object variant (RPCs returning a composite/JSON row). */
export async function rpcObjectOrThrow<T>(context: string, call: ResponseLike): Promise<T | null> {
  const { data, error } = await call;
  if (error) fail(context, error);
  return (data as T | null) ?? null;
}
