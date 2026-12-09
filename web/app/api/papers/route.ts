import { NextResponse } from "next/server";
import { loadPapers } from "@/lib/papers";
import { parseScopeKey, type PaperScopeParams } from "@/lib/paperScope";

// Row loads are read-only and deterministic per (scope, filter) tuple; the
// underlying reads are `unstable_cache`d, so the CDN can answer repeated
// identical requests without reaching Supabase.
export const revalidate = 600;

const PAPERS_CACHE = "public, s-maxage=600, stale-while-revalidate=86400";

export async function GET(request: Request) {
  const url = new URL(request.url);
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
  return NextResponse.json(payload, { headers: { "Cache-Control": PAPERS_CACHE } });
}
