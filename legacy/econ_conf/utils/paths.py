"""Canonical repository paths.

All pipeline code must import paths from here.  In particular, the project
must never fall back to ``~/economics-conferences``: that made local runs
silently process a different dataset from the checked-out repository.
"""

from pathlib import Path

PROJECT_DIR = Path(__file__).resolve().parents[2]
DATA_DIR = PROJECT_DIR / "data"
CONFERENCES_DIR = DATA_DIR / "conferences"
OUTPUTS_DIR = DATA_DIR / "outputs"
REGISTRY_PATH = DATA_DIR / "Conferences_list.xlsx"


def conference_dir(folder: str) -> Path:
    return CONFERENCES_DIR / folder


def output_path(name: str) -> Path:
    return OUTPUTS_DIR / name
