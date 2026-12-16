// Shared CORS + JSON helpers for the econ-conf Edge Functions.
//
// Only the production site (https://econwip.eu, plus legacy www and local dev) may
// call these functions from a browser. `originAllowed`/`corsHeadersFor` drive
// CORS, and `forbidden` turns the same check into a server-side 403 for any
// request whose `Origin` header names a foreign site. Requests with no
// `Origin` (same-origin, cron, server-side) are not blocked, because credentialed
// browser calls always send `Origin` while server clients can spoof headers.

const DEFAULT_ALLOWED_ORIGINS = [
  "https://econwip.eu",
  "https://www.econwip.eu",
  "http://localhost:3000",
  // Vercel preview deployment (stable URL has an immutable hash per deploy; add
  // the current one and/or the project's stable preview alias here).
  "https://econ-2kax2dejs-fkjdhks-projects.vercel.app",
];

// Vercel preview hosts for this project: `<anything>-<team>.vercel.app`. Pinning
// the team suffix lets every preview deployment work without enumerating the
// per-deploy hash, while still rejecting arbitrary *.vercel.app origins.
const ALLOWED_ORIGIN_SUFFIXES = ["-fkjdhks-projects.vercel.app"];

// Local dev servers on any port (http://localhost:3000, :3123, 127.0.0.1:…).
const LOCALHOST_ORIGIN = /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/;

export function allowedOrigins(): string[] {
  const extra = (Deno.env.get("ALLOWED_ORIGINS") ?? "")
    .split(",")
    .map((o) => o.trim())
    .filter((o) => o.length > 0);
  return [...new Set([...DEFAULT_ALLOWED_ORIGINS, ...extra])];
}

export function originAllowed(origin: string | null): boolean {
  if (origin === null) return true;
  if (allowedOrigins().includes(origin)) return true;
  // Any localhost / 127.0.0.1 port (next dev picks whatever port is free).
  if (LOCALHOST_ORIGIN.test(origin)) return true;
  return ALLOWED_ORIGIN_SUFFIXES.some((suffix) => origin.endsWith(suffix));
}

export function corsHeadersFor(origin: string | null): Record<string, string> {
  const headers: Record<string, string> = {
    Vary: "Origin",
    "Access-Control-Allow-Headers":
      "authorization, x-client-info, apikey, content-type, x-cron-secret",
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  };
  if (origin !== null && originAllowed(origin)) {
    headers["Access-Control-Allow-Origin"] = origin;
  }
  return headers;
}

export function json(
  body: unknown,
  status = 200,
  origin: string | null = null,
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeadersFor(origin), "Content-Type": "application/json" },
  });
}

// Returns a 403 when the request comes from a disallowed browser origin, or
// null to continue. Call this first in every function entrypoint.
export function forbidden(req: Request): Response | null {
  const origin = req.headers.get("Origin");
  if (originAllowed(origin)) return null;
  return new Response(JSON.stringify({ error: "origin_not_allowed" }), {
    status: 403,
    headers: { ...corsHeadersFor(origin), "Content-Type": "application/json" },
  });
}

export function preflight(req: Request): Response | null {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeadersFor(req.headers.get("Origin")) });
  }
  return null;
}
