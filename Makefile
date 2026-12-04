PYTHON ?= python3

.PHONY: install test registry-check data-audit docs-check crawl-conftool parse-conftool conftool-check clean

install:
	$(PYTHON) -m pip install -e '.[dev]'

test:
	$(PYTHON) -m pytest -q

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
	rm -rf .pytest_cache .ruff_cache
	find . -name __pycache__ -not -path './legacy/*' -not -path './.venv/*' -exec rm -rf {} +

# Stage 0 (schema/) will add:
#   db-migrate: $(PYTHON) -m schema.migrate
