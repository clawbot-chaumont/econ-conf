"""Compatibility entry point for the canonical local pipeline."""

from __future__ import annotations

import argparse

from econ_conf.config import CONFERENCES_2026
from econ_conf.pipeline.stages import build_final
from run import normalize, status


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Normalize and aggregate conference data")
    parser.add_argument("conference", nargs="?")
    parser.add_argument("--all", action="store_true")
    parser.add_argument("--status", action="store_true")
    args = parser.parse_args(argv)
    if args.status:
        return status()
    if normalize(args.conference if args.conference and not args.all else None):
        return 1
    target, stats = build_final(CONFERENCES_2026)
    print(f"✅ {target} — {stats['conferences']} conferences, {stats['participants']} participants")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
