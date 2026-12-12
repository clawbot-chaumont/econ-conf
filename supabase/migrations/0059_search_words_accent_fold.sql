-- ---------------------------------------------------------------------------
-- 0059_search_words_accent_fold — make /search?q= order- and accent-insensitive
-- for multi-word author/title queries.
--
-- Bug: search_papers (0036) and get_edition_papers_compact (0053) matched text
-- with ONE contiguous substring over the whole query:
--     author_name_raw ILIKE '%' || p_q || '%'
-- So a query written in a different word order than the stored name never
-- matched: `/search?q=espic aurélien` returned 0 while the paper by
-- "Aurélien Espic" exists. Accented vs unaccented input ("aurelien" vs
-- "Aurélien") also never matched.
--
-- Fix (agreed): split the query into whitespace-separated words and require
-- EVERY word to appear (in any order) in the paper title OR the paper's
-- non-(discussant/chair/organizer) author names, compared case-insensitively
-- and diacritic-folded. A single-word query behaves as before (substring).
--
-- Fold = lower + Latin-1 accents stripped via translate() + whitespace
-- collapsed. `unaccent` is not installed on the live project, so translate is
-- used (same approach as 0058). Both helpers are IMMUTABLE and reused by both
-- RPCs; at ~19k papers / ~42k author rows the folded substring scan inside the
-- existing `matched` CTE is cheap.
--
-- Signatures, return columns, order, SECURITY DEFINER, search_path and grants
-- of both RPCs are preserved. The search_papers page-first (LIMIT/OFFSET before
-- per-row aggregates) structure is untouched — the p_q predicate stays inside
-- `matched`, before paging.
-- ---------------------------------------------------------------------------

-- Fold an arbitrary string for comparison: lower, strip Latin-1 accents,
-- collapse runs of whitespace to single spaces and trim.
CREATE OR REPLACE FUNCTION public.search_fold(input text)
RETURNS text
LANGUAGE sql
IMMUTABLE
PARALLEL SAFE
AS $$
    SELECT trim(
        regexp_replace(
            lower(translate(coalesce(input, ''),
                'áàâäãåéèêëíìîïóòôöõúùûüñçÁÀÂÄÃÅÉÈÊËÍÌÎÏÓÒÔÖÕÚÙÛÜÑÇýÿÝ',
                'aaaaaaeeeeiiiiooooouuuuncAAAAAAEEEEIIIIOOOOOUUUUNCyyY')),
            '\s+', ' ', 'g'))
$$;

-- Split a query into folded words. Returns an empty array for a blank query, so
-- callers can treat "no words" as "no text filter".
CREATE OR REPLACE FUNCTION public.search_words(p_q text)
RETURNS text[]
LANGUAGE sql
IMMUTABLE
PARALLEL SAFE
AS $$
    SELECT coalesce(array_agg(w ORDER BY ord), '{}'::text[])
    FROM (
        SELECT public.search_fold(w) AS w, ord
        FROM unnest(regexp_split_to_array(coalesce(p_q, ''), '\s+')) WITH ORDINALITY AS t(w, ord)
        WHERE w <> ''
    ) f
    WHERE f.w <> ''
$$;

GRANT EXECUTE ON FUNCTION public.search_fold(text) TO service_role, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.search_words(text) TO service_role, anon, authenticated;

