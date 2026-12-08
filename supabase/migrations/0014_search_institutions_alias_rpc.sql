-- ---------------------------------------------------------------------------
-- ROR-only institution autocomplete helper: match a query against canonical
-- names or any alias, ranked by where the match lands.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION search_institutions(p_q text, p_limit int DEFAULT 20)
RETURNS TABLE (
    entity_id text,
    label text,
    sublabel text,
    aliases text[]
)
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = public, pg_temp
AS $$
    WITH q AS (SELECT nullif(trim(p_q), '') AS term)
    SELECT s.entity_id, s.label, s.sublabel, s.aliases
    FROM mv_search_entities s, q
    WHERE s.entity_type = 'institution'
      AND (SELECT term FROM q) IS NOT NULL
      AND (
          s.search_text ILIKE '%' || (SELECT term FROM q) || '%'
          OR EXISTS (
              SELECT 1 FROM unnest(s.aliases) al
              WHERE al ILIKE '%' || (SELECT term FROM q) || '%')
      )
    ORDER BY
        CASE WHEN s.search_text LIKE lower((SELECT term FROM q)) || '%' THEN 0 ELSE 1 END,
        s.weight DESC, s.label
    LIMIT greatest(1, least(coalesce(p_limit, 20), 100));
$$;
GRANT EXECUTE ON FUNCTION search_institutions(text, int) TO anon, authenticated;

NOTIFY pgrst, 'reload schema';
