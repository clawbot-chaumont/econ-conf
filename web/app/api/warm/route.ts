import { NextResponse } from "next/server";
import { siteUrl } from "@/lib/urls";

/**
 * Warm-up endpoint for a Vercel Cron (see web/vercel.json, daily — Hobby plans
 * allow at most one run per day). Pinging the highest-traffic routes refreshes
 * their CDN/ISR entries each day. The heavy SEO routes are already prebuilt as
 * SSG; this mainly keeps the on-demand API loader and dynamic hubs fresh.
 *
 * Vercel's CDN cache is keyed by hostname, so we ping the canonical production
 * origin (siteUrl → NEXT_PUBLIC_SITE_URL / VERCEL_PROJECT_PRODUCTION_URL), never
 * the per-deployment `*.vercel.app` host that `request.url` carries under cron —
 * otherwise the custom domain's cache stays cold.
 *
 * When CRON_SECRET is configured, Vercel sends `Authorization: Bearer <secret>`
 * on cron invocations; we require it so public bots can't trigger warm bursts.
 * Returns 200 immediately; failed sub-requests are best-effort.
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
  const cronSecret = process.env.CRON_SECRET;
  if (cronSecret) {
    const provided = request.headers.get("authorization");
    if (provided !== `Bearer ${cronSecret}`) {
      return NextResponse.json({ error: "unauthorized" }, { status: 401 });
    }
  }

  const origin = siteUrl();
  await Promise.all(
    WARM_PATHS.map((path) =>
      fetch(`${origin}${path}`, { headers: { "x-warm": "1" } }).catch(() => undefined),
    ),
  );
  return NextResponse.json({ warmed: WARM_PATHS.length, origin, now: Date.now() });
}
