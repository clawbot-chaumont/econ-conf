// GET/POST /functions/v1/manage-alert?action=confirm|unsubscribe&token=...
// Handles double opt-in confirmation and one-click unsubscribe (GDPR +
// List-Unsubscribe-Post). Tokens are validated against the private table.
import { corsHeadersFor, forbidden } from "../_shared/cors.ts";
import { adminClient, publicSiteUrl } from "../_shared/supabase.ts";
import { sendEmail } from "../_shared/email.ts";

function redirect(path: string, origin: string | null, status = 302): Response {
  const site = publicSiteUrl();
  const location = site ? `${site}${path}` : path;
  return new Response(null, {
    status,
    headers: { ...corsHeadersFor(origin), Location: location },
  });
}

function errorPage(message: string, origin: string | null, status = 400): Response {
  return new Response(
    `<!doctype html><meta charset="utf-8"><title>EconConf alerts</title>
     <body style="font-family:system-ui;max-width:40rem;margin:4rem auto">
     <h1>${message}</h1><p>If this keeps happening, reply to any EconConf email.</p></body>`,
    { status, headers: { ...corsHeadersFor(origin), "Content-Type": "text/html; charset=utf-8" } },
  );
}

Deno.serve(async (req) => {
  const blocked = forbidden(req);
  if (blocked) return blocked;
  const origin = req.headers.get("Origin");
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeadersFor(origin) });
  }
  const url = new URL(req.url);
  const action = url.searchParams.get("action");
  const token = url.searchParams.get("token");
  if (!token) return errorPage("Missing token", origin);
  if (action !== "confirm" && action !== "unsubscribe") {
    return errorPage("Unknown action", origin);
  }

  const sb = adminClient();
  const { data: subscriber, error } = await sb
    .from("subscribers")
    .select("id, email, status, token_expires_at, manage_token")
    .eq("token", token)
    .maybeSingle();
  if (error) return errorPage("Lookup failed", origin, 500);
  if (!subscriber) return errorPage("This link is invalid or has expired", origin);
  if (subscriber.token_expires_at && new Date(subscriber.token_expires_at) < new Date()) {
    return errorPage("This link has expired. Please sign up again.", origin);
  }

  if (action === "unsubscribe") {
    const { error: updateError } = await sb
      .from("subscribers")
      .update({ status: "unsubscribed", unsubscribed_at: new Date().toISOString() })
      .eq("id", subscriber.id);
    if (updateError) return errorPage("Could not unsubscribe", origin, 500);
    return redirect("/unsubscribed", origin);
  }

  // Confirm. Ensure a stable manage_token exists so the redirect can open the
  // preferences editor at /alerts?token=<manage_token>.
  const manageToken =
    subscriber.manage_token ?? `mg_${crypto.randomUUID().replaceAll("-", "")}`;
  const wasConfirmed = subscriber.status === "confirmed";
  const { error: updateError } = await sb
    .from("subscribers")
    .update({
      status: "confirmed",
      confirmed_at: new Date().toISOString(),
      unsubscribed_at: null,
      manage_token: manageToken,
    })
    .eq("id", subscriber.id);
  if (updateError) return errorPage("Could not confirm", origin, 500);

  if (!wasConfirmed) {
    const site = publicSiteUrl();
    const unsubUrl = `${Deno.env.get("SUPABASE_URL")}/functions/v1/manage-alert?action=unsubscribe&token=${encodeURIComponent(token)}`;
    const prefsUrl = `${site}/alerts?token=${encodeURIComponent(manageToken)}`;
    try {
      await sendEmail({
        to: subscriber.email,
        subject: "You're subscribed to EconWIP alerts",
        html: `<h2>Welcome to EconWIP alerts</h2>
          <p>You will receive a reminder two weeks before the submission deadline
          of conferences where your followed institutions or JEL fields appear.</p>
          <p><a href="${prefsUrl}">Edit your preferences</a> any time.</p>
          <p>Three places to start:</p>
          <ul>
            <li><a href="${site}/">Browse the latest conferences and papers</a></li>
            <li><a href="${site}/jel">Explore the JEL landscape</a></li>
            <li><a href="${site}/institutions">Compare institutions</a></li>
          </ul>
          <p style="color:#666;font-size:12px"><a href="${unsubUrl}">Unsubscribe</a></p>`,
        text: `Welcome to EconWIP alerts.\nPreferences: ${prefsUrl}\nBrowse: ${site}/\nJEL: ${site}/jel\nInstitutions: ${site}/institutions\nUnsubscribe: ${unsubUrl}`,
        headers: { "List-Unsubscribe": `<${unsubUrl}>`, "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" },
      });
    } catch (emailError) {
      console.error("welcome email failed", emailError);
    }
  }

  return redirect(`/alerts?token=${encodeURIComponent(manageToken)}&verified=1`, origin);
});
