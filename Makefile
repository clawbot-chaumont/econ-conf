BOOTSTRAP_PYTHON ?= python3
VENV ?= .venv
PYTHON ?= $(VENV)/bin/python

.PHONY: install test lint build coverage check verify registry-check data-audit docs-check schema-check stage1-check stage2-check stage3-check stage3-run stage4-check export export-check app-check web analysis-eea analysis-efa analysis-aea normalize-candidates status-report db-migrate db-rebuild db-sync db-register stage1-load crawl-conftool crawl-all parse-conftool conftool-check crawl-cebra parse-cebra collect-nber parse-nber publishcheck parse-cepr crawl-paris parse-paris parse-gdre parse-acmfr parse-ecbarc parse-mprc parse-rcfs parse-gfa parse-pdfm parse-res classify-dry-run classify classify-inferred classify-rerun collect-aea parse-aea serve serve-build serve-check db-export-postgres clean web-backfill-slugs

install:
	@test -x $(PYTHON) || $(BOOTSTRAP_PYTHON) -m venv $(VENV)
	$(PYTHON) -m pip install --upgrade pip
	$(PYTHON) -m pip install -e '.[dev]'

test:
	$(PYTHON) -m pytest -q

lint:
	$(PYTHON) -m ruff check schema collect extract normalize app tests analysis

build:
	$(PYTHON) -m build

coverage:
	$(PYTHON) -m pytest -q \
		--cov=schema --cov=collect --cov=extract --cov=normalize --cov=app \
		--cov-report=term-missing --cov-fail-under=80

# Per-change gate: lint + tests + package build.
check: lint test build

# Final gate: only green when the project is finished (see PROJECT_GOAL.md).
verify: check coverage registry-check data-audit docs-check schema-check stage1-check stage2-check stage3-check stage4-check app-check conftool-check export-check serve-check

registry-check:
	$(PYTHON) -m pytest -q tests/test_registry.py

data-audit:
	$(PYTHON) -m pytest -q tests/test_pilot_dataset.py tests/test_dataset_snapshot.py

docs-check:
	$(PYTHON) -m pytest -q tests/test_docs_contract.py tests/test_layout.py

conftool-check:
	$(PYTHON) -m pytest -q tests/test_conftool_extract.py tests/test_conftool_collect.py

# Stage 0 — schema, migrations, append-only/audit and rebuild tests.
schema-check:
	$(PYTHON) -m pytest -q tests/test_schema.py tests/test_schema_stage2.py tests/test_schema_stage3.py

# Stage 1 — registry sync, raw-file registration and terminal statuses.
stage1-check:
	$(PYTHON) -m pytest -q tests/test_registry_sync.py tests/test_raw_registration.py tests/test_status_reconcile.py

# Stage 2 — shared Document contract, persistence and DB evidence gate.
stage2-check:
	$(PYTHON) -m pytest -q tests/test_extract_contract.py
	$(PYTHON) -m extract.audit

# Stage 3 — ROR matching, flags, review queue and accuracy fixture.
stage3-check:
	$(PYTHON) -m pytest -q tests/test_normalize_ror.py tests/test_affiliation_accuracy_ror.py
	$(PYTHON) -m normalize.audit

# Resolve new affiliations against the local ROR snapshot.
stage3-run:
	$(PYTHON) -m normalize.run

# Stage 4 — approved-only views and CSV/manifest export.
stage4-check:
	$(PYTHON) -m pytest -q tests/test_views.py tests/test_export.py

export:
	$(PYTHON) -m schema.export

export-check: stage4-check export

# Production serving bundle: PostgreSQL DDL/COPY data + JSON + static HTML.
serve-check:
	$(PYTHON) -m pytest -q tests/test_serve.py

serve-build:
	$(PYTHON) -m serve.build

# Only the PostgreSQL materialisation (schema.sql, load.sql, data/*.csv).
db-export-postgres:
	$(PYTHON) -m serve.build --out data/serve

# Stage 4 — read-only query layer and the Streamlit page.
app-check:
	$(PYTHON) -m pytest -q tests/test_app_query.py

