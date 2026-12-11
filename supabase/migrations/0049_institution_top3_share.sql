-- ---------------------------------------------------------------------------
-- 0049_institution_top3_share — add the top-3 institution concentration to the
-- per-edition openness view so the Institutions metric card can show
-- "Top 3 institutions: X%", mirroring the Countries card's country_top3_share.
--
-- Re-creates mv_conference_openness (same definition as 0027) with one extra
-- column: institution_top3_share = sum of the three largest institutions' paper
-- shares in the edition (rank by share DESC, institution_id tie-break), rounded
-- to 4 dp. Editions with fewer than three institutions sum whatever exists, the
-- same convention country_hhi.top3_share already uses.
--
-- get_conference_page returns `openness` via `to_jsonb(o) - <excluded keys>`, so
-- the new column flows through automatically; no RPC change is needed. open_hhi
-- reads country_hhi / inst_hhi only, also unaffected.
-- ---------------------------------------------------------------------------

DROP MATERIALIZED VIEW IF EXISTS mv_conference_openness;
CREATE MATERIALIZED VIEW mv_conference_openness AS
WITH inst AS (
    SELECT f.edition_id, pi.institution_id,
           COUNT(DISTINCT f.paper_id)::numeric
             / SUM(COUNT(DISTINCT f.paper_id)) OVER (PARTITION BY f.edition_id) AS share
    FROM mv_paper_facts f
    JOIN mv_paper_institutions pi ON pi.paper_id = f.paper_id
    JOIN institution i ON i.institution_id = pi.institution_id
    WHERE i.ror_id IS NOT NULL
    GROUP BY f.edition_id, pi.institution_id
),
inst_hhi AS (
    SELECT edition_id,
           round(SUM(share ^ 2), 6) AS hhi,
           max(share) AS top_share,
           round(SUM(share) FILTER (WHERE rank <= 3), 4) AS top3_share
    FROM (SELECT *, rank() OVER (PARTITION BY edition_id ORDER BY share DESC, institution_id) AS rank
          FROM inst) r
    GROUP BY edition_id
),
country AS (
    SELECT f.edition_id, i.country, COUNT(DISTINCT f.paper_id) AS n,
           COUNT(DISTINCT f.paper_id)::numeric
             / SUM(COUNT(DISTINCT f.paper_id)) OVER (PARTITION BY f.edition_id) AS share
    FROM mv_paper_facts f
    JOIN mv_paper_institutions pi ON pi.paper_id = f.paper_id
    JOIN institution i ON i.institution_id = pi.institution_id
    WHERE i.ror_id IS NOT NULL AND i.country IS NOT NULL
    GROUP BY f.edition_id, i.country
),
country_hhi AS (
    SELECT edition_id, round(SUM(share ^ 2), 6) AS hhi,
           round(SUM(share) FILTER (WHERE rank <= 3), 4) AS top3_share
    FROM (SELECT *, rank() OVER (PARTITION BY edition_id ORDER BY n DESC, country) AS rank
          FROM country) c
    GROUP BY edition_id
),
jel AS (
    SELECT f.edition_id, f.jel_level2, COUNT(DISTINCT f.paper_id)::numeric AS n
    FROM mv_paper_facts f
    WHERE f.jel_level2 IS NOT NULL
    GROUP BY f.edition_id, f.jel_level2
),
jel_hhi AS (
    SELECT edition_id, round(SUM(share ^ 2), 6) AS hhi,
           max(CASE WHEN rank = 1 THEN jel_level2 END) AS top_jel,
           round(max(CASE WHEN rank = 1 THEN share END), 4) AS top_jel_share
    FROM (SELECT *, n / SUM(n) OVER (PARTITION BY edition_id) AS share,
                 rank() OVER (PARTITION BY edition_id ORDER BY n DESC, jel_level2) AS rank
          FROM jel) j
    GROUP BY edition_id
)
SELECT s.edition_id, s.papers, s.series_id,
       s.institutions AS inst_n,
       i.hhi AS inst_hhi,
       round(1 - i.hhi, 4) AS institutional_openness,
       i.top3_share AS institution_top3_share,
       (SELECT count(*) FROM country c WHERE c.edition_id = s.edition_id)::int AS country_n,
       k.hhi AS country_hhi,
       round(1 - k.hhi, 4) AS geographic_openness,
       k.top3_share AS country_top3_share,
       (SELECT count(*) FROM jel j WHERE j.edition_id = s.edition_id)::int AS jel_n,
       j.hhi AS jel_hhi,
       round(1 - j.hhi, 4) AS jel_diversity,
       j.top_jel,
       j.top_jel_share,
       e.host_institution,
       (SELECT round(SUM(x.share), 4) FROM inst x
          JOIN institution hi ON hi.institution_id = x.institution_id
         WHERE x.edition_id = s.edition_id
           AND e.host_institution IS NOT NULL
           AND lower(hi.canonical_name) = lower(e.host_institution)) AS host_share,
       (SELECT jsonb_agg(jsonb_build_object('country', c.country, 'papers', c.n)
                         ORDER BY c.n DESC, c.country)
        FROM country c WHERE c.edition_id = s.edition_id) AS country_breakdown
FROM mv_conference_summary s
JOIN edition e ON e.edition_id = s.edition_id
LEFT JOIN inst_hhi i ON i.edition_id = s.edition_id
LEFT JOIN country_hhi k ON k.edition_id = s.edition_id
LEFT JOIN jel_hhi j ON j.edition_id = s.edition_id;
CREATE UNIQUE INDEX mv_conference_openness_pk
    ON mv_conference_openness (edition_id);

REFRESH MATERIALIZED VIEW mv_conference_openness;
REVOKE ALL ON mv_conference_openness FROM anon, authenticated;
GRANT SELECT ON mv_conference_openness TO anon, authenticated;

NOTIFY pgrst, 'reload schema';
