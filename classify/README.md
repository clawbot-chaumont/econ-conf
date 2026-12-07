# classify — three-stage JEL classification

Status: optional stage, V0. Network boundary: calls the Vercel AI Gateway only.

Assigns **exactly one** JEL code (letter plus two digits, e.g. `G21`) to each
conference paper using a decision model on the Vercel AI Gateway
(`perplexity/pplx-decider-v1.3` by default).

## Stages

1. **Level 1 — section (letter).** One `choice` question per paper over the 20
   AEA top-level sections (`A`…`Z`).
2. **Level 2 — group (one digit).** One `choice` question per paper over the
   groups inside the section chosen in stage 1 (for example `G1`,
   `G2`, …).
3. **Level 3 — 3-character code.** One `choice` question per paper over the
   codes inside the group chosen in stage 2. This returns a single code, never a
   list.

Every choice label keeps the full AEA hierarchy (section, group, and code
descriptions) so the model sees the parent context at each step. Labels are not
truncated. Splitting the choice set across stages keeps each request smaller
because the model only sees the groups under one letter and the codes under one
group.

The taxonomy is generated from AEA's
[classification tree](https://www.aeaweb.org/econlit/classificationTree.xml) and
bundled at `classify/data/jel_codes.json` (20 sections, 139 groups, 856 codes).

## Billing-aware batching

The Decisions API bills every token in `input` and in each question's
instructions and choices; the shared state is billed once per request. So a batch
of papers is sent as one structured `input` and each paper gets one question:

- `input` — `{"papers": [{id, title, session, program_jel?}, …], "stage1": […],
  "stage2": […]}` as later stages become available
- stage 1 — one question per paper over 20 letter choices
- stage 2 — one question per paper over only its section's groups
- stage 3 — one question per paper over only its group's codes

Batch size is bounded by the 32k context window. Stages 2 and 3 are packed
greedily and stage 1 splits a batch only if it must.

## Usage

```bash
# Estimate tokens and cost without an API key.
make classify-dry-run
python -m classify --dry-run --editions aea-2026 --batch-size 40

# Run (needs AI_GATEWAY_API_KEY).
export AI_GATEWAY_API_KEY=...
python -m classify --batch-size 40 --harvest-aea
```

Useful flags:

| Flag | Meaning |
|---|---|
| `--editions a,b` | Only these edition ids (default: all). |
| `--limit N` | First N papers. |
| `--program-jel-csv FILE` | CSV with `paper_id,jel` hints. |
| `--harvest-aea` | Read JEL hints from archived AEA paper pages. |
| `--model SLUG` | Decision model (default `perplexity/pplx-decider-v1.3`). |
| `--input-price X` | $ per 1M input tokens for the dry-run estimate. |
| `--no-resume` | Ignore existing results and redo every paper. |
| `--persist` / `--no-persist` | Write to the `paper_jel` table (default on). |
| `--persist-only` | Persist the existing JSONL without calling the model. |

## Persistence

Results are saved to the append-only `paper_jel` table (migration 0006). A re-run
inserts a new row whose `supersedes` points at the previous one, so history is
kept. Two views:

- `v_current_paper_jel` — the head of each chain.
- `v_paper_jel` — `paper_title`, `authors`, `score` (= `confidence`), `code`,
  `code_description`, `edition_id`, `session_name`, … ready to query.

Resume checks both the JSONL and `paper_jel`, so a paper already saved is never
sent to the model again. `python -m classify --persist-only` backfills the table
from `classifications.jsonl`.

This stage is **manual only**: it is not part of `make verify`/`check`, collect,
extract, normalize, or the app. Run `make classify` (or `python -m classify`)
when you want it. Apply the migration first with `make db-migrate`.

The corpus already has classifications from the earlier two-stage
`typesafe-ai/jev` run, and resume treats those papers as done. To classify the
whole corpus with this three-stage pipeline and the cheaper model, run
`make classify-rerun` (it passes `--no-resume`). Old rows stay in `paper_jel` and
are superseded; the CSV keeps only the latest row per paper.

Instead of `--no-resume`, a separate `--out-dir` can isolate a run's JSONL and
CSV while still superseding the old rows in the database.

## Input and output

Inputs come from `data/conferences.sqlite` (`paper` joined to `session`). The
optional `program_jel` hint is the JEL printed by the conference program, when
one exists (only AEA 2026 publishes it; the hint is coarse, e.g. `G2`, and is
treated as evidence, not as the answer).

Outputs under `data/jel/`:

- `classifications.jsonl` — append-only, one row per paper; used for resume.
- `classifications.csv` — `paper_id`, `edition_id`, `title`, `session`,
  `program_jel`, `program_jel_source`, `letter`, `code`, `code_description`,
  `letter_confidence`, `code_confidence`, `model`, `classified_at`.

## Cost

The three-stage split is cheaper than the earlier letter-then-all-codes version:
stage 2 offers at most 10 groups, and stage 3 offers only the codes under one
group (at most 10), instead of up to several dozen codes per paper. Output tokens
are free for decision models.

`make classify-dry-run` (with `--no-resume`) estimates the whole corpus. With the
current taxonomy and batch size 40 it reports about **13.0M input tokens**, or
**~$0.13 at $0.01/1M**. The estimator runs about 50% below the gateway's actual
token count, so expect roughly 19–20M billed tokens in practice.

## Tests

`pytest tests/test_classify.py` runs offline with a fake decision client.

## Acceptance

- Stage 1 returns one valid letter per paper; stage 2 returns a valid group
  inside that letter; stage 3 returns one valid 3-character code inside that
  group (validated, never outside the option set).
- Exactly one code is written per paper; output is resumable via the append-only
  JSONL and mirrored to CSV.
- A dry run reports token and cost estimates without an API key.
- `pytest tests/test_classify.py` passes offline.
