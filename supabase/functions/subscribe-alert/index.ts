// POST /functions/v1/subscribe-alert
// Double opt-in signup. Verifies Turnstile, stores the subscriber as `pending`
// with an unguessable token, then sends the confirmation email via Resend.
import { forbidden, json, preflight } from "../_shared/cors.ts";
import { allowRequest, clientIp } from "../_shared/rate_limit.ts";
import { adminClient, functionUrl, publicSiteUrl } from "../_shared/supabase.ts";
import { escapeHtml, sendEmail, verifyTurnstile } from "../_shared/email.ts";

type Body = {
  email?: string;
  confs?: string[];
  jels?: string[];
  institution_id?: string | null;
  turnstile_token?: string;
  website?: string; // honeypot: must stay empty
};

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function newToken(): string {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  const b64 = btoa(String.fromCharCode(...bytes))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replaceAll("=", "");
  return `rg_${b64}`;
}

function stringList(value: unknown, max = 50): string[] {
  if (!Array.isArray(value)) return [];
  return [...new Set(value.filter((v) => typeof v === "string").map((v) => v.trim()))]
    .filter((v) => v.length > 0 && v.length <= 100)
    .slice(0, max);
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

  const confs = stringList(body.confs);
  const jels = stringList(body.jels, 3).map((code) => code.trim().toUpperCase().slice(0, 2));
  const token = newToken();

  // Validate an optional institution against the public institution table.
  let institutionId: string | null = null;
  let institutionName: string | null = null;
  const requestedInstitution = (body.institution_id ?? "").trim();
  if (requestedInstitution) {
    const { data: inst } = await sb
      .from("institution")
      .select("institution_id, canonical_name")
      .eq("institution_id", requestedInstitution)
      .maybeSingle();
    if (inst) {
      institutionId = inst.institution_id;
      institutionName = inst.canonical_name;
    }
  }

  const { data: existing, error: lookupError } = await sb
    .from("subscribers")
    .select("id, status")
    .ilike("email", email)
    .maybeSingle();
  if (lookupError) return json({ error: "lookup_failed" }, 500, origin);

  if (existing) {
    const { error } = await sb
      .from("subscribers")
      .update({
        status: existing.status === "confirmed" ? "confirmed" : "pending",
        token,
        subscribed_confs: confs,
        subscribed_jels: jels,
        institution_id: institutionId,
        institution_name: institutionName,
        notify_new_year: true,
        unsubscribed_at: null,
        token_expires_at: new Date(Date.now() + 30 * 86400000).toISOString(),
      })
      .eq("id", existing.id);
    if (error) return json({ error: "update_failed" }, 500, origin);
  } else {
    const { error } = await sb.from("subscribers").insert({
      email,
      status: "pending",
      token,
      subscribed_confs: confs,
      subscribed_jels: jels,
      institution_id: institutionId,
      institution_name: institutionName,
    });
    if (error) return json({ error: "insert_failed" }, 500, origin);
  }

  const confirmUrl =
    `${functionUrl("manage-alert")}?action=confirm&token=${encodeURIComponent(token)}`;
  const unsubUrl =
    `${functionUrl("manage-alert")}?action=unsubscribe&token=${encodeURIComponent(token)}`;
  const site = publicSiteUrl();
  const prefs = [
    institutionName ? `Institution: ${escapeHtml(institutionName)}` : null,
    confs.length ? `Conferences: ${confs.map(escapeHtml).join(", ")}` : "Conferences: all",
    jels.length ? `JEL codes: ${jels.map(escapeHtml).join(", ")}` : "JEL codes: all",
  ]
    .filter(Boolean)
    .join("<br>");

  try {
    await sendEmail({
      to: email,
      subject: "Confirm your EconConf deadline alerts",
      html: `<p>Please confirm you want deadline reminders from ${site || "EconConf"}.</p>
        <p><a href="${confirmUrl}" style="background:#1a5fb4;color:#fff;padding:12px 20px;border-radius:6px;text-decoration:none">Confirm subscription</a></p>
        <p>${prefs}</p>
        <p style="color:#666;font-size:12px">If you did not request this, ignore the email.
        <a href="${unsubUrl}">Unsubscribe</a>.</p>`,
      text: `Confirm your EconConf alerts: ${confirmUrl}\nUnsubscribe: ${unsubUrl}`,
      headers: { "List-Unsubscribe": `<${unsubUrl}>`, "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" },
    });
  } catch (error) {
    console.error("confirmation email failed", error);
    return json({ error: "email_failed" }, 502, origin);
  }

  return json({ ok: true }, 200, origin);
});
