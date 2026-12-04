BOOTSTRAP_PYTHON ?= python3
VENV ?= .venv
PYTHON ?= $(VENV)/bin/python

.PHONY: install test lint build coverage check verify registry-check data-audit docs-check crawl-conftool parse-conftool conftool-check clean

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
verify: check coverage registry-check data-audit docs-check conftool-check

registry-check:
	$(PYTHON) -m pytest -q tests/test_registry.py

data-audit:
	$(PYTHON) -m pytest -q tests/test_pilot_dataset.py tests/test_dataset_snapshot.py

docs-check:
	$(PYTHON) -m pytest -q tests/test_docs_contract.py tests/test_layout.py

conftool-check:
	$(PYTHON) -m pytest -q tests/test_conftool_extract.py tests/test_conftool_collect.py

# Owner-authorized: conftool.com robots.txt currently disallows generic crawlers.
crawl-conftool:
	$(PYTHON) -m collect.conftool --edition efa-2026 --ignore-robots

parse-conftool:
	$(PYTHON) -m extract.conftool --raw-dir data/raw/efa-2026 --output-dir data/outputs/efa-2026

clean:
	rm -rf .pytest_cache .ruff_cache dist build .coverage htmlcov
	find . -name __pycache__ -not -path './legacy/*' -not -path './.venv/*' -exec rm -rf {} +

# Stage 0 (schema/) will add:
#   db-migrate: $(PYTHON) -m schema.migrate
#   db-rebuild: $(PYTHON) -m schema.rebuild

