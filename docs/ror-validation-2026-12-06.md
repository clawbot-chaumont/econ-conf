# ROR matching validation — 2026-12-06

## Scope

- Snapshot: local ROR v2.16 CSV (2026-11-19), offline.
- Population: 2,444 distinct `(affiliation_raw, institution)` pairs that were
  `affiliation_match.status='auto'` and `institution.ror_status='matched'` at sampling
  time (current, non-superseded rows).
- Sample: 500 pairs drawn uniformly without replacement with seed `20261206`.
- Local/unmatched institutions were excluded from this sample; they are a separate
  population.

## Method

For each pair I compared the raw affiliation with the matched ROR canonical name,
country, match method and confidence. Multi-affiliation strings were checked
institution by institution (e.g. `A; B` should produce one pair for `A` and one for
`B`). A pair was marked wrong when the ROR record was a different organisation or when
a clear multi-affiliation had been collapsed to the wrong single entity.

## Result (before fixes)

| Method | Sample | Correct | Wrong | Agreement |
|---|---:|---:|---:|---:|
| exact | 313 | 311 | 2 | 99.4% |
| alias | 154 | 147 | 7 | 95.5% |
| fuzzy | 33 | 33 | 0 | 100.0% |
| **all** | **500** | **491** | **9** | **98.2%** |

Wilson 95% confidence interval for the overall agreement: **96.6%–99.1%**.

## Errors and corrections

| Raw string | Old match | Correct action |
|---|---|---|
| `US Department of the Treasury; University of Texas at Austin` | Department of the Treasury (Australia) | US Department of the Treasury + UT Austin |
| `King's College; Michigan State University` | Bansomdejchaopraya Rajabhat University (Thailand) | King's College London + Michigan State University |
| `David Eccles School of Business; University of Utah` | Données et algorithmes… (France) | University of Utah |
| `ACPR` | Advocate Center for Pediatric Research | Banque de France (owner-confirmed: ACPR is part of BdF) |
| `Stockholm School of Economics, VU Amsterdam` | Stockholm University | Stockholm School of Economics + VU Amsterdam |
| `Cornerstone` | Cornerstone University | review (ambiguous name, no safe ROR target) |
| `Vasile Lucaciu National College` | Vasile Goldis Western University of Arad | review (no ROR record) |
| `Stockholm School of Economics; CEPR` | Stockholm University | Stockholm School of Economics + CEPR |
| `Collegio Carlo Alberto and University of Torino` | Torino e-district | Collegio Carlo Alberto + University of Turin |

Root causes:

1. ROR aliases/acronyms collide (`ACPR`, `King's College`).
2. The parent/unit fallback ran before multi-affiliation splitting and reduced
   `A; B` to a fuzzy first token (`Stockholm`, `David Eccles`).
3. Some multi-affiliation fragments had no curated alias (`University of Torino`,
   `US Department of the Treasury`).
4. One ambiguous one-word name and one non-ROR school needed explicit review
   overrides.

## Fixes applied

- Guarded the parent/unit matcher so it does not run on `;` / `and` / `&` strings and
  does not use the first-word fallback on comma strings.
- Added safe comma multi-affiliation fallback.
- Added curated aliases (US Treasury, King's College London, David Eccles → Utah,
  ACPR → Banque de France, University of Torino/Turin, SSE, VU Amsterdam).
- Added `review_overrides` for `Cornerstone` and
  `Vasile Lucaciu National College`.
- Added `--refresh-raw` for append-only targeted re-resolution; fixed refresh pairing
  so reducing a multi-affiliation supersedes **all** old rows (tombstones leftovers).
- Added regression cases to `tests/fixtures/affiliation_accuracy.yaml`.

## After fixes

All 9 wrong pairs changed as intended; the other 491 pairs were unchanged. On the
audited sample, 498 pairs are now correct ROR matches and 2 are correctly in review
(no forced ROR match). The sample-level decision agreement is therefore **500/500**,
but this is an in-sample result; the independent pre-fix estimate is **98.2%**.

## Local-unmatched sample audit (residual population)

- Population at sampling time: 1,328 distinct current `affiliation_raw` strings whose
  only current match was a local `ror_status='unmatched'` institution.
- Sample: 200 strings drawn uniformly without replacement with seed `20261207`.
- Full per-item classification: `docs/ror-unmatched-sample-2026-12-06.csv`.

### Fixes applied before classification

1. **Comma location guard.** A trailing single-token city/subdivision/country after a
   full institution name or acronym is no longer treated as a second institution
   (`Miami University, Ohio`; `Queen's University, Kingston`; `MIT, Cambridge`).
   Place tokens come from ROR `country_subdivision_name` and city `name` fields.
2. **Country suffix expansion** (`Saudi Arabia`, `New Zealand`, `Österreich`,
   `Netherland`, …) and HTML entity decoding before matching.
3. **Mixed-separator fallback** for strings such as `A, B; C` and `A, B, and C`,
   plus stripping leading `and`/`&`.
4. **Unit/country ignorables** (`chaire`, `research`, additional country names).
5. **50+ curated aliases** for clear spelling/format variants and school/parent names
   (e.g. `Universita di Bologna`, `University of Texas-Austin`,
   `Česká Národní Banka`, `MIT Sloan`, `Saïd Business School`, `CFR`).
6. Resolved two prior review exceptions with unambiguous ROR targets
   (`University of Barcelona`, `University of Galway`) and removed them from the
   documented exception list.

### Classification result

| Class | Items | Meaning |
|---|---:|---|
| Fixed to ROR | 85 | Clear miss now resolves to the correct institution |
| Genuinely non-ROR | 44 | Company, ministry, government office, or organisation absent from ROR |
| Bad input | 35 | Session name, abstract, role, email, address or title appended by extraction |
| Ambiguous / review | 25 | Documented ambiguous candidates; still hidden from the app |
| Matchable but blocked | 11 | A ROR institution is present, but a non-ROR co-affiliation or unit blocks the whole string |

The 115 items that remain local are therefore not silent matcher misses: 44 have no
ROR target, 35 are extraction defects to fix at the source, 25 are deliberately in
review, and 11 are partially matchable multi-affiliation strings.

After the refresh, distinct current local-unmatched raw strings fell from **1,328 to
1,209** (2,607 author rows). Every non-empty affiliation still has a current match
(`normalize.audit`: `unmatched author rows=0`); no review string is undocumented.
The subsequent ADR-026 replay from raw removed duplicate paper rows and stale match
history, giving **1,131** current local-unmatched raw strings (2,297 author rows).

### Residual follow-ups

- Bad-input strings are extraction defects (session/abstract/role text appended). They
  are tracked under Stage 2 defect regressions, not fixed by guessing institutions.
- The 11 blocked multi-affiliation strings need either a curated alias for the missing
  unit or a general unit/co-affiliation parser improvement; they remain flagged, not
  silently dropped.
