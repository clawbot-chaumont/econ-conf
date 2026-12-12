-- ---------------------------------------------------------------------------
-- 0070_get_paper_authors_detail_robust — tolerate sparse author rows.
--
-- Programme rows can carry an author without institutions (`institutions` is
-- json) or, defensively, a non-numeric position. 0069's rewrite fed
-- `jsonb_array_elements(a->'institutions')` directly, which raises
--   "cannot extract elements from a scalar"
-- when `institutions` is `null` — so the lazy author→institution enrichment
-- still failed for any paper that has an unaffiliated author (common in AEA).
--
-- Guard both: institutions default to `[]` unless they are an array, and a
-- non-numeric position sorts last. Same signature / return / grants.
-- ---------------------------------------------------------------------------

DROP FUNCTION IF EXISTS get_paper_authors_detail(text[]);
CREATE FUNCTION get_paper_authors_detail(p_paper_ids text[])
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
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
                            FROM jsonb_array_elements(
                                     CASE WHEN jsonb_typeof(a->'institutions') = 'array'
                                          THEN a->'institutions' ELSE '[]'::jsonb END) inst
                            LEFT JOIN entity_slug_institution ei ON ei.institution_id = inst->>'id'
                        )
                      )
                   ORDER BY (CASE WHEN (a->>'position') ~ '^-?[0-9]+$'
                                  THEN (a->>'position')::int END) NULLS LAST), '[]'::jsonb) AS detail
        FROM jsonb_array_elements(
                 CASE WHEN jsonb_typeof(r.authors_detail) = 'array'
                      THEN r.authors_detail ELSE '[]'::jsonb END) a
        LEFT JOIN entity_slug_author ea ON ea.author_key = author_key_of(a->>'name')
    ) enriched
    WHERE r.paper_id = ANY (p_paper_ids);
$$;
REVOKE ALL ON FUNCTION get_paper_authors_detail(text[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION get_paper_authors_detail(text[]) TO anon, authenticated;

NOTIFY pgrst, 'reload schema';
