import { NextResponse } from "next/server";
import { functionsHeaders, functionsUrl } from "@/lib/urls";

// GET/PATCH proxy to the `alerts-preferences` Edge Function. Uses the stable
// manage_token (query for GET, body for PATCH); no login required.
export async function GET(request: Request) {
  const token = new URL(request.url).searchParams.get("token") ?? "";
  const response = await fetch(
    `${functionsUrl("alerts-preferences")}?token=${encodeURIComponent(token)}`,
    { method: "GET", headers: functionsHeaders(), cache: "no-store" },
  );
  const payload = await response.text();
  return new NextResponse(payload, {
    status: response.status,
    headers: { "Content-Type": response.headers.get("content-type") ?? "application/json" },
  });
}

export async function PATCH(request: Request) {
  const body = await request.text();
  const response = await fetch(functionsUrl("alerts-preferences"), {
    method: "PATCH",
    headers: { ...functionsHeaders(), Origin: request.headers.get("origin") ?? "" },
    body,
  });
  const payload = await response.text();
  return new NextResponse(payload, {
    status: response.status,
    headers: { "Content-Type": response.headers.get("content-type") ?? "application/json" },
  });
}
