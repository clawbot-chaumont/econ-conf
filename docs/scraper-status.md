# Scraper status — frozen legacy output

Measured 2026-12-04 from `data/conferences/*/published/data.json`.
Definitions: *papers* = paper records in sessions; *clean authors* = usable author names (dict strings and 'Author N' placeholders excluded); *bad papers* = papers whose author list is empty, malformed or placeholder-only.

> This is a frozen legacy measurement. The registry now tracks **43** editions:
> SEA, MEA, EEA_AMERICA and ESSFM were abandoned for now on 2026-12-05 (ADR-018).
> Their historical rows remain below for reference.

## Totals

| Metric | Value |
|---|---|
| Legacy editions measured | 47 |
| With published output | 45 |
| Papers | 8,579 |
| Clean author slots | 12,925 |
| Papers with a clean author list | 6,439 |
| Papers needing an author fix | 2,140 |
| Participants | 16,056 |

## Editions with papers (32)

| Conference | Family | Pilot | Papers | Clean authors (unique) | Bad papers | Participants | Participants linked | Note |
|---|---|---|---:|---:|---:|---:|---:|---|
| AEA | custom | yes | 2,192 | 4,527 | 0 | 4,527 | 4527/4527 |  |
| WEAI | static_html |  | 797 | 745 | 0 | 1,469 | 1413/1469 | 56 participants not linked |
| EEA | static_html | yes | 787 | 778 | 0 | 778 | 778/778 |  |
| NBER_SI | static_html |  | 672 | 0 | 672 | 755 | 755/755 | author objects stringified (953 slots) |
| CEA | static_html |  | 651 | 0 | 651 | 1,228 | 0/1228 | author objects stringified (1313 slots) |
| SIC | static_html |  | 640 | 1,573 | 0 | 1,701 | 1701/1701 |  |
| IAAE | editorial_express |  | 505 | 0 | 505 | 504 | 0/504 | author objects stringified (505 slots) |
| AFA | static_html |  | 364 | 799 | 0 | 799 | 799/799 |  |
| RCEA | editorial_express |  | 276 | 275 | 0 | 281 | 275/281 | 6 participants not linked |
| IFABS | conftool |  | 206 | 560 | 0 | 560 | 560/560 |  |
| ICMAIF | pdf |  | 201 | 443 | 2 | 446 | 443/446 | 2 papers with empty/mixed authors |
| WFA | wfa_portal |  | 156 | 416 | 0 | 542 | 523/542 | 19 participants not linked |
| IRMC | static_html |  | 145 | 0 | 145 | 293 | 0/293 | papers have no authors; participant index not linked |
| SFS | conftool |  | 144 | 395 | 0 | 395 | 395/395 |  |
| AFSE | sciencesconf | yes | 129 | 128 | 0 | 128 | 128/128 |  |
| AFFI | sciencesconf |  | 128 | 124 | 1 | 124 | 124/124 | 1 papers with empty/mixed authors |
| MYE | static_html |  | 119 | 119 | 0 | 119 | 119/119 |  |
| 3CMFI | editorial_express |  | 94 | 194 | 0 | 194 | 194/194 |  |
| JMA | sciencesconf |  | 93 | 0 | 93 | 106 | 91/106 | author objects stringified (98 slots) |
| RFILB | static_html |  | 47 | 73 | 0 | 71 | 71/71 |  |
| DES | pdf |  | 45 | 84 | 0 | 86 | 84/86 | 2 participants not linked |
| SSFMR | static_html |  | 36 | 98 | 3 | 34 | 33/34 | 3 papers with empty/mixed authors |
| SWCFI | static_html |  | 25 | 1 | 24 | 0 | 0 | 3 placeholder authors ('Author N') |
| MOFIR | pdf |  | 22 | 0 | 22 | 37 | 0/37 | author objects stringified (25 slots) |
| WCIEA | pdf |  | 21 | 38 | 0 | 20 | 19/20 | 1 participants not linked |
| SCFICF | static_html |  | 18 | 0 | 18 | 30 | 0/30 | papers have no authors; participant index not linked |
| CSRA | static_html |  | 15 | 12 | 4 | 0 | 0 | 4 papers with empty/mixed authors |
| BFSR | pdf |  | 12 | 32 | 0 | 40 | 32/40 | 8 participants not linked |
| SFWFIR | pdf |  | 12 | 33 | 0 | 36 | 33/36 | 3 participants not linked |
| CMFR | editorial_express |  | 10 | 26 | 0 | 26 | 26/26 |  |
| BDPCEPR | pdf |  | 9 | 28 | 0 | 39 | 0/39 | participant index not linked to papers |
| BWBFI | static_html |  | 8 | 24 | 0 | 37 | 24/37 | 13 participants not linked |

