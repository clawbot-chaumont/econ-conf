/**
 * econ-conf-api Worker — replaces the 7 Supabase Edge Functions (Deno):
 *   subscribe-alert, alerts-preferences, manage-alert, send-deadline-reminders,
 *   submit-correction, og-image, wrapped-card.
 *
 * Bindings:
 *   DB_ALERTS  D1 — subscribers / alert_logs / correction_requests / rate_limits
 *                  (strictly isolated from the corpus publish pipeline)
 *   DB_CORPUS  D1 — read-only serving corpus (for OG/Wrapped/reminder signals)
 * Secrets: RESEND_API_KEY, EMAIL_FROM, ADMIN_EMAIL, TURNSTILE_SECRET, CRON_SECRET
 */
import { ImageResponse } from "workers-og";
import { callRpc, callRpcMeasured } from "../../../shared/d1/functions/index";
import { liveSiteRpc } from "./livePayload";
import { getPaperAuthorsDetailV2, searchPapersV2 } from "../../../shared/d1/functions/v2";
import {
  ALL_JEL,
  hasSelection,
  humanizeSlug,
  mergePreferences,
  normalizePreferences,
  normalizePreferencesPatch,
  renderConfirmationEmail,
  renderWelcomeEmail,
  type NewsletterPreferences,
} from "../../../shared/newsletter";
import {
  bumpRateLimit,
  claimAlertLog,
  deleteAlertLogs,
  findSubscriberByAnyToken,
  findSubscriberByEmail,
  findSubscriberByManageToken,
  findSubscriberByToken,
  insertCorrectionRequest,
  insertSubscriber,
  listConfirmedSubscribers,
  updateSubscriber,
} from "./supabaseAlerts";

interface Env {
  DB_CORPUS: D1Database;
  DB_CORPUS_V2?: D1Database;
  SUPABASE_URL?: string;
  SUPABASE_SERVICE_ROLE_KEY?: string;
  PUBLIC_SITE_URL?: string;
  PAYLOAD_PUBLISH_ID?: string;
  ALLOWED_ORIGINS?: string;
  DEV_EMAIL_MODE?: string;
  RESEND_API_KEY?: string;
  EMAIL_FROM?: string;
  ADMIN_EMAIL?: string;
  TURNSTILE_SECRET?: string;
  CRON_SECRET?: string;
}

type Ctx = ExecutionContext;
const CACHE_PNG = "public, max-age=86400, s-maxage=86400, immutable";
const DEFAULT_ORIGINS = [
  "https://econwip.eu",
  "https://www.econwip.eu",
  "https://econ-conf-web.economicsconferences-app.workers.dev",
  "http://localhost:3000",
  "http://localhost:4173",
  "http://localhost:3001",
];
const LOCALHOST_RE = /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/;

function allowedOrigins(env: Env): string[] {
  const extra = (env.ALLOWED_ORIGINS ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  return [...new Set([...DEFAULT_ORIGINS, ...extra])];
}
function originAllowed(env: Env, origin: string | null): boolean {
  if (origin === null) return true;
  if (allowedOrigins(env).includes(origin)) return true;
  if (LOCALHOST_RE.test(origin)) return true;
  return origin.endsWith(".economicsconferences-app.workers.dev");
}
function corsHeaders(env: Env, origin: string | null): Record<string, string> {
  const h: Record<string, string> = {
    Vary: "Origin",
    "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-cron-secret",
    "Access-Control-Allow-Methods": "GET, POST, PATCH, OPTIONS",
  };
  if (origin && originAllowed(env, origin)) h["Access-Control-Allow-Origin"] = origin;
  return h;
}
function json(env: Env, body: unknown, status = 200, origin: string | null = null, extra: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders(env, origin), "Content-Type": "application/json", ...extra },
  });
}
function forbidden(env: Env, req: Request): Response | null {
  const origin = req.headers.get("Origin");
  if (originAllowed(env, origin)) return null;
  return json(env, { error: "origin_not_allowed" }, 403, origin);
}
function preflight(env: Env, req: Request): Response | null {
  if (req.method !== "OPTIONS") return null;
  return new Response("ok", { headers: corsHeaders(env, req.headers.get("Origin")) });
}
function clientIp(req: Request): string {
  return req.headers.get("cf-connecting-ip") ?? req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ?? "unknown";
}
function publicSiteUrl(env: Env): string {
  return (env.PUBLIC_SITE_URL ?? "").replace(/\/$/, "");
}
function apiBase(req: Request, env: Env): string {
  const u = new URL(req.url);
  return `${u.protocol}//${u.host}`;
}
function randomToken(prefix: string): string {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return `${prefix}${btoa(s).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "")}`;
}
function maskEmail(email: string): string {
  const [local, domain] = email.split("@");
  if (!domain) return "***";
  const shown = local.slice(0, 2);
  return `${shown}${"*".repeat(Math.max(1, local.length - shown.length))}@${domain}`;
}
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const TOKEN_RE = /^[A-Za-z0-9_-]{8,256}$/;
function parseList(value: unknown): string[] {
  if (Array.isArray(value)) return value.filter((v): v is string => typeof v === "string");
  if (typeof value === "string" && value.trim()) {
    try {
      const parsed = JSON.parse(value);
      if (Array.isArray(parsed)) return parsed.filter((v): v is string => typeof v === "string");
    } catch { /* ignore */ }
    if (value.startsWith("{")) {
      // Postgres array literal fallback e.g. {J,A}
      return value.replace(/^\{|\}$/g, "").split(",").map((s) => s.replace(/^"|"$/g, "")).filter(Boolean);
    }
  }
  return [];
}
function letterList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return [...new Set(value.filter((v): v is string => typeof v === "string").map((v) => v.trim().toUpperCase()).filter((v) => /^[A-Z]$/.test(v)))];
}
function idList(value: unknown, max = 100): string[] {
  if (!Array.isArray(value)) return [];
  return [...new Set(value.filter((v): v is string => typeof v === "string").map((v) => v.trim()).filter((v) => v.length > 0 && v.length <= 100))].slice(0, max);
}

