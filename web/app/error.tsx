"use client";

import { useEffect } from "react";
import { captureClientException } from "@/lib/posthog";

/**
 * Route-level error boundary. A Supabase read that fails now throws (see
 * lib/db.ts) instead of silently returning zero rows, so the whole page lands
 * here and shows an explicit message rather than an empty "0 results" shell.
 * `reset` retries the segment, which re-runs the server render.
 */
export default function Error({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    // Surface the underlying message (e.g. a PostgREST permission error) so it
    // is visible in browser devtools and real-user monitoring alongside the
    // digest that maps to the server log.
    console.error(error);
    captureClientException(error, { source: "app/error.tsx" });
  }, [error]);

  // D1's free-tier daily row-read / row-write allowance is exhausted. This is
  // not a missing credential or a transient glitch; it resets at 00:00 UTC.
  // Server logs carry the raw D1 error code and failing query name; the browser
  // only ever sees this safe message (never Cloudflare's raw error string).
  const quota =
    error.name === "D1QuotaError" ||
    /D1_QUOTA_(READ|WRITE)/.test(error.message) ||
    /exceeded D1'?s free tier daily row (read|write) limit/i.test(error.message);

  // A read that aborted against its request budget (Supabase overloaded) is a
  // transient load signal, not a broken deployment — say so, and make clear a
  // retry is likely to succeed once the burst passes.
  const timedOut =
    error.name === "SupabaseTimeoutError" ||
    /timed out|timeout|abort/i.test(error.message);

  return (
    <div className="mx-auto max-w-xl space-y-4 py-16 text-center">
      <p className="font-mono text-[10px] uppercase tracking-[0.16em] text-terracotta">
        Something went wrong
      </p>
      <h1 className="font-serif text-3xl text-ink">This page could not be loaded</h1>
      <p className="text-sm text-muted">
        {quota
          ? "Daily database limit reached — back at 00:00 UTC."
          : timedOut
            ? "The database is under heavy load right now and the request timed out. This is usually brief; retry in a moment."
            : "A data request failed. This is usually temporary; retry in a moment. If it persists, the deployment may be missing its database credentials."}
      </p>
      {error.digest ? (
        <p className="font-mono text-xs text-muted">Reference: {error.digest}</p>
      ) : null}
      <button
        type="button"
        onClick={reset}
        className="inline-flex items-center justify-center rounded-md bg-navy px-4 py-2 text-sm font-medium text-white transition hover:bg-accent-strong"
      >
        Try again
      </button>
    </div>
  );
}
