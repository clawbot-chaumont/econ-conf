/** Canonical site origin, without a trailing slash. */
export const siteUrl = () =>
  (process.env.NEXT_PUBLIC_SITE_URL ?? "http://localhost:3000").replace(/\/$/, "");

/** Absolute URL for a deployed Supabase Edge Function. */
export const functionsUrl = (name: string) =>
  `${(process.env.NEXT_PUBLIC_SUPABASE_URL ?? "").replace(/\/$/, "")}/functions/v1/${name}`;

/**
 * Headers required to invoke an Edge Function from the browser. The anon key
 * is public (already shipped to the client) and satisfies the gateway JWT
 * check; each function still validates its own inputs and secrets.
 */
export const functionsHeaders = (): Record<string, string> => {
  const key = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ?? "";
  return {
    "Content-Type": "application/json",
    apikey: key,
    Authorization: `Bearer ${key}`,
  };
};
