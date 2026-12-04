.PHONY: all build normalize status scrape scrape-all process process-all full full-all push clean install test

all: build

build:
	python3 run.py --build

normalize:
	python3 run.py --normalize
	python3 run.py --build

status:
	python3 run.py --status

scrape:
	python3 run.py --scrape $(KEY)

scrape-all:
	python3 scripts/run_all_scrapers.py

process:
	python3 run.py --normalize --build

process-all:
	python3 run.py --normalize --build

full:
	python3 run.py --full $(KEY)

full-all:
	python3 run.py --full-all

push:
	python3 -m econ_conf.utils.sync_supabase

full-sync: full-all push

install:
	python3 -m pip install -e '.[dev]'

test:
	python3 -m pytest -q

clean:
	rm -f data/outputs/ALL_CONFERENCES_2026.json
	rm -rf econ_conf.egg-info
	find . -type d -name __pycache__ -exec rm -rf {} + 2>/dev/null || true
