import { NextResponse } from "next/server";
import { resetD1Diag, snapshotD1Diag } from "@/lib/diag";
import { safeEqual } from "@/lib/routeGuards";

// Phase 1 baseline diagnostics. Requires x-diag-secret matching REVALIDATE_SECRET
// and D1_DIAGNOSTICS=1 on the Worker. GET=snapshot, POST=reset.
export const dynamic = "force-dynamic";
export const revalidate = 0;

function authorized(request: Request): boolean {
  const secret = process.env.REVALIDATE_SECRET;
  if (!secret) return false;
  return safeEqual(request.headers.get("x-diag-secret"), secret);
}

export async function GET(request: Request) {
  if (!authorized(request)) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  return NextResponse.json(snapshotD1Diag(), { headers: { "Cache-Control": "no-store" } });
}

export async function POST(request: Request) {
  if (!authorized(request)) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  resetD1Diag();
  return NextResponse.json({ ok: true, ...snapshotD1Diag() }, { headers: { "Cache-Control": "no-store" } });
}
