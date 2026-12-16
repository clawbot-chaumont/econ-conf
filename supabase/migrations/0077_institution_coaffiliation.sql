-- ---------------------------------------------------------------------------
-- 0077_institution_coaffiliation
--
-- get_institution_relations(p_id) now returns two distinct relationship lists
-- instead of one paper-level "institutions on the same papers" list:
--
--   coaffiliation — institutions Y sharing an AUTHOR with the target X: the
--     same paper_author row has approved matches to both X and Y (dual
--     affiliation). COUNT(DISTINCT paper_id).
--   coauthoring   — institutions Y whose researchers CO-AUTHOR with an X
--     researcher: the paper has two DISTINCT paper_author rows (authors), one
--     approved for X and the other for Y. Y may equal X (two different X
--     authors on the same paper). COUNT(DISTINCT paper_id).
--
-- Both lists exclude discussant/chair/organizer rows and keep only ROR-matched
-- institutions on the Y side, like the previous definition.
--
-- SECURITY DEFINER: the body reads v_approved_match / paper_author, which are
-- not granted to anon (see 0057_anon_read_via_rpc).
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.get_institution_relations(p_id text)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $$
DECLARE
    iid text;
BEGIN
    SELECT institution_id INTO iid FROM institution
    WHERE institution_id = p_id OR ror_id = p_id LIMIT 1;
    IF iid IS NULL THEN
        RETURN jsonb_build_object(
            'peers', '[]'::jsonb,
            'coaffiliation', '[]'::jsonb,
            'coauthoring', '[]'::jsonb
        );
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
        'coaffiliation', COALESCE((
            WITH mine AS (
                SELECT DISTINCT am.paper_author_id, pa.paper_id
                FROM v_approved_match am
                JOIN paper_author pa ON pa.paper_author_id = am.paper_author_id
                WHERE am.institution_id = iid
                  AND am.institution_id IS NOT NULL
                  AND (pa.role IS NULL OR pa.role NOT IN ('discussant', 'chair', 'organizer'))
            )
            SELECT jsonb_agg(jsonb_build_object(
                       'institution_id', x.institution_id,
                       'canonical_name', x.canonical_name,
                       'slug', x.slug,
                       'country', x.country,
                       'papers', x.papers,
                       'shared_papers', x.shared_papers)
                   ORDER BY x.shared_papers DESC, x.papers DESC NULLS LAST, x.canonical_name)
            FROM (
                SELECT am2.institution_id, i.canonical_name, i.country, s.papers,
                       es.slug, COUNT(DISTINCT m.paper_id) AS shared_papers
                FROM mine m
                JOIN v_approved_match am2
                  ON am2.paper_author_id = m.paper_author_id
                 AND am2.institution_id <> iid
                 AND am2.institution_id IS NOT NULL
                JOIN institution i ON i.institution_id = am2.institution_id AND i.ror_id IS NOT NULL
                LEFT JOIN mv_institution_summary s ON s.institution_id = am2.institution_id
                LEFT JOIN entity_slug_institution es ON es.institution_id = am2.institution_id
                GROUP BY am2.institution_id, i.canonical_name, i.country, s.papers, es.slug
                ORDER BY shared_papers DESC, s.papers DESC NULLS LAST, i.canonical_name
                LIMIT 8
            ) x
        ), '[]'::jsonb),
        'coauthoring', COALESCE((
            WITH mine AS (
                SELECT DISTINCT am.paper_author_id, pa.paper_id
                FROM v_approved_match am
                JOIN paper_author pa ON pa.paper_author_id = am.paper_author_id
                WHERE am.institution_id = iid
                  AND am.institution_id IS NOT NULL
                  AND (pa.role IS NULL OR pa.role NOT IN ('discussant', 'chair', 'organizer'))
            )
            SELECT jsonb_agg(jsonb_build_object(
                       'institution_id', x.institution_id,
                       'canonical_name', x.canonical_name,
                       'slug', x.slug,
                       'country', x.country,
                       'papers', x.papers,
                       'shared_papers', x.shared_papers)
                   ORDER BY x.shared_papers DESC, x.papers DESC NULLS LAST, x.canonical_name)
            FROM (
                SELECT am2.institution_id, i.canonical_name, i.country, s.papers,
                       es.slug, COUNT(DISTINCT other.paper_id) AS shared_papers
                FROM mine m
                JOIN paper_author other
                  ON other.paper_id = m.paper_id
                 AND other.paper_author_id <> m.paper_author_id
                 AND (other.role IS NULL OR other.role NOT IN ('discussant', 'chair', 'organizer'))
                JOIN v_approved_match am2
                  ON am2.paper_author_id = other.paper_author_id
                 AND am2.institution_id IS NOT NULL
                JOIN institution i ON i.institution_id = am2.institution_id AND i.ror_id IS NOT NULL
                LEFT JOIN mv_institution_summary s ON s.institution_id = am2.institution_id
                LEFT JOIN entity_slug_institution es ON es.institution_id = am2.institution_id
                GROUP BY am2.institution_id, i.canonical_name, i.country, s.papers, es.slug
                ORDER BY shared_papers DESC, s.papers DESC NULLS LAST, i.canonical_name
                LIMIT 8
            ) x
        ), '[]'::jsonb)
    );
END;
$$;
GRANT EXECUTE ON FUNCTION public.get_institution_relations(text) TO anon, authenticated;

NOTIFY pgrst, 'reload schema';
