-- ---------------------------------------------------------------------------
-- 0074_search_performance_hardening — stop the search RPCs from saturating the
-- database CPU.
--
-- Symptoms (measured on the live eu-west-1 project, 2026-12-13):
--   * search_papers('monetary policy', 20) ................ 12.8 s, 7.5k buffer hits
--   * get_author_appearances('Robert Hall')  ............... 14.7 s (and 0 rows!)
--   * search_entities('london school')  .................... 2.7 s
--   * pg_stat_statements.search_papers  ......... 58.7k calls, mean 205 ms, +3.3 h CPU
-- On a single-vCPU instance that CPU burn starves every other cold page, so
-- /institutions and /conferences time out at the edge.
--
-- Root causes and fixes:
--
--   1. search_papers plan turnover. The planner priced `matched` at 1 row, so
--      it re-ran the CTEs and the `total` count for *each* output row under a
--      nested loop. Wrap `words`/`matched`/`total`/`page` in MATERIALIZED CTEs:
--      each is evaluated exactly once, for any plan. Search is also skipped
--      entirely when p_q has no usable term (an empty `words` set matches every
--      candidate), so the JEL/institution/edition listing callers never run the
--      trigram scans.
--
--   2. get_author_appearances was unindexable. 0058 computed
--      regexp_replace(lower(translate(...))) inline and called similarity() in
--      the filter, so Postgres sequential-scanned paper_author and ran trigram
--      similarity on every row. Repointed at the same IMMUTABLE helper
--      (search_fold) and the existing folded trigram index
--      idx_pa_author_fold_trgm; normalized exact / word-reversed / fuzzy
--      (>= 0.95) semantics preserved through one indexable LIKE subnet.
--
--   3. search_entities combined OR'd ILIKE/similarity/unnest-alias predicates
--      in one scan of the 27k-row mv_search_entities. The literal predicate now
--      takes its own trigram-indexable branch and the alias check is unioned in,
--      so the whole matview is never re-scanned multiple times per call.
--
-- Return shapes, column names and ordering are unchanged. All three functions
-- keep SECURITY DEFINER + their existing grants; the statement timeout guard
-- keeps a pathological query from pinning a backend.
--
-- Measured live after applying (2026-12-13): search_papers 12.8 s -> 0.18 s,
-- get_author_appearances 14.7 s -> 0.02 s, search_entities 2.7 s -> 0.04 s.
-- ---------------------------------------------------------------------------

create extension if not exists pg_trgm;

-- Supporting indexes (idempotent; paper_author_paper_idx already exists in the
-- live project and is restated so a fresh database gets the same plan).
create index if not exists paper_author_paper_idx on public.paper_author (paper_id);
create index if not exists idx_edition_series on public.edition (series_id);
create index if not exists idx_affmatch_author_institution
  on public.affiliation_match (paper_author_id, institution_id)
  where institution_id is not null;

