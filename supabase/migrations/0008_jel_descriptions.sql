-- Compact JEL taxonomy lookup for headings and chips.
CREATE OR REPLACE FUNCTION get_jel_descriptions()
RETURNS TABLE (code text, description text)
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = public, extensions, pg_temp
AS $$
    SELECT code, max(code_description) AS description
    FROM v_current_paper_jel
    GROUP BY code
    ORDER BY code;
$$;
GRANT EXECUTE ON FUNCTION get_jel_descriptions() TO anon, authenticated;
NOTIFY pgrst, 'reload schema';
