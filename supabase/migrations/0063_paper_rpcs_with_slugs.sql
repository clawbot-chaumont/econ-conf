-- ---------------------------------------------------------------------------
-- 0063_paper_rpcs_with_slugs — programme reads carry canonical slugs.
--
-- The paper RPCs emit `authors_detail` (jsonb) and a top-level row shape that
-- the programme renders. To link authors/institutions with their *canonical*
-- single-segment slug — without the page loading the whole entity index —
-- these functions enrich the payload from entity_slug_author /
-- entity_slug_institution (migration 0062), one indexed join per request.
--
-- Shapes stay backward compatible: existing fields are unchanged; we only add
--   - authors_detail[].slug            (author canonical slug)
--   - authors_detail[].institutions[].slug
--   - institution_slugs: {id: slug}    (top-level map on each row)
-- Consumers that don't read them are unaffected.
--
-- An entity absent from the slug tables (pre-backfill / brand-new) simply gets
-- no slug; the client falls back to the deterministic base slug (which the
-- /institution, /author routes resolve or 308 to canonical).
-- ---------------------------------------------------------------------------

-- Helper: fold an author raw name to its author_key (matches mv_author_summary).
CREATE OR REPLACE FUNCTION author_key_of(p_raw text)
RETURNS text
LANGUAGE sql IMMUTABLE
AS $$ SELECT lower(btrim(coalesce(p_raw, ''))) $$;

-- Recreate get_edition_papers with slug enrichment.
DROP FUNCTION IF EXISTS get_edition_papers(text, text, text[], text, int, int);

CREATE FUNCTION get_edition_papers(
    p_edition_id text,
    p_institution_id text DEFAULT NULL,
    p_jel_codes text[] DEFAULT NULL,
    p_q text DEFAULT NULL,
    p_limit int DEFAULT NULL,
    p_offset int DEFAULT 0
)
RETURNS TABLE (
    paper_id text, title text, edition_id text, series_id text, series_name text,
    year integer, session_name text, authors text, institutions text,
    institution_ids text[], jel_codes text[], total bigint, authors_detail jsonb,
    institution_slugs jsonb
)
LANGUAGE sql STABLE SECURITY INVOKER
SET search_path = public, extensions, pg_temp
AS $$
    WITH matched AS (
        SELECT r.*
        FROM mv_edition_paper_rows r
        WHERE r.edition_id = p_edition_id
          AND (p_institution_id IS NULL OR p_institution_id = ANY (r.institution_ids))
          AND (p_jel_codes IS NULL OR EXISTS (
                  SELECT 1 FROM unnest(p_jel_codes) c
                  WHERE EXISTS (
                      SELECT 1 FROM unnest(r.jel_codes) jc
                      WHERE jc = c
                         OR (length(c) = 2 AND left(jc, 2) = c)
                         OR (length(c) = 1 AND left(jc, 1) = c))))
          AND (p_q IS NULL OR trim(p_q) = ''
               OR r.title ILIKE '%' || p_q || '%'
               OR EXISTS (
                   SELECT 1 FROM paper_author a
                   WHERE a.paper_id = r.paper_id
                     AND a.author_name_raw ILIKE '%' || p_q || '%'
                     AND (a.role IS NULL OR a.role NOT IN ('discussant','chair','organizer'))))
    ),
    total AS (SELECT count(*)::bigint AS n FROM matched)
    SELECT
        m.paper_id, m.title, m.edition_id, m.series_id, m.series_name, m.year,
        m.session_name, m.authors, m.institutions, m.institution_ids, m.jel_codes,
        t.n AS total,
        (
            SELECT jsonb_agg(
                     (a - 'institutions')
                     || jsonb_build_object(
                          'slug', ea.slug,
                          'institutions', (
                              SELECT jsonb_agg(
                                       jsonb_build_object('id', inst->>'id', 'name', inst->>'name', 'slug', ei.slug)
                                       ORDER BY inst->>'name')
                              FROM jsonb_array_elements(a->'institutions') inst
                              LEFT JOIN entity_slug_institution ei ON ei.institution_id = inst->>'id'
                          )
                        )
                     ORDER BY (a->>'position')::int)
            FROM jsonb_array_elements(m.authors_detail) a
            LEFT JOIN entity_slug_author ea ON ea.author_key = author_key_of(a->>'name')
        ) AS authors_detail,
        (
            SELECT jsonb_object_agg(ids.id, ei.slug)
            FROM unnest(m.institution_ids) AS ids(id)
            JOIN entity_slug_institution ei ON ei.institution_id = ids.id
        ) AS institution_slugs
    FROM matched m
    CROSS JOIN total t
    ORDER BY m.year DESC, m.edition_id, m.title
    LIMIT greatest(1, least(coalesce(p_limit, 500), 500))
    OFFSET greatest(0, coalesce(p_offset, 0));
