BOOTSTRAP_PYTHON ?= python3
VENV ?= .venv
PYTHON ?= $(VENV)/bin/python

.PHONY: install test lint build coverage check verify registry-check data-audit docs-check schema-check stage1-check stage2-check status-report db-migrate db-rebuild db-sync db-register stage1-load crawl-conftool crawl-all parse-conftool conftool-check crawl-cebra parse-cebra publishcheck parse-cepr crawl-paris parse-paris parse-gdre parse-acmfr parse-ecbarc parse-mprc parse-gfa parse-pdfm clean

install:
	@test -x $(PYTHON) || $(BOOTSTRAP_PYTHON) -m venv $(VENV)
	$(PYTHON) -m pip install --upgrade pip
	$(PYTHON) -m pip install -e '.[dev]'

test:
	$(PYTHON) -m pytest -q

lint:
	$(PYTHON) -m ruff check schema collect extract normalize app tests

build:
	$(PYTHON) -m build

coverage:
	$(PYTHON) -m pytest -q \
		--cov=schema --cov=collect --cov=extract --cov=normalize --cov=app \
		--cov-report=term-missing --cov-fail-under=80

# Per-change gate: lint + tests + package build.
check: lint test build

# Final gate: only green when the project is finished (see PROJECT_GOAL.md).
verify: check coverage registry-check data-audit docs-check schema-check stage1-check stage2-check conftool-check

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
	$(PYTHON) -m pytest -q tests/test_schema.py tests/test_schema_stage2.py

# Stage 1 — registry sync, raw-file registration and terminal statuses.
stage1-check:
	$(PYTHON) -m pytest -q tests/test_registry_sync.py tests/test_raw_registration.py tests/test_status_reconcile.py

# Stage 2 — shared Document contract, persistence and DB evidence gate.
stage2-check:
	$(PYTHON) -m pytest -q tests/test_extract_contract.py
	$(PYTHON) -m extract.audit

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

# German Finance Association (DGF) annual meeting: offline PDF extraction.
parse-gfa:
	$(PYTHON) -m extract.dgf_pdf --raw-dir data/raw/gfa2026 \
		--output-dir data/outputs/gfa2026 \
		--published data/conferences/gfa2026/published/data.json --strict

# Paris December Finance Meeting: offline HTML extraction from the archived page.
parse-pdfm:
	$(PYTHON) -m extract.paris_december --raw-dir data/raw/pdfm2026 \
		--output-dir data/outputs/pdfm2026 \
		--published data/conferences/pdfm2026/published/data.json --strict

publishcheck:
	$(PYTHON) -m pytest -q tests/test_cepr_extract.py tests/test_cepr_paris_html.py tests/test_cepr_browser_collect.py tests/test_sciencesconf_extract.py tests/test_sciencesconf_collect.py tests/test_ecb_html.py tests/test_frbsf.py tests/test_dgf_pdf.py tests/test_paris_december.py

# Every registered edition except EFA (already collected). The owner authorized
# collection on 2026-12-05, including sfs-2026 / ifabs-2026 (ADR-015 extension).
crawl-all:
	$(PYTHON) -m collect.program --all --exclude efa-2026 --ignore-robots --delay 1.0

clean:
	rm -rf .pytest_cache .ruff_cache dist build .coverage htmlcov
	find . -name __pycache__ -not -path './legacy/*' -not -path './.venv/*' -exec rm -rf {} +

