import "server-only";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";

// Server-only Supabase client. All reads happen in server code (page components,
// route handlers, lib/data.ts) using the service-role key so the public `anon`
// role can be stripped of every grant — the browser never queries the database
// directly. The `import "server-only"` guard makes a client-bundle import a
// build error, so the service key can never ship to the browser.
//
// Every read must be time-bounded. When Supabase is saturated (a single-vCPU
// origin whose pool is pinned), an unbounded read hangs until Vercel kills the
// function; the caller then sees a timeout and, once Cloudflare's upstream 522
// HTML comes back, a raw "query failed" 5XX. Aborting client-side *before* those
// limits lets the request fail fast and the error boundary (web/app/error.tsx)
// render a clean message.
//
// Two budgets, chosen per route class (see `lib/db.ts`):
//   FAST  — single-index / light lookups (slug resolution, author appearances
//           after migration 0074, JEL descriptions, suggest). If one exceeds the
//           budget the pool is wedged, not the query.
//   HEAVY — cold aggregate bundles (institution page, edition/series hubs,
//           batched search_papers, compact listings). Legitimately slower on a
//           cold vCPU, so more headroom — still well under the ~30s edge limit.
//
// Env overrides let an operator widen a budget without a redeploy:
//   SUPABASE_FETCH_TIMEOUT_MS         (both classes)
//   SUPABASE_FETCH_TIMEOUT_FAST_MS    (fast reads)
//   SUPABASE_FETCH_TIMEOUT_HEAVY_MS   (heavy bundles)
export const TIMEOUT_FAST_MS = readPositiveInt("SUPABASE_FETCH_TIMEOUT_FAST_MS", 5_000);
export const TIMEOUT_HEAVY_MS = readPositiveInt("SUPABASE_FETCH_TIMEOUT_HEAVY_MS", 12_000);

export type TimeoutClass = "fast" | "heavy";

function readPositiveInt(name: string, fallback: number): number {
  const specific = Number(process.env[name]);
  if (Number.isFinite(specific) && specific > 0) return specific;
  const shared = Number(process.env.SUPABASE_FETCH_TIMEOUT_MS);
  if (Number.isFinite(shared) && shared > 0) return shared;
  return fallback;
}

export function timeoutFor(timeout: TimeoutClass | undefined): number {
  return timeout === "heavy" ? TIMEOUT_HEAVY_MS : TIMEOUT_FAST_MS;
}

let url: string | null = null;
let key: string | null = null;

function envCreds(): { url: string; key: string } {
  if (!url || !key) {
    const u = process.env.NEXT_PUBLIC_SUPABASE_URL;
    // Service key is read from a non-public var; it must NOT be prefixed with
    // NEXT_PUBLIC_ (that would inline it into the browser bundle).
    const k = process.env.SUPABASE_SERVICE_ROLE_KEY;
    if (!u || !k) {
      throw new Error(
        "NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY must be set (see .env.local.example)",
      );
    }
    url = u;
    key = k;
  }
  return { url, key };
}

// One client per distinct timeout budget. Requests within a client share its
// HTTP keep-alive agent; the per-client `fetch` only stamps the deadline onto
// each request so a caller-supplied signal still wins.
const clients = new Map<number, SupabaseClient>();

function clientWithTimeout(timeoutMs: number): SupabaseClient {
  const existing = clients.get(timeoutMs);
  if (existing) return existing;
  const { url: baseUrl, key: baseKey } = envCreds();
  const timedFetch: typeof fetch = (input, init) =>
    fetch(input, { ...init, signal: init?.signal ?? AbortSignal.timeout(timeoutMs) });
  const created = createClient(baseUrl, baseKey, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { fetch: timedFetch },
  });
  clients.set(timeoutMs, created);
  return created;
}

/**
 * Supabase client with a per-class request deadline. All application reads go
 * through this (see `lib/db.ts`), so no request can hang past its budget.
 */
export function supabase(timeout: TimeoutClass = "fast"): SupabaseClient {
  return clientWithTimeout(timeoutFor(timeout));
}
