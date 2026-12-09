// POST /functions/v1/send-deadline-reminders
// Daily cron target (pg_cron + pg_net). Finds editions whose CFP deadline is
// 14 days out, matches confirmed subscribers by conference or JEL, and sends a
// reminder at most once per (subscriber, conference, year).
//
// Protect with x-cron-secret: CRON_SECRET.
import { forbidden, json, preflight } from "../_shared/cors.ts";
import { adminClient, publicSiteUrl } from "../_shared/supabase.ts";
import { sendEmailBatch } from "../_shared/email.ts";

const DAYS_AHEAD = 14;
const MAX_EMAILS = 2000;

type Edition = {
  edition_id: string;
  series_id: string;
  year: number;
  city: string | null;
  country: string | null;
  cfp_deadline: string;
  start_date: string | null;
  series: { name: string; short_name: string } | null;
};

type Subscriber = {
  id: string;
  email: string;
  token: string;
  subscribed_confs: string[] | null;
  subscribed_jels: string[] | null;
};

function authorised(req: Request): boolean {
  const secret = Deno.env.get("CRON_SECRET");
  if (!secret) return false;
  const header = req.headers.get("x-cron-secret") ??
    req.headers.get("authorization")?.replace(/^Bearer\s+/i, "");
  return header === secret;
}

Deno.serve(async (req) => {
  const blocked = forbidden(req);
  if (blocked) return blocked;
  const early = preflight(req);
  if (early) return early;
  const origin = req.headers.get("Origin");
  if (req.method !== "POST") return json({ error: "method_not_allowed" }, 405, origin);
  if (!authorised(req)) return json({ error: "unauthorized" }, 401, origin);

  const sb = adminClient();
  const target = new Date(Date.now() + DAYS_AHEAD * 86_400_000)
    .toISOString()
    .slice(0, 10);

  const { data: editions, error: editionError } = await sb
    .from("edition")
    .select(
      "edition_id, series_id, year, city, country, cfp_deadline, start_date, series(name, short_name)",
    )
    .eq("cfp_deadline", target);
  if (editionError) return json({ error: "editions_failed" }, 500, origin);

  const { data: subscribers, error: subscriberError } = await sb
    .from("subscribers")
    .select("id, email, token, subscribed_confs, subscribed_jels")
    .eq("status", "confirmed")
    .limit(50_000);
  if (subscriberError) return json({ error: "subscribers_failed" }, 500, origin);
  if (!editions?.length || !subscribers?.length) {
    return json({ ok: true, target, editions: editions?.length ?? 0, sent: 0 }, 200, origin);
  }

  const site = publicSiteUrl();
  const emailsToSend: {
    recipient: Subscriber;
    edition: Edition;
    jelCodes: string[];
  }[] = [];

  for (const edition of editions as Edition[]) {
    const { data: jelRows } = await sb
      .from("mv_conference_jel_profile")
      .select("jel_level2, papers")
      .eq("edition_id", edition.edition_id)
      .order("papers", { ascending: false })
      .limit(3);
    const jelCodes = (jelRows ?? []).map((row) => row.jel_level2).filter(Boolean);

    for (const recipient of subscribers as Subscriber[]) {
      const confs = recipient.subscribed_confs ?? [];
      const jels = recipient.subscribed_jels ?? [];
      const confMatch = confs.includes(edition.series_id);
      const jelMatch = jels.length > 0 && jelCodes.some((code) => jels.includes(code));
      if (confMatch || jelMatch) {
        emailsToSend.push({ recipient, edition, jelCodes });
      }
    }
  }
  if (emailsToSend.length > MAX_EMAILS) {
    console.warn(`truncating ${emailsToSend.length} reminders to ${MAX_EMAILS}`);
    emailsToSend.length = MAX_EMAILS;
  }

  // Claim each (subscriber, conference, year) first so reruns never double-send.
  const claimed: { id: number; index: number }[] = [];
  for (let index = 0; index < emailsToSend.length; index += 1) {
    const { recipient, edition } = emailsToSend[index];
    const { data, error } = await sb
      .from("alert_logs")
      .upsert(
        {
          subscriber_id: recipient.id,
          conference_id: edition.series_id,
          cycle_year: edition.year,
        },
        { onConflict: "subscriber_id,conference_id,cycle_year", ignoreDuplicates: true },
      )
      .select("id");
    if (!error && data?.length) claimed.push({ id: data[0].id, index });
  }

  const claimedEmails = claimed.map(({ index }) => {
    const { recipient, edition } = emailsToSend[index];
    const name = edition.series?.name ?? edition.series_id;
    const where = [edition.city, edition.country].filter(Boolean).join(", ");
    const unsubUrl = `${Deno.env.get("SUPABASE_URL")}/functions/v1/manage-alert?action=unsubscribe&token=${encodeURIComponent(recipient.token)}`;
    const conferenceUrl = site ? `${site}/conference/${edition.edition_id}` : "";
    return {
      to: recipient.email,
      subject: `${DAYS_AHEAD} days left: ${edition.series?.short_name ?? edition.series_id} ${edition.year}`,
      html: `<h2>${name} ${edition.year}</h2>
        <p>The submission deadline is <strong>${edition.cfp_deadline}</strong> (${DAYS_AHEAD} days away).</p>
        ${where ? `<p>${where}</p>` : ""}
        ${conferenceUrl ? `<p><a href="${conferenceUrl}">See the conference page</a></p>` : ""}
        <p style="color:#666;font-size:12px"><a href="${unsubUrl}">Unsubscribe</a></p>`,
      text: `${name} ${edition.year}: submission deadline ${edition.cfp_deadline} (${DAYS_AHEAD} days). ${conferenceUrl}\nUnsubscribe: ${unsubUrl}`,
      headers: { "List-Unsubscribe": `<${unsubUrl}>`, "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" },
    };
  });

  try {
    if (claimedEmails.length) await sendEmailBatch(claimedEmails);
  } catch (error) {
    console.error("batch send failed; releasing claims", error);
    const ids = claimed.map((row) => row.id);
    if (ids.length) await sb.from("alert_logs").delete().in("id", ids);
    return json({ error: "email_failed" }, 502, origin);
  }

  return json({
    ok: true,
    target,
    editions: editions.length,
    matched: emailsToSend.length,
    sent: claimed.length,
    skipped_duplicates: emailsToSend.length - claimed.length,
  }, 200, origin);
});