$$;
REVOKE ALL ON FUNCTION get_edition_papers(text, text, text[], text, int, int) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION get_edition_papers(text, text, text[], text, int, int) TO anon, authenticated;

-- Recreate get_edition_papers_compact (single jsonb) with the same enrichment.
DROP FUNCTION IF EXISTS get_edition_papers_compact(text, text, text[], text);

CREATE FUNCTION get_edition_papers_compact(
    p_edition_id text,
    p_institution_id text DEFAULT NULL,
    p_jel_codes text[] DEFAULT NULL,
    p_q text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE sql STABLE SECURITY INVOKER
SET search_path = public, extensions, pg_temp
AS $$
    WITH matched AS (
        SELECT r.*
        FROM mv_edition_paper_rows r
        WHERE r.edition_id = p_edition_id
          AND (p_institution_id IS NULL OR p_institution_id = ANY (r.institution_ids))
          AND (p_jel_codes IS NULL OR EXISTS (
                  SELECT 1 FROM unnest(p_jel_codes) c
                  WHERE EXISTS (
                      SELECT 1 FROM unnest(r.jel_codes) jc
                      WHERE jc = c
                         OR (length(c) = 2 AND left(jc, 2) = c)
                         OR (length(c) = 1 AND left(jc, 1) = c))))
          AND (p_q IS NULL OR trim(p_q) = ''
               OR r.title ILIKE '%' || p_q || '%'
               OR EXISTS (
                   SELECT 1 FROM paper_author a
                   WHERE a.paper_id = r.paper_id
                     AND a.author_name_raw ILIKE '%' || p_q || '%'
                     AND (a.role IS NULL OR a.role NOT IN ('discussant','chair','organizer'))))
    ),
    total AS (SELECT count(*)::bigint AS n FROM matched)
    SELECT jsonb_build_object(
        'total', (SELECT n FROM total),
        'papers', COALESCE((
            SELECT jsonb_agg(jsonb_build_object(
                'paper_id', m.paper_id, 'title', m.title, 'edition_id', m.edition_id,
                'series_id', m.series_id, 'series_name', m.series_name, 'year', m.year,
                'session_name', m.session_name, 'authors', m.authors,
                'institutions', m.institutions, 'institution_ids', m.institution_ids,
                'jel_codes', m.jel_codes,
                'institution_slugs', (
                    SELECT COALESCE(jsonb_object_agg(ids.id, ei.slug), '{}'::jsonb)
                    FROM unnest(m.institution_ids) AS ids(id)
                    JOIN entity_slug_institution ei ON ei.institution_id = ids.id
                ))
                ORDER BY m.year DESC, m.edition_id, m.title)
            FROM matched m), '[]'::jsonb)
    );
$$;
REVOKE ALL ON FUNCTION get_edition_papers_compact(text, text, text[], text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION get_edition_papers_compact(text, text, text[], text) TO anon, authenticated;

-- Recreate get_paper_authors_detail with slug enrichment (lazy per-window).
DROP FUNCTION IF EXISTS get_paper_authors_detail(text[]);

CREATE FUNCTION get_paper_authors_detail(p_paper_ids text[])
RETURNS jsonb
LANGUAGE sql STABLE SECURITY INVOKER
SET search_path = public, extensions, pg_temp
AS $$
    SELECT COALESCE(jsonb_object_agg(r.paper_id, enriched.detail), '{}'::jsonb)
    FROM mv_edition_paper_rows r
    CROSS JOIN LATERAL (
        SELECT COALESCE(jsonb_agg(
                   (a - 'institutions')
                   || jsonb_build_object(
                        'slug', ea.slug,
                        'institutions', (
                            SELECT jsonb_agg(
                                     jsonb_build_object('id', inst->>'id', 'name', inst->>'name', 'slug', ei.slug)
                                     ORDER BY inst->>'name')
                            FROM jsonb_array_elements(a->'institutions') inst
                            LEFT JOIN entity_slug_institution ei ON ei.institution_id = inst->>'id'
                        )
                      )
                   ORDER BY (a->>'position')::int), '[]'::jsonb) AS detail
        FROM jsonb_array_elements(r.authors_detail) a
        LEFT JOIN entity_slug_author ea ON ea.author_key = author_key_of(a->>'name')
    ) enriched
    WHERE r.paper_id = ANY (p_paper_ids);
$$;
REVOKE ALL ON FUNCTION get_paper_authors_detail(text[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION get_paper_authors_detail(text[]) TO anon, authenticated;

NOTIFY pgrst, 'reload schema';