web:
	cd web && npm run dev

# Recompute canonical author/institution slugs (lib/slug.ts) and persist them
# into entity_slug_author / entity_slug_institution. Run after refresh_analytics()
# and before POSTing /api/revalidate, so pages read slugs with one indexed lookup
# instead of rebuilding the full index per request. Requires Supabase service key.
web-backfill-slugs:
	node --env-file=web/.env.local web/scripts/backfill_entity_slugs.ts

# Read-only analysis figure (requires the `analysis` extra).
analysis-eea:
	$(PYTHON) analysis/top_institutions.py --edition eea-2026

analysis-efa:
	$(PYTHON) analysis/top_institutions.py --edition efa-2026

analysis-aea:
	$(PYTHON) analysis/top_institutions.py --edition aea-2026

# Read-only ROR candidate suggestions for current local-unmatched institutions.
normalize-candidates:
	$(PYTHON) -m normalize.candidates --edition eea-2026

db-migrate:
	$(PYTHON) -m schema.migrate

db-rebuild:
	$(PYTHON) -m schema.rebuild

# Stage 1 — load the YAML registry and register archived raw files.
db-sync:
	$(PYTHON) -m collect.registry

db-register:
	$(PYTHON) -m collect.register

# Rebuild the schema, then replay the registry and raw archive into it.
stage1-load: db-rebuild db-sync db-register

# Reconcile ``extracted`` statuses with DB evidence and print a per-edition report.
status-report:
	$(PYTHON) -m collect.status

# Owner-authorized: conftool.com robots.txt currently disallows generic crawlers.
crawl-conftool:
	$(PYTHON) -m collect.conftool --edition efa-2026 --ignore-robots

parse-conftool:
	$(PYTHON) -m extract.conftool --raw-dir data/raw/efa-2026 --output-dir data/outputs/efa-2026

# CEBRA requires an account behind Cloudflare; credentials come from the environment.
crawl-cebra:
	$(PYTHON) -m collect.cebra --edition cebra-2026

parse-cebra:
	$(PYTHON) -m extract.cebra

# CEPR Paris Symposium: offline PDF extraction (owner-supplied PDF).
# ESSFM is abandoned for now (ADR-018); the parser keeps its capability.
parse-cepr:
	$(PYTHON) -m extract.cepr --edition ceprps-2026 --strict

# CEPR Paris Symposium: offline HTML extraction (collect.cepr_browser archived
# the two public event pages via headless Chromium past the Cloudflare challenge).
# Owner-authorized browser render; robots.txt is honoured by the collector.
crawl-paris:
	$(PYTHON) -m collect.cepr_browser --edition ceprps-2026

parse-paris:
	$(PYTHON) -m extract.cepr_paris_html --raw-dir data/raw/ceprps-2026 \
		--output-dir data/outputs/ceprps-2026 \
		--published data/conferences/ceprps2026/published/data.json --strict

# GDRE sciencesconf: offline HTML extraction (collect.program archived the pages).
parse-gdre:
	$(PYTHON) -m extract.sciencesconf --raw-dir data/raw/gdre-2026 \
		--output-dir data/outputs/gdre-2026 \
		--published data/conferences/gdre2026/published/data.json --strict

# ACMFR (FRBSF macro-finance), ECB Annual Research Conference and ECB/IMF MPRC:
# offline HTML extraction from archived event pages.
parse-acmfr:
	$(PYTHON) -m extract.frbsf --raw-dir data/raw/ac-mfr \
		--output-dir data/outputs/ac-mfr \
		--published data/conferences/ac-mfr/published/data.json --strict

parse-ecbarc:
	$(PYTHON) -m extract.ecb_html --edition ecbarc-2026 --raw-dir data/raw/ecbarc2026 \
		--output-dir data/outputs/ecbarc-2026 \
		--published data/conferences/ecbarc2026/published/data.json --strict

