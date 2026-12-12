/**
 * Backfill canonical entity slugs into Postgres (entity_slug_author /
 * entity_slug_institution, migration 0062).
 *
 * Why: the pages used to build the full author (~24k) and institution (~2k)
 * slug indexes in JavaScript on every request, which made every page slow. We
 * now compute them ONCE here — reusing lib/slug.ts so URL shape is identical to
 * what the routes already resolve — and persist them. Pages, RPCs, the sitemap
 * and /api/suggest then read a single indexed slug.
 *
 * Run AFTER refresh_analytics() (so author appearances / institution rows are
 * current), then POST /api/revalidate so the Next data cache picks up the new
 * slugs. Invoked by `make web-backfill-slugs` (or directly with node).
 *
 *   node --env-file=web/.env.local web/scripts/backfill_entity_slugs.ts
 */
import { createClient } from "@supabase/supabase-js";
import { assignSlugs, authorSlug, institutionShortId, institutionSlug, shortHash, slugify } from "../lib/slug.ts";

const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
if (!url || !key) {
  console.error("NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY must be set (web/.env.local).");
  process.exit(1);
}

const supabase = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });

/** Page a PostgREST table/RPC at 1000 rows (server max_rows) until exhausted. */
async function pageAll<T>(
  fetchPage: (from: number, to: number) => Promise<{ data: unknown; error: { message: string } | null }>,
): Promise<T[]> {
  const PAGE = 1000;
  const rows: T[] = [];
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await fetchPage(from, from + PAGE - 1);
    if (error) throw new Error(error.message);
    const page = (data ?? []) as T[];
    rows.push(...page);
    if (page.length < PAGE) break;
  }
  return rows;
}

async function backfillInstitutions() {
  const rows = await pageAll<{ institution_id: string; canonical_name: string; papers: number | null }>(
    async (from, to) =>
      await supabase
        .from("mv_institution_summary")
        .select("institution_id, canonical_name, papers")
        .order("institution_id")
        .range(from, to),
  );
  const slugs = assignSlugs(
    rows.map((row) => ({
      key: row.institution_id,
      base: institutionSlug(row.canonical_name),
      weight: Number(row.papers) || 0,
    })),
    institutionShortId,
  );
  const payload = rows.map((row) => ({
    institution_id: row.institution_id,
    slug: slugs.get(row.institution_id) ?? `${institutionSlug(row.canonical_name)}-${institutionShortId(row.institution_id)}`,
    updated_at: new Date().toISOString(),
  }));
  await upsert("entity_slug_institution", payload, "institution_id");
  console.log(`institutions: wrote ${payload.length} slugs`);
}

async function backfillAuthors() {
  const rows = await pageAll<{ author_name_raw: string; appearances: number | null }>(
    async (from, to) => await supabase.rpc("list_authors").range(from, to),
  );
  const slugs = assignSlugs(
    rows.map((row) => ({
      key: row.author_name_raw,
      base: authorSlug(row.author_name_raw),
      weight: Number(row.appearances) || 0,
    })),
    (raw) => shortHash(raw.toLowerCase().trim()),
  );
  const payload = rows.map((row) => ({
    author_key: row.author_name_raw.toLowerCase().trim(),
    author_name_raw: row.author_name_raw,
    slug: slugs.get(row.author_name_raw) ?? authorSlug(row.author_name_raw),
    updated_at: new Date().toISOString(),
  }));
  await upsert("entity_slug_author", payload, "author_key");
  console.log(`authors: wrote ${payload.length} slugs`);
}

async function upsert(table: string, rows: unknown[], onConflict: string) {
  const BATCH = 500;
  for (let i = 0; i < rows.length; i += BATCH) {
    const chunk = rows.slice(i, i + BATCH);
    const { error } = await supabase.from(table).upsert(chunk, { onConflict });
    if (error) throw new Error(`${table} upsert failed: ${error.message}`);
  }
}

// slugify is imported to keep the module graph identical to entitySlugs; it is
// used indirectly via assignSlugs' fallback. Reference it so the linter/types
// keep the import (some build targets tree-shake otherwise).
void slugify;

await backfillInstitutions();
await backfillAuthors();
console.log("entity slug backfill complete.");
