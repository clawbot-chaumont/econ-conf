import { NextResponse } from "next/server";
import { revalidateTag } from "next/cache";
import { invalidateByTag } from "@vercel/functions";
import { safeEqual } from "@/lib/routeGuards";

// On-demand cache warming/invalidation for the data pipeline.
//
// Published conference editions are cached for a long time (see lib/data.ts and
// next.config.ts). When the ingestion pipeline refreshes the materialized views
// (refresh_analytics()), it should POST here with the shared secret so the Next
// Data Cache and the CDN drop the stale conference data immediately instead of
// waiting for the 7-day window — this also means the first visitor after a
// publish never pays the cold DB cost.
//
//   curl -X POST https://<site>/api/revalidate \
//     -H "x-revalidate-secret: $REVALIDATE_SECRET"
//
// The endpoint is a no-op (503) when REVALIDATE_SECRET is not configured.

// Next Data Cache / ISR tags (cleared with revalidateTag).
const TAGS = ["conference-pages", "series-pages", "institutions", "jel", "series", "jel-descriptions"];
// Vercel edge cache tag on dynamic routes served via Vercel-CDN-Cache-Control
// (shared constant with next.config.ts). revalidateTag does NOT purge these, so
// we invalidate the edge cache by tag too (no-op off Vercel).
const EDGE_CACHE_TAG = "econwip-edge";

export async function POST(request: Request) {
  const secret = process.env.REVALIDATE_SECRET;
  if (!secret) {
    return NextResponse.json({ error: "revalidation not configured" }, { status: 503 });
  }
  const provided = request.headers.get("x-revalidate-secret");
  if (!safeEqual(provided, secret)) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }

  for (const tag of TAGS) revalidateTag(tag, { expire: 0 });
  try {
    await invalidateByTag(EDGE_CACHE_TAG);
  } catch {
    // invalidateByTag is a no-op/unsupported outside Vercel; never fail the call.
  }
  return NextResponse.json({ revalidated: TAGS, edgeTag: EDGE_CACHE_TAG, now: Date.now() });
}
