#!/usr/bin/env python3
"""Run and audit the conference scrapers.

Usage:
    python3 scripts/run_all_scrapers.py
    python3 scripts/run_all_scrapers.py EEA
    python3 scripts/run_all_scrapers.py --audit
    python3 scripts/run_all_scrapers.py --dry-run
"""

from __future__ import annotations

import argparse
import os
import subprocess
import sys
from dataclasses import dataclass
from pathlib import Path
from typing import Iterable

PROJECT_DIR = Path(__file__).resolve().parents[1]
CONFERENCE_DIR = PROJECT_DIR / "data" / "conferences"

@dataclass(frozen=True)
class ScraperPlan:
    key: str
    name: str
    kind: str
    command: tuple[str, ...] = ()
    reason: str = ""


def conference_registry() -> dict:
    """Load the single conference registry used by the application."""
    # Import from the repository root even when this file is executed directly.
    sys.path.insert(0, str(PROJECT_DIR))
    from econ_conf.config import CONFERENCES_2026

    return CONFERENCES_2026


def resolve_plan(key: str, registry: dict | None = None) -> ScraperPlan:
    """Resolve one conference to a runnable command or an explicit gap."""
    registry = registry or conference_registry()
    if key not in registry:
        raise KeyError(f"Unknown conference: {key}")

    info = registry[key]
    name = info.get("name", key)
    scraper_type = info.get("scraper_type", "unknown")
    folder = info["folder"]
    output_dir = CONFERENCE_DIR / folder

    if scraper_type == "sciencesconf":
        script = PROJECT_DIR / "econ_conf" / "scrapers" / "sciencesconf_scraper.py"
        command = (sys.executable, str(script), info["website"], str(output_dir))
        return ScraperPlan(key, name, "shared", command, "sciencesconf")

    if scraper_type == "conftool":
        script = PROJECT_DIR / "econ_conf" / "scrapers" / "conftool_scraper.py"
        url = info.get("scraper_url", info["website"])
        command = (sys.executable, str(script), url, str(output_dir))
        return ScraperPlan(key, name, "shared", command, "conftool")

    relative_path = info.get("scraper_script")
    if relative_path:
        script = CONFERENCE_DIR / relative_path
        if script.is_file():
            command = (sys.executable, str(script))
            if key == "AEA":
                command += (info.get("program_url") or info.get("website", ""), str(output_dir))
            return ScraperPlan(key, name, "dedicated", command)
        return ScraperPlan(key, name, "missing", reason=f"declared script not found: {script}")

    return ScraperPlan(
        key,
        name,
        "missing",
        reason=f"no executable adapter for scraper_type={scraper_type!r}",
    )


def plans_for(keys: Iterable[str] | None = None) -> list[ScraperPlan]:
    registry = conference_registry()
    selected = sorted(keys if keys is not None else registry)
    return [resolve_plan(key, registry) for key in selected]


def print_audit(plans: Iterable[ScraperPlan]) -> None:
    plans = list(plans)
    print("Conference scraper coverage")
    print("=" * 80)
    for plan in plans:
        detail = plan.reason or " ".join(plan.command)
        icon = {"dedicated": "✅", "shared": "🔗", "missing": "❌"}[plan.kind]
        print(f"{icon} {plan.key:10s} {plan.kind:10s} {detail}")
    counts = {kind: sum(p.kind == kind for p in plans) for kind in ("dedicated", "shared", "missing")}
    print("\nSummary: " + ", ".join(f"{k}={v}" for k, v in counts.items()))


def execute(plans: Iterable[ScraperPlan], dry_run: bool = False) -> int:
    results = {"success": 0, "failed": 0, "missing": 0, "skipped": 0}
    for plan in plans:
        print(f"\n{'=' * 70}\n{plan.key}: {plan.name}\n{'=' * 70}")
        if plan.kind == "missing":
            print(f"❌ MISSING — {plan.reason}")
            results["missing"] += 1
            continue
        print("▶ " + " ".join(plan.command))
        if dry_run:
            results["skipped"] += 1
            continue
        registry = conference_registry()
        conf_info = registry.get(plan.key)
        source_url = conf_info.get("conftool_url", conf_info.get("website", "")) if conf_info else ""
        # Synthetic plans used by callers/tests have no registered output.
        output_path = CONFERENCE_DIR / conf_info["folder"] / "data.json" if conf_info else None
        previous_data = None
        previous_bytes = None
        if output_path is not None and output_path.is_file():
            import json
            try:
                previous_bytes = output_path.read_bytes()
                with output_path.open(encoding="utf-8") as fh:
                    previous_data = json.load(fh)
            except (OSError, json.JSONDecodeError):
                previous_data = None
        try:
            child_env = os.environ.copy()
            existing_pythonpath = child_env.get("PYTHONPATH", "")
            child_env["PYTHONPATH"] = str(PROJECT_DIR) + (os.pathsep + existing_pythonpath if existing_pythonpath else "")
            completed = subprocess.run(plan.command, cwd=PROJECT_DIR, env=child_env)
        except OSError as exc:
            from econ_conf.pipeline.safe_artifacts import capture_run
            if output_path is not None:
                capture_run(
                    output_path, False, plan.key,
                    source_url, previous_data,
                )
            print(f"❌ Could not start scraper: {exc}")
            results["failed"] += 1
            continue
        if completed.returncode == 0:
            from econ_conf.pipeline.safe_artifacts import capture_run

            manifest = capture_run(
                output_path,
                scraper_succeeded=True,
                conference=plan.key,
                source_url=source_url,
                previous=previous_data,
                export_changed=(output_path.exists() and output_path.read_bytes() != previous_bytes),
            ) if output_path is not None else {"status": "published", "run_id": "legacy"}
            if manifest["status"] == "published":
                print(f"✅ SUCCESS — published safely (run {manifest['run_id']})")
            else:
                print(f"⚠️  QUARANTINED — {', '.join(manifest['reasons'])}")
                results["failed"] += 1
                continue
            results["success"] += 1
        else:
            from econ_conf.pipeline.safe_artifacts import capture_run
            if output_path is not None:
                capture_run(
                    output_path, False, plan.key,
                    source_url, previous_data,
                )
            print(f"❌ FAILED (exit code {completed.returncode})")
            results["failed"] += 1

    print("\n" + "=" * 70)
    print("SCRAPER SUMMARY")
    print("=" * 70)
    print("  " + ", ".join(f"{key}: {value}" for key, value in results.items()))
    return 0 if not results["missing"] and not results["failed"] else 1


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Run and audit all conference scrapers")
    parser.add_argument("conference", nargs="?", help="Run only this conference key")
    parser.add_argument("--audit", action="store_true", help="Show coverage without running scrapers")
    parser.add_argument("--dry-run", action="store_true", help="Show commands without running scrapers")
    args = parser.parse_args(argv)

    if args.conference and args.conference.upper() not in conference_registry():
        parser.error(f"unknown conference: {args.conference.upper()}")
    keys = [args.conference.upper()] if args.conference else None
    plans = plans_for(keys)
    if args.audit:
        print_audit(plans)
        return 0 if all(plan.kind != "missing" for plan in plans) else 1
    return execute(plans, dry_run=args.dry_run)


if __name__ == "__main__":
    raise SystemExit(main())
