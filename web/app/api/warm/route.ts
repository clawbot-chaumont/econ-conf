import { NextResponse } from "next/server";

/**
 * Warm-up endpoint for a Vercel Cron (see web/vercel.json, daily — Hobby plans
 * allow at most one run per day). Pinging the highest-traffic routes refreshes
 * their CDN/ISR entries each day. The heavy SEO routes are already prebuilt as
 * SSG; this mainly keeps the on-demand API loader and dynamic hubs fresh.
 *
 * Returns 200 immediately; failed sub-requests are best-effort (warming is
 * never allowed to error the cron).
 */
export const dynamic = "force-dynamic";

const WARM_PATHS = [
  "/conferences",
  "/institutions",
  "/jel",
  "/jel/e",
  "/api/papers?scope=conference:aea-2026",
];

export async function GET(request: Request) {
  const origin = new URL(request.url).origin;
  await Promise.all(
    WARM_PATHS.map((path) =>
      fetch(`${origin}${path}`, { headers: { "x-warm": "1" } }).catch(() => undefined),
    ),
  );
  return NextResponse.json({ warmed: WARM_PATHS.length, now: Date.now() });
}