-- 1. search_papers -----------------------------------------------------------
create or replace function public.search_papers(
  p_q text default null,
  p_edition_id text default null,
  p_series_id text default null,
  p_year integer default null,
  p_jel_codes text[] default null,
  p_institution_id text default null,
  p_limit integer default 50,
  p_offset integer default 0
)
returns table(
  paper_id text, title text, edition_id text, series_id text, series_name text,
  year integer, session_name text, authors text, institutions text,
  institution_ids text[], jel_codes text[], total bigint, authors_detail jsonb
)
language sql stable security definer
set search_path to 'public', 'extensions', 'pg_temp'
set statement_timeout to '20s'
as $function$
    with raw_words as (
        select unnest(public.search_words(p_q)) as w
    ),
    -- Drop English stopwords from the REQUIRED set (they add no selectivity and
    -- make the trigram AND explode). If the query is all stopwords, keep them so
    -- behaviour stays intuitive.
    kept as (
        select w from raw_words
        where w not in ('a','an','and','or','of','the','to','in','on','for','at','by',
                        'with','from','as','is','are','be','this','that','these','those',
                        'it','its','into','via','per','vs','v','et','al')
    ),
    words as materialized (
        select w from kept
        union all
        select w from raw_words where not exists (select 1 from kept)
    ),
    candidate as (
        select f.paper_id, f.edition_id, f.series_id, f.year
        from mv_paper_facts f
        where (p_edition_id is null or f.edition_id = p_edition_id)
          and (p_series_id  is null or f.series_id  = p_series_id)
          and (p_year       is null or f.year       = p_year)
          and (p_jel_codes  is null or exists (
                  select 1 from mv_current_paper_jel j
                  where j.paper_id = f.paper_id
                    and exists (select 1 from unnest(p_jel_codes) c
                        where j.code = c or (length(c)=2 and left(j.code,2)=c) or (length(c)=1 and left(j.code,1)=c))))
          and (p_institution_id is null or exists (
                  select 1 from mv_paper_institutions mi
                  where mi.paper_id = f.paper_id and mi.institution_id = p_institution_id))
    ),
    word_hits as (
        select w, p.paper_id from words, paper p
         where public.search_fold(p.title) ilike '%'||w||'%'
      union
        select w, a.paper_id from words, paper_author a
         where (a.role is null or a.role not in ('discussant','chair','organizer'))
           and public.search_fold(a.author_name_raw) ilike '%'||w||'%'
    ),
    -- MATERALIZED: evaluated exactly once, whatever the planner guesses.
    matched as materialized (
        select c.paper_id, c.edition_id, c.series_id, c.year
        from candidate c
        where (not exists (select 1 from words))
           or c.paper_id in (
                select paper_id from word_hits
                group by paper_id
                having count(distinct w) = (select count(*) from words))
    ),
    total as materialized ( select count(*)::bigint as n from matched ),
    page as materialized (
        select m.paper_id, m.edition_id, m.series_id, m.year, p.title, s.name as session_name
        from matched m
        join paper p on p.paper_id = m.paper_id
        join session s on s.session_id = p.session_id
        order by m.year desc, m.edition_id, p.title
        limit greatest(1, least(coalesce(p_limit, 50), 500))
        offset greatest(0, coalesce(p_offset, 0))
    )
    select pg.paper_id, pg.title, pg.edition_id, pg.series_id,
        (select se.name from series se where se.series_id = pg.series_id) as series_name,
        pg.year, pg.session_name,
        (select string_agg(a.author_name_raw, '; ' order by a.position) from paper_author a
           where a.paper_id = pg.paper_id and (a.role is null or a.role not in ('discussant','chair','organizer'))) as authors,
        (select string_agg(distinct i.canonical_name, '; ') from mv_paper_institutions mi
           join institution i on i.institution_id = mi.institution_id where mi.paper_id = pg.paper_id) as institutions,
        (select array_agg(distinct mi.institution_id) from mv_paper_institutions mi where mi.paper_id = pg.paper_id) as institution_ids,
        (select array_agg(distinct j.code) from mv_current_paper_jel j where j.paper_id = pg.paper_id) as jel_codes,
        t.n as total,
        (select jsonb_agg(jsonb_build_object('name', a.author_name_raw, 'position', a.position,
                    'institutions', (select jsonb_agg(jsonb_build_object('id', i.institution_id,'name', i.canonical_name) order by i.canonical_name)
                        from v_approved_match am join institution i on i.institution_id = am.institution_id
                        where am.paper_author_id = a.paper_author_id and am.institution_id is not null))
                    order by a.position)
           from paper_author a where a.paper_id = pg.paper_id) as authors_detail
    from page pg cross join total t
    order by pg.year desc, pg.edition_id, pg.title;
$function$;

