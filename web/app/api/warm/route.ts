import { NextResponse, after } from "next/server";
import { siteUrl } from "@/lib/urls";
import { safeEqual } from "@/lib/routeGuards";

/**
 * Warm-up endpoint for an external scheduler (Cloudflare Cron Trigger / Worker
 * cron) calling it daily. Pinging the highest-traffic routes refreshes their
 * Response Store / ISR entries each day. The heavy SEO routes are already
 * prerendered/cached on demand; this mainly keeps the on-demand API loader and
 * dynamic hubs fresh.
 *
 * The shared response cache is keyed by path, so we ping the canonical
 * production origin (siteUrl → NEXT_PUBLIC_SITE_URL) rather than a per-deployment
 * workers.dev host.
 *
 * Fail-closed auth: when `CRON_SECRET` is configured we require
 * `Authorization: Bearer <secret>` and compare it in constant time. When
 * `CRON_SECRET` is NOT configured the endpoint is disabled (503) rather than
 * public, so bots can never trigger warm bursts. The fan-out runs after the
 * response is sent (`after`), keeping the cron reply fast.
 */
export const dynamic = "force-dynamic";

const WARM_PATHS = [
  "/conferences/",
  "/institutions/",
  "/jel/",
  "/jel/e-macroeconomics-and-monetary-economics/",
  "/api/papers/?scope=conference:aea-2026",
];

export async function GET(request: Request) {
  const cronSecret = process.env.CRON_SECRET;
  if (!cronSecret) {
    return NextResponse.json({ error: "warm not configured" }, { status: 503 });
  }
  const provided = request.headers.get("authorization") ?? "";
  if (!safeEqual(provided, `Bearer ${cronSecret}`)) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }

  const origin = siteUrl();
  after(async () => {
    await Promise.allSettled(
      WARM_PATHS.map((path) =>
        fetch(`${origin}${path}`, {
          headers: { "x-warm": "1" },
          signal: AbortSignal.timeout(10_000),
        }).catch(() => undefined),
      ),
    );
  });
  return NextResponse.json({ warmed: WARM_PATHS.length, origin, now: Date.now() });
}