// ── email / Turnstile ───────────────────────────────────────────────────────
function devEmailMode(env: Env): boolean {
  // DEV_EMAIL_MODE is a local-development convenience only: in production we
  // must never silently log an email and return success. If Resend is not
  // configured in production, callers get an explicit `email_failed` error.
  if (env.DEV_EMAIL_MODE === "0") return false;
  const site = (env.PUBLIC_SITE_URL ?? "").toLowerCase();
  return site.includes("localhost") || site.includes("127.0.0.1");
}
function logEmail(email: { to: string; subject: string; text?: string }): void {
  const link = email.text?.match(/https?:\/\/\S+/)?.[0] ?? "";
  console.info(`[dev-email] to=${email.to} subject="${email.subject}"${link ? ` link=${link}` : ""}`);
}
type Email = { to: string; subject: string; html: string; text?: string; headers?: Record<string, string>; reply_to?: string };
async function sendEmail(env: Env, email: Email): Promise<void> {
  if (devEmailMode(env)) { logEmail(email); return; }
  const key = env.RESEND_API_KEY;
  const from = env.EMAIL_FROM;
  if (!key || !from) {
    throw new Error("RESEND_API_KEY and EMAIL_FROM are not configured");
  }
  const res = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
    body: JSON.stringify({ from, reply_to: env.ADMIN_EMAIL ?? undefined, ...email }),
  });
  if (!res.ok) throw new Error(`Resend error ${res.status}: ${await res.text()}`);
}
async function sendEmailBatch(env: Env, emails: Email[]): Promise<void> {
  if (devEmailMode(env)) { for (const e of emails) logEmail(e); return; }
  const key = env.RESEND_API_KEY;
  const from = env.EMAIL_FROM;
  if (!key || !from) {
    throw new Error("RESEND_API_KEY and EMAIL_FROM are not configured");
  }
  for (let i = 0; i < emails.length; i += 100) {
    const chunk = emails.slice(i, i + 100);
    const res = await fetch("https://api.resend.com/emails/batch", {
      method: "POST",
      headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
      body: JSON.stringify(chunk.map((e) => ({ from, ...e }))),
    });
    if (!res.ok) throw new Error(`Resend batch error ${res.status}: ${await res.text()}`);
  }
}
async function verifyTurnstile(env: Env, token: string | undefined, ip?: string): Promise<boolean> {
  const secret = env.TURNSTILE_SECRET;
  if (!secret) return true;
  if (!token) return false;
  const body = new URLSearchParams({ secret, response: token });
  if (ip) body.set("remoteip", ip);
  const res = await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify", { method: "POST", body });
  const data = (await res.json()) as { success?: boolean };
  return data.success === true;
}
function escapeHtml(value: string): string {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;").replaceAll("'", "&#39;");
}

/** Map newsletter preferences to the Supabase subscriber columns (new + legacy). */
function prefPatch(prefs: Partial<NewsletterPreferences>): Record<string, unknown> {
  const patch: Record<string, unknown> = {};
  if (prefs.jel_codes !== undefined) {
    patch.jel_codes = prefs.jel_codes;
    patch.jel_letters = prefs.jel_codes.filter((code) => /^[A-Z]$/.test(code)).slice(0, 1);
  }
  if (prefs.institution_slugs !== undefined) {
    patch.institution_slugs = prefs.institution_slugs;
    patch.institution_ids = prefs.institution_slugs.slice(0, 1);
  }
  if (prefs.conference_slugs !== undefined) patch.conference_slugs = prefs.conference_slugs;
  if (prefs.author_queries !== undefined) patch.author_queries = prefs.author_queries;
  if (prefs.keywords !== undefined) patch.keywords = prefs.keywords;
  if (prefs.cadence !== undefined) patch.cadence = prefs.cadence;
  return patch;
}

function preferencesSnapshot(sub: { email: string; status: string; unsubscribed_at: string | null }, prefs: NewsletterPreferences, unsub = false) {
  return {
    email_masked: maskEmail(sub.email),
    verified: sub.status === "confirmed",
    unsubscribed: unsub || Boolean(sub.unsubscribed_at) || sub.status === "unsubscribed",
    ...prefs,
    // Back-compat for older clients that still read these names.
    jel_letters: prefs.jel_codes.filter((code) => /^[A-Z]$/.test(code)),
    institutions: prefs.institution_slugs.map((slug) => ({ id: slug, name: humanizeSlug(slug) })),
  };
}

// ── Alerts helpers (Supabase PostgREST) ─────────────────────────────────────
async function allowRequest(env: Env, key: string, limit: number): Promise<boolean> {
  const windowStart = new Date(Math.floor(Date.now() / 60_000) * 60_000).toISOString();
  const bucket = `${key}:${windowStart}`;
  try {
    const count = await bumpRateLimit(env, bucket, windowStart);
    return count === null ? true : count <= limit;
  } catch {
    return true; // fail open like the original limiter
  }
}
async function validInstitutionIds(env: Env, ids: string[]): Promise<string[]> {
  if (!ids.length) return [];
  const ph = ids.map(() => "?").join(", ");
  try {
    const { results } = await env.DB_CORPUS.prepare(`SELECT institution_id FROM institution WHERE institution_id IN (${ph})`).bind(...ids).all<{ institution_id: string }>();
    const known = new Set((results ?? []).map((r) => r.institution_id));
    return ids.filter((id) => known.has(id));
  } catch (err) {
    // Keep signup working even when the corpus D1 is unavailable/quota-limited.
    console.error("institution validation failed; accepting submitted ids", err);
    return ids;
  }
}
async function institutionNames(env: Env, ids: string[]): Promise<string[]> {
  if (!ids.length) return [];
  const ph = ids.map(() => "?").join(", ");
  try {
    const { results } = await env.DB_CORPUS.prepare(`SELECT canonical_name FROM institution WHERE institution_id IN (${ph})`).bind(...ids).all<{ canonical_name: string }>();
    return (results ?? []).map((r) => r.canonical_name);
  } catch (err) {
    console.error("institution name lookup failed", err);
    return [];
  }
}
async function institutionDetails(env: Env, ids: string[]): Promise<{ id: string; name: string }[]> {
  if (!ids.length) return [];
  const ph = ids.map(() => "?").join(", ");
  try {
    const { results } = await env.DB_CORPUS.prepare(`SELECT institution_id, canonical_name FROM institution WHERE institution_id IN (${ph})`).bind(...ids).all<{ institution_id: string; canonical_name: string }>();
    const byId = new Map((results ?? []).map((r) => [r.institution_id, r.canonical_name]));
    return ids.map((id) => ({ id, name: byId.get(id) ?? id }));
  } catch (err) {
    console.error("institution details lookup failed", err);
    return ids.map((id) => ({ id, name: id }));
  }
}