## Editions without papers (15)

| Conference | Family | Sessions | Participants | State |
|---|---|---:|---:|---|
| ACMFR | editorial_express | 0 | 0 | program not published yet |
| CEBRA | static_html | 0 | 0 | program not published yet |
| CEPRPS | pdf | 0 | 0 | program not published yet |
| CMRC | static_html | 0 | 4 | participants only — program/sessions not published or not extracted |
| ECBARC | static_html | 0 | 0 | program not published yet |
| EEA_AMERICA | static_html | 0 | 0 | never scraped — no folder/output |
| EFA | conftool | 0 | 641 | participants only — program/sessions not published or not extracted |
| ESSFM | static_html | 0 | 0 | program not published yet |
| GDRE | sciencesconf | 0 | 0 | program not published yet |
| GFA | static_html | 0 | 0 | program not published yet |
| MEA | static_html | 0 | 0 | never scraped — no folder/output |
| MPRC | static_html | 0 | 0 | program not published yet |
| PDFM | static_html | 0 | 0 | program not published yet |
| RES | static_html | 123 | 6 | sessions only — papers not extracted |
| SEA | static_html | 0 | 0 | program not published yet |

## Worklist by leverage

1. **Parser fix, no network (1,943 papers):** NBER_SI (672), CEA (651), IAAE (505), JMA (93), MOFIR (22) publish author objects as Python-dict strings such as `"{'name': '...', 'institution': '...'}"`. The raw scraper output has proper `list[dict]` authors; fixing the parse layer recovers names, affiliations and participant links without re-downloading.
2. **Author extraction (191 papers):** IRMC (145) and SCFICF (18) have papers with zero authors although participant lists exist (293 and 30 people, none linked); SWCFI (24) uses `Author 1..N` placeholders and has no participant index; CSRA (4) mixes name and affiliation in one string.
3. **Program structure:** RES has 123 sessions but zero papers; EFA has 641 participants with paper titles but zero sessions.
4. **Never scraped (2, now abandoned):** EEA_AMERICA and MEA have no folder and no output.
5. **Wait for program publication (10, now resolved or abandoned):** the eight remaining registered editions (ACMFR, CEBRA, CEPRPS, ECBARC, GDRE, GFA, MPRC, PDFM) have since been extracted; ESSFM and SEA are abandoned (ADR-018). CMRC (4 participants) also has no published program.
6. **Minor gaps:** ICMAIF 2 papers, AFFI 1, SSFMR 3 plus 65 unlinked author names; BDPCEPR 39 participants unlinked; WCIEA (19) and RFILB (2) name mismatches.

Pilots are clean: AEA 2,192 papers / 4,527 authors / 4,527 participants; EEA 787 / 778 / 778; AFSE 129 / 128 / 128 (AFSE has no affiliations in the source).

## Update — EFA 2026 ConfTool re-run (2026-12-04)

The table above is the frozen legacy snapshot. EFA has since been re-collected and
re-extracted with the new `collect/conftool.py` + `extract/conftool.py`:

| Metric | Legacy EFA | New EFA |
|---|---:|---:|
| Sessions | 0 | **93** (81 with papers, 12 social/empty) |
| Papers | 0 | **243** |
| Author slots | 0 | 707 |
| Unique authors | 641 participants | **641** (639 name overlap) |
| Authors with affiliation | 0 linked | 632 slots / 89.4% |
| Distinct institutions | 284 (with 3 field-word artefacts) | **337 (0 artefacts)** |
| Multi-affiliation authors | 69 records / 16 false splits | **43 unique authors, 0 false splits** |
| Validation errors | n/a | **0** |

The 75 authors without affiliation are on papers whose source has no
`paper_organisation` block; they stay `null`. See `docs/efa-2026-conftool.md` for the
full report and `tests/test_conftool_extract.py` for the real session-570 fixture.

IFABS 2026 and SFS 2026 still need the same re-collection/re-extraction; the legacy
IFABS output has 96 of 174 multi-author papers with every author sharing the same
≥2 institutions.
