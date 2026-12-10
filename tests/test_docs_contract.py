"""Documentation contract: the spec, decision log and session card stay complete."""
from __future__ import annotations

from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]
SPEC = ROOT / "docs" / "spec.md"
DECISIONS = ROOT / "docs" / "decisions.md"
CLAUDE = ROOT / "CLAUDE.md"
README = ROOT / "README.md"
REGISTRY_README = ROOT / "registry" / "README.md"
GOAL = ROOT / "PROJECT_GOAL.md"

ENTITIES = (
    "series",
    "series_alias",
    "edition",
    "raw_file",
    "session",
    "paper",
    "paper_author",
    "institution",
    "institution_alias",
    "affiliation_match",
    "extraction_run",
    "schema_migration",
    "audit_event",
)
COLUMNS = (
    "raw_file_id",
    "sha256",
    "captured_at",
    "http_status",
    "storage_path",
    "extractor_name",
    "extractor_version",
    "extracted_at",
    "confidence",
    "method",
    "status",
    "supersedes",
)


@pytest.fixture(scope="module")
def spec_text() -> str:
    return SPEC.read_text(encoding="utf-8")


@pytest.fixture(scope="module")
def decisions_text() -> str:
    return DECISIONS.read_text(encoding="utf-8")


@pytest.fixture(scope="module")
def claude_text() -> str:
    return CLAUDE.read_text(encoding="utf-8")


@pytest.fixture(scope="module")
def goal_text() -> str:
    return GOAL.read_text(encoding="utf-8")


def test_spec_has_required_sections(spec_text):
    for heading in (
        "## 1. Objective",
        "## 2. Scope of V0",
        "## 3. Architecture",
        "## 4. Repository layout",
        "## 5. Configuration and data stores",
        "## 6. Proposed schema",
        "## 7. Stage contracts",
        "## 8. Test strategy",
        "## 9. Open questions",
    ):
        assert heading in spec_text, heading


def test_spec_documents_every_entity_and_provenance_column(spec_text):
    for entity in ENTITIES:
        assert f"`{entity}`" in spec_text, entity
    for column in COLUMNS:
        assert column in spec_text, column


def test_spec_documents_storage_paths_and_boundaries(spec_text):
    lowered = spec_text.lower()
    assert "data/conferences.sqlite" in spec_text
    assert "data/raw/<edition_id>/<sha256>.<ext>" in spec_text
    assert "collection never parses" in lowered
    assert "extraction never touches the network" in lowered
    assert "append-only" in lowered
    assert "BEFORE UPDATE" in spec_text


def test_spec_records_the_year_decision(spec_text):
    assert "`settings.default_year: 2025`" in spec_text
    assert "contains only **2026** editions" in spec_text


def test_spec_records_the_ror_policy(spec_text):
    assert "ROR" in spec_text
    assert "ADR-025" in spec_text
    assert "offline" in spec_text.lower()
    assert "do not download" not in spec_text.lower()


def test_decision_log_has_all_adrs(decisions_text):
    for number in range(1, 32):
        heading = f"## ADR-{number:03d} "
        assert heading in decisions_text, heading
    statuses = [line for line in decisions_text.splitlines() if line.startswith("**Status:**")]
    assert len(statuses) == 31


def test_decision_log_covers_owner_decisions(decisions_text):
    lowered = decisions_text.lower()
    for keyword in (
        "sqlite",
        "supabase",
        "ror",
        "pilot",
        "append-only",
        "assa",
        "false split",
        "daniel o'connor",
        "robots.txt",
        "superscript",
        "status_reason",
    ):
        assert keyword in lowered, keyword
    assert "[owner]" in decisions_text


def test_claude_card_matches_the_plan(claude_text):
    assert "Non-negotiable rules" in claude_text
    for folder in ("schema/", "collect/", "extract/", "normalize/", "app/", "serve/", "legacy/"):
        assert folder in claude_text, folder
    for pilot in ("afse-2026", "aea-2026", "eea-2026"):
        assert pilot in claude_text, pilot
    for command in ("make install", "make test", "make registry-check", "make data-audit"):
        assert command in claude_text, command
    assert "Two stores" in claude_text
    assert "SQLite" in claude_text
    assert "Supabase" in claude_text
    assert "ADR-025" in claude_text
    assert "do not download" not in claude_text.lower()


def test_readme_is_the_overview_and_document_map():
    text = README.read_text(encoding="utf-8")
    for marker in (
        "**Role of this file:**",
        "## Documentation map",
        "## Why are there several `README.md` files?",
        "PROJECT_GOAL.md",
        "TODO.md",
        "CLAUDE.md",
        "docs/spec.md",
        "docs/decisions.md",
        "schema/",
        "collect/",
        "extract/",
        "normalize/",
        "app/",
        "legacy/",
    ):
        assert marker in text, marker
    assert "## 4. Stages" not in text
    assert "## Non-negotiable rules" not in text


def test_todo_owns_live_status():
    text = (ROOT / "TODO.md").read_text(encoding="utf-8")
    for marker in (
        "**Role of this file:**",
        "## Current snapshot",
        "## Active work",
        "## Remaining work",
        "## Recently completed",
        "## Blocked / needs owner input",
        "extracted",
        "collected",
        "gone",
        "make verify",
    ):
        assert marker in text, marker
    assert "## Stage 0" not in text


def test_root_docs_stay_concise():
    limits = {
        "README.md": 160,
        "PROJECT_GOAL.md": 240,
        "CLAUDE.md": 190,
        "TODO.md": 220,
    }
    for name, limit in limits.items():
        lines = (ROOT / name).read_text(encoding="utf-8").splitlines()
        assert len(lines) <= limit, f"{name}: {len(lines)} lines > {limit}"


def test_registry_readme_documents_editing_rules():
    text = REGISTRY_README.read_text(encoding="utf-8")
    for marker in (
        "discovered",
        "collected",
        "extracted",
        "gone",
        "pilot",
        "conferences.yaml",
    ):
        assert marker in text, marker


def test_project_goal_has_required_sections(goal_text):
    for heading in (
        "## Vision",
        "## Product definition",
        '## What "done" means',
        "## Architecture",
        "## Delivery phases",
        "## Acceptance model",
        "## Quality gates",
        "## Constraints and owner decisions",
        "## Non-goals for V0",
        "## References",
    ):
        assert heading in goal_text, heading
    assert "54" in goal_text


def test_project_goal_has_exact_gates_and_no_npm(goal_text):
    lowered = goal_text.lower()
    for command in (
        "make install",
        "make check",
        "make lint",
        "make test",
        "make build",
        "make coverage",
        "make verify",
        "make registry-check",
        "make data-audit",
        "make docs-check",
        "make conftool-check",
    ):
        assert command in goal_text, command
    assert "npm test" in lowered
    assert "do not apply" in lowered


def test_project_goal_has_testable_ids_and_thresholds(goal_text):
    for prefix in ("INV-", "S0-", "S1-", "S2-", "S3-", "S4-", "D-", "DOC-"):
        assert prefix in goal_text, prefix
    assert "≥ 80%" in goal_text
    assert "0 lint errors" in goal_text
    assert "0 xfails" in goal_text