/** Full conference series names for stored series/edition slugs (email summaries). */
async function conferenceNameMap(env: Env, ids: string[]): Promise<Record<string, string>> {
  const unique = [...new Set(ids.map((id) => id.trim().toLowerCase()).filter(Boolean))];
  const out: Record<string, string> = {};
  if (!unique.length) return out;
  try {
    const { results } = await env.DB_CORPUS.prepare("SELECT series_id, name FROM series").all<{ series_id: string; name: string }>();
    const bySeries = new Map((results ?? []).map((row) => [row.series_id.toLowerCase(), row.name]));
    const missing: string[] = [];
    for (const id of unique) {
      const direct = bySeries.get(id);
      if (direct) out[id] = direct;
      else missing.push(id);
    }
    if (missing.length) {
      // Older saved rows may carry an edition_id (e.g. eea-2026) instead of a series_id.
      const { results: editions } = await env.DB_CORPUS.prepare(
        "SELECT edition_id, series_id FROM edition WHERE lower(edition_id) IN (" + missing.map(() => "?").join(", ") + ")",
      ).bind(...missing).all<{ edition_id: string; series_id: string }>();
      for (const row of editions ?? []) {
        const name = bySeries.get(row.series_id.toLowerCase());
        if (name) out[row.edition_id.toLowerCase()] = name;
      }
      for (const id of missing) {
        if (out[id]) continue;
        const stripped = id.replace(/-(19|20)\d{2}$/, "");
        const name = bySeries.get(stripped);
        if (name) out[id] = name;
      }
    }
  } catch (err) {
    console.error("conference name lookup failed", err);
  }
  return out;
}

// ── alerts functions ────────────────────────────────────────────────────────
async function subscribeAlert(env: Env, req: Request): Promise<Response> {
  const blocked = forbidden(env, req); if (blocked) return blocked;
  const early = preflight(env, req); if (early) return early;
  const origin = req.headers.get("Origin");
  if (req.method !== "POST") return json(env, { error: "method_not_allowed" }, 405, origin);
  let body: Record<string, any>;
  try { body = await req.json(); } catch { return json(env, { error: "invalid_json" }, 400, origin); }
  if (body.website) return json(env, { ok: true }, 200, origin);
  const email = String(body.email ?? "").trim().toLowerCase();
  if (!EMAIL_RE.test(email) || email.length > 320) return json(env, { error: "invalid_email" }, 400, origin);
  const ip = clientIp(req);
  if (!(await verifyTurnstile(env, body.turnstile_token, ip))) return json(env, { error: "turnstile_failed" }, 403, origin);
  const [ipOk, emailOk] = await Promise.all([allowRequest(env, `subscribe:ip:${ip}`, 5), allowRequest(env, `subscribe:email:${email}`, 3)]);
  if (!ipOk || !emailOk) return json(env, { error: "rate_limited", retry_after: 60 }, 429, origin);

  const sourcePage = String(body.source_page ?? "").trim().slice(0, 200) || null;
  const contextLabel = String(body.context_label ?? "").trim().slice(0, 200);
  const incoming = normalizePreferences(body);
  // Nothing selected means the general Frontier Digest (all economics).
  if (!hasSelection(incoming)) incoming.jel_codes = [ALL_JEL];

  const token = randomToken("rg_");
  const expires = new Date(Date.now() + 30 * 86400000).toISOString();
  let existing;
  try {
    existing = await findSubscriberByEmail(env, email);
  } catch (err) {
    console.error("subscriber lookup failed", err);
    return json(env, { error: "lookup_failed" }, 500, origin);
  }
  const merged = existing
    ? mergePreferences(existing as unknown as Record<string, unknown>, incoming)
    : incoming;
  let manageToken: string;
  try {
    if (existing) {
      manageToken = existing.manage_token ?? randomToken("mg_");
      await updateSubscriber(env, existing.id, {
        ...prefPatch(merged),
        status: existing.status === "confirmed" ? "confirmed" : "pending",
        token,
        token_expires_at: expires,
        source_page: sourcePage,
        manage_token: manageToken,
        unsubscribed_at: null,
      });
    } else {
      manageToken = randomToken("mg_");
      const id = crypto.randomUUID();
      await insertSubscriber(env, {
        id,
        email,
        status: "pending",
        token,
        token_expires_at: expires,
        ...prefPatch(merged),
        manage_token: manageToken,
        source_page: sourcePage,
      });
    }
  } catch (err) {
    console.error("subscriber save failed", err);
    return json(env, { error: existing ? "update_failed" : "insert_failed" }, 500, origin);
  }
  const base = apiBase(req, env);
  const confirmUrl = `${base}/functions/v1/manage-alert?action=confirm&token=${encodeURIComponent(token)}`;
  const unsubUrl = `${base}/functions/v1/manage-alert?action=unsubscribe&token=${encodeURIComponent(token)}`;
  const site = publicSiteUrl(env);
  try {
    const conferenceLabels = await conferenceNameMap(env, merged.conference_slugs);
    const mail = renderConfirmationEmail({
      site,
      confirmUrl,
      unsubscribeUrl: unsubUrl,
      contextLabel,
      preferences: merged,
      conferenceLabels,
    });
    await sendEmail(env, {
      to: email,
      subject: mail.subject,
      html: mail.html,
      text: mail.text,
      headers: { "List-Unsubscribe": `<${unsubUrl}>`, "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" },
    });
  } catch (err) {
    console.error("confirmation email failed", err);
    return json(env, { error: "email_failed" }, 502, origin);
  }
  return json(env, {
    ok: true,
    manage_token: manageToken,
    status: existing?.status === "confirmed" ? "confirmed" : "pending",
    preferences: merged,
  }, 200, origin);
}

