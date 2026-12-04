#!/usr/bin/env python3
"""CLI for the canonical conference pipeline.

The production flow is: scraper -> raw -> parsed -> normalized -> published -> final.
"""

from __future__ import annotations

import argparse
import json
from datetime import datetime, timezone

from econ_conf.config import CONFERENCES_2026
from econ_conf.pipeline.stages import build_final, stage_run
from econ_conf.utils.paths import CONFERENCES_DIR
from scripts.run_all_scrapers import execute, plans_for, resolve_plan


def scrape(key: str | None = None) -> int:
    plans = [resolve_plan(key.upper(), CONFERENCES_2026)] if key else plans_for()
    return execute(plans)


def normalize(key: str | None = None) -> int:
    keys = [key.upper()] if key else sorted(CONFERENCES_2026)
    failures = 0
    for conf_key in keys:
        registry = CONFERENCES_2026[conf_key]
        output = CONFERENCES_DIR / registry["folder"] / "data.json"
        if not output.exists():
            print(f"⚠️  {conf_key}: no scraper output")
            failures += 1
            continue
        run_id = "manual-" + datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ")
        result = stage_run(output, run_id, registry, registry.get("website", ""))
        if result["status"] != "published":
            print(f"❌ {conf_key}: {'; '.join(result.get('errors', []))}")
            failures += 1
        else:
            print(f"✅ {conf_key}: normalized and published")
    return int(failures != 0)


def status() -> int:
    for key, registry in sorted(CONFERENCES_2026.items()):
        path = CONFERENCES_DIR / registry["folder"] / "published" / "data.json"
        if not path.exists():
            path = CONFERENCES_DIR / registry["folder"] / "data.json"
        if not path.exists():
            print(f"❌ {key:12} no published data")
            continue
        data = json.loads(path.read_text(encoding="utf-8"))
        print(f"✅ {key:12} {len(data.get('participants', [])):5} participants  {len(data.get('sessions', [])):4} sessions")
    return 0


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--scrape", metavar="KEY")
    parser.add_argument("--scrape-all", action="store_true")
    parser.add_argument("--normalize", action="store_true")
    parser.add_argument("--build", action="store_true")
    parser.add_argument("--status", action="store_true")
    parser.add_argument("--full", metavar="KEY")
    parser.add_argument("--full-all", action="store_true")
    args = parser.parse_args(argv)

    if args.status:
        return status()
    if args.scrape:
        return scrape(args.scrape)
    if args.scrape_all:
        return scrape()
    if args.full or args.full_all:
        result = scrape(args.full) if args.full else scrape()
        if result:
            return result
        if normalize(args.full):
            return 1
    elif args.normalize and normalize():
        return 1

    if args.build or not any(vars(args).values()) or args.full or args.full_all:
        target, stats = build_final(CONFERENCES_2026)
        print(f"✅ {target} — {stats['conferences']} conferences, {stats['participants']} participants")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
