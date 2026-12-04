"""Build the final aggregate from published conference artifacts."""

from __future__ import annotations

import argparse

from econ_conf.config import CONFERENCES_2026
from econ_conf.pipeline.stages import build_final


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.parse_args(argv)
    target, stats = build_final(CONFERENCES_2026)
    print(f"✅ JSON: {target}")
    print(f"   Conferences: {stats['conferences']}")
    print(f"   Participants: {stats['participants']}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
