-- ---------------------------------------------------------------------------
-- 0044_affi_title_repairs — restore AFFI 2026 paper titles captured truncated.
--
-- The pre-refactor AFFI pipeline parsed the official programme PDF with a
-- line-joining heuristic that cut wrapped titles at a colon or line break,
-- producing half-sentences such as "Tales that Cost:",
-- "Liquidity transfer through trade credit: The" and "Does the gender gap in".
-- The corrected extractor (data/conferences/affi2026/parser_affi.py) recovers
-- the complete titles from the official programme PDF
-- (https://drive.uca.fr/f/af1e47423c0f4c42a1ca/, archived under data/raw/affi-2026).
--
-- The paper table is append-only. This is a verified source-data correction, so
-- the append-only guard is lifted for the duration of the transaction, the
-- guarded UPDATEs run (each matched on paper_id AND current title, so the
-- migration is idempotent and cannot touch any other row), and the guard is
-- restored. paper_id and every derived identifier are unchanged; only the
-- human-readable title text is corrected.
-- ---------------------------------------------------------------------------

ALTER TABLE paper DISABLE TRIGGER paper_no_update;


UPDATE paper SET title = '(Every) 15 seconds to alpha: Long/short optimization with EVT' WHERE paper_id = 'paper_b1a396a233ab6bcde909' AND title = '(Every) 15 seconds to alpha:';
UPDATE paper SET title = 'AI-Enabled Risk Assessment and the Structure of Audit Markets' WHERE paper_id = 'paper_77c9f3c3f34fd7c6b2dd' AND title = 'AI-Enabled Risk Assessment and';
UPDATE paper SET title = 'Institutional Ownership and Underpricing of Corporate Green Bonds' WHERE paper_id = 'paper_b0a795a8e257aff4933d' AND title = 'Biodiversity Bonds Institutional Ownership and';
UPDATE paper SET title = 'Born Here, Grown Elsewhere: The Cross-Border Exfiltration of Unicorns' WHERE paper_id = 'paper_017c5734b232ba94901f' AND title = 'Born Here, Grown Elsewhere:';
UPDATE paper SET title = 'Bridging Structured Knowledge and Data: A Unified Framework with Finance Applications' WHERE paper_id = 'paper_23075d53653c8115c7a7' AND title = 'Bridging Structured Knowledge and Data:';
UPDATE paper SET title = 'Building the Future Together: How Savings Goals of Spouses Shape Risky Asset Allocation' WHERE paper_id = 'paper_8356b6a99bc28606ef19' AND title = 'Building the Future Together:';
UPDATE paper SET title = 'CEO Organizational Identification and Mergers and Acquisitions' WHERE paper_id = 'paper_93581d3b164cdbe9f057' AND title = 'CEO Organizational Identification and';
UPDATE paper SET title = 'Cooperative Finance: Disentangling Governance and Behavioral Biases with Prospect Theory' WHERE paper_id = 'paper_946e6f61f9e1784ce644' AND title = 'Cooperative Finance:';
UPDATE paper SET title = 'Does the gender gap in financial literacy decrease over time?' WHERE paper_id = 'paper_e39fe6f43b0d3ad4576b' AND title = 'Does the gender gap in';
UPDATE paper SET title = 'Downsizing in Business Groups: The Role of Internal Capital and Labor Markets' WHERE paper_id = 'paper_131970b0bbcd7f87188c' AND title = 'Downsizing in Business Groups:';
UPDATE paper SET title = 'Early or Forced? The Determinants of Preemptive and Distressed Sovereign Debt Restructurings' WHERE paper_id = 'paper_b5f6c03897b4c2d21d57' AND title = 'Early or Forced? The Determinants of';
UPDATE paper SET title = 'Environmental Disclosures in Global Supply Chains' WHERE paper_id = 'paper_b3368564a316b1ba85a8' AND title = 'Environmental Disclosures in';
UPDATE paper SET title = 'ESG Uncertainty Risk and Financial Stability: Evidence from the European and American Banking System' WHERE paper_id = 'paper_ce2dc673d4370af14fe9' AND title = 'ESG Uncertainty Risk and Financial Stability:';
UPDATE paper SET title = 'Firm-Level Determinants of Green Bond Issuance in a Global, Institutionally Heterogeneous Setting' WHERE paper_id = 'paper_0741ea4a0bfc76cd71b7' AND title = 'Firm-Level Determinants of';
UPDATE paper SET title = 'From Market Indices to Wealth Indices: A Framework for Measuring Household Financial Returns' WHERE paper_id = 'paper_5354c7247a6395e27fc9' AND title = 'From Market Indices to Wealth Indices:';
UPDATE paper SET title = 'Geopolitical Risk and the U.S. Stock Market: A Comparative Portfolio Analysis' WHERE paper_id = 'paper_7989618956750043e76b' AND title = 'Geopolitical Risk and the U.S. Stock Market:';
UPDATE paper SET title = 'Heterogenous Ex-Dividend Pricing: Disentangling Taxes and Frictions' WHERE paper_id = 'paper_03b0c6aa0e658ab006c9' AND title = 'Heterogenous Ex-Dividend Pricing:';
UPDATE paper SET title = 'Hold-up in Syndicated Lending: Why Do Bank Relationships Lead to Higher Costs for High-Rated Firms?' WHERE paper_id = 'paper_c756368701ff8a16e9e4' AND title = 'Hold-up in Syndicated Lending:';
UPDATE paper SET title = 'Investor behavior in the pre-opening: the role of price impact and strategic interaction' WHERE paper_id = 'paper_0896457ab28b07ee7aa8' AND title = 'Investor behavior in the pre-opening:';
UPDATE paper SET title = 'Liquidity transfer through trade credit: The case of the pandemic shock in France' WHERE paper_id = 'paper_f10e9903a2664860e746' AND title = 'Liquidity transfer through trade credit: The';
UPDATE paper SET title = 'Multidimensional Sustainability and Financial Performance in the French Wine Cooperative Sector' WHERE paper_id = 'paper_109fe25a57cf991af596' AND title = 'Multidimensional Sustainability and';
UPDATE paper SET title = 'Non-Fundamental Price Risk and Non-GAAP Reporting' WHERE paper_id = 'paper_5c89f6ae92ac252b8cb7' AND title = 'Non-Fundamental Price Risk and';
UPDATE paper SET title = 'On the Insurance of Environmental Risks: Pricing in a Mean-Reverting Scenario-Based Levy Framework' WHERE paper_id = 'paper_8f3f3fe012e9ba8a1e8a' AND title = 'On the Insurance of Environmental Risks:';
UPDATE paper SET title = 'One''s Company, Two''s a Crowd: Female Representation and the Value of Diversity in Startup Fundraising' WHERE paper_id = 'paper_e04cdeebd4b5df3b6979' AND title = 'One''s Company, Two''s a Crowd:';
UPDATE paper SET title = 'Persistent Anomalies and Nonstandard Errors' WHERE paper_id = 'paper_36271b36e1daacfb5688' AND title = 'Persistent Anomalies and';
UPDATE paper SET title = 'Private Equity and Pre-Investment Ownership Structure' WHERE paper_id = 'paper_fc4cdd91b32b3936aa6a' AND title = 'Private Equity and';
UPDATE paper SET title = 'Round trip trades, short-termism and momentum' WHERE paper_id = 'paper_1c332e688a313bda44b1' AND title = 'Round trip trades,';
UPDATE paper SET title = 'Structural Monetary Policy, Banking Competition Networks, and Commercial Bank Risk-Taking' WHERE paper_id = 'paper_f7578a1a36efaba3f48b' AND title = 'Structural Monetary Policy,';
UPDATE paper SET title = 'Sustainable Bonds & Corporate Climate Change Exposure' WHERE paper_id = 'paper_a41adc1e7941cc32840b' AND title = 'Sustainable Bonds &';
UPDATE paper SET title = 'Limits to Arbitrage in Decentralized Finance' WHERE paper_id = 'paper_6a1df1597aeb94b4ee24' AND title = 'Swaminathan Limits to Arbitrage in';
UPDATE paper SET title = 'Tales that Cost: Folklore and Bank Loan Spreads' WHERE paper_id = 'paper_be87da7176ced6fd4f9f' AND title = 'Tales that Cost:';
UPDATE paper SET title = 'The Elusive CAPM: Idiosyncratic News and the Tilt of the Security Market Line' WHERE paper_id = 'paper_368f26d9ac9a28a7601f' AND title = 'The  Elusive CAPM: Idiosyncratic News and';
UPDATE paper SET title = 'The Welfare Implication of Information Disclosure Frequency' WHERE paper_id = 'paper_ceaa5938ced9062df436' AND title = 'The Welfare Implication of';
UPDATE paper SET title = 'Two Levers, One Goal: The Complementary Role of Commission and Fees Income and Loan Loss Provisions in Bank Earnings Management' WHERE paper_id = 'paper_55810b7d23a4b87c2937' AND title = 'Two Levers, One Goal: The';
UPDATE paper SET title = 'Understanding Governance Incidents in Interlocked Firms: Evidence from CEO Compensation' WHERE paper_id = 'paper_9122135c216dd2610167' AND title = 'Understanding Governance Incidents in';
UPDATE paper SET title = 'When investing feels right: How affect heuristics shape green investment decisions' WHERE paper_id = 'paper_4c763098c73330693094' AND title = 'When investing feels right:';
UPDATE paper SET title = 'When Sales Fall, Working Capital Stays: Asymmetric Adjustment in Liquidity Management' WHERE paper_id = 'paper_9ffd10c056b76f5b6efc' AND title = 'When Sales Fall, Working Capital Stays:';


UPDATE paper SET title = 'Connected Shareholders at the Gate: Investment Banking Ties and Mutual Fund Voting' WHERE paper_id = 'paper_8950c156ede9cfc05a17' AND title = 'Connected Shareholders at the';
UPDATE paper SET title = 'Context-Dependent Memory and Disagreement: Evidence from Household Inflation Expectations' WHERE paper_id = 'paper_ec59c67465a07b5ae6c0' AND title = 'Context-Dependent Memory and Disagreement: Evidence from';
UPDATE paper SET title = 'Experience as Social Capital: Evidence from Mutual Funds' WHERE paper_id = 'paper_515d66f8e9b488478ef7' AND title = 'Experience as Social Capital: Evidence from';
UPDATE paper SET title = 'Private Capital Markets as a Proving Ground for SPAC Sponsors' WHERE paper_id = 'paper_a29349643e8801676bbe' AND title = 'Private Capital Markets as a';
UPDATE paper SET title = 'Save The Date: Analyst/Investor Days as a Trading Signal' WHERE paper_id = 'paper_73753c7c0f47d4130012' AND title = 'Save The Date: Analyst/Investor Days as a';
UPDATE paper SET title = 'The Effects of Banking Consolidation on Commercial Borrowers: Evidence from Croatia' WHERE paper_id = 'paper_4f100b56cfc34cb2135e' AND title = 'The Effects of Banking Consolidation on';
ALTER TABLE paper ENABLE TRIGGER paper_no_update;

NOTIFY pgrst, 'reload schema';
