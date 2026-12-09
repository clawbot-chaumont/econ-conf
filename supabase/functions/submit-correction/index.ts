// POST /functions/v1/submit-correction
// Footer "Data corrections & opt-out" form. Verifies Turnstile, stores the
// request privately, and notifies the maintainer. Nothing is auto-applied:
// a person verifies identity before data is removed or edited.
import { forbidden, json, preflight } from "../_shared/cors.ts";
import { allowRequest, clientIp } from "../_shared/rate_limit.ts";
import { adminClient, publicSiteUrl } from "../_shared/supabase.ts";
import { escapeHtml, sendEmail, verifyTurnstile } from "../_shared/email.ts";

type Body = {
  type?: string;
  entity_ref?: string;
  email?: string;
  message?: string;
  turnstile_token?: string;
  website?: string;
};

const TYPES = new Set(["remove_name", "deadline_fix", "affiliation_fix", "other"]);
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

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
  if (body.website) return json({ ok: true }, 200, origin);

  const type = (body.type ?? "").trim();
  const entityRef = (body.entity_ref ?? "").trim();
  const email = (body.email ?? "").trim().toLowerCase();
  const message = (body.message ?? "").trim();

  if (!TYPES.has(type)) return json({ error: "invalid_type" }, 400, origin);
  if (!entityRef || entityRef.length > 500) return json({ error: "invalid_entity" }, 400, origin);
  if (!EMAIL_RE.test(email) || email.length > 320) return json({ error: "invalid_email" }, 400, origin);
  if (message.length < 5 || message.length > 4000) return json({ error: "invalid_message" }, 400, origin);

  const ip = clientIp(req);
  if (!(await verifyTurnstile(body.turnstile_token, ip))) {
    return json({ error: "turnstile_failed" }, 403, origin);
  }

  const sb = adminClient();

  // Server-side throttle: 3 corrections/min per IP and 2/min per email.
  const [ipOk, emailOk] = await Promise.all([
    allowRequest(sb, `correction:ip:${ip}`, 3),
    allowRequest(sb, `correction:email:${email}`, 2),
  ]);
  if (!ipOk || !emailOk) {
    return json({ error: "rate_limited", retry_after: 60 }, 429, origin);
  }

  const { data: inserted, error } = await sb
    .from("correction_requests")
    .insert({ type, entity_ref: entityRef, requester_email: email, message })
    .select("id")
    .single();
  if (error) return json({ error: "insert_failed" }, 500, origin);

  const admin = Deno.env.get("ADMIN_EMAIL");
  const site = publicSiteUrl();
  if (admin) {
    try {
      await sendEmail({
        to: admin,
        subject: `[EconConf correction] ${type} · ${entityRef.slice(0, 60)}`,
        html: `<h2>New correction request</h2>
          <p><strong>Type:</strong> ${escapeHtml(type)}<br>
          <strong>Entity:</strong> ${escapeHtml(entityRef)}<br>
          <strong>From:</strong> ${escapeHtml(email)}<br>
          <strong>Id:</strong> ${inserted.id}</p>
          <pre style="white-space:pre-wrap">${escapeHtml(message)}</pre>
          <p><a href="${site}/">Open EconConf</a></p>`,
        text: `New correction request (${type}) for ${entityRef} from ${email}\nId: ${inserted.id}\n\n${message}`,
        reply_to: email,
      });
    } catch (emailError) {
      console.error("admin notification failed", emailError);
    }
  }

  return json({ ok: true, id: inserted.id }, 200, origin);
});
