-- ---------------------------------------------------------------------------
-- get_conference_wrapped(p_series text, p_year int)
--
-- One read for the shareable "Conference Wrapped" card and the on-site Share Kit
-- modal of an edition page (`/conferences/[series]/[year]`). It resolves the
-- published edition of a series/year and returns:
--
--   meta              series, year, title (year-suffixed), host, city_country,
--                     date_label, short_url
--   summary           paper_count, size_tier, country_count,
--                     top3_country_share_pct, institution_count
--   top_institutions  top 5 { name, iso2, papers, share_pct }
--   top_topics        top 5 JEL level-2 { jel_code, name, papers, share_pct }
--
-- Missing values are NULL instead of failing: no programme -> zero counts and
-- empty lists; missing host / dates / country -> NULL fields; an institution
-- without a country -> iso2 NULL (the card then omits its flag); fewer than 5
-- institutions or topics -> a shorter list.
--
-- `top_institutions` also carries `institution_id` so the web Share Kit can
-- reuse the canonical link, and `top_topics` carries `max_papers` (the #1
-- topic's count) so the card can normalise its fill bars without a second read.
-- `share_pct` is a 0-100 number rounded to one decimal.
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION get_conference_wrapped(p_series text, p_year int)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = public, extensions, pg_temp
AS $$
DECLARE
    e edition%ROWTYPE;
    se series%ROWTYPE;
    v_title     text;
    v_papers    numeric := 0;
    v_inst_n    int := 0;
    v_country_n int := 0;
    v_top3      numeric;
    v_tier      text;
    v_tier_num  int;
    v_insts     jsonb := '[]'::jsonb;
    v_topics    jsonb := '[]'::jsonb;
BEGIN
    SELECT * INTO e
    FROM edition
    WHERE series_id = p_series AND year = p_year AND status <> 'gone'
    LIMIT 1;
    IF NOT FOUND THEN RETURN NULL; END IF;

    SELECT * INTO se FROM series WHERE series_id = p_series;

    v_title := coalesce(se.name, p_series);
    IF position(e.year::text IN v_title) = 0 THEN
        v_title := v_title || ' ' || e.year::text;
    END IF;

    v_papers    := coalesce((SELECT papers FROM mv_conference_summary
                              WHERE edition_id = e.edition_id), 0);
    v_inst_n    := coalesce((SELECT inst_n FROM mv_conference_openness
                              WHERE edition_id = e.edition_id),
                            (SELECT institutions FROM mv_conference_summary
                              WHERE edition_id = e.edition_id), 0);
    v_country_n := coalesce((SELECT country_n FROM mv_conference_openness
                              WHERE edition_id = e.edition_id), 0);
    v_top3      := (SELECT country_top3_share FROM mv_conference_openness
                      WHERE edition_id = e.edition_id);

    -- Conference-size bands mirror web/components/MetricStrip.tsx SIZE_BANDS.
    v_tier_num := v_papers::int;
    v_tier := CASE
        WHEN v_tier_num BETWEEN 1 AND 24  THEN 'Small (under 25)'
        WHEN v_tier_num BETWEEN 25 AND 79 THEN 'Medium (25–79)'
        WHEN v_tier_num BETWEEN 80 AND 199 THEN 'Large (80–199)'
        WHEN v_tier_num > 199 THEN 'Flagship (200+)'
        ELSE NULL
    END;

    -- Top institutions: the `mv_conference_top_institutions` aggregate does not
    -- carry a country, so resolve each institution's country from `institution`
    -- and map it to an ISO-3166 alpha-2 code for the flag.
    SELECT coalesce(jsonb_agg(jsonb_build_object(
               'institution_id', t.institution_id,
               'name', t.canonical_name,
               'iso2', t.iso2,
               'papers', t.papers,
               'share_pct', t.share_pct)
               ORDER BY t.papers DESC, t.canonical_name), '[]'::jsonb)
    INTO v_insts
    FROM (
        SELECT ranked.institution_id, ranked.canonical_name, ranked.papers,
               ranked.share_pct,
               CASE WHEN ii.country IS NULL
                    THEN NULL
                    ELSE (
                        SELECT js.key
                        FROM (VALUES
                            ('Afghanistan','AF'),('Albania','AL'),('Algeria','DZ'),('Argentina','AR'),
                            ('Armenia','AM'),('Australia','AU'),('Austria','AT'),('Azerbaijan','AZ'),
                            ('Bahrain','BH'),('Bangladesh','BD'),('Belgium','BE'),('Bolivia','BO'),
                            ('Brazil','BR'),('Bulgaria','BG'),('Burundi','BI'),('Cameroon','CM'),
                            ('Canada','CA'),('Chile','CL'),('China','CN'),('Colombia','CO'),
                            ('Costa Rica','CR'),('Croatia','HR'),('Cyprus','CY'),
                            ('Czech Republic','CZ'),('Czechia','CZ'),('Denmark','DK'),
                            ('DR Congo','CD'),('Democratic Republic of the Congo','CD'),
                            ('Ecuador','EC'),('Egypt','EG'),('Estonia','EE'),
                            ('Faroe Islands','FO'),('Finland','FI'),('France','FR'),
                            ('Georgia','GE'),('Germany','DE'),('Ghana','GH'),('Greece','GR'),
                            ('Hong Kong','HK'),('Hungary','HU'),('Iceland','IS'),('India','IN'),
                            ('Indonesia','ID'),('Iran','IR'),('Iraq','IQ'),('Ireland','IE'),
                            ('Israel','IL'),('Italy','IT'),('Ivory Coast','CI'),
                            ('Côte d''Ivoire','CI'),('Japan','JP'),('Jordan','JO'),
                            ('Kazakhstan','KZ'),('Kenya','KE'),('Kuwait','KW'),('Latvia','LV'),
                            ('Lebanon','LB'),('Liechtenstein','LI'),('Lithuania','LT'),
                            ('Luxembourg','LU'),('Macao','MO'),('Macau','MO'),('Malawi','MW'),
                            ('Malaysia','MY'),('Malta','MT'),('Mexico','MX'),('Monaco','MC'),
                            ('Montenegro','ME'),('Morocco','MA'),('Netherlands','NL'),
                            ('The Netherlands','NL'),('New Zealand','NZ'),('Nigeria','NG'),
                            ('North Macedonia','MK'),('Norway','NO'),('Pakistan','PK'),
                            ('Peru','PE'),('Philippines','PH'),('Poland','PL'),('Portugal','PT'),
                            ('Qatar','QA'),('Romania','RO'),('Russia','RU'),
                            ('Russian Federation','RU'),('Saudi Arabia','SA'),('Serbia','RS'),
                            ('Singapore','SG'),('Slovakia','SK'),('Slovenia','SI'),
                            ('South Africa','ZA'),('South Korea','KR'),('Korea','KR'),
                            ('Spain','ES'),('Sweden','SE'),('Switzerland','CH'),('Taiwan','TW'),
                            ('Thailand','TH'),('Tunisia','TN'),('Türkiye','TR'),('Turkey','TR'),
                            ('Uganda','UG'),('Ukraine','UA'),('United Arab Emirates','AE'),
                            ('United Kingdom','GB'),('United States','US'),
                            ('United States of America','US'),('Uruguay','UY'),
                            ('Vietnam','VN'),('Zambia','ZM')
                        ) AS js(name, key)
                        WHERE lower(js.name) = lower(ii.country)
                        LIMIT 1
                    )
               END AS iso2
        FROM (
            SELECT t.institution_id, t.canonical_name, t.papers,
                   round(t.share * 100, 1) AS share_pct
            FROM mv_conference_top_institutions t
            WHERE t.edition_id = e.edition_id
            ORDER BY t.papers DESC, t.canonical_name
            LIMIT 5
        ) ranked
        LEFT JOIN institution ii ON ii.institution_id = ranked.institution_id
    ) t;

    -- Top JEL level-2 topics. `share_pct` is relative to the top topic (fill
    -- bars consume the same scale), `max_papers` is that #1 count. Level-2
    -- names are spliced out of a leaf-code description (e.g. "G1. General
    -- Financial Markets" from the G11 row) mirroring web/lib/jel.ts.
    SELECT coalesce(jsonb_agg(jsonb_build_object(
               'jel_code', tp.jel_code,
               'name', tp.name,
               'papers', tp.papers,
               'share_pct', round(tp.papers::numeric * 100 / nullif(tp.max_papers, 0), 1),
               'max_papers', tp.max_papers)
               ORDER BY tp.papers DESC, tp.jel_code), '[]'::jsonb)
    INTO v_topics
    FROM (
        SELECT j.jel_level2 AS jel_code,
               coalesce(
                   (
                     SELECT btrim(regexp_replace(seg, '^' || j.jel_level2 || '[.]', ''))
                     FROM (
                        SELECT btrim(s) AS seg,
                               left(btrim(s), position('.' IN btrim(s)) - 1) AS code_part
                        FROM unnest(string_to_array(
                                 (SELECT dv.description FROM get_jel_descriptions() dv
                                   WHERE dv.code LIKE j.jel_level2 || '_'
                                   ORDER BY dv.code LIMIT 1), ', ')) s
                     ) segs
                     WHERE segs.code_part = j.jel_level2
                     LIMIT 1
                   ),
                   j.jel_level2) AS name,
               j.papers,
               max(j.papers) OVER () AS max_papers
        FROM (
            SELECT jel_level2, papers
            FROM mv_conference_jel_profile
            WHERE edition_id = e.edition_id AND jel_level2 IS NOT NULL
            ORDER BY papers DESC, jel_level2
            LIMIT 5
        ) j
    ) tp;


    RETURN jsonb_build_object(
        'meta', jsonb_build_object(
            'series', e.series_id,
            'year', e.year,
            'title', v_title,
            'host', e.host_institution,
            'city_country', nullif(concat_ws(', ', nullif(e.city, ''), nullif(e.country, '')), ''),
            'date_label', CASE
                WHEN e.start_date IS NULL OR e.start_date = '' THEN NULL
                WHEN e.end_date IS NULL OR e.end_date = '' OR e.end_date = e.start_date
                    THEN to_char(e.start_date::date, 'DD Mon YYYY')
                ELSE to_char(e.start_date::date, 'DD Mon') || ' – ' || to_char(e.end_date::date, 'DD Mon YYYY')
            END,
            'short_url', 'econwip.eu/conferences/' || e.series_id || '/' || e.year
        ),
        'summary', jsonb_build_object(
            'paper_count', v_papers,
            'size_tier', v_tier,
            'country_count', v_country_n,
            'top3_country_share_pct', CASE WHEN v_top3 IS NULL THEN NULL
                                           ELSE round(v_top3 * 100, 1) END,
            'institution_count', v_inst_n
        ),
        'top_institutions', v_insts,
        'top_topics', v_topics
    );
END;
$$;
REVOKE ALL ON FUNCTION get_conference_wrapped(text, int) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION get_conference_wrapped(text, int) TO anon, authenticated;

NOTIFY pgrst, 'reload schema';
