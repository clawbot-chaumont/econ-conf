"""Offline tests for the authenticated CEBRA collector (no Playwright/network)."""
from __future__ import annotations

import json
from pathlib import Path
from typing import ClassVar

import pytest

from collect import cebra

PROGRAM_HTML = """
<html><body>
<a href='/session-detail?sid=1'>Session 1</a>
<a href='/session-detail?sid=2'>Session 2</a>
<a href='/person-profile?id=5&amp;e=16311'>Ada</a>
<a href='/person-profile?id=6&amp;e=9999'>Grace</a>
<a href='?page=1'>1</a><a href='?page=2'>2</a>
</body></html>
"""


class FakePage:
    def __init__(self) -> None:
        self.url = "https://cebra.test/full-conference-program-2026"


class FakeBrowser:
    instances: ClassVar[list[FakeBrowser]] = []

    def __init__(self, base_url: str, profile_dir: Path, headless: bool = False) -> None:
        self.base_url = base_url
        self.profile_dir = profile_dir
        self.headless = headless
        self.page = FakePage()
        self.closed = False
        self.logged_in = None
        FakeBrowser.instances.append(self)

    def login(self, user: str, password: str) -> None:
        self.logged_in = (user, password)

    def get(self, url: str):
        self.page.url = url
        return 200, "text/html; charset=utf-8", PROGRAM_HTML.encode("utf-8")

    def close(self) -> None:
        self.closed = True


class FailureBrowser(FakeBrowser):
    def login(self, user: str, password: str) -> None:
        raise RuntimeError("login failed")


@pytest.fixture(autouse=True)
def _reset():
    FakeBrowser.instances.clear()
    yield
    FakeBrowser.instances.clear()


def test_program_kind_and_id_discovery():
    assert cebra._program_kind("https://x/session-detail?sid=1") == "session"
    assert cebra._program_kind("https://x/person-profile?id=1") == "person"
    assert cebra._program_kind("https://x/full-conference-program-2026") == "program"
    assert cebra._program_kind("https://x/other") == "page"

    sids, people, last_page = cebra._discover_program_ids(PROGRAM_HTML)
    assert sids == {"1", "2"}
    assert people == {("5", "16311"), ("6", "9999")}
    assert last_page == 2


def test_preferred_event_prefers_the_annual_meeting():
    assert cebra._preferred_event({"16311", "9999"}) == "16311"
    assert cebra._preferred_event({"20", "10"}) == "10"


def test_load_edition_reads_the_registry(tmp_path: Path):
    registry = tmp_path / "registry.yaml"
    registry.write_text(
        "series:\n- id: cebra\n  editions:\n  - id: cebra-2026\n"
        "    program_url: https://cebra.test/program\n",
        encoding="utf-8",
    )
    edition = cebra.load_edition(registry, "cebra-2026")
    assert edition["program_url"] == "https://cebra.test/program"
    with pytest.raises(SystemExit, match="not found"):
        cebra.load_edition(registry, "missing-2026")


def test_previous_captures_reads_the_newest_report(tmp_path: Path):
    runs = tmp_path / "cebra-2026" / "fetch-runs"
    runs.mkdir(parents=True)
    item = cebra.Captured(
        kind="session",
        url="https://cebra.test/session-detail?sid=1",
        http_status=200,
        content_type="text/html",
        sha256="a" * 64,
        storage_path="x",
        created=True,
    )
    (runs / "0001.json").write_text(
        json.dumps({"archived": [cebra.asdict(item)]}), encoding="utf-8"
    )
    previous = cebra._previous_captures(tmp_path, "cebra-2026")
    assert previous[item.url] == item

    (runs / "0002.json").write_text("{not json", encoding="utf-8")
    # An unreadable newest report is ignored rather than crashing a resume.
    assert cebra._previous_captures(tmp_path, "cebra-2026") == {}

    (runs / "0003.json").write_text(
        json.dumps({"archived": [{"url": "bad"}]}), encoding="utf-8"
    )
    assert cebra._previous_captures(tmp_path, "cebra-2026") == {}


def test_collect_with_a_fake_browser(monkeypatch, tmp_path: Path):
    monkeypatch.setattr(cebra, "CebraSession", FakeBrowser)
    monkeypatch.setenv("CEBRA_USER", "user")
    monkeypatch.setenv("CEBRA_PASS", "pass")
    edition = {"id": "cebra-2026", "program_url": "https://cebra.test/program"}

    report = cebra.collect(
        edition, tmp_path, tmp_path / "profile", delay=0, headless=True
    )

    assert report["session_count"] == 2
    assert report["person_count"] == 2
    assert report["program_count"] >= 1
    assert report["errors"] == []
    assert Path(report["report_path"]).is_file()
    browser = FakeBrowser.instances[0]
    assert browser.logged_in == ("user", "pass")
    assert browser.closed is True
    # Both people collapse to one profile URL per person, preferring event 16311.
    urls = {item["url"] for item in report["archived"]}
    assert "https://cebra.test/person-profile?id=5&e=16311" in urls
    assert "https://cebra.test/person-profile?id=6&e=9999" in urls


def test_collect_probe_and_resume(monkeypatch, tmp_path: Path):
    monkeypatch.setattr(cebra, "CebraSession", FakeBrowser)
    monkeypatch.setenv("CEBRA_USER", "user")
    monkeypatch.setenv("CEBRA_PASS", "pass")
    edition = {"id": "cebra-2026", "program_url": "https://cebra.test/program"}

    first = cebra.collect(edition, tmp_path, tmp_path / "p", delay=0, probe=True)
    assert first["program_pages"] == []
    assert first["session_count"] + first["person_count"] <= 3

    second = cebra.collect(edition, tmp_path, tmp_path / "p", delay=0)
    # Session/person targets already captured are reused, not re-rendered.
    assert second["session_count"] == 2
    assert second["person_count"] == 2


def test_collect_requires_credentials(monkeypatch, tmp_path: Path):
    monkeypatch.setattr(cebra, "CebraSession", FakeBrowser)
    monkeypatch.delenv("CEBRA_USER", raising=False)
    monkeypatch.delenv("CEBRA_PASS", raising=False)
    with pytest.raises(SystemExit, match="CEBRA_USER"):
        cebra.collect({"id": "cebra-2026", "program_url": "https://cebra.test/p"},
                      tmp_path, tmp_path / "p")


def test_login_failure_still_closes_the_browser(monkeypatch, tmp_path: Path):
    monkeypatch.setattr(cebra, "CebraSession", FailureBrowser)
    monkeypatch.setenv("CEBRA_USER", "user")
    monkeypatch.setenv("CEBRA_PASS", "pass")
    with pytest.raises(RuntimeError, match="login failed"):
        cebra.collect({"id": "cebra-2026", "program_url": "https://cebra.test/p"},
                      tmp_path, tmp_path / "p", delay=0)
    assert FakeBrowser.instances[0].closed is True
