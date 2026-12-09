/** Canonical site origin, without a trailing slash. */
export const siteUrl = () =>
  (process.env.NEXT_PUBLIC_SITE_URL ?? "http://localhost:3000").replace(/\/$/, "");

/** Absolute URL for a deployed Supabase Edge Function. */
export const functionsUrl = (name: string) =>
  `${(process.env.NEXT_PUBLIC_SUPABASE_URL ?? "").replace(/\/$/, "")}/functions/v1/${name}`;

/**
 * Headers required to invoke an Edge Function from the browser.
 *
 * This is the ONLY place the public anon key is still used client-side. The
 * Supabase gateway requires a JWT `apikey` header even to reach Edge Functions.
 * The anon role has ALL table/view/RPC grants revoked (migration 0041), so this
 * key is "powerless" for the database — it can only reach the Edge Functions,
 * which validate their own inputs/secrets server-side. Reads never use it.
 */
export const functionsHeaders = (): Record<string, string> => {
  const key = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ?? "";
  return {
    "Content-Type": "application/json",
    apikey: key,
    Authorization: `Bearer ${key}`,
  };
};
