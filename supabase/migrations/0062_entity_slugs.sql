-- ---------------------------------------------------------------------------
-- 0062_entity_slugs — persistent, canonical entity slugs.
--
-- Background: collision-aware single-segment URLs (/institution/<slug>,
-- /author/<slug>) used to be resolved in JavaScript by loading the *entire*
-- author (~24k rows) and institution (~2k rows) indexes on every request. That
-- made almost every page slow and, when collisions were resolved per-request,
-- emitted non-canonical <a href>s that 308-redirected (wasted crawl budget).
--
-- Fix: compute slugs ONCE in JS (lib/slug.ts is the single source of truth, so
-- URL shape never drifts) and persist them here. Pages, RPCs, the sitemap and
-- /api/suggest read the stored slug with a single indexed lookup — zero
-- per-request index building, zero redirecting internal links.
--
-- The `slug` is written by scripts/backfill_entity_slugs.ts (run after
-- refresh_analytics()). Until the first backfill runs the tables are empty and
-- callers fall back to the deterministic base slug (already the documented
-- fallback), so there is no 404 window.
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS entity_slug_author (
    author_key text PRIMARY KEY,          -- lower(btrim(author_name_raw))
    author_name_raw text NOT NULL,
    slug text NOT NULL,
    updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS entity_slug_author_slug ON entity_slug_author (slug);

CREATE TABLE IF NOT EXISTS entity_slug_institution (
    institution_id text PRIMARY KEY,
    slug text NOT NULL,
    updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS entity_slug_institution_slug ON entity_slug_institution (slug);

-- Slug is always derived from a stable, cosmetic key; the id/raw name is the
-- canonical lookup. Anon reaches these read-only through the Vercel server
-- (service role), matching how the rest of the corpus is read.
REVOKE ALL ON entity_slug_author FROM anon, authenticated;
REVOKE ALL ON entity_slug_institution FROM anon, authenticated;

-- Single-row lookups used by the /institution/[slug] and /author/[slug] routes
-- (SECURITY DEFINER so the anon-revoked tables are still readable through the
-- RPC, exactly like list_authors / other read helpers).

DROP FUNCTION IF EXISTS resolve_institution_slug(text);
CREATE FUNCTION resolve_institution_slug(p_slug text)
RETURNS TABLE (institution_id text, slug text)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
    SELECT s.institution_id, s.slug
    FROM entity_slug_institution s
    WHERE s.slug = lower(btrim(p_slug))
    LIMIT 1;
$$;
REVOKE ALL ON FUNCTION resolve_institution_slug(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION resolve_institution_slug(text) TO anon, authenticated;

DROP FUNCTION IF EXISTS resolve_author_slug(text);
CREATE FUNCTION resolve_author_slug(p_slug text)
RETURNS TABLE (author_name_raw text, author_key text, slug text)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
    SELECT s.author_name_raw, s.author_key, s.slug
    FROM entity_slug_author s
    WHERE s.slug = lower(btrim(p_slug))
    LIMIT 1;
$$;
REVOKE ALL ON FUNCTION resolve_author_slug(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION resolve_author_slug(text) TO anon, authenticated;

-- Bulk slug lookup for a set of ids / raw names (programme rows, sitemap,
-- suggest). Returns only what was asked for — never the whole index.
DROP FUNCTION IF EXISTS institution_slugs_for(text[]);
CREATE FUNCTION institution_slugs_for(p_ids text[])
RETURNS TABLE (institution_id text, slug text)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
    SELECT s.institution_id, s.slug
    FROM entity_slug_institution s
    WHERE s.institution_id = ANY (p_ids);
$$;
REVOKE ALL ON FUNCTION institution_slugs_for(text[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION institution_slugs_for(text[]) TO anon, authenticated;

DROP FUNCTION IF EXISTS author_slugs_for(text[]);
CREATE FUNCTION author_slugs_for(p_keys text[])
RETURNS TABLE (author_key text, slug text)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
    SELECT s.author_key, s.slug
    FROM entity_slug_author s
    WHERE s.author_key = ANY (p_keys);
$$;
REVOKE ALL ON FUNCTION author_slugs_for(text[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION author_slugs_for(text[]) TO anon, authenticated;

NOTIFY pgrst, 'reload schema';