async function alertsPreferences(env: Env, req: Request): Promise<Response> {
  const blocked = forbidden(env, req); if (blocked) return blocked;
  const early = preflight(env, req); if (early) return early;
  const origin = req.headers.get("Origin");
  if (req.method !== "GET" && req.method !== "PATCH") return json(env, { error: "method_not_allowed" }, 405, origin);
  let token = "";
  let body: Record<string, any> = {};
  if (req.method === "PATCH") {
    try { body = await req.json(); } catch { return json(env, { error: "invalid_json" }, 400, origin); }
    token = String(body.token ?? "").trim();
  } else {
    token = (new URL(req.url).searchParams.get("token") ?? "").trim();
  }
  if (!token) return json(env, { error: "missing_token" }, 400, origin);
  const ip = clientIp(req);
  const [tokenOk, ipOk] = await Promise.all([allowRequest(env, `prefs:token:${token}`, 30), allowRequest(env, `prefs:ip:${ip}`, 60)]);
  if (!tokenOk || !ipOk) return json(env, { error: "rate_limited", retry_after: 60 }, 429, origin);
  const sub = await findSubscriberByManageToken(env, token);
  if (!sub) return json(env, { error: "invalid_token" }, 404, origin);
  const current = normalizePreferences(sub as unknown as Record<string, unknown>);
  if (req.method === "GET") {
    return json(env, preferencesSnapshot(sub, current), 200, origin);
  }
  if (body.unsubscribe) {
    const now = new Date().toISOString();
    await updateSubscriber(env, sub.id, { status: "unsubscribed", unsubscribed_at: now });
    return json(env, { ok: true, unsubscribed: true }, 200, origin);
  }
  const patch = normalizePreferencesPatch(body);
  const merged: NewsletterPreferences = { ...current, ...patch };
  if (!hasSelection(merged)) merged.jel_codes = [ALL_JEL];
  const update: Record<string, unknown> = { ...prefPatch(merged) };
  await updateSubscriber(env, sub.id, update);
  return json(env, preferencesSnapshot(sub, merged), 200, origin);
}

async function manageAlert(env: Env, req: Request): Promise<Response> {
  const origin = req.headers.get("Origin");
  const url = new URL(req.url);
  const action = url.searchParams.get("action");
  const token = url.searchParams.get("token");
  const site = publicSiteUrl(env);
  const errPage = (msg: string, status = 400) => new Response(
    `<!doctype html><meta charset="utf-8"><title>EconConf alerts</title><body style="font-family:system-ui;max-width:40rem;margin:4rem auto"><h1>${msg}</h1><p>If this keeps happening, reply to any EconConf email.</p></body>`,
    { status, headers: { ...corsHeaders(env, origin), "Content-Type": "text/html; charset=utf-8" } },
  );
  if (!token) return errPage("Missing token");
  if (action !== "confirm" && action !== "unsubscribe") return errPage("Unknown action");
  const sub = action === "confirm"
    ? await findSubscriberByToken(env, token)
    : await findSubscriberByAnyToken(env, token);
  if (!sub) return errPage("This link is invalid or has expired");
  if (action === "unsubscribe") {
    const now = new Date().toISOString();
    await updateSubscriber(env, sub.id, { status: "unsubscribed", unsubscribed_at: now });
    const target = `${site}/unsubscribed`;
    return new Response(null, { status: 302, headers: { ...corsHeaders(env, origin), Location: target } });
  }
  const manageToken = sub.manage_token ?? `mg_${crypto.randomUUID().replaceAll("-", "")}`;
  const wasConfirmed = sub.status === "confirmed";
  await updateSubscriber(env, sub.id, {
    status: "confirmed",
    confirmed_at: new Date().toISOString(),
    unsubscribed_at: null,
    manage_token: manageToken,
  });
  if (!wasConfirmed) {
    const unsubUrl = `${apiBase(req, env)}/functions/v1/manage-alert?action=unsubscribe&token=${encodeURIComponent(token)}`;
    const prefsUrl = `${site}/preferences?token=${encodeURIComponent(manageToken)}`;
    const prefs = normalizePreferences(sub as unknown as Record<string, unknown>);
    try {
      const conferenceLabels = await conferenceNameMap(env, prefs.conference_slugs);
      const mail = renderWelcomeEmail({
        site,
        preferencesUrl: prefsUrl,
        unsubscribeUrl: unsubUrl,
        preferences: prefs,
        email: String(sub.email),
        conferenceLabels,
      });
      await sendEmail(env, {
        to: String(sub.email),
        subject: mail.subject,
        html: mail.html,
        text: mail.text,
        headers: { "List-Unsubscribe": `<${unsubUrl}>`, "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" },
      });
    } catch (err) { console.error("welcome email failed", err); }
  }
  return new Response(null, { status: 302, headers: { ...corsHeaders(env, origin), Location: `${site}/preferences?token=${encodeURIComponent(manageToken)}&verified=1` } });
}

