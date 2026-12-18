import { NextResponse } from "next/server";
import { loadPapers, loadPapersPage, PAPERS_PAGE_SIZE } from "@/lib/papers";
import { getPaperAuthorsDetail } from "@/lib/data";
import { parseScopeKey, type PaperScopeParams } from "@/lib/paperScope";

// Row loads are read-only and deterministic per (scope, filter) tuple; the
// underlying reads are `unstable_cache`d. Published programmes rarely change,
// so the response is cacheable at the edge for a long time and revalidated in
// the background; new data is picked up via revalidateTag("conference-pages")
// or after the stale window. This keeps repeat visitors off Supabase entirely.
export const revalidate = 600;

const PAPERS_CACHE = "public, s-maxage=3600, stale-while-revalidate=604800";
// Cloudflare provider edge policy: served from the shared response cache for a
// day, refreshed in the background. revalidateTag / revalidatePath invalidate
// these tagged entries through the Response Store cache adapter.
const PAPERS_CDN_CACHE = "public, s-maxage=86400, stale-while-revalidate=604800";

// Guard rails that keep the public cache-key space bounded: a very long `q`
// would both slow the DB search and mint an unbounded number of cache entries.
const MAX_Q = 200;
const AUTHORS_FOR_CAP = 100;
const PAPER_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;

export async function GET(request: Request) {
  try {
    return await respond(request);
  } catch (error) {
    console.error("api/papers failed:", error instanceof Error ? error.message : error);
    return NextResponse.json(
      { error: "temporarily unavailable" },
      { status: 503, headers: { "Cache-Control": "no-store" } },
    );
  }
}

async function respond(request: Request) {
  const url = new URL(request.url);

  // Author → institution detail for a specific set of papers. The programme
  // bulk payload omits it (keeps the blob ~24% smaller); the client requests it
  // only for rows it is about to render, so inline institution links still
  // appear without a full-edition download.
  const authorsFor = url.searchParams.get("authorsFor");
  if (authorsFor) {
    const ids = authorsFor
      .split(",")
      .map((id) => id.trim())
      .filter((id) => PAPER_ID_RE.test(id))
      .slice(0, AUTHORS_FOR_CAP);
    const detail = await getPaperAuthorsDetail(ids);
    return NextResponse.json(Object.fromEntries(detail), {
      headers: {
        "Cache-Control": PAPERS_CACHE,
        "Cloudflare-CDN-Cache-Control": PAPERS_CDN_CACHE,
        "Vary": "Accept-Encoding",
      },
    });
  }

  const scope = parseScopeKey(url.searchParams.get("scope") ?? "");
  if (!scope) {
    return NextResponse.json({ error: "invalid scope" }, { status: 400 });
  }

  const params: PaperScopeParams = {
    q: url.searchParams.get("q")?.slice(0, MAX_Q) || undefined,
    institution: url.searchParams.get("institution") ?? undefined,
    conference: url.searchParams.get("conference") ?? undefined,
    series: url.searchParams.get("series") ?? undefined,
    jel: url.searchParams.get("jel") ?? undefined,
  };

  const headers = {
    "Cache-Control": PAPERS_CACHE,
    "Cloudflare-CDN-Cache-Control": PAPERS_CDN_CACHE,
    Vary: "Accept-Encoding",
  };

  // Server-paginated mode: `?offset=&limit=` returns exactly one page plus the
  // full match count, so the payload (and the client work) is O(limit) and no
  // longer scales with the edition's paper count. The plain (unpaged) form is
  // retained for the initial background-full-set / fallback callers.
  const offsetParam = url.searchParams.get("offset");
  if (offsetParam !== null) {
    const offset = Math.max(0, Number.parseInt(offsetParam, 10) || 0);
    const limit = Number.parseInt(url.searchParams.get("limit") ?? "", 10) || PAPERS_PAGE_SIZE;
    const page = await loadPapersPage(scope, params, offset, limit);
    return NextResponse.json(page, { headers });
  }

  const payload = await loadPapers(scope, params);
  return NextResponse.json(payload, { headers });
}
