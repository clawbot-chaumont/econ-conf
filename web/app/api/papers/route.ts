import { NextResponse } from "next/server";
import { loadPapers } from "@/lib/papers";
import { getPaperAuthorsDetail } from "@/lib/data";
import { parseScopeKey, type PaperScopeParams } from "@/lib/paperScope";

// Row loads are read-only and deterministic per (scope, filter) tuple; the
// underlying reads are `unstable_cache`d. Published programmes rarely change,
// so the response is cacheable at the edge for a long time and revalidated in
// the background; new data is picked up via revalidateTag("conference-pages")
// or after the stale window. This keeps repeat visitors off Supabase entirely.
export const revalidate = 600;

const PAPERS_CACHE = "public, s-maxage=3600, stale-while-revalidate=604800";
const PAPERS_CDN_CACHE = "public, s-maxage=86400, stale-while-revalidate=604800";
// Shared with next.config.ts + /api/revalidate so a data refresh purges these
// edge entries (revalidateTag does not touch Vercel-CDN-Cache-Control responses).
const EDGE_CACHE_TAG = "econwip-edge";

export async function GET(request: Request) {
  const url = new URL(request.url);

  // Author → institution detail for a specific set of papers. The programme
  // bulk payload omits it (keeps the blob ~24% smaller); the client requests it
  // only for rows it is about to render, so inline institution links still
  // appear without a full-edition download.
  const authorsFor = url.searchParams.get("authorsFor");
  if (authorsFor) {
    const ids = authorsFor.split(",").map((id) => id.trim()).filter(Boolean).slice(0, 500);
    const detail = await getPaperAuthorsDetail(ids);
    return NextResponse.json(Object.fromEntries(detail), {
      headers: {
        "Cache-Control": PAPERS_CACHE,
        "Vercel-CDN-Cache-Control": PAPERS_CDN_CACHE,
        "Vercel-Cache-Tag": EDGE_CACHE_TAG,
        "Vary": "Accept-Encoding",
      },
    });
  }

  const scope = parseScopeKey(url.searchParams.get("scope") ?? "");
  if (!scope) {
    return NextResponse.json({ error: "invalid scope" }, { status: 400 });
  }

  const params: PaperScopeParams = {
    q: url.searchParams.get("q") ?? undefined,
    institution: url.searchParams.get("institution") ?? undefined,
    conference: url.searchParams.get("conference") ?? undefined,
    series: url.searchParams.get("series") ?? undefined,
    jel: url.searchParams.get("jel") ?? undefined,
  };

  const payload = await loadPapers(scope, params);
  return NextResponse.json(payload, {
    headers: {
      "Cache-Control": PAPERS_CACHE,
      "Vercel-CDN-Cache-Control": PAPERS_CDN_CACHE,
      "Vercel-Cache-Tag": EDGE_CACHE_TAG,
      "Vary": "Accept-Encoding",
    },
  });
}