async function submitCorrection(env: Env, req: Request): Promise<Response> {
  const blocked = forbidden(env, req); if (blocked) return blocked;
  const early = preflight(env, req); if (early) return early;
  const origin = req.headers.get("Origin");
  if (req.method !== "POST") return json(env, { error: "method_not_allowed" }, 405, origin);
  let body: Record<string, any>;
  try { body = await req.json(); } catch { return json(env, { error: "invalid_json" }, 400, origin); }
  if (body.website) return json(env, { ok: true }, 200, origin);
  const TYPES = new Set(["missing", "incorrect", "opt_out", "other"]);
  const type = String(body.type ?? "").trim();
  const entityRef = String(body.entity_ref ?? "").trim();
  const email = String(body.email ?? "").trim().toLowerCase();
  const message = String(body.message ?? "").trim();
  if (!TYPES.has(type)) return json(env, { error: "invalid_type" }, 400, origin);
  if (!entityRef || entityRef.length > 500) return json(env, { error: "invalid_entity" }, 400, origin);
  if (!EMAIL_RE.test(email) || email.length > 320) return json(env, { error: "invalid_email" }, 400, origin);
  if (message.length < 5 || message.length > 4000) return json(env, { error: "invalid_message" }, 400, origin);
  const ip = clientIp(req);
  if (!(await verifyTurnstile(env, body.turnstile_token, ip))) return json(env, { error: "turnstile_failed" }, 403, origin);
  const [ipOk, emailOk] = await Promise.all([allowRequest(env, `correction:ip:${ip}`, 3), allowRequest(env, `correction:email:${email}`, 2)]);
  if (!ipOk || !emailOk) return json(env, { error: "rate_limited", retry_after: 60 }, 429, origin);
  const id = crypto.randomUUID();
  await insertCorrectionRequest(env, {
    id,
    type,
    entity_ref: entityRef,
    requester_email: email,
    message,
  });
  const admin = env.ADMIN_EMAIL;
  const site = publicSiteUrl(env);
  if (admin) {
    try {
      await sendEmail(env, {
        to: admin,
        subject: `[EconConf correction] ${type} · ${entityRef.slice(0, 60)}`,
        html: `<h2>New correction request</h2><p><strong>Type:</strong> ${escapeHtml(type)}<br><strong>Entity:</strong> ${escapeHtml(entityRef)}<br><strong>From:</strong> ${escapeHtml(email)}<br><strong>Id:</strong> ${id}</p><pre style="white-space:pre-wrap">${escapeHtml(message)}</pre><p><a href="${site}/">Open EconConf</a></p>`,
        text: `New correction request (${type}) for ${entityRef} from ${email}\nId: ${id}\n\n${message}`,
        reply_to: email,
      });
    } catch (err) { console.error("admin notification failed", err); }
  }
  return json(env, { ok: true, id }, 200, origin);
}

// ── deadline reminders (HTTP + cron scheduled) ──────────────────────────────
async function deadlineReminders(env: Env, req: Request): Promise<Response> {
  const origin = req.headers.get("Origin");
  if (req.method !== "POST") return json(env, { error: "method_not_allowed" }, 405, origin);
  const secret = env.CRON_SECRET;
  const header = req.headers.get("x-cron-secret") ?? req.headers.get("authorization")?.replace(/^Bearer\s+/i, "");
  if (!secret || header !== secret) return json(env, { error: "unauthorized" }, 401, origin);
  const result = await runDeadlineReminders(env);
  return json(env, result, result.error ? 500 : 200, origin);
}

async function runDeadlineReminders(env: Env): Promise<Record<string, any>> {
  const target = new Date(Date.now() + 14 * 86_400_000).toISOString().slice(0, 10);
  const { results: editions } = await env.DB_CORPUS.prepare(
    "SELECT edition_id, series_id, year, city, country, cfp_deadline, start_date FROM edition WHERE cfp_deadline = ? AND status <> 'gone'",
  ).bind(target).all<Record<string, any>>();
  const subscribers = await listConfirmedSubscribers(env);
  if (!editions?.length || !subscribers?.length) return { ok: true, target, editions: editions?.length ?? 0, sent: 0 };
  const { results: seriesRows } = await env.DB_CORPUS.prepare("SELECT series_id, name, short_name FROM series").all<Record<string, any>>();
  const seriesMap = new Map((seriesRows ?? []).map((s) => [s.series_id, s]));
  let signals: any[] = [];
  try {
    const rpc = await callRpc(env.DB_CORPUS as never, "get_alert_signals", { p_target_date: target });
    signals = Array.isArray(rpc) ? (rpc as any[]) : [];
  } catch { signals = []; }
  const signalByEdition = new Map(signals.map((s) => [s.edition_id, s]));
  const emails: { recipient: any; edition: any; jelCodes: string[] }[] = [];
  for (const edition of editions) {
    const signal = signalByEdition.get(edition.edition_id);
    const instSet = new Set<string>(signal?.institution_ids ?? []);
    const jelSet = new Set<string>(signal?.jel_letters ?? []);
    for (const recipient of subscribers) {
      const followedInst = [
        ...parseList(recipient.institution_slugs),
        ...parseList(recipient.institution_ids),
      ];
      const followedLetters = [
        ...new Set([
          ...parseList(recipient.jel_letters),
          ...parseList(recipient.jel_codes)
            .filter((code) => code !== ALL_JEL)
            .map((code) => code.slice(0, 1)),
        ]),
      ];
      const match = followedInst.some((id) => instSet.has(id)) || followedLetters.some((l) => jelSet.has(l));
      if (match) emails.push({ recipient, edition, jelCodes: [...jelSet] });
    }
  }
  if (emails.length > 2000) emails.length = 2000;
  const claimed: { id: number; index: number }[] = [];
  for (let i = 0; i < emails.length; i += 1) {
    const { recipient, edition } = emails[i];
    try {
      const row = await claimAlertLog(env, {
        subscriber_id: recipient.id,
        conference_id: edition.series_id,
        cycle_year: edition.year,
      });
      if (row) claimed.push({ id: row.id, index: i });
    } catch { /* ignore */ }
  }
  const site = publicSiteUrl(env);
  const base = site || "https://econwip.eu";
  const emailsToSend: Email[] = claimed.map(({ index }) => {
    const { recipient, edition } = emails[index];
    const se = seriesMap.get(edition.series_id);
    const name = se?.name ?? edition.series_id;
    const where = [edition.city, edition.country].filter(Boolean).join(", ");
    const unsubUrl = `${base}/api/alerts/verify?token=${encodeURIComponent(recipient.token)}`;
    const conferenceUrl = `${base}/conferences/${edition.series_id}/${edition.year}`;
    return {
      to: recipient.email,
      subject: `14 days left: ${se?.short_name ?? edition.series_id} ${edition.year}`,
      html: `<h2>${name} ${edition.year}</h2><p>The submission deadline is <strong>${edition.cfp_deadline}</strong> (14 days away).</p>
        ${where ? `<p>${where}</p>` : ""}<p><a href="${conferenceUrl}">See the conference page</a></p>
        <p style="color:#666;font-size:12px"><a href="${unsubUrl}">Unsubscribe</a></p>`,
      text: `${name} ${edition.year}: submission deadline ${edition.cfp_deadline} (14 days). ${conferenceUrl}\nUnsubscribe: ${unsubUrl}`,
    };
  });
  try {
    if (emailsToSend.length) await sendEmailBatch(env, emailsToSend);
  } catch (err) {
    console.error("batch send failed; releasing claims", err);
    const ids = claimed.map((c) => c.id);
    if (ids.length) await deleteAlertLogs(env, ids).catch(() => undefined);
    return { error: "email_failed" };
  }
  return { ok: true, target, editions: editions.length, matched: emails.length, sent: claimed.length, skipped_duplicates: emails.length - claimed.length };
}

