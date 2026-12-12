import { NextResponse } from "next/server";
import { functionsHeaders, functionsUrl } from "@/lib/urls";

// Same-origin proxy to the `subscribe-alert` Edge Function. The browser may also
// call the function directly; this gives a stable /api/alerts/subscribe URL and
// keeps the request shape identical. Secrets stay in the Edge Function.
export async function POST(request: Request) {
  const body = await request.text();
  const response = await fetch(functionsUrl("subscribe-alert"), {
    method: "POST",
    headers: {
      ...functionsHeaders(),
      // Forward the caller's origin so the function's CORS/origin check sees it.
      Origin: request.headers.get("origin") ?? "",
      "x-forwarded-for": request.headers.get("x-forwarded-for") ?? "",
    },
    body,
  });
  const payload = await response.text();
  return new NextResponse(payload, {
    status: response.status,
    headers: { "Content-Type": response.headers.get("content-type") ?? "application/json" },
  });
}
