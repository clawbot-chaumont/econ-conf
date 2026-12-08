// Service-role Supabase client. Only ever used inside Edge Functions; the key
// is injected by the Supabase runtime and never shipped to browsers.
import { createClient } from "npm:@supabase/supabase-js@2";

export function adminClient() {
  const url = Deno.env.get("SUPABASE_URL");
  const key = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!url || !key) {
    throw new Error("SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY must be set");
  }
  return createClient(url, key, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

export function publicSiteUrl(): string {
  return (Deno.env.get("PUBLIC_SITE_URL") ?? "").replace(/\/$/, "");
}

export function functionUrl(name: string): string {
  const base = (Deno.env.get("SUPABASE_URL") ?? "").replace(/\/$/, "");
  return `${base}/functions/v1/${name}`;
}