// ── OG / Wrapped cards (workers-og; Cache API) ──────────────────────────────
async function cachedPng(req: Request, ctx: Ctx, cacheKey: string, build: () => Promise<Response | null>): Promise<Response> {
  const url = new URL(req.url);
  const cache = (caches as unknown as { default: Cache }).default;
  const key = new Request(`${url.origin}${url.pathname}?${cacheKey}`, { method: "GET" });
  const hit = await cache.match(key);
  if (hit) return hit;
  const res = await build();
  if (!res || res.status !== 200) return res ?? new Response("not found", { status: 404 });
  const headers = new Headers(res.headers);
  headers.set("Cache-Control", CACHE_PNG);
  const finalRes = new Response(res.body, { status: res.status, headers });
  ctx.waitUntil(cache.put(key, finalRes.clone()));
  return finalRes;
}

async function ogImage(env: Env, req: Request, ctx: Ctx): Promise<Response> {
  const url = new URL(req.url);
  const type = url.searchParams.get("type") ?? "";
  const id = url.searchParams.get("id") ?? "";
  if (type === "site") return renderCard({
    kicker: "ECONOMICS WORK IN PROGRESS",
    title: "Economics conference papers & institutions, years before publication",
    stats: ["Papers, institutions, conferences and JEL topics from programme data", "Track frontier research and upcoming calls for papers"],
    accent: "#f8fafc",
  });
  if (!id) return new Response("missing id", { status: 400 });
  const card = await buildOgCard(env, type, id);
  if (!card) return new Response("not found", { status: 404 });
  return renderCard(card);
}
type Card = { kicker: string; title: string; stats: string[]; accent: string };
async function buildOgCard(env: Env, type: string, id: string): Promise<Card | null> {
  try {
    if (type === "inst") {
      const live = await liveSiteRpc<any>(env, "get_institution_page", { p_id: id });
      const page = live.hit ? live.data : await callRpc(env.DB_CORPUS as never, "get_institution_page", { p_id: id }) as any;
      const inst = page?.institution;
      if (!inst) return null;
      const topJel = (page?.jel_profile ?? []).filter((r: any) => r.jel_level2).sort((a: any, b: any) => b.papers - a.papers).slice(0, 4).map((r: any) => r.jel_level2);
      return {
        kicker: `INSTITUTION · ${inst.country ?? ""}`.trim(),
        title: inst.canonical_name,
        stats: [`${inst.papers} papers · ${inst.conferences} conferences`, topJel.length ? `Top JEL: ${topJel.join(", ")}` : ""].filter(Boolean),
        accent: "#3b82f6",
      };
    }
    if (type === "author") {
      const rows = await callRpc(env.DB_CORPUS as never, "get_author_appearances", { p_name: id, p_limit: 500 }) as any[];
      if (!rows?.length) return null;
      const institutions = [...new Set(rows.flatMap((r: any) => (r.institutions ? String(r.institutions).split("; ") : [])))].slice(0, 2);
      return {
        kicker: "AUTHOR",
        title: rows[0].author_name_raw,
        stats: [`${rows.length} paper${rows.length === 1 ? "" : "s"}`, institutions.length ? institutions.join(" · ") : ""].filter(Boolean),
        accent: "#b84a32",
      };
    }
    if (type === "conf") {
      const live = await liveSiteRpc<any>(env, "get_conference_page", { p_edition_id: id });
      const page = live.hit ? live.data : await callRpc(env.DB_CORPUS as never, "get_conference_page", { p_edition_id: id }) as any;
      if (!page) return null;
      const summary = page.summary;
      return {
        kicker: `${page.series?.short_name ?? page.edition.series_id} · ${page.edition.city ?? page.edition.country ?? ""}`.trim(),
        title: `${page.series?.name ?? page.edition.series_id} ${page.edition.year}`,
        stats: [`${summary?.papers ?? 0} papers · ${summary?.institutions ?? 0} institutions`, page.edition.city && page.edition.country ? `${page.edition.city}, ${page.edition.country}` : ""].filter(Boolean),
        accent: "#1a5fb4",
      };
    }
    if (type === "jel") {
      const code = String(id).trim().toUpperCase();
      if (!code) return null;
      // Use the slim v2 covering sort index for the count (previously this went
      // through the legacy search_papers COUNT which scanned ~5M rows per OG
      // card). Fall back to the legacy indexed JEL table if v2 is unavailable.
      let n = 0;
      if (env.DB_CORPUS_V2) {
        const v2 = env.DB_CORPUS_V2;
        if (code.length <= 2) {
          const upper = code.length === 1 ? String.fromCharCode(code.charCodeAt(0) + 1) : `${code[0]}${String.fromCharCode(code.charCodeAt(1) + 1)}`;
          const row = await v2.prepare("SELECT COUNT(*) AS n FROM paper_jel_sort WHERE jel_code >= ? AND jel_code < ?").bind(code, upper).first<{ n: number }>();
          n = Number(row?.n ?? 0);
        } else {
          const row = await v2.prepare("SELECT COUNT(*) AS n FROM paper_jel_sort WHERE jel_code = ?").bind(code).first<{ n: number }>();
          n = Number(row?.n ?? 0);
        }
      } else {
        const row = code.length === 3
          ? await env.DB_CORPUS.prepare("SELECT COUNT(*) AS n FROM mv_current_paper_jel WHERE code = ?").bind(code).first<{ n: number }>()
          : await env.DB_CORPUS.prepare("SELECT COUNT(*) AS n FROM mv_current_paper_jel WHERE code LIKE ?").bind(`${code}%`).first<{ n: number }>();
        n = Number(row?.n ?? 0);
      }
      if (!n) return null;
      return { kicker: `JEL ${code}`, title: `Economics papers in ${code}`, stats: [`${n} papers`, "Explore conferences, authors and institutions"], accent: "#0f766e" };
    }
    return null;
  } catch (err) {
    console.error("og-image build failed", err);
    throw err;
  }
}
function clampText(s: string, max: number): string { return s.length > max ? `${s.slice(0, max - 1)}…` : s; }

