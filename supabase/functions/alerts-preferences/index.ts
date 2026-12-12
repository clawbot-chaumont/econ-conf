// GET/PATCH /functions/v1/alerts-preferences?token=<manage_token>
//
// Lets a subscriber read and edit the institutions and Level-1 JEL letters they
// follow, and unsubscribe, using only their stable manage_token (no login). The
// token is the `manage_token` column, distinct from the short-lived email
// confirm token. service_role only; the browser reaches it via the anon apikey
// gateway header like the other public functions.
import { forbidden, json, preflight } from "../_shared/cors.ts";
import { allowRequest, clientIp } from "../_shared/rate_limit.ts";
import { adminClient } from "../_shared/supabase.ts";

type PatchBody = {
  token?: string;
  jel_letters?: string[];
  institution_ids?: string[];
  unsubscribe?: boolean;
};

function letterList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return [
    ...new Set(
      value
        .filter((v): v is string => typeof v === "string")
        .map((v) => v.trim().toUpperCase())
        .filter((v) => /^[A-Z]$/.test(v)),
    ),
  ];
}

function idList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return [
    ...new Set(
      value
        .filter((v): v is string => typeof v === "string")
        .map((v) => v.trim())
        .filter((v) => v.length > 0 && v.length <= 100),
    ),
  ].slice(0, 100);
}

/** Mask an email for display: "al***@example.com". */
function maskEmail(email: string): string {
  const [local, domain] = email.split("@");
  if (!domain) return "***";
  const shown = local.slice(0, 2);
  return `${shown}${"*".repeat(Math.max(1, local.length - shown.length))}@${domain}`;
}

Deno.serve(async (req) => {
  const blocked = forbidden(req);
  if (blocked) return blocked;
  const early = preflight(req);
  if (early) return early;
  const origin = req.headers.get("Origin");
  if (req.method !== "GET" && req.method !== "PATCH") {
    return json({ error: "method_not_allowed" }, 405, origin);
  }

  const sb = adminClient();

  // Token from the query (GET) or body (PATCH).
  let token = "";
  let body: PatchBody = {};
  if (req.method === "PATCH") {
    try {
      body = await req.json();
    } catch {
      return json({ error: "invalid_json" }, 400, origin);
    }
    token = (body.token ?? "").trim();
  } else {
    token = (new URL(req.url).searchParams.get("token") ?? "").trim();
  }
  if (!token) return json({ error: "missing_token" }, 400, origin);

  // Throttle per token and per IP: prefs edits are cheap but unauthenticated.
  const ip = clientIp(req);
  const [tokenOk, ipOk] = await Promise.all([
    allowRequest(sb, `prefs:token:${token}`, 30),
    allowRequest(sb, `prefs:ip:${ip}`, 60),
  ]);
  if (!tokenOk || !ipOk) {
    return json({ error: "rate_limited", retry_after: 60 }, 429, origin);
  }

  const { data: subscriber, error } = await sb
    .from("subscribers")
    .select("id, email, status, jel_letters, institution_ids, unsubscribed_at")
    .eq("manage_token", token)
    .maybeSingle();
  if (error) return json({ error: "lookup_failed" }, 500, origin);
  if (!subscriber) return json({ error: "invalid_token" }, 404, origin);

  // Resolve institution ids -> names for the response.
  async function institutionDetails(ids: string[]) {
    if (!ids.length) return [] as { id: string; name: string }[];
    const { data } = await sb
      .from("institution")
      .select("institution_id, canonical_name")
      .in("institution_id", ids);
    const nameById = new Map((data ?? []).map((row) => [row.institution_id, row.canonical_name]));
    return ids.map((id) => ({ id, name: nameById.get(id) ?? id }));
  }

  function snapshot(row: {
    email: string;
    status: string;
    jel_letters: string[] | null;
    institution_ids: string[] | null;
    unsubscribed_at: string | null;
  }, institutions: { id: string; name: string }[]) {
    return {
      email_masked: maskEmail(row.email),
      verified: row.status === "confirmed",
      unsubscribed: Boolean(row.unsubscribed_at) || row.status === "unsubscribed",
      jel_letters: row.jel_letters ?? [],
      institutions,
    };
  }

  if (req.method === "GET") {
    const institutions = await institutionDetails(subscriber.institution_ids ?? []);
    return json(snapshot(subscriber, institutions), 200, origin);
  }

  // PATCH
  if (body.unsubscribe) {
    const { error: unsubError } = await sb
      .from("subscribers")
      .update({ status: "unsubscribed", unsubscribed_at: new Date().toISOString() })
      .eq("id", subscriber.id);
    if (unsubError) return json({ error: "update_failed" }, 500, origin);
    return json({ ok: true, unsubscribed: true }, 200, origin);
  }

  const jelLetters = letterList(body.jel_letters).slice(0, 1);
  const requestedIds = idList(body.institution_ids).slice(0, 1);

  // Validate institution ids against the public table.
  let institutionIds: string[] = [];
  if (requestedIds.length) {
    const { data } = await sb
      .from("institution")
      .select("institution_id")
      .in("institution_id", requestedIds);
    const known = new Set((data ?? []).map((row) => row.institution_id));
    institutionIds = requestedIds.filter((id) => known.has(id)).slice(0, 1);
  }

  if (jelLetters.length === 0 && institutionIds.length === 0) {
    return json({ error: "no_selection" }, 400, origin);
  }

  const { error: updateError } = await sb
    .from("subscribers")
    .update({ jel_letters: jelLetters, institution_ids: institutionIds })
    .eq("id", subscriber.id);
  if (updateError) return json({ error: "update_failed" }, 500, origin);

  const institutions = await institutionDetails(institutionIds);
  return json(
    snapshot(
      { ...subscriber, jel_letters: jelLetters, institution_ids: institutionIds },
      institutions,
    ),
    200,
    origin,
  );
});
