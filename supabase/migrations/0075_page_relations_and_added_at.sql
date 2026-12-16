-- ---------------------------------------------------------------------------
-- 0075_page_relations_and_added_at
--
-- 1. get_home_corpus_cards gains `added_at` (edition.created_at) so the home
--    page can label when each edition was added to the corpus.
-- 2. get_institution_relations(p_id) → closest peer institutions (paper volume
--    + JEL topic mix) and top co-authoring institutions (institutions appearing
--    on the same papers).
-- 3. get_edition_common_presenters(p_edition_id, p_limit) → other conference
--    series editions whose programmes share the most presenters.
-- ---------------------------------------------------------------------------

DROP FUNCTION IF EXISTS get_home_corpus_cards(int);

CREATE FUNCTION get_home_corpus_cards(p_limit int DEFAULT 3)
RETURNS TABLE (
    edition_id text,
    series_id text,
    name text,
    short_name text,
    year int,
    city text,
    country text,
    start_date date,
    added_at timestamptz,
    papers bigint,
    institutions bigint,
    top_institutions jsonb
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $$
    WITH picked AS (
        SELECT e.edition_id, e.series_id, e.year, e.city, e.country, e.start_date,
               e.created_at, cs.papers, cs.institutions
        FROM edition e
        JOIN mv_conference_summary cs
          ON cs.edition_id = e.edition_id AND cs.papers >= 5
        WHERE e.start_date IS NOT NULL
          AND e.status <> 'gone'
        ORDER BY e.start_date DESC
        LIMIT greatest(1, least(coalesce(p_limit, 3), 12))
    )
    SELECT p.edition_id, p.series_id, se.name, se.short_name, p.year,
           p.city, p.country, p.start_date::date,
           p.created_at::timestamptz,
           p.papers, p.institutions,
           COALESCE((
               SELECT jsonb_agg(jsonb_build_object(
                          'institution_id', t.institution_id,
                          'canonical_name', t.canonical_name,
                          'country', i.country,
                          'papers', t.papers,
                          'share', t.share)
                      ORDER BY t.papers DESC)
               FROM (
                   SELECT ti.institution_id, ti.canonical_name,
                          ti.papers, ti.share
                   FROM mv_conference_top_institutions ti
                   WHERE ti.edition_id = p.edition_id
                   ORDER BY ti.papers DESC
                   LIMIT 4
               ) t
               LEFT JOIN mv_institution_summary i ON i.institution_id = t.institution_id
           ), '[]'::jsonb) AS top_institutions
    FROM picked p
    JOIN series se ON se.series_id = p.series_id
    ORDER BY p.start_date DESC;
$$;
REVOKE ALL ON FUNCTION get_home_corpus_cards(int) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION get_home_corpus_cards(int) TO service_role;

CREATE OR REPLACE FUNCTION public.get_institution_relations(p_id text)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = public, extensions, pg_temp
AS $$
DECLARE
    iid text;
BEGIN
    SELECT institution_id INTO iid FROM institution
    WHERE institution_id = p_id OR ror_id = p_id LIMIT 1;
    IF iid IS NULL THEN
        RETURN jsonb_build_object('peers', '[]'::jsonb, 'coauthoring', '[]'::jsonb);
    END IF;

    RETURN jsonb_build_object(
        'peers', COALESCE((
            WITH target AS (
                SELECT jel_level2, papers
                FROM mv_institution_jel_profile
                WHERE institution_id = iid AND jel_level2 IS NOT NULL
            ),
            tnorm AS (
                SELECT sqrt(sum(papers::numeric * papers)) AS norm FROM target
            ),
            tsummary AS (
                SELECT papers FROM mv_institution_summary WHERE institution_id = iid
            ),
            cand AS (
                SELECT p.institution_id,
                       sum(p.papers::numeric * p.papers) AS sq,
                       sum(p.papers::numeric * t.papers) AS dot
                FROM mv_institution_jel_profile p
                JOIN target t ON t.jel_level2 = p.jel_level2
                JOIN institution i ON i.institution_id = p.institution_id AND i.ror_id IS NOT NULL
                JOIN mv_institution_summary s ON s.institution_id = p.institution_id AND s.papers >= 3
                WHERE p.institution_id <> iid AND p.jel_level2 IS NOT NULL
                GROUP BY p.institution_id
            ),
            scored AS (
                SELECT c.institution_id, s.canonical_name, s.country, s.papers,
                       es.slug,
                       CASE WHEN c.sq > 0 AND tnorm.norm > 0
                            THEN (c.dot / (sqrt(c.sq) * tnorm.norm))::numeric
                            ELSE 0 END AS topic,
                       CASE WHEN GREATEST(s.papers, ts.papers) > 0
                            THEN LEAST(s.papers, ts.papers)::numeric / GREATEST(s.papers, ts.papers)
                            ELSE 0 END AS volume
                FROM cand c
                CROSS JOIN tnorm
                CROSS JOIN tsummary ts
                JOIN mv_institution_summary s ON s.institution_id = c.institution_id
                LEFT JOIN entity_slug_institution es ON es.institution_id = c.institution_id
            )
            SELECT jsonb_agg(jsonb_build_object(
                       'institution_id', z.institution_id,
                       'canonical_name', z.canonical_name,
                       'slug', z.slug,
                       'country', z.country,
                       'papers', z.papers,
                       'similarity', round((0.7 * z.topic + 0.3 * z.volume), 4),
                       'topic_similarity', round(z.topic, 4),
                       'volume_similarity', round(z.volume, 4))
                   ORDER BY (0.7 * z.topic + 0.3 * z.volume) DESC, z.topic DESC,
                            z.papers DESC, z.canonical_name)
            FROM (
                SELECT *, 0.7 * topic + 0.3 * volume AS similarity
                FROM scored WHERE topic > 0
                ORDER BY similarity DESC, topic DESC, papers DESC, canonical_name
                LIMIT 8
            ) z
        ), '[]'::jsonb),
        'coauthoring', COALESCE((
            SELECT jsonb_agg(jsonb_build_object(
                       'institution_id', x.institution_id,
                       'canonical_name', x.canonical_name,
                       'slug', x.slug,
                       'country', x.country,
                       'papers', x.papers,
                       'shared_papers', x.shared_papers)
                   ORDER BY x.shared_papers DESC, x.papers DESC NULLS LAST, x.canonical_name)
            FROM (
                SELECT pi2.institution_id, i.canonical_name, i.country, s.papers,
                       es.slug, COUNT(DISTINCT pi2.paper_id) AS shared_papers
                FROM mv_paper_institutions pi1
                JOIN mv_paper_institutions pi2
                  ON pi2.paper_id = pi1.paper_id AND pi2.institution_id <> pi1.institution_id
                JOIN institution i ON i.institution_id = pi2.institution_id AND i.ror_id IS NOT NULL
                LEFT JOIN mv_institution_summary s ON s.institution_id = pi2.institution_id
                LEFT JOIN entity_slug_institution es ON es.institution_id = pi2.institution_id
                WHERE pi1.institution_id = iid
                GROUP BY pi2.institution_id, i.canonical_name, i.country, s.papers, es.slug
                ORDER BY shared_papers DESC, s.papers DESC NULLS LAST, i.canonical_name
                LIMIT 8
            ) x
        ), '[]'::jsonb)
    );
END;
$$;
GRANT EXECUTE ON FUNCTION public.get_institution_relations(text) TO anon, authenticated;

CREATE OR REPLACE FUNCTION public.get_edition_common_presenters(
    p_edition_id text,
    p_limit int DEFAULT 5
)
RETURNS TABLE (
    edition_id text,
    series_id text,
    name text,
    short_name text,
    year int,
    city text,
    country text,
    start_date date,
    common_presenters bigint
)
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = public, extensions, pg_temp
AS $$
DECLARE
    target_series text;
    lim int := greatest(1, least(coalesce(p_limit, 5), 20));
BEGIN
    SELECT e.series_id INTO target_series FROM edition e WHERE e.edition_id = p_edition_id;
    IF target_series IS NULL THEN RETURN; END IF;

    RETURN QUERY
    WITH mine AS (
        SELECT DISTINCT lower(btrim(pa.author_name_raw)) AS name
        FROM paper p
        JOIN session s ON s.session_id = p.session_id
        JOIN paper_author pa ON pa.paper_id = p.paper_id
        WHERE s.edition_id = p_edition_id
          AND (pa.role IS NULL OR pa.role NOT IN ('discussant', 'chair', 'organizer'))
    )
    SELECT e.edition_id, e.series_id, se.name, se.short_name, e.year::int,
           e.city, e.country, e.start_date::date,
           COUNT(DISTINCT lower(btrim(pa.author_name_raw))) AS common_presenters
    FROM paper_author pa
    JOIN paper p ON p.paper_id = pa.paper_id
    JOIN session s ON s.session_id = p.session_id
    JOIN edition e ON e.edition_id = s.edition_id
    JOIN series se ON se.series_id = e.series_id
    WHERE lower(btrim(pa.author_name_raw)) IN (SELECT name FROM mine)
      AND s.edition_id <> p_edition_id
      AND e.series_id <> target_series
      AND e.status <> 'gone'
      AND (pa.role IS NULL OR pa.role NOT IN ('discussant', 'chair', 'organizer'))
    GROUP BY s.edition_id, e.edition_id, e.series_id, se.name, se.short_name, e.year,
             e.city, e.country, e.start_date
    ORDER BY common_presenters DESC, e.year DESC, e.edition_id
    LIMIT lim;
END;
$$;
GRANT EXECUTE ON FUNCTION public.get_edition_common_presenters(text, int) TO anon, authenticated;

NOTIFY pgrst, 'reload schema';
