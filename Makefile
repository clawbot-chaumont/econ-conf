PYTHON ?= python3

.PHONY: install test registry-check data-audit docs-check clean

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

clean:
	rm -rf .pytest_cache .ruff_cache
	find . -name __pycache__ -not -path './legacy/*' -not -path './.venv/*' -exec rm -rf {} +

# Stage 0 (schema/) will add:
#   db-migrate: $(PYTHON) -m schema.migrate
