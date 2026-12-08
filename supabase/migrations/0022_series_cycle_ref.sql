-- ---------------------------------------------------------------------------
-- 0022_series_cycle_ref — prior-cycle reference dates per series.
--
-- The `edition` table only carries editions that were actually collected
-- (with programme data). To estimate/fallback the CFP lifecycle for an
-- edition whose next CFP isn't announced, we need the *previous* cycle's
-- dates without inventing a full edition row (which would pollute paper and
-- institution counts). This table holds just those reference dates.
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS series_cycle_ref (
    series_id text PRIMARY KEY,
    year int NOT NULL,
    start_date date,
    end_date date,
    cfp_deadline date,
    acceptance_date date,
    registration_deadline date,
    source_url text,
    updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE series_cycle_ref ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS series_cycle_ref_read ON series_cycle_ref;
CREATE POLICY series_cycle_ref_read ON series_cycle_ref FOR SELECT TO anon, authenticated USING (true);
GRANT SELECT ON series_cycle_ref TO anon, authenticated;

-- Seed from researched prior editions (only fully-dated cycles are stored).
INSERT INTO series_cycle_ref (series_id, year, start_date, end_date, cfp_deadline, acceptance_date, registration_deadline, source_url) VALUES
 ('acmfr',   2025, '2025-10-10', NULL, '2025-05-31', NULL, NULL, 'https://www.frbsf.org/news-and-media/news-articles/research-spotlight/2025/04/call-for-papers-2025-conference-on-macro-finance-research/'),
 ('wfa',     2025, '2025-06-22', NULL, '2024-11-18', '2025-03-31', NULL, 'https://westernfinance.org/conference-2026/'),
 ('sic',     2025, '2025-07-07', NULL, '2025-03-20', NULL, NULL, 'https://www.nber.org/conferences/summer-institute-2025'),
 ('ceprps',  2025, '2025-12-05', NULL, '2025-06-15', NULL, NULL, 'https://cepr.org/events/event-series/cepr-paris-symposium/cepr-paris-symposium-2025'),
 ('bfsr',    2024, '2024-04-04', NULL, '2023-10-15', NULL, NULL, 'https://cepr.org/events/4th-bank-italy-bocconi-university-and-cepr-conference-financial-stability-and-regulation'),
 ('pdfm',    2025, '2025-12-18', NULL, NULL, NULL, NULL, 'https://www.paris-december.eu/'),
 ('sbm',     2025, '2025-06-10', NULL, '2024-12-15', '2025-02-01', NULL, 'https://www.bancaditalia.it/media/agenda/2025-06-10_11th-international-conference-on-sovereign-bond-markets'),
 ('scficf',  2025, '2025-06-29', NULL, '2025-02-15', NULL, NULL, 'https://summerfinconf.wixsite.com/mysite/submissions'),
 ('suerf',   2024, '2024-11-18', NULL, '2024-05-31', NULL, NULL, 'https://cebra.org/inflation-inflation-expectations-and-policy-new-perspectives-i-paper-submission-deadline-31-may-2024'),
 ('cmrc',    2025, '2025-10-07', NULL, '2025-05-16', '2025-07-11', NULL, 'https://www.communitybanking.org/news/2025-call-for-papers-and-outstanding-paper-award'),
 ('cnbw',    2025, '2025-12-11', NULL, '2025-10-12', '2025-10-31', '2025-12-05', 'https://web.archive.org/web/20250914215149/https://www.cnb.cz/en/economic-research/conferences-seminars-and-workshops/second-cnb-workshop-on-financial-stability-and-macroprudential-policy/index.html'),
 ('dnbarc',  2025, '2025-11-11', NULL, NULL, NULL, '2025-11-01', 'https://www.dnb.nl/en/research/dnb-research-conferences/annual-research-conferences/2025-the-end-of-stability-rethinking-monetary-and-fiscal-policy-interactions-in-a-turbulent-world/'),
 ('mprc',    2025, '2025-06-10', NULL, NULL, NULL, NULL, 'https://www.ecb.europa.eu/press/conferences/html/20250610_fin_stab_and_macroprud_pol.en.html'),
 ('nbb',     2024, '2024-10-03', NULL, NULL, NULL, NULL, 'https://www.nbb.be/en/news-events/events/conferences/biennial-international-research-conference'),
 ('mofir',   2025, '2025-06-02', NULL, '2025-01-06', '2025-03-30', NULL, 'https://cepr.org/events/15th-mofir-workshop-banking'),
 ('3cmfi',   2025, '2025-01-16', NULL, '2024-10-30', '2024-11-08', '2024-11-30', 'https://www.rcea.world/events/past-events/colloquium-2026/emerging-economic-policy-challenges-in-an-era-of-policrises'),
 ('rcea',    2025, '2025-06-03', NULL, '2025-03-10', '2025-03-15', '2025-04-15', 'https://www.rcea.world/events/past-events/colloquium-2026/the-2026-rcea-international-conference'),
 ('gfa',     2025, '2025-09-19', NULL, '2025-04-30', NULL, '2025-08-31', 'https://www.whu.edu/de/news-insights/events/dgf2026/'),
 ('gfra',    2025, '2025-12-16', NULL, '2025-09-19', '2025-10-15', NULL, 'https://www.banque-france.fr/en/news/11th-green-finance-research-advances'),
 ('icmaif',  2025, '2025-05-29', NULL, '2024-12-31', NULL, NULL, 'https://mscfinman.hmu.gr/icmaif29-conference-announcement-and-call-for-papers/'),
 ('ifabs',   2025, '2025-04-15', NULL, '2025-03-17', '2025-03-22', '2025-03-31', 'https://www.ifabs.org/london2026'),
 ('cmfr',    2025, '2025-05-15', NULL, '2024-11-18', NULL, NULL, 'https://business.lehigh.edu/centers/center-financial-services/news-and-events/annual-conference-financial-market-regulation')
ON CONFLICT (series_id) DO UPDATE SET
  year = EXCLUDED.year, start_date = EXCLUDED.start_date, end_date = EXCLUDED.end_date,
  cfp_deadline = EXCLUDED.cfp_deadline, acceptance_date = EXCLUDED.acceptance_date,
  registration_deadline = EXCLUDED.registration_deadline, source_url = EXCLUDED.source_url,
  updated_at = now();

NOTIFY pgrst, 'reload schema';
