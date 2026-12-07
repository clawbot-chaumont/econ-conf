"""Local JSON conference registry loader."""

from __future__ import annotations

import json
from pathlib import Path


PROJECT_ROOT = Path(__file__).resolve().parents[2]
SERIES_PATH = PROJECT_ROOT / "data" / "registry" / "series.json"
EDITIONS_PATH = PROJECT_ROOT / "data" / "registry" / "editions.json"


def load_registry(
    series_path: str | Path = SERIES_PATH,
    editions_path: str | Path = EDITIONS_PATH,
) -> dict:
    series = json.loads(Path(series_path).read_text(encoding="utf-8"))
    editions = json.loads(Path(editions_path).read_text(encoding="utf-8"))
    edition_by_key = {edition["short_name"]: edition for edition in editions}
    return {"series": series, "editions": editions, "edition_by_key": edition_by_key}
