CREATE OR REPLACE FUNCTION public.get_conference_edition(p_edition_id text)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'extensions', 'pg_temp'
AS $function$
DECLARE
    v_page   jsonb;
    v_series text;
    v_year   int;
BEGIN
    v_page := get_conference_page(p_edition_id);
    IF v_page IS NULL THEN
        RETURN NULL;
    END IF;

    v_series := v_page->'edition'->>'series_id';
    v_year   := (v_page->'edition'->>'year')::int;

    RETURN v_page || jsonb_build_object(
        'similar', COALESCE(
            (SELECT jsonb_agg(to_jsonb(s))
             FROM similar_conferences(p_edition_id, 3) AS s), '[]'::jsonb),
        'wrapped', get_conference_wrapped(v_series, v_year),
        'edition_counts', COALESCE((
            SELECT jsonb_agg(jsonb_build_object('edition_id', cs.edition_id, 'papers', cs.papers))
            FROM mv_conference_summary cs
            WHERE cs.edition_id IN (
                SELECT ed.edition_id FROM edition ed WHERE ed.series_id = v_series
            )
        ), '[]'::jsonb)
    );
END;
$function$
;
