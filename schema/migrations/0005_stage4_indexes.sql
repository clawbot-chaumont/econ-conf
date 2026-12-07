-- 0005_stage4_indexes — make approved-match views and institution search fast.
--
-- v_approved_match checks `newer.supersedes = am.affiliation_match_id` for every
-- match; without an index this is quadratic and made the 17k-match export take
-- minutes. The institution index serves v_institution_papers/app search.

CREATE INDEX affiliation_match_supersedes_idx
    ON affiliation_match (supersedes);

CREATE INDEX affiliation_match_institution_idx
    ON affiliation_match (institution_id);
