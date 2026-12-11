-- ---------------------------------------------------------------------------
-- Precomputed, fully-enriched paper rows per edition.
--
-- search_papers() is correct but does per-row correlated subqueries (authors,
-- institutions, institution_ids, jel_codes, authors_detail) at query time. On a
-- cold cache /api/papers pays ~3 s per 500-row page for a large edition.
--
-- This materialized view stores the exact row shape the programme returns,
-- keyed by edition, so a full edition is one indexed scan. It is refreshed by
-- refresh_analytics() (see 0054) alongside the other mv_* views, so no
-- behaviour changes; only the read path gets faster. The db layer falls back to
-- search_papers() when this view has no rows for an edition.
-- ---------------------------------------------------------------------------
DROP MATERIALIZED VIEW IF EXISTS mv_edition_paper_rows;

CREATE MATERIALIZED VIEW mv_edition_paper_rows AS
SELECT
    f.edition_id,
    f.paper_id,
    f.series_id,
    f.year,
    se.name AS series_name,
    p.title,
    s.name AS session_name,
    COALESCE(s.ordinal, 2147483647) AS session_ordinal,
    (
        SELECT string_agg(a.author_name_raw, '; ' ORDER BY a.position)
        FROM paper_author a
        WHERE a.paper_id = f.paper_id
          AND (a.role IS NULL OR a.role NOT IN ('discussant', 'chair', 'organizer'))
    ) AS authors,
    (
        SELECT string_agg(DISTINCT i.canonical_name, '; ')
        FROM mv_paper_institutions mi
        JOIN institution i ON i.institution_id = mi.institution_id
        WHERE mi.paper_id = f.paper_id
    ) AS institutions,
    (
        SELECT array_agg(DISTINCT mi.institution_id)
        FROM mv_paper_institutions mi
        WHERE mi.paper_id = f.paper_id
    ) AS institution_ids,
    (
        SELECT array_agg(DISTINCT j.code)
        FROM mv_current_paper_jel j
        WHERE j.paper_id = f.paper_id
    ) AS jel_codes,
    (
        SELECT jsonb_agg(
                 jsonb_build_object(
                   'name', a.author_name_raw,
                   'position', a.position,
                   'institutions', (
                       SELECT jsonb_agg(jsonb_build_object('id', i.institution_id, 'name', i.canonical_name)
                                        ORDER BY i.canonical_name)
                       FROM v_approved_match am
                       JOIN institution i ON i.institution_id = am.institution_id
                       WHERE am.paper_author_id = a.paper_author_id
                         AND am.institution_id IS NOT NULL)
                 )
                 ORDER BY a.position)
        FROM paper_author a
        WHERE a.paper_id = f.paper_id
    ) AS authors_detail
FROM mv_paper_facts f
JOIN paper p ON p.paper_id = f.paper_id
JOIN session s ON s.session_id = p.session_id
LEFT JOIN series se ON se.series_id = f.series_id;

CREATE UNIQUE INDEX mv_edition_paper_rows_pk ON mv_edition_paper_rows (edition_id, paper_id);
CREATE INDEX mv_edition_paper_rows_edition ON mv_edition_paper_rows (edition_id);

ANALYZE mv_edition_paper_rows;

-- Allow PostgREST/anon to read it (matches other mv_* grants in 0033).
GRANT SELECT ON mv_edition_paper_rows TO anon, authenticated;

NOTIFY pgrst, 'reload schema';
