import { NextResponse } from "next/server";
import { functionsHeaders, functionsUrl, siteUrl } from "@/lib/urls";
import { fetchApi } from "@/lib/workerApi";
import { readCappedBody } from "@/lib/routeGuards";

// GET/PATCH proxy to the `alerts-preferences` Edge Function. Uses the stable
// manage_token (query for GET, body for PATCH); no login required. The token is
// validated and secrets/rate limits stay in the Edge Function.
const MAX_BODY_BYTES = 16 * 1024;
const TOKEN_RE = /^[A-Za-z0-9_-]{8,256}$/;

function proxyFailure(context: string) {
  console.error(`alerts/preferences: ${context} failed`);
  return NextResponse.json({ error: "preferences service unavailable" }, { status: 502 });
}

export async function GET(request: Request) {
  const token = new URL(request.url).searchParams.get("token") ?? "";
  if (!TOKEN_RE.test(token)) {
    return NextResponse.json({ error: "invalid token" }, { status: 400 });
  }

  let response: Response;
  try {
    response = await fetchApi(
      `${functionsUrl("alerts-preferences")}?token=${encodeURIComponent(token)}`,
      { method: "GET", headers: functionsHeaders(), cache: "no-store" },
    );
  } catch {
    return proxyFailure("get");
  }

  const payload = await response.text();
  return new NextResponse(payload, {
    status: response.status,
    headers: {
      "Content-Type": response.headers.get("content-type") ?? "application/json",
      "Cache-Control": "no-store",
    },
  });
}

export async function PATCH(request: Request) {
  const body = await readCappedBody(request, MAX_BODY_BYTES);
  if (body.response) return body.response;

  let response: Response;
  try {
    response = await fetchApi(functionsUrl("alerts-preferences"), {
      method: "PATCH",
      headers: { ...functionsHeaders(), Origin: siteUrl() },
      body: body.text,
    });
  } catch {
    return proxyFailure("patch");
  }

  const payload = await response.text();
  return new NextResponse(payload, {
    status: response.status,
    headers: {
      "Content-Type": response.headers.get("content-type") ?? "application/json",
      "Cache-Control": "no-store",
    },
  });
}