-- ---------------------------------------------------------------------------
-- search_papers: same signature / columns / order / paging as 0036.
-- ---------------------------------------------------------------------------
DROP FUNCTION IF EXISTS search_papers(text, text, text, int, text[], text, int, int);
CREATE FUNCTION search_papers(
    p_q text DEFAULT NULL,
    p_edition_id text DEFAULT NULL,
    p_series_id text DEFAULT NULL,
    p_year int DEFAULT NULL,
    p_jel_codes text[] DEFAULT NULL,
    p_institution_id text DEFAULT NULL,
    p_limit int DEFAULT 50,
    p_offset int DEFAULT 0
)
RETURNS TABLE (
    paper_id text,
    title text,
    edition_id text,
    series_id text,
    series_name text,
    year int,
    session_name text,
    authors text,
    institutions text,
    institution_ids text[],
    jel_codes text[],
    total bigint,
    authors_detail jsonb
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $$
    WITH words AS (
        SELECT unnest(public.search_words(p_q)) AS w
    ),
    matched AS (
        -- Distinct matching papers, filtered only. No per-row aggregates here.
        SELECT DISTINCT f.paper_id, f.edition_id, f.series_id, f.year
        FROM mv_paper_facts f
        WHERE (p_edition_id IS NULL OR f.edition_id = p_edition_id)
          AND (p_series_id  IS NULL OR f.series_id  = p_series_id)
          AND (p_year       IS NULL OR f.year       = p_year)
          AND (p_jel_codes  IS NULL OR EXISTS (
                  SELECT 1 FROM mv_current_paper_jel j
                  WHERE j.paper_id = f.paper_id
                    AND EXISTS (
                        SELECT 1 FROM unnest(p_jel_codes) c
                        WHERE j.code = c
                           OR (length(c) = 2 AND left(j.code, 2) = c)
                           OR (length(c) = 1 AND left(j.code, 1) = c))))
          AND (p_institution_id IS NULL OR EXISTS (
                  SELECT 1 FROM mv_paper_institutions mi
                  WHERE mi.paper_id = f.paper_id AND mi.institution_id = p_institution_id))
          AND (NOT EXISTS (SELECT 1 FROM words) OR NOT EXISTS (
                  SELECT 1 FROM words
                  WHERE NOT (
                      EXISTS (
                          SELECT 1 FROM paper p
                          WHERE p.paper_id = f.paper_id
                            AND public.search_fold(p.title) ILIKE '%' || words.w || '%')
                      OR EXISTS (
                          SELECT 1 FROM paper_author a
                          WHERE a.paper_id = f.paper_id
                            AND (a.role IS NULL OR a.role NOT IN ('discussant', 'chair', 'organizer'))
                            AND public.search_fold(a.author_name_raw) ILIKE '%' || words.w || '%'))))
    ),
    total AS (
        SELECT count(*)::bigint AS n FROM matched
    ),
    page AS (
        -- Page FIRST: apply the ordering and LIMIT/OFFSET to the bare rows,
        -- carrying the title and session name the output needs.
        SELECT m.paper_id, m.edition_id, m.series_id, m.year, p.title, s.name AS session_name
        FROM matched m
        JOIN paper p ON p.paper_id = m.paper_id
        JOIN session s ON s.session_id = p.session_id
        ORDER BY m.year DESC, m.edition_id, p.title
        LIMIT greatest(1, least(coalesce(p_limit, 50), 500))
        OFFSET greatest(0, coalesce(p_offset, 0))
    )
    SELECT
        pg.paper_id,
        pg.title,
        pg.edition_id,
        pg.series_id,
        (SELECT se.name FROM series se WHERE se.series_id = pg.series_id) AS series_name,
        pg.year,
        pg.session_name,
        (SELECT string_agg(a.author_name_raw, '; ' ORDER BY a.position)
           FROM paper_author a WHERE a.paper_id = pg.paper_id
             AND (a.role IS NULL OR a.role NOT IN ('discussant', 'chair', 'organizer'))) AS authors,
        (SELECT string_agg(DISTINCT i.canonical_name, '; ')
           FROM mv_paper_institutions mi JOIN institution i ON i.institution_id = mi.institution_id
           WHERE mi.paper_id = pg.paper_id) AS institutions,
        (SELECT array_agg(DISTINCT mi.institution_id)
           FROM mv_paper_institutions mi WHERE mi.paper_id = pg.paper_id) AS institution_ids,
        (SELECT array_agg(DISTINCT j.code)
           FROM mv_current_paper_jel j WHERE j.paper_id = pg.paper_id) AS jel_codes,
        t.n AS total,
        (SELECT jsonb_agg(
                    jsonb_build_object(
                        'name', a.author_name_raw,
                        'position', a.position,
                        'institutions', (
                            SELECT jsonb_agg(
                                       jsonb_build_object(
                                           'id', i.institution_id,
                                           'name', i.canonical_name)
                                       ORDER BY i.canonical_name)
                            FROM v_approved_match am
                            JOIN institution i ON i.institution_id = am.institution_id
                            WHERE am.paper_author_id = a.paper_author_id
                              AND am.institution_id IS NOT NULL)
                    )
                    ORDER BY a.position)
           FROM paper_author a
           WHERE a.paper_id = pg.paper_id) AS authors_detail
    FROM page pg
    CROSS JOIN total t
    ORDER BY pg.year DESC, pg.edition_id, pg.title;
$$;

GRANT EXECUTE ON FUNCTION search_papers(text, text, text, int, text[], text, int, int)
    TO service_role, anon, authenticated;

-- ---------------------------------------------------------------------------
-- get_edition_papers_compact: same signature / return / structure as 0053;
-- only the p_q predicate changes to all-words AND + fold.
-- ---------------------------------------------------------------------------
DROP FUNCTION IF EXISTS get_edition_papers_compact(text, text, text[], text);
CREATE FUNCTION get_edition_papers_compact(
    p_edition_id text,
    p_institution_id text DEFAULT NULL,
    p_jel_codes text[] DEFAULT NULL,
    p_q text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $$
    WITH words AS (
        SELECT unnest(public.search_words(p_q)) AS w
    ),
    matched AS (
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
          AND (NOT EXISTS (SELECT 1 FROM words) OR NOT EXISTS (
                  SELECT 1 FROM words
                  WHERE NOT (
                      public.search_fold(r.title) ILIKE '%' || words.w || '%'
                      OR EXISTS (
                          SELECT 1 FROM paper_author a
                          WHERE a.paper_id = r.paper_id
                            AND (a.role IS NULL OR a.role NOT IN ('discussant', 'chair', 'organizer'))
                            AND public.search_fold(a.author_name_raw) ILIKE '%' || words.w || '%'))))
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
                'jel_codes', m.jel_codes)
                ORDER BY m.year DESC, m.edition_id, m.title)
            FROM matched m), '[]'::jsonb)
    );
$$;

GRANT EXECUTE ON FUNCTION get_edition_papers_compact(text, text, text[], text)
    TO service_role, anon, authenticated;

NOTIFY pgrst, 'reload schema';