parse-mprc:
	$(PYTHON) -m extract.ecb_html --edition mprc-2026 --raw-dir data/raw/mprc2026 \
		--output-dir data/outputs/mprc-2026 \
		--published data/conferences/mprc2026/published/data.json --strict

# NBER Summer Institute: archive the index, every sub-conference page and every
# printable agenda, then parse them offline (one session per sub-conference).
collect-nber:
	$(PYTHON) -m collect.nber --edition sic-2026

parse-nber:
	$(PYTHON) -m extract.cli --edition sic-2026

# German Finance Association (DGF) annual meeting: offline PDF extraction.
parse-rcfs:
	$(PYTHON) -m extract.rcfs_pdf --raw-dir data/raw/rcfs-2026 \
		--output-dir data/outputs/rcfs-2026 \
		--published data/conferences/rcfs2026/published/data.json --strict

parse-gfa:
	$(PYTHON) -m extract.dgf_pdf --raw-dir data/raw/gfa2026 \
		--output-dir data/outputs/gfa2026 \
		--published data/conferences/gfa2026/published/data.json --strict

# Paris December Finance Meeting: offline HTML extraction from the archived page.
parse-pdfm:
	$(PYTHON) -m extract.paris_december --raw-dir data/raw/pdfm2026 \
		--output-dir data/outputs/pdfm2026 \
		--published data/conferences/pdfm2026/published/data.json --strict

# Oligo Workshop 2026: offline parse of the archived programme PDF (grid + participants).
parse-oligo:
	$(PYTHON) -m extract.oligo_pdf --edition oligo-2026 --raw-dir data/raw/oligo-2026 \
		--output-dir data/outputs/oligo-2026 --published data/outputs/oligo-2026/published/data.json --strict

# RES: offline parse of the archived Oxford Abstracts GraphQL program.
parse-res:
	$(PYTHON) -m extract.oxford_abstracts --edition res-2026

# AEA/ASSA 2027 preliminary program: archive the Ajax listing + every session page,
# then parse them offline. Prelim sessions use a CSRF-protected search endpoint.
collect-aea:
	$(PYTHON) -m collect.aea --edition aea-2027 --delay 0.5 --workers 8

parse-aea:
	$(PYTHON) -m extract --edition aea-2027

publishcheck:
	$(PYTHON) -m pytest -q tests/test_cepr_extract.py tests/test_cepr_paris_html.py tests/test_cepr_browser_collect.py tests/test_sciencesconf_extract.py tests/test_sciencesconf_collect.py tests/test_ecb_html.py tests/test_frbsf.py tests/test_dgf_pdf.py tests/test_paris_december.py

# Every registered edition except EFA (already collected). The owner authorized
# collection on 2026-12-05, including sfs-2026 / ifabs-2026 (ADR-015 extension).
crawl-all:
	$(PYTHON) -m collect.program --all --exclude efa-2026 --ignore-robots --delay 1.0

# Three-stage JEL classification (Vercel AI Gateway, perplexity/pplx-decider-v1.3).
# Manual only: never part of verify/check and never run automatically.
classify-dry-run:
	$(PYTHON) -m classify --dry-run --no-resume --batch-size 40

# The Perplexity decision model is the classifier of record: `make classify` runs the
# full pass. The `classify-inferred` rules are an offline fallback that only fires when
# no API key is set (`--only-if-no-key`), so they never replace a model decision.
classify: db-migrate
	$(PYTHON) -m classify --batch-size 40 --harvest-aea
	$(PYTHON) -m classify.inferred --only-if-no-key

# Full reclassification with the current three-stage pipeline and model.
# Existing rows are kept and superseded in paper_jel; CSV keeps the latest row.
# Deterministic, offline JEL codes for known gaps (job-market names, short posters).
classify-inferred:
	$(PYTHON) -m classify.inferred

classify-rerun: db-migrate
	$(PYTHON) -m classify --no-resume --batch-size 40 --harvest-aea

clean:
	rm -rf .pytest_cache .ruff_cache dist build .coverage htmlcov
	find . -name __pycache__ -not -path './legacy/*' -not -path './.venv/*' -exec rm -rf {} +

