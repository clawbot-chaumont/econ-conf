// Per-window rate limiting for the public Edge Functions, backed by the
// `rate_limits(bucket, window_start, count)` table. Used to throttle the two
// endpoints that can create rows and send email (subscribe-alert,
// submit-correction) so a solver farm or a leaked Turnstile token cannot turn
// the forms into an email/insert amplifier. Turnstile + honeypot stay the first
// line of defence; this is the durable, per-IP/per-key ceiling.
import type { SupabaseClient } from "npm:@supabase/supabase-js@2";

const WINDOW_SECONDS = 60;
const WINDOW_MS = WINDOW_SECONDS * 1000;

/** First client IP from x-forwarded-for, or "unknown". */
export function clientIp(req: Request): string {
  return req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "unknown";
}

/**
 * Increment the counter for `key` in the current fixed window and return whether
 * the request is allowed. Fails OPEN on a database error (a broken limiter must
 * not take the signup form down); the surrounding Turnstile check still applies.
 */
export async function allowRequest(
  sb: SupabaseClient,
  key: string,
  limit: number,
): Promise<boolean> {
  const windowStart = new Date(Math.floor(Date.now() / WINDOW_MS) * WINDOW_MS).toISOString();
  const bucket = `${key}:${windowStart}`;
  try {
    const { data, error } = await sb.rpc("bump_rate_limit", {
      p_bucket: bucket,
      p_window_start: windowStart,
    });
    if (error) return true;
    return typeof data === "number" ? data <= limit : true;
  } catch {
    return true;
  }
}
