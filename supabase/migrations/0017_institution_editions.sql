-- ---------------------------------------------------------------------------
-- 0017_institution_editions — count distinct conference editions per
-- institution so the institution page can report "N conference editions"
-- (papers presented at a given year of a conference series) rather than only
-- the number of distinct series.
-- ---------------------------------------------------------------------------

DROP MATERIALIZED VIEW IF EXISTS mv_institution_summary;

CREATE MATERIALIZED VIEW mv_institution_summary AS
SELECT
    i.institution_id, i.canonical_name, i.ror_id, i.ror_status, i.country,
    COUNT(DISTINCT pi.paper_id) AS papers,
    COUNT(*) AS appearances,
    COUNT(DISTINCT f.series_id) AS conferences,
    COUNT(DISTINCT f.edition_id) AS editions
FROM institution i
JOIN mv_paper_institutions pi ON pi.institution_id = i.institution_id
JOIN mv_paper_facts f ON f.paper_id = pi.paper_id
WHERE i.ror_id IS NOT NULL
GROUP BY i.institution_id;
CREATE UNIQUE INDEX mv_institution_summary_pk
    ON mv_institution_summary (institution_id);

REFRESH MATERIALIZED VIEW mv_institution_summary;

REVOKE ALL ON mv_institution_summary FROM anon, authenticated;
GRANT SELECT ON mv_institution_summary TO anon, authenticated;

NOTIFY pgrst, 'reload schema';
