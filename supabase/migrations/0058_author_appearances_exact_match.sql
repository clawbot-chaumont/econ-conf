-- ---------------------------------------------------------------------------
-- 0058_author_appearances_exact_match — stop /author/<raw-name> mixing people.
--
-- Bug: get_author_appearances (0042) matched with
--     author_name_raw ILIKE '%<name>%' OR author_name_raw % <name>
-- where `%` is the pg_trgm similarity operator at the default 0.3 threshold.
-- That made an author page a fuzzy/substring search, not an identity lookup:
-- "Isabel Di Tella" returned Rafael Di Tella (0.45), Isabella Weber (0.41),
-- Isabella Wolfskeil (0.35), Sebastian Di Tella, Isabel Schnabel, … because any
-- shared trigram over "isabel" or "tella" cleared 0.3.
--
-- ADR-024 keeps authors occurrence-level (`author_name_raw` verbatim, never
-- merged), so the page must resolve ONE raw-name string, not adjacent names.
--
-- Fix: two-tier match, both folded the same way (lower + diacritics stripped +
-- whitespace collapsed):
--   1. EXACT canonical match — the normalized stored name equals the normalized
--      requested name. Covers casing/whitespace/diacritic variants of the same
--      name. This is the primary, disambiguated path.
--   2. HIGH-threshold fuzzy fallback (>= 0.95 only) — guards a near-identical
--      raw name (e.g. a single typo) and inverted "surname, first" order, while
--      staying far above the ~0.45 ceiling of the nearest different person.
--      The requested name is also compared against its own word-reversed form
--      so "Di Tella Isabel" links to the "Isabel Di Tella" page and vice versa.
--
-- No substring ILIKE and no low-threshold trigram match, so distinct people are
-- never collapsed. The fold is inlined (the `unaccent` extension is not
-- installed on the live project; `translate` covers Latin-1 accents present in
-- author names). The fuzzy branch is not indexable, but the candidate set is
-- bounded by a single normalized pass over paper_author; matches are rare and
-- the RPC is called per author page.
--
-- Same return columns, same order, still SECURITY DEFINER (0057 re-grants the
-- anon read path), service_role + anon/authenticated EXECUTE preserved.
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.get_author_appearances(p_name text, p_limit int DEFAULT 100)
RETURNS TABLE (
    paper_id text,
    title text,
    edition_id text,
    series_id text,
    series_name text,
    year int,
    session_name text,
    author_name_raw text,
    affiliation_raw text,
    institutions text
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $$
    WITH q AS (
        SELECT
            -- normalize(requested name)
            regexp_replace(
                lower(translate(trim(coalesce(p_name, '')),
                    'áàâäãåéèêëíìîïóòôöõúùûüñçÁÀÂÄÃÅÉÈÊËÍÌÎÏÓÒÔÖÕÚÙÛÜÑÇýÿÝ',
                    'aaaaaaeeeeiiiiooooouuuuncAAAAAAEEEEIIIIOOOOOUUUUNCyyY')),
                '\s+', ' ', 'g') AS norm,
            -- word-reversed normalize(requested name): "di tella isabel"
            (SELECT string_agg(tok, ' ' ORDER BY idx DESC)
             FROM unnest(
                 string_to_array(
                     regexp_replace(
                         lower(translate(trim(coalesce(p_name, '')),
                             'áàâäãåéèêëíìîïóòôöõúùûüñçÁÀÂÄÃÅÉÈÊËÍÌÎÏÓÒÔÖÕÚÙÛÜÑÇýÿÝ',
                             'aaaaaaeeeeiiiiooooouuuuncAAAAAAEEEEIIIIOOOOOUUUUNCyyY')),
                         '\s+', ' ', 'g'),
                     ' ')
             ) WITH ORDINALITY AS t(tok, idx)) AS norm_inv
    ),
    scored AS (
        SELECT
            pa.paper_author_id, pa.paper_id, pa.author_name_raw,
            pa.position, pa.affiliation_raw,
            regexp_replace(
                lower(translate(pa.author_name_raw,
                    'áàâäãåéèêëíìîïóòôöõúùûüñçÁÀÂÄÃÅÉÈÊËÍÌÎÏÓÒÔÖÕÚÙÛÜÑÇýÿÝ',
                    'aaaaaaeeeeiiiiooooouuuuncAAAAAAEEEEIIIIOOOOOUUUUNCyyY')),
                '\s+', ' ', 'g') AS norm
        FROM paper_author pa
        WHERE (pa.role IS NULL OR pa.role NOT IN ('discussant', 'chair', 'organizer'))
    ),
    hit AS (
        SELECT s.paper_author_id, s.paper_id, s.author_name_raw,
               s.position, s.affiliation_raw
        FROM scored s, q
        WHERE s.norm = q.norm
           OR similarity(s.norm, q.norm) >= 0.95
           OR similarity(s.norm, q.norm_inv) >= 0.95
    )
    SELECT
        p.paper_id, p.title, e.edition_id, se.series_id,
        se.name AS series_name,
        e.year, s.name AS session_name,
        h.author_name_raw, h.affiliation_raw,
        (
            SELECT string_agg(ordered.name, '; ')
            FROM (
                SELECT DISTINCT i.canonical_name AS name
                FROM v_approved_match am
                JOIN institution i ON i.institution_id = am.institution_id
                WHERE am.paper_author_id = h.paper_author_id
                  AND am.institution_id IS NOT NULL
                ORDER BY i.canonical_name
            ) ordered
        ) AS institutions
    FROM hit h
    JOIN paper p ON p.paper_id = h.paper_id
    JOIN session s ON s.session_id = p.session_id
    JOIN edition e ON e.edition_id = s.edition_id
    JOIN series se ON se.series_id = e.series_id
    ORDER BY e.year DESC, e.edition_id, p.title
    LIMIT greatest(1, least(coalesce(p_limit, 100), 500));
$$;

GRANT EXECUTE ON FUNCTION public.get_author_appearances(text, int) TO service_role, anon, authenticated;
REVOKE ALL ON FUNCTION public.get_author_appearances(text, int) FROM PUBLIC;

NOTIFY pgrst, 'reload schema';
