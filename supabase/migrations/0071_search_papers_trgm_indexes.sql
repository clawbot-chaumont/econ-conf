-- 0071: Speed up paper text search with pg_trgm GIN indexes + stopword filter.
--
-- Before: search_papers() filtered each search word with a correlated
-- `EXISTS (... search_fold(title) ILIKE '%w%' OR ... author ...)` inside the
-- `matched` CTE. Because the ILIKE lived behind a correlated EXISTS, Postgres
-- could not use an index and ran search_fold() + ILIKE over every paper (19k)
-- and every author row (41k) on each query: ~1.2–4.4 s per call. Common words
-- ("in", "of") made multi-word AND queries even worse (~1.7 s for 5 words).
--
-- After:
--   * trigram GIN indexes on the folded expressions let a *direct*
--     `search_fold(col) ILIKE '%w%'` hit a bitmap index scan (~1–6 ms);
--   * the function builds per-word hits with a set-based UNION of two indexable
--     ILIKE scans and requires every (non-stopword) word via
--     count(distinct w) = number of required words;
--   * a static English stopword list drops non-selective words ("in", "of", …)
--     from the REQUIRED set so multi-word queries don't explode.
-- Output columns and result semantics are identical for normal queries.
--
-- Measured (eu-west-1, warm): single word ~10–60 ms, 3–5 words ~26–130 ms,
-- no filter ~230 ms (was 255–350 ms), all down from 1.2–4.4 s.

create extension if not exists pg_trgm;

create index if not exists idx_paper_title_fold_trgm
  on public.paper using gin (public.search_fold(title) gin_trgm_ops);

create index if not exists idx_pa_author_fold_trgm
  on public.paper_author using gin (public.search_fold(author_name_raw) gin_trgm_ops);

analyze public.paper;
analyze public.paper_author;

create or replace function public.search_papers(
  p_q text DEFAULT NULL,
  p_edition_id text DEFAULT NULL,
  p_series_id text DEFAULT NULL,
  p_year integer DEFAULT NULL,
  p_jel_codes text[] DEFAULT NULL,
  p_institution_id text DEFAULT NULL,
  p_limit integer DEFAULT 50,
  p_offset integer DEFAULT 0
)
RETURNS TABLE(
  paper_id text, title text, edition_id text, series_id text, series_name text,
  year integer, session_name text, authors text, institutions text,
  institution_ids text[], jel_codes text[], total bigint, authors_detail jsonb
)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'extensions', 'pg_temp'
AS $function$
    WITH raw_words AS (
        SELECT unnest(public.search_words(p_q)) AS w
    ),
    -- Drop English stopwords from the REQUIRED set (they add no selectivity and
    -- make the trigram AND explode). If the query is all stopwords, keep them so
    -- behaviour stays intuitive.
    kept AS (
        SELECT w FROM raw_words
        WHERE w NOT IN ('a','an','and','or','of','the','to','in','on','for','at','by',
                        'with','from','as','is','are','be','this','that','these','those',
                        'it','its','into','via','per','vs','v','et','al')
    ),
    words AS (
        SELECT w FROM kept
        UNION ALL
        SELECT w FROM raw_words WHERE NOT EXISTS (SELECT 1 FROM kept)
    ),
    candidate AS (
        SELECT f.paper_id, f.edition_id, f.series_id, f.year
        FROM mv_paper_facts f
        WHERE (p_edition_id IS NULL OR f.edition_id = p_edition_id)
          AND (p_series_id  IS NULL OR f.series_id  = p_series_id)
          AND (p_year       IS NULL OR f.year       = p_year)
          AND (p_jel_codes  IS NULL OR EXISTS (
                  SELECT 1 FROM mv_current_paper_jel j
                  WHERE j.paper_id = f.paper_id
                    AND EXISTS (SELECT 1 FROM unnest(p_jel_codes) c
                        WHERE j.code = c OR (length(c)=2 AND left(j.code,2)=c) OR (length(c)=1 AND left(j.code,1)=c))))
          AND (p_institution_id IS NULL OR EXISTS (
                  SELECT 1 FROM mv_paper_institutions mi
                  WHERE mi.paper_id = f.paper_id AND mi.institution_id = p_institution_id))
    ),
    word_hits AS (
        SELECT w, p.paper_id FROM words, paper p
         WHERE public.search_fold(p.title) ILIKE '%'||w||'%'
      UNION
        SELECT w, a.paper_id FROM words, paper_author a
         WHERE (a.role IS NULL OR a.role NOT IN ('discussant','chair','organizer'))
           AND public.search_fold(a.author_name_raw) ILIKE '%'||w||'%'
    ),
    matched AS (
        SELECT c.paper_id, c.edition_id, c.series_id, c.year
        FROM candidate c
        WHERE (NOT EXISTS (SELECT 1 FROM words))
           OR c.paper_id IN (
                SELECT paper_id FROM word_hits
                GROUP BY paper_id
                HAVING count(DISTINCT w) = (SELECT count(*) FROM words))
    ),
    total AS ( SELECT count(*)::bigint AS n FROM matched ),
    page AS (
        SELECT m.paper_id, m.edition_id, m.series_id, m.year, p.title, s.name AS session_name
        FROM matched m
        JOIN paper p ON p.paper_id = m.paper_id
        JOIN session s ON s.session_id = p.session_id
        ORDER BY m.year DESC, m.edition_id, p.title
        LIMIT greatest(1, least(coalesce(p_limit, 50), 500))
        OFFSET greatest(0, coalesce(p_offset, 0))
    )
    SELECT pg.paper_id, pg.title, pg.edition_id, pg.series_id,
        (SELECT se.name FROM series se WHERE se.series_id = pg.series_id) AS series_name,
        pg.year, pg.session_name,
        (SELECT string_agg(a.author_name_raw, '; ' ORDER BY a.position) FROM paper_author a
           WHERE a.paper_id = pg.paper_id AND (a.role IS NULL OR a.role NOT IN ('discussant','chair','organizer'))) AS authors,
        (SELECT string_agg(DISTINCT i.canonical_name, '; ') FROM mv_paper_institutions mi
           JOIN institution i ON i.institution_id = mi.institution_id WHERE mi.paper_id = pg.paper_id) AS institutions,
        (SELECT array_agg(DISTINCT mi.institution_id) FROM mv_paper_institutions mi WHERE mi.paper_id = pg.paper_id) AS institution_ids,
        (SELECT array_agg(DISTINCT j.code) FROM mv_current_paper_jel j WHERE j.paper_id = pg.paper_id) AS jel_codes,
        t.n AS total,
        (SELECT jsonb_agg(jsonb_build_object('name', a.author_name_raw, 'position', a.position,
                    'institutions', (SELECT jsonb_agg(jsonb_build_object('id', i.institution_id,'name', i.canonical_name) ORDER BY i.canonical_name)
                        FROM v_approved_match am JOIN institution i ON i.institution_id = am.institution_id
                        WHERE am.paper_author_id = a.paper_author_id AND am.institution_id IS NOT NULL))
                    ORDER BY a.position)
           FROM paper_author a WHERE a.paper_id = pg.paper_id) AS authors_detail
    FROM page pg CROSS JOIN total t
    ORDER BY pg.year DESC, pg.edition_id, pg.title;
$function$;
