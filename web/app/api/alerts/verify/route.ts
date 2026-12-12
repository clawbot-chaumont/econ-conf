import { NextResponse } from "next/server";
import { functionsUrl } from "@/lib/urls";

// GET /api/alerts/verify?token=...  →  proxies the `manage-alert` confirm action,
// which marks the subscriber verified and redirects to
// /alerts?token=<manage_token>&verified=1. Forward the function's redirect so the
// browser lands on the same flow a click from the email would.
export async function GET(request: Request) {
  const token = new URL(request.url).searchParams.get("token") ?? "";
  const response = await fetch(
    `${functionsUrl("manage-alert")}?action=confirm&token=${encodeURIComponent(token)}`,
    { method: "GET", redirect: "manual" },
  );
  const location = response.headers.get("location");
  if (location && (response.status === 301 || response.status === 302 || response.status === 307 || response.status === 308)) {
    return NextResponse.redirect(location, 307);
  }
  const payload = await response.text();
  return new NextResponse(payload, {
    status: response.status,
    headers: { "Content-Type": response.headers.get("content-type") ?? "text/html; charset=utf-8" },
  });
}