/**
 * Bump when the rendered card markup changes so cached PNGs are bypassed
 * without waiting for the 24h CDN TTL.
 */
const CARD_RENDERER_VERSION = "2";

type CardNode = { type: string; props: { style: Record<string, unknown>; children: unknown[] } };

/**
 * Build a satori element tree directly instead of an HTML string. workers-og's
 * HTMLRewriter text handler does not decode HTML entities, so passing escaped
 * HTML made "&amp;" show up literally on the card; element trees take plain
 * strings and sidestep escaping entirely.
 */
function node(type: string, style: Record<string, unknown>, ...children: unknown[]): CardNode {
  return { type, props: { style, children } };
}

async function renderCard(card: Card): Promise<Response> {
  const tree = node(
    "div",
    {
      display: "flex", flexDirection: "column", justifyContent: "space-between",
      width: 1200, height: 630, background: "#0b1220", color: "#f8fafc",
      padding: 64, boxSizing: "border-box", fontFamily: "sans-serif",
    },
    node(
      "div",
      { display: "flex", flexDirection: "column", gap: 16 },
      node("div", { display: "flex", fontSize: 24, letterSpacing: 2, color: card.accent }, clampText(card.kicker, 80)),
      node("div", { display: "flex", fontSize: 56, fontWeight: 700, lineHeight: 1.1 }, clampText(card.title, 120)),
    ),
    node(
      "div",
      { display: "flex", flexDirection: "column", gap: 14 },
      ...card.stats.map((s) => node("div", { display: "flex", fontSize: 28, color: "#cbd5e1" }, clampText(s, 120))),
      node("div", { display: "flex", fontSize: 22, color: "#94a3b8" }, "EconWIP · economics conference paper atlas"),
    ),
  );
  return new ImageResponse(tree as never, { width: 1200, height: 630 });
}

async function wrappedCard(env: Env, req: Request): Promise<Response> {
  const url = new URL(req.url);
  const series = (url.searchParams.get("series") ?? "").trim();
  const year = Number.parseInt(url.searchParams.get("year") ?? "", 10);
  if (!series || !Number.isFinite(year) || !/^[a-z0-9-]{1,40}$/i.test(series)) return new Response("missing or invalid series/year", { status: 400 });
  let data: any;
  try {
    // Prefer the live website's precomputed payload so the card matches the
    // page the visitor sees. The D1 snapshot is only a degraded fallback.
    const live = await liveSiteRpc<any>(env, "get_conference_wrapped", { p_series: series, p_year: year });
    data = live.hit
      ? live.data
      : await callRpc(env.DB_CORPUS as never, "get_conference_wrapped", { p_series: series, p_year: year });
  } catch (err) { console.error("wrapped-card data failed", err); return new Response("render failed", { status: 500 }); }
  if (!data) return new Response("not found", { status: 404 });
  const meta = data.meta;
  const summary = data.summary;
  const insts = data.top_institutions ?? [];
  const topics = data.top_topics ?? [];
  const tile = (value: string, label: string) =>
    node(
      "div",
      {
        display: "flex", flexDirection: "column", flex: 1, background: "#fff",
        border: "1px solid #e2ddd2", borderRadius: 12, padding: 20,
      },
      node("div", { display: "flex", fontSize: 36, fontWeight: 700, color: "#16233a" }, value),
      node("div", { display: "flex", fontSize: 16, color: "#5d6575", marginTop: 4 }, label),
    );
  const listRow = (label: string, value: string) =>
    node(
      "div",
      {
        display: "flex", justifyContent: "space-between", fontSize: 20,
        padding: "8px 0", borderBottom: "1px solid #e2ddd2",
      },
      node("div", { display: "flex" }, label),
      node("div", { display: "flex", color: "#b84a32", fontWeight: 600 }, value),
    );

  const tree = node(
    "div",
    {
      display: "flex", flexDirection: "column", width: 1200, height: 800,
      background: "#faf9f6", color: "#16233a", padding: 56,
      boxSizing: "border-box", fontFamily: "sans-serif",
    },
    node(
      "div",
      { display: "flex", flexDirection: "column" },
      node("div", { display: "flex", fontSize: 20, letterSpacing: 3, color: "#b84a32" }, `CONFERENCE WRAPPED · ${String(meta.year)}`),
      node("div", { display: "flex", fontSize: 46, fontWeight: 700, marginTop: 8 }, clampText(String(meta.title), 80)),
      node("div", { display: "flex", fontSize: 22, color: "#4b5565", marginTop: 8 }, [meta.host, meta.city_country, meta.date_label].filter(Boolean).join(" · ")),
    ),
    node(
      "div",
      { display: "flex", gap: 20, marginTop: 32 },
      tile(String(summary.paper_count), "Papers"),
      tile(String(summary.institution_count), "Institutions"),
      tile(String(summary.country_count), "Countries"),
      tile(summary.top3_country_share_pct != null ? `${summary.top3_country_share_pct}%` : "—", "Top-3 country share"),
    ),
    node(
      "div",
      { display: "flex", gap: 40, marginTop: 36, flex: 1 },
      node(
        "div",
        { display: "flex", flexDirection: "column", flex: 1 },
        node("div", { display: "flex", fontSize: 22, fontWeight: 600, marginBottom: 12 }, "Top institutions"),
        ...(insts.length
          ? insts.map((i: any, idx: number) =>
              listRow(`${idx + 1}. ${clampText(String(i.name), 34)}`, `${i.share_pct}%`))
          : [node("div", { display: "flex", color: "#5d6575" }, "—")]),
      ),
      node(
        "div",
        { display: "flex", flexDirection: "column", flex: 1 },
        node("div", { display: "flex", fontSize: 22, fontWeight: 600, marginBottom: 12 }, "Top topics"),
        ...(topics.length
          ? topics.map((t: any, idx: number) =>
              listRow(`${idx + 1}. ${String(t.jel_code)} ${clampText(String(t.name), 28)}`, String(t.papers)))
          : [node("div", { display: "flex", color: "#5d6575" }, "—")]),
      ),
    ),
    node(
      "div",
      { display: "flex", justifyContent: "space-between", marginTop: 24, fontSize: 18, color: "#5d6575" },
      node("div", { display: "flex" }, String(meta.short_url)),
      node("div", { display: "flex" }, "EconWIP"),
    ),
  );
  return new ImageResponse(tree as never, { width: 1200, height: 800 });
}

