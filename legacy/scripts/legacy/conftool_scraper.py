#!/usr/bin/env python3
"""Compatibility wrapper; implementation lives in econ_conf.scrapers."""

from econ_conf.scrapers.conftool_scraper import *  # noqa: F401,F403

if __name__ == "__main__":
    import json
    import os
    import sys

    url = sys.argv[1] if len(sys.argv) > 1 else BASE_URL
    conf_name = os.path.basename(url.rstrip("/"))
    outdir = sys.argv[2] if len(sys.argv) > 2 else os.path.join("data", "conferences", conf_name)
    os.makedirs(outdir, exist_ok=True)
    data = deduplicate_institutions(scrape(url))
    with open(os.path.join(outdir, "data.json"), "w", encoding="utf-8") as fh:
        json.dump(data, fh, indent=2, ensure_ascii=False)