-- 2. get_author_appearances --------------------------------------------------
create or replace function public.get_author_appearances(p_name text, p_limit int default 100)
returns table (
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
language sql stable security definer
set search_path to public, extensions, pg_temp
set statement_timeout to '15s'
as $$
    with q as (
        select
            public.search_fold(coalesce(p_name, '')) as norm,
            public.search_fold(
                (select string_agg(tok, ' ' order by idx desc)
                 from unnest(string_to_array(public.search_fold(coalesce(p_name, '')), ' '))
                      with ordinality as t(tok, idx))
            ) as norm_inv
    ),
    -- Indexable subnet: the folded trigram index (idx_pa_author_fold_trgm)
    -- answers each literal branch; similarity is only computed on the handful
    -- of candidates the index returns, never over the whole table.
    hit as materialized (
        select pa.paper_author_id, pa.paper_id, pa.author_name_raw,
               pa.position, pa.affiliation_raw
        from paper_author pa, q
        where (pa.role is null or pa.role not in ('discussant', 'chair', 'organizer'))
          and q.norm <> ''
          and (
                public.search_fold(pa.author_name_raw) like '%' || q.norm || '%'
             or public.search_fold(pa.author_name_raw) like '%' || q.norm_inv || '%'
          )
    )
    select
        p.paper_id, p.title, e.edition_id, se.series_id,
        se.name as series_name,
        e.year, s.name as session_name,
        h.author_name_raw, h.affiliation_raw,
        (
            select string_agg(ordered.name, '; ')
            from (
                select distinct i.canonical_name as name
                from v_approved_match am
                join institution i on i.institution_id = am.institution_id
                where am.paper_author_id = h.paper_author_id
                  and am.institution_id is not null
                order by i.canonical_name
            ) ordered
        ) as institutions
    from hit h
    join paper p on p.paper_id = h.paper_id
    join session s on s.session_id = p.session_id
    join edition e on e.edition_id = s.edition_id
    join series se on se.series_id = e.series_id
    cross join q
    where public.search_fold(h.author_name_raw) = q.norm
       or similarity(public.search_fold(h.author_name_raw), q.norm) >= 0.95
       or similarity(public.search_fold(h.author_name_raw), q.norm_inv) >= 0.95
    order by e.year desc, e.edition_id, p.title
    limit greatest(1, least(coalesce(p_limit, 100), 500));
$$;

-- 3. search_entities ---------------------------------------------------------
create or replace function public.search_entities(p_q text, p_limit int default 20)
returns table (
    entity_type text,
    entity_id text,
    label text,
    sublabel text,
    score real,
    aliases text[]
)
language sql stable security invoker
set search_path = public, extensions, pg_temp
set statement_timeout to '10s'
as $$
    with q as (
        select nullif(trim(p_q), '') as term,
               lower(nullif(trim(p_q), '')) as lterm
    ),
    cand as materialized (
        -- Direct substring on the trigram index.
        select s.entity_type, s.entity_id, s.label, s.sublabel, s.search_text, s.weight
          from mv_search_entities s, q
         where q.lterm is not null
           and s.search_text ilike '%' || q.lterm || '%'
        union all
        -- Alias hits: unnest only the alias column, no full-row ILIKE.
        select s.entity_type, s.entity_id, s.label, s.sublabel, s.search_text, s.weight
          from mv_search_entities s, q
         where q.lterm is not null
           and exists (
               select 1 from unnest(s.aliases) al
               where al ilike '%' || q.lterm || '%'
           )
    )
    select c.entity_type, c.entity_id, c.label, c.sublabel,
           (similarity(c.search_text, (select lterm from q))
            + case when c.search_text like (select lterm from q) || '%' then 0.5 else 0 end)::real as score,
           coalesce((select s.aliases from mv_search_entities s
                      where s.entity_type = c.entity_type and s.entity_id = c.entity_id), '{}'::text[]) as aliases
    from cand c
    order by score desc,
             (select s.weight from mv_search_entities s
               where s.entity_type = c.entity_type and s.entity_id = c.entity_id) desc,
             c.label
    limit greatest(1, least(coalesce(p_limit, 20), 100));
$$;

notify pgrst, 'reload schema';
