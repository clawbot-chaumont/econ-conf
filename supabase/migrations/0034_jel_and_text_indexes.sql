-- ---------------------------------------------------------------------------
-- 0034_jel_and_text_indexes — index the columns the live drill-down RPCs scan.
--
-- Measured on the free-tier project (work_mem ~2 MB): the JEL ranking RPCs
-- (get_jel_institutions/get_jel_conferences/get_jel_subcodes) and the text
-- search in search_papers/get_author_appearances did full sequential scans plus
-- hash/sort over the whole corpus on every call, spilling to temp files and
-- exhausting the Disk IO / usage budget. These indexes turn those scans into
-- index/Bitmap scans.
--
--   * mv_paper_facts needs jel_letter / jel_level2 / jel_code for the JEL
--     GROUP BYs (it previously only had paper_id and edition_id).
--   * paper.title and paper_author.author_name_raw need trigram indexes for the
--     `ILIKE '%q%'` / similarity() predicates (pg_trgm is already enabled).
--
-- IF NOT EXISTS keeps this idempotent and harmless on an already-indexed DB.
-- ---------------------------------------------------------------------------

CREATE INDEX IF NOT EXISTS mv_paper_facts_jel_letter
    ON mv_paper_facts (jel_letter);
CREATE INDEX IF NOT EXISTS mv_paper_facts_jel_level2
    ON mv_paper_facts (jel_level2);
CREATE INDEX IF NOT EXISTS mv_paper_facts_jel_code
    ON mv_paper_facts (jel_code);
CREATE INDEX IF NOT EXISTS mv_paper_facts_year
    ON mv_paper_facts (year);

CREATE EXTENSION IF NOT EXISTS pg_trgm;
CREATE INDEX IF NOT EXISTS paper_title_trgm
    ON paper USING gin (title gin_trgm_ops);
CREATE INDEX IF NOT EXISTS paper_author_name_trgm
    ON paper_author USING gin (author_name_raw gin_trgm_ops);

ANALYZE mv_paper_facts;
ANALYZE paper;
ANALYZE paper_author;

NOTIFY pgrst, 'reload schema';
