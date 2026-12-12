// POST /functions/v1/subscribe-alert
// Double opt-in signup. Verifies Turnstile, stores the subscriber as `pending`
// with an unguessable token, then sends the confirmation email via Resend.
import { forbidden, json, preflight } from "../_shared/cors.ts";
import { allowRequest, clientIp } from "../_shared/rate_limit.ts";
import { adminClient, functionUrl, publicSiteUrl } from "../_shared/supabase.ts";
import { escapeHtml, sendEmail, verifyTurnstile } from "../_shared/email.ts";

type Body = {
  email?: string;
  jel_letters?: string[];
  institution_ids?: string[];
  source_page?: string | null;
  turnstile_token?: string;
  website?: string; // honeypot: must stay empty
};

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function newToken(prefix = "rg_"): string {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  const b64 = btoa(String.fromCharCode(...bytes))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replaceAll("=", "");
  return `${prefix}${b64}`;
}

function stringList(value: unknown, max = 50): string[] {
  if (!Array.isArray(value)) return [];
  return [...new Set(value.filter((v) => typeof v === "string").map((v) => v.trim()))]
    .filter((v) => v.length > 0 && v.length <= 100)
    .slice(0, max);
}

/** Keep only A–Z single letters, uppercased and de-duplicated. */
function letterList(value: unknown): string[] {
  return stringList(value, 26)
    .map((code) => code.toUpperCase())
    .filter((code) => /^[A-Z]$/.test(code));
}

/** Validate requested institution ids against the public institution table. */
async function validInstitutionIds(
  sb: ReturnType<typeof adminClient>,
  ids: string[],
): Promise<string[]> {
  if (!ids.length) return [];
  const { data } = await sb
    .from("institution")
    .select("institution_id")
    .in("institution_id", ids);
  const known = new Set((data ?? []).map((row) => row.institution_id));
  return ids.filter((id) => known.has(id));
}

Deno.serve(async (req) => {
  const blocked = forbidden(req);
  if (blocked) return blocked;
  const early = preflight(req);
  if (early) return early;
  const origin = req.headers.get("Origin");
  if (req.method !== "POST") return json({ error: "method_not_allowed" }, 405, origin);

  let body: Body;
  try {
    body = await req.json();
  } catch {
    return json({ error: "invalid_json" }, 400, origin);
  }

  // Honeypot: silently accept but do nothing.
  if (body.website) return json({ ok: true }, 200, origin);

  const email = (body.email ?? "").trim().toLowerCase();
  if (!EMAIL_RE.test(email) || email.length > 320) {
    return json({ error: "invalid_email" }, 400, origin);
  }

  const ip = clientIp(req);
  if (!(await verifyTurnstile(body.turnstile_token, ip))) {
    return json({ error: "turnstile_failed" }, 403, origin);
  }

  const sb = adminClient();

  // Server-side throttle: 5 signups/min per IP and 3/min per email address.
  // Caps a solver farm or a leaked Turnstile token; fails open on DB errors.
  const [ipOk, emailOk] = await Promise.all([
    allowRequest(sb, `subscribe:ip:${ip}`, 5),
    allowRequest(sb, `subscribe:email:${email}`, 3),
  ]);
  if (!ipOk || !emailOk) {
    return json({ error: "rate_limited", retry_after: 60 }, 429, origin);
  }

  const jelLetters = letterList(body.jel_letters).slice(0, 1);
  const requestedInstitutions = stringList(body.institution_ids, 100).slice(0, 1);
  const sourcePage = (body.source_page ?? "").trim().slice(0, 200) || null;

  const institutionIds = (await validInstitutionIds(sb, requestedInstitutions)).slice(0, 1);
  if (jelLetters.length === 0 && institutionIds.length === 0) {
    return json({ error: "no_selection" }, 400, origin);
  }

  const token = newToken("rg_");

  const { data: existing, error: lookupError } = await sb
    .from("subscribers")
    .select("id, status, manage_token")
    .ilike("email", email)
    .maybeSingle();
  if (lookupError) return json({ error: "lookup_failed" }, 500, origin);

  let manageToken: string;
  if (existing) {
    // Replace-on-resubmit: the submitted set becomes the subscription. Keep an
    // existing confirmed status (editing prefs shouldn't force re-confirmation)
    // and a stable manage_token so previously-emailed links keep working.
    manageToken = existing.manage_token ?? newToken("mg_");
    const { error } = await sb
      .from("subscribers")
      .update({
        status: existing.status === "confirmed" ? "confirmed" : "pending",
        token,
        token_expires_at: new Date(Date.now() + 30 * 86400000).toISOString(),
        jel_letters: jelLetters,
        institution_ids: institutionIds,
        source_page: sourcePage,
        manage_token: manageToken,
        unsubscribed_at: null,
      })
      .eq("id", existing.id);
    if (error) return json({ error: "update_failed" }, 500, origin);
  } else {
    manageToken = newToken("mg_");
    const { error } = await sb.from("subscribers").insert({
      email,
      status: "pending",
      token,
      token_expires_at: new Date(Date.now() + 30 * 86400000).toISOString(),
      jel_letters: jelLetters,
      institution_ids: institutionIds,
      source_page: sourcePage,
      manage_token: manageToken,
    });
    if (error) return json({ error: "insert_failed" }, 500, origin);
  }

  const confirmUrl =
    `${functionUrl("manage-alert")}?action=confirm&token=${encodeURIComponent(token)}`;
  const unsubUrl =
    `${functionUrl("manage-alert")}?action=unsubscribe&token=${encodeURIComponent(token)}`;
  const site = publicSiteUrl();

  // Human-readable summary of the chosen institutions for the email.
  let institutionNames: string[] = [];
  if (institutionIds.length) {
    const { data } = await sb
      .from("institution")
      .select("canonical_name")
      .in("institution_id", institutionIds);
    institutionNames = (data ?? []).map((row) => row.canonical_name as string);
  }
  const prefs = [
    institutionNames.length ? `Institutions: ${institutionNames.map(escapeHtml).join(", ")}` : null,
    jelLetters.length ? `JEL fields: ${jelLetters.map(escapeHtml).join(", ")}` : null,
  ]
    .filter(Boolean)
    .join("<br>");

  try {
    await sendEmail({
      to: email,
      subject: "Confirm your EconWIP alerts",
      html: `<p>Please confirm you want email alerts from ${site || "EconWIP"}.</p>
        <p><a href="${confirmUrl}" style="background:#1a5fb4;color:#fff;padding:12px 20px;border-radius:6px;text-decoration:none">Confirm subscription</a></p>
        <p>${prefs}</p>
        <p>You can edit your preferences any time after confirming.</p>
        <p style="color:#666;font-size:12px">If you did not request this, ignore the email.
        <a href="${unsubUrl}">Unsubscribe</a>.</p>`,
      text: `Confirm your EconWIP alerts: ${confirmUrl}\nUnsubscribe: ${unsubUrl}`,
      headers: { "List-Unsubscribe": `<${unsubUrl}>`, "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" },
    });
  } catch (error) {
    console.error("confirmation email failed", error);
    return json({ error: "email_failed" }, 502, origin);
  }

  return json({ ok: true }, 200, origin);
});
