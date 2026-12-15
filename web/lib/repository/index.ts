import "server-only";
import { SupabaseRepository } from "./supabase";
import { D1Repository } from "./d1";
import type { DataRepository } from "./types";

export type { DataRepository } from "./types";

let cached: DataRepository | null = null;

/**
 * Select the server-side read repository from `DATA_BACKEND`
 * (`supabase` default, `d1` for Cloudflare D1 once Phase 1/2 lands).
 * Server-only: every caller gets the same singleton per Worker/Node process.
 */
export function getRepository(): DataRepository {
  if (cached) return cached;
  const backend = process.env.DATA_BACKEND?.trim().toLowerCase();
  cached = backend === "d1" ? new D1Repository() : new SupabaseRepository();
  return cached;
}

/** Convenience accessor with the same name as the old `supabase()` helper. */
export function repository(): DataRepository {
  return getRepository();
}
