import { NextResponse } from "next/server";
import { functionsUrl, siteUrl } from "@/lib/urls";
import { fetchApi } from "@/lib/workerApi";

// GET /api/alerts/verify?token=...  →  proxies the `manage-alert` confirm action,
// which marks the subscriber verified and redirects to
// /preferences?token=<manage_token>&verified=1. Forward the function's redirect so the
// browser lands on the same flow a click from the email would.

// Tokens are opaque base64url strings (see subscribe-alert `newToken`). Reject
// anything that is not a plausible token before calling upstream.
const TOKEN_RE = /^[A-Za-z0-9_-]{8,256}$/;

export async function GET(request: Request) {
  const token = new URL(request.url).searchParams.get("token") ?? "";
  if (!TOKEN_RE.test(token)) {
    return NextResponse.json({ error: "invalid token" }, { status: 400 });
  }

  let response: Response;
  try {
    response = await fetchApi(
      `${functionsUrl("manage-alert")}?action=confirm&token=${encodeURIComponent(token)}`,
      { method: "GET", redirect: "manual" },
    );
  } catch {
    return NextResponse.json({ error: "verification service unavailable" }, { status: 502 });
  }

  const location = response.headers.get("location");
  if (
    location &&
    (response.status === 301 || response.status === 302 || response.status === 307 || response.status === 308)
  ) {
    // Only follow a redirect back to our own origin — never become an open
    // redirect if the upstream ever reflects input into `Location`.
    let safe = false;
    try {
      safe = new URL(location).origin === new URL(siteUrl()).origin;
    } catch {
      safe = false;
    }
    return NextResponse.redirect(safe ? location : `${siteUrl()}/preferences/`, 307);
  }

  const payload = await response.text();
  return new NextResponse(payload, {
    status: response.status,
    headers: {
      "Content-Type": response.headers.get("content-type") ?? "text/html; charset=utf-8",
      "Cache-Control": "no-store",
    },
  });
}
