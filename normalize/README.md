# `normalize/` — institution consolidation (Stage 3)

**Status:** skeleton.

## Layers, in order

1. **Reference registry** — ROR (deferred by owner, ADR-010) plus local additions for
   central banks, think tanks and other non-academic institutions ROR lacks.
2. **Deterministic** — exact match, alias table, then similarity that handles
   accents, case, punctuation, abbreviations and language variants
   ("BCE" / "ECB" / "Banque Centrale Européenne").
3. **LLM for ambiguity only** — candidates presented to the model, abstention
   ("unknown") allowed, structured output, cached by `sha256(prompt_version+input)`.

## Rules

- Every match stores `method` (`exact`/`alias`/`fuzzy`/`llm`/`manual`) and
  `confidence`.
- Below-threshold matches get `status='review'`; the app never exposes them.
- Confirmed decisions insert a permanent `institution_alias` and are reused.
- Preserve `affiliation_raw` verbatim next to every match; `affiliation_match` is
  append-only (a review inserts a new row with `supersedes`).
- Watch homonyms (campuses), department-level strings, multi-affiliation strings and
  renamed/merged institutions.
- No network access. ROR data will be a local file when introduced.

## Acceptance (README §4 Stage 3)

- ≥95% of affiliations for the 200 most frequent institutions map to the correct
  entity on a hand-checked sample.
- No low-confidence match is exposed without review.

## Do not

- Do not auto-merge fuzzy matches silently (the legacy threshold-92 behaviour is
  explicitly rejected).
- Do not download ROR in this phase.
