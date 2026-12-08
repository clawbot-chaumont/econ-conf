-- ---------------------------------------------------------------------------
-- 0022_institution_author_count — count distinct researchers per institution so
-- the institutions page can report how many researchers the listed institutions
-- account for. Uses the same ROR-only scope as the other institution views, and
-- excludes non-author roles (discussants, chairs, organizers).
-- ---------------------------------------------------------------------------

DROP MATERIALIZED VIEW IF EXISTS mv_institution_summary;

CREATE MATERIALIZED VIEW mv_institution_summary AS
WITH author AS (
    SELECT
        pi.institution_id,
        lower(btrim(pa.author_name_raw)) AS author_key
    FROM mv_paper_institutions pi
    JOIN paper_author pa ON pa.paper_id = pi.paper_id
    JOIN v_approved_match am ON am.paper_author_id = pa.paper_author_id
    WHERE pa.author_name_raw IS NOT NULL
      AND btrim(pa.author_name_raw) <> ''
      AND (pa.role IS NULL OR pa.role NOT IN ('discussant', 'chair', 'organizer'))
    GROUP BY pi.institution_id, lower(btrim(pa.author_name_raw))
)
SELECT
    i.institution_id, i.canonical_name, i.ror_id, i.ror_status, i.country,
    COUNT(DISTINCT pi.paper_id) AS papers,
    COUNT(*) AS appearances,
    COUNT(DISTINCT f.series_id) AS conferences,
    COUNT(DISTINCT f.edition_id) AS editions,
    COUNT(a.author_key) AS researchers
FROM institution i
JOIN mv_paper_institutions pi ON pi.institution_id = i.institution_id
JOIN mv_paper_facts f ON f.paper_id = pi.paper_id
LEFT JOIN author a ON a.institution_id = i.institution_id
WHERE i.ror_id IS NOT NULL
GROUP BY i.institution_id;
CREATE UNIQUE INDEX mv_institution_summary_pk
    ON mv_institution_summary (institution_id);

REFRESH MATERIALIZED VIEW mv_institution_summary;

REVOKE ALL ON mv_institution_summary FROM anon, authenticated;
GRANT SELECT ON mv_institution_summary TO anon, authenticated;

NOTIFY pgrst, 'reload schema';
