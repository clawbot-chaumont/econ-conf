"""Shared fixtures for the new test suite (no legacy imports)."""
from __future__ import annotations

from pathlib import Path

import pytest
import yaml

from tests.support.dataset import (
    flatten_editions,
    load_json,
    published_documents,
    published_path,
)

ROOT = Path(__file__).resolve().parents[1]
REGISTRY_PATH = ROOT / "registry" / "conferences.yaml"
FIXTURES = Path(__file__).resolve().parent / "fixtures"


@pytest.fixture(scope="session")
def repo_root() -> Path:
    return ROOT


@pytest.fixture(scope="session")
def registry() -> dict:
    return yaml.safe_load(REGISTRY_PATH.read_text(encoding="utf-8"))


@pytest.fixture(scope="session")
def editions(registry: dict) -> list[dict]:
    return flatten_editions(registry)


@pytest.fixture(scope="session")
def series(registry: dict) -> list[dict]:
    return registry["series"]


@pytest.fixture(scope="session")
def pilots(editions: list[dict]) -> list[dict]:
    return [edition for edition in editions if edition.get("pilot")]


@pytest.fixture(scope="session")
def pilot_documents(pilots: list[dict]) -> dict[str, dict]:
    documents = {}
    for edition in pilots:
        path = published_path(ROOT, edition)
        assert path is not None and path.is_file(), f"missing legacy output for {edition['id']}"
        documents[edition["series_id"]] = load_json(path)
    return documents


@pytest.fixture(scope="session")
def all_published() -> dict[str, dict]:
    return published_documents(ROOT)


@pytest.fixture(scope="session")
def pilot_stats(pilots: list[dict]) -> dict:
    return yaml.safe_load((FIXTURES / "pilot_stats.yaml").read_text(encoding="utf-8"))


@pytest.fixture(scope="session")
def dataset_baseline() -> dict:
    return yaml.safe_load(
        (FIXTURES / "legacy_dataset_snapshot.yaml").read_text(encoding="utf-8")
    )


@pytest.fixture(scope="session")
def affiliation_quality_baseline() -> dict:
    return yaml.safe_load(
        (FIXTURES / "affiliation_quality.yaml").read_text(encoding="utf-8")
    )
