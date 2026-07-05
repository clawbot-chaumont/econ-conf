-- ====================================================================
-- PERFORMANCE INDEXES FOR CONFERENCE DATABASE
-- ====================================================================
-- Deploy: supabase db push
-- Verify: see verification query at bottom
-- ====================================================================

-- SYSTEM PRE-REQUISITE
CREATE EXTENSION IF NOT EXISTS pg_trgm;

-- 1. CONFERENCES TABLE
-- Fixes sequential scans on getConferenceByShortName lookup
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_conferences_short_name 
ON public.conferences (short_name);

-- 2. PARTICIPANTS TABLE
-- Fixes sequential scans when fetching a conference's participant roster
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_participants_conference_id 
ON public.participants (conference_id);

-- Fixes global researcher fuzzy search via ilike '%term%'
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_participants_name_trgm 
ON public.participants USING gin (name gin_trgm_ops);

-- Fixes .contains() query payload execution on the TEXT[] array column
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_participants_institutions_gin 
ON public.participants USING gin (institutions);

-- 3. INSTITUTIONS TABLE
-- Fixes global institution fuzzy search via ilike '%term%'
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_institutions_name_trgm 
ON public.institutions USING gin (name gin_trgm_ops);
