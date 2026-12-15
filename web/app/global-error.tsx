"use client";

import { useEffect } from "react";
import { captureClientException } from "@/lib/posthog";

/**
 * Root error boundary: catches errors thrown in the root layout and the first
 * render, before PostHog's global exception autocapture is active.
 */
export default function GlobalError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    console.error(error);
    captureClientException(error, { source: "app/global-error.tsx" });
  }, [error]);

  const quota =
    error.name === "D1QuotaError" ||
    /D1_QUOTA_(READ|WRITE)/.test(error.message) ||
    /exceeded D1'?s free tier daily row (read|write) limit/i.test(error.message);

  return (
    <html lang="en">
      <body className="flex min-h-screen items-center justify-center bg-[#faf9f6] px-4 font-sans text-[#1a1a1a] antialiased">
        <div className="mx-auto max-w-xl space-y-4 text-center">
          <p className="font-mono text-[10px] uppercase tracking-[0.16em] text-[#b5532a]">
            Something went wrong
          </p>
          <h1 className="font-serif text-3xl">This page could not be loaded</h1>
          <p className="text-sm text-[#6b6b6b]">
            {quota
              ? "Daily database limit reached — back at 00:00 UTC."
              : "An unexpected error occurred. Retry in a moment; if it persists, the deployment may be missing its configuration."}
          </p>
          {error.digest ? (
            <p className="font-mono text-xs text-[#6b6b6b]">Reference: {error.digest}</p>
          ) : null}
          <button
            type="button"
            onClick={reset}
            className="inline-flex items-center justify-center rounded-md bg-[#1f2a44] px-4 py-2 text-sm font-medium text-white"
          >
            Try again
          </button>
        </div>
      </body>
    </html>
  );
}
