// Resend wrapper + Cloudflare Turnstile verification.
// Secrets (set with `supabase secrets set`):
//   RESEND_API_KEY   Resend API key
//   EMAIL_FROM       e.g. "EconConf <alerts@yourdomain.com>"
//   ADMIN_EMAIL      inbox that receives correction requests
//   TURNSTILE_SECRET optional; when set, every public form must include a token

export type Email = {
  to: string;
  subject: string;
  html: string;
  text?: string;
  headers?: Record<string, string>;
  reply_to?: string;
};

const RESEND_ENDPOINT = "https://api.resend.com";

export function emailConfigured(): boolean {
  return Boolean(Deno.env.get("RESEND_API_KEY") && Deno.env.get("EMAIL_FROM"));
}

/**
 * True when there is no Resend key but we are clearly not in production (the
 * public site points at localhost, or `DEV_EMAIL_MODE=1`). In that case we log
 * the email instead of failing, so the double-opt-in flow is testable locally.
 */
function devEmailMode(): boolean {
  if (Deno.env.get("DEV_EMAIL_MODE") === "0") return false;
  const site = (Deno.env.get("PUBLIC_SITE_URL") ?? "").toLowerCase();
  return site.includes("localhost") || site.includes("127.0.0.1");
}

/** Log-only stand-in used when Resend is not configured in local dev. */
function logEmail(email: Email): void {
  const link = email.text?.match(/https?:\/\/\S+/)?.[0] ?? "";
  console.info(
    `[dev-email] to=${email.to} subject="${email.subject}"` + (link ? ` link=${link}` : ""),
  );
}

export async function sendEmail(email: Email): Promise<void> {
  const key = Deno.env.get("RESEND_API_KEY");
  const from = Deno.env.get("EMAIL_FROM");
  if (!key || !from) {
    if (devEmailMode()) {
      logEmail(email);
      return;
    }
    throw new Error("RESEND_API_KEY and EMAIL_FROM are not configured");
  }
  const response = await fetch(`${RESEND_ENDPOINT}/emails`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${key}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      from,
      reply_to: Deno.env.get("ADMIN_EMAIL") ?? undefined,
      ...email,
    }),
  });
  if (!response.ok) {
    throw new Error(`Resend error ${response.status}: ${await response.text()}`);
  }
}

export async function sendEmailBatch(emails: Email[]): Promise<void> {
  const key = Deno.env.get("RESEND_API_KEY");
  const from = Deno.env.get("EMAIL_FROM");
  if (!key || !from) {
    if (devEmailMode()) {
      for (const email of emails) logEmail(email);
      return;
    }
    throw new Error("RESEND_API_KEY and EMAIL_FROM are not configured");
  }
  // Resend accepts up to 100 messages per batch call.
  for (let start = 0; start < emails.length; start += 100) {
    const chunk = emails.slice(start, start + 100);
    const response = await fetch(`${RESEND_ENDPOINT}/emails/batch`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${key}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(chunk.map((e) => ({ from, ...e }))),
    });
    if (!response.ok) {
      throw new Error(`Resend batch error ${response.status}: ${await response.text()}`);
    }
  }
}

export async function verifyTurnstile(
  token: string | undefined,
  remoteIp?: string | null,
): Promise<boolean> {
  const secret = Deno.env.get("TURNSTILE_SECRET");
  if (!secret) return true; // Turnstile is optional until configured.
  if (!token) return false;
  const body = new URLSearchParams({ secret, response: token });
  if (remoteIp) body.set("remoteip", remoteIp);
  const response = await fetch(
    "https://challenges.cloudflare.com/turnstile/v0/siteverify",
    { method: "POST", body },
  );
  const result = await response.json();
  return result.success === true;
}

export function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}