// ── Router ──────────────────────────────────────────────────────────────────
async function route(req: Request, env: Env, ctx: Ctx): Promise<Response> {
  const url = new URL(req.url);
  const path = url.pathname.replace(/\/+$/, "") || "/";
  if (path === "/health") {
    return json(env, {
      ok: true,
      service: "econ-conf-api",
      email: {
        configured: Boolean(env.RESEND_API_KEY && env.EMAIL_FROM),
        dev_log_only: devEmailMode(env),
        missing: (["RESEND_API_KEY", "EMAIL_FROM"] as const).filter((key) => !env[key]),
      },
    });
  }
  const early = preflight(env, req);
  if (early) return early;
  if (path === "/functions/v1/subscribe-alert") return subscribeAlert(env, req);
  if (path === "/functions/v1/alerts-preferences") return alertsPreferences(env, req);
  if (path === "/functions/v1/manage-alert") return manageAlert(env, req);
  if (path === "/functions/v1/send-deadline-reminders") return deadlineReminders(env, req);
  if (path === "/functions/v1/submit-correction") return submitCorrection(env, req);
  if (path === "/functions/v1/og-image") {
    const origin = req.headers.get("Origin");
    const blocked = forbidden(env, req); if (blocked) return blocked;
    const ck = `type=${url.searchParams.get("type") ?? ""}&id=${url.searchParams.get("id") ?? ""}&rv=${CARD_RENDERER_VERSION}`;
    const res = await cachedPng(req, ctx, ck, async () => {
      const r = await ogImage(env, req, ctx);
      if (origin) r.headers.set("Vary", "Origin");
      return r;
    });
    const headers = new Headers(res.headers);
    if (origin && originAllowed(env, origin)) headers.set("Access-Control-Allow-Origin", origin);
    return new Response(res.body, { status: res.status, headers });
  }
  if (path === "/functions/v1/wrapped-card") {
    const origin = req.headers.get("Origin");
    const blocked = forbidden(env, req); if (blocked) return blocked;
    // Include the render version and the caller's cache-buster (edition
    // `last_updated`) in the cache key so a fresh render is not shadowed by an
    // old CDN entry cached under the bare series/year.
    const r = (url.searchParams.get("r") ?? "").replace(/[^0-9A-Za-z._-]/g, "");
    const v = (url.searchParams.get("v") ?? "").replace(/[^0-9A-Za-z:+.%_-]/g, "");
    const ck = `series=${encodeURIComponent(url.searchParams.get("series") ?? "")}&year=${url.searchParams.get("year") ?? ""}&r=${r}&v=${v}&rv=${CARD_RENDERER_VERSION}`;
    const res = await cachedPng(req, ctx, ck, () => wrappedCard(env, req));
    const headers = new Headers(res.headers);
    if (origin && originAllowed(env, origin)) headers.set("Access-Control-Allow-Origin", origin);
    return new Response(res.body, { status: res.status, headers });
  }
  // Server-side service endpoints (used by econ-conf-web via service binding / internal calls).
  if (path === "/v1/rpc" && req.method === "POST") {
    // Optional internal read endpoint for service-binding calls. Paper-listing
    // RPCs use the slim v2 database so they never trigger legacy full scans.
    try {
      const body = await req.json() as { name?: string; args?: Record<string, any> };
      if (!body.name) return json(env, { error: "missing_name" }, 400);
      if (env.DB_CORPUS_V2 && (body.name === "search_papers" || body.name === "get_edition_papers" || body.name === "get_paper_authors_detail")) {
        const v2 = env.DB_CORPUS_V2 as never;
        const args = body.args ?? {};
        const data = body.name === "get_paper_authors_detail"
          ? await getPaperAuthorsDetailV2(v2, args)
          : await searchPapersV2(v2, args);
        return json(env, { data });
      }
      if (url.searchParams.get("measure") === "1") {
        const measured = await callRpcMeasured(env.DB_CORPUS as never, body.name, body.args ?? {});
        return json(env, measured, 200, null, { "Cache-Control": "no-store" });
      }
      const data = await callRpc(env.DB_CORPUS as never, body.name, body.args ?? {});
      return json(env, { data });
    } catch (err) {
      return json(env, { error: String(err) }, 500);
    }
  }
  return json(env, { error: "not_found" }, 404);
}

export default {
  async fetch(req: Request, env: Env, ctx: Ctx): Promise<Response> {
    try {
      return await route(req, env, ctx);
    } catch (err) {
      console.error("econ-conf-api error", err);
      return json(env, { error: "internal_error" }, 500, req.headers.get("Origin"));
    }
  },
  async scheduled(_event: ScheduledEvent, env: Env, _ctx: Ctx): Promise<void> {
    // Nightly cron = deadline reminders only. It reads the corpus and writes
    // alert_logs to Supabase; it intentionally performs ZERO D1 corpus writes,
    // so it can never consume the 100k/day D1 row-write allowance. (The large
    // Dec 14 legacy write count was the one-off initial seed load, run manually
    // through the budget-gated scripts under scripts/phase2, not this cron.)
    try {
      const result = await runDeadlineReminders(env);
      console.info("deadline reminders cron", JSON.stringify(result));
    } catch (err) {
      console.error("deadline reminders cron failed", err);
    }
  },
};
