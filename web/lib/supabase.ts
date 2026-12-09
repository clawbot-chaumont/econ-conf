import "server-only";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";

// Server-only Supabase client. All reads happen in server code (page components,
// route handlers, lib/data.ts) using the service-role key so the public `anon`
// role can be stripped of every grant — the browser never queries the database
// directly. The `import "server-only"` guard makes a client-bundle import a
// build error, so the service key can never ship to the browser.
let client: SupabaseClient | null = null;

export function supabase(): SupabaseClient {
  if (client) return client;
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  // Service key is read from a non-public var; it must NOT be prefixed with
  // NEXT_PUBLIC_ (that would inline it into the browser bundle).
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) {
    throw new Error(
      "NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY must be set (see .env.local.example)",
    );
  }
  client = createClient(url, key, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  return client;
}
