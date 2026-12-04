#!/usr/bin/env python3
"""Compatibility wrapper; implementation lives in econ_conf.scrapers."""

from econ_conf.scrapers.sciencesconf_scraper import *  # noqa: F401,F403

if __name__ == "__main__":
    import sys
    if len(sys.argv) < 2:
        raise SystemExit(__doc__)
    scrape(sys.argv[1], sys.argv[2] if len(sys.argv) > 2 else "data/conferences")
