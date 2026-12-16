import { NextResponse } from "next/server";
import { functionsHeaders, functionsUrl, siteUrl } from "@/lib/urls";
import { fetchApi } from "@/lib/workerApi";
import { readCappedBody } from "@/lib/routeGuards";

// Same-origin proxy to the `subscribe-alert` Edge Function. The browser may also
// call the function directly; this gives a stable /api/alerts/subscribe URL and
// keeps the request shape identical. Secrets stay in the Edge Function, which
// also runs Turnstile verification and per-IP / per-email rate limiting.
//
// We do NOT forward the caller's Origin or x-forwarded-for: the origin check
// upstream must see the first-party site (not a spoofable client header), and the
// rate limiter must see the real client IP as observed by the platform.
const MAX_BODY_BYTES = 16 * 1024;

export async function POST(request: Request) {
  const body = await readCappedBody(request, MAX_BODY_BYTES);
  if (body.response) return body.response;

  let response: Response;
  try {
    response = await fetchApi(functionsUrl("subscribe-alert"), {
      method: "POST",
      headers: {
        ...functionsHeaders(),
        Origin: siteUrl(),
      },
      body: body.text,
    });
  } catch {
    return NextResponse.json({ error: "subscription service unavailable" }, { status: 502 });
  }

  const payload = await response.text();
  return new NextResponse(payload, {
    status: response.status,
    headers: { "Content-Type": response.headers.get("content-type") ?? "application/json" },
  });
}
