// Supabase (PostgREST) access for the private alerts tables:
// subscribers, alert_logs, correction_requests, rate_limits.
// Uses the service_role key, which is stored as a Cloudflare Worker secret.

export type AlertsEnv = {
  SUPABASE_URL?: string;
  SUPABASE_SERVICE_ROLE_KEY?: string;
};

const DEFAULT_SUPABASE_URL = "https://pqumpgxxspnevkpgjlvi.supabase.co";

function baseUrl(env: AlertsEnv): string {
  return (env.SUPABASE_URL ?? DEFAULT_SUPABASE_URL).replace(/\/+$/, "");
}

function serviceKey(env: AlertsEnv): string {
  const key = env.SUPABASE_SERVICE_ROLE_KEY;
  if (!key) throw new Error("SUPABASE_SERVICE_ROLE_KEY is not configured");
  return key;
}

async function request<T>(env: AlertsEnv, path: string, init: RequestInit = {}): Promise<T> {
  const key = serviceKey(env);
  const response = await fetch(`${baseUrl(env)}/rest/v1/${path}`, {
    ...init,
    headers: {
      apikey: key,
      Authorization: `Bearer ${key}`,
      "Content-Type": "application/json",
      ...(init.headers ?? {}),
    },
  });
  const text = await response.text();
  if (!response.ok) {
    throw new Error(`Supabase ${init.method ?? "GET"} ${path.split("?")[0]} failed (${response.status}): ${text.slice(0, 300)}`);
  }
  return (text ? JSON.parse(text) : null) as T;
}

const enc = (value: string) => encodeURIComponent(value);

export type SubscriberRow = {
  id: string;
  email: string;
  status: "pending" | "confirmed" | "unsubscribed";
  token: string;
  token_expires_at?: string;
  /* Legacy single-slot columns kept for backwards compatibility; the new
   * additive newsletter model lives in the *codes/slugs/... columns below. */
  institution_ids: string[] | null;
  jel_letters: string[] | null;
  /* Flexible additive newsletter preferences (migration 0076). */
  jel_codes: string[] | null;
  conference_slugs: string[] | null;
  institution_slugs: string[] | null;
  author_queries: string[] | null;
  keywords: string[] | null;
  cadence: string | null;
  manage_token: string | null;
  source_page?: string | null;
  created_at?: string;
  confirmed_at?: string | null;
  unsubscribed_at: string | null;
};

const SUBSCRIBER_COLUMNS =
  "id,email,status,token,token_expires_at,manage_token,source_page,created_at,confirmed_at,unsubscribed_at,institution_ids,jel_letters,jel_codes,conference_slugs,institution_slugs,author_queries,keywords,cadence";

export async function bumpRateLimit(
  env: AlertsEnv,
  bucket: string,
  windowStart: string,
): Promise<number | null> {
  const data = await request<number | null>(env, "rpc/bump_rate_limit", {
    method: "POST",
    body: JSON.stringify({ p_bucket: bucket, p_window_start: windowStart }),
  });
  return typeof data === "number" ? data : null;
}

export async function findSubscriberByEmail(
  env: AlertsEnv,
  email: string,
): Promise<SubscriberRow | null> {
  const rows = await request<SubscriberRow[]>(
    env,
    `subscribers?select=${SUBSCRIBER_COLUMNS}&email=ilike.${enc(email)}&limit=1`,
  );
  return rows?.[0] ?? null;
}

export async function insertSubscriber(
  env: AlertsEnv,
  row: Record<string, unknown>,
): Promise<void> {
  await request<null>(env, "subscribers", {
    method: "POST",
    headers: { Prefer: "return=minimal" },
    body: JSON.stringify(row),
  });
}

export async function updateSubscriber(
  env: AlertsEnv,
  id: string,
  patch: Record<string, unknown>,
): Promise<void> {
  await request<null>(env, `subscribers?id=eq.${enc(id)}`, {
    method: "PATCH",
    headers: { Prefer: "return=minimal" },
    body: JSON.stringify(patch),
  });
}

export async function findSubscriberByManageToken(
  env: AlertsEnv,
  token: string,
): Promise<SubscriberRow | null> {
  const rows = await request<SubscriberRow[]>(
    env,
    `subscribers?select=${SUBSCRIBER_COLUMNS}&manage_token=eq.${enc(token)}&limit=1`,
  );
  return rows?.[0] ?? null;
}

export async function findSubscriberByToken(
  env: AlertsEnv,
  token: string,
): Promise<SubscriberRow | null> {
  const rows = await request<SubscriberRow[]>(
    env,
    `subscribers?select=${SUBSCRIBER_COLUMNS}&token=eq.${enc(token)}&limit=1`,
  );
  return rows?.[0] ?? null;
}

export async function findSubscriberByAnyToken(
  env: AlertsEnv,
  token: string,
): Promise<Pick<SubscriberRow, "id" | "email" | "status" | "manage_token"> | null> {
  const value = enc(token);
  const rows = await request<Pick<SubscriberRow, "id" | "email" | "status" | "manage_token">[]>(
    env,
    `subscribers?select=id,email,status,manage_token&or=(manage_token.eq.${value},token.eq.${value})&limit=1`,
  );
  return rows?.[0] ?? null;
}

export async function insertCorrectionRequest(
  env: AlertsEnv,
  row: Record<string, unknown>,
): Promise<void> {
  await request<null>(env, "correction_requests", {
    method: "POST",
    headers: { Prefer: "return=minimal" },
    body: JSON.stringify(row),
  });
}

export async function listConfirmedSubscribers(env: AlertsEnv): Promise<SubscriberRow[]> {
  return (
    (await request<SubscriberRow[]>(
      env,
      `subscribers?select=${SUBSCRIBER_COLUMNS}&status=eq.confirmed&limit=50000`,
    )) ?? []
  );
}

export async function claimAlertLog(
  env: AlertsEnv,
  row: { subscriber_id: string; conference_id: string; cycle_year: number },
): Promise<{ id: number } | null> {
  const rows = await request<{ id: number }[]>(
    env,
    "alert_logs?on_conflict=subscriber_id,conference_id,cycle_year&select=id",
    {
      method: "POST",
      headers: { Prefer: "resolution=ignore-duplicates,return=representation" },
      body: JSON.stringify(row),
    },
  );
  return rows?.[0] ?? null;
}

export async function deleteAlertLogs(env: AlertsEnv, ids: number[]): Promise<void> {
  if (!ids.length) return;
  await request<null>(env, `alert_logs?id=in.(${ids.map((id) => Number(id)).join(",")})`, {
    method: "DELETE",
    headers: { Prefer: "return=minimal" },
  });
}
