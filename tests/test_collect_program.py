"""Generic program collector: registry loading, link discovery, immutable capture."""
from __future__ import annotations

import json
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import pytest

from collect.archive import FetchResult, archive_page
from collect.program import (
    SOURCE_OVERRIDES,
    Edition,
    capture_all,
    capture_edition,
    conftool_base_url,
    discover_links,
    edition_dates,
    effective_family,
    load_editions,
    program_source,
    render_markdown,
    seed_urls,
    write_reports,
)

ROOT = Path(__file__).resolve().parents[1]
PAD = b"<!-- " + b"x" * 2500 + b" -->"


class FakeFetcher:
    """Offline transport: returns configured bytes or raises."""

    def __init__(self, pages: dict[str, bytes], robots: bool = False):
        self.pages = pages
        self.robots = robots
        self.calls: list[str] = []

    def get(self, url: str) -> FetchResult:
        self.calls.append(url)
        if url not in self.pages:
            raise RuntimeError(f"no fixture for {url}")
        return FetchResult(
            url=url,
            final_url=url,
            http_status=200,
            content_type="text/html; charset=utf-8",
            body=self.pages[url],
            captured_at="2026-12-05T00:00:00+00:00",
        )

    def robots_allows(self, url: str) -> bool:
        return self.robots


def make_edition(**overrides) -> Edition:
    defaults = {
        "id": "example-2026",
        "short_name": "EX",
        "family": "static_html",
        "program_url": "https://example.test/program",
        "website_url": None,
        "start": "2026-06-17",
        "end": "2026-06-17",
    }
    defaults.update(overrides)
    return Edition(**defaults)


def test_registry_loads_every_edition():
    editions = load_editions(ROOT / "registry" / "conferences.yaml")
    assert len(editions) == 102
    ids = [edition.id for edition in editions]
    assert len(ids) == len(set(ids))
    assert "efa-2026" in ids
    families = {edition.family for edition in editions}
    assert {"conftool", "static_html", "pdf", "sciencesconf", "editorial_express"} <= families


def test_edition_dates_expand_inclusively():
    edition = make_edition(start="2026-06-17", end="2026-06-19")
    assert edition_dates(edition) == ["2026-06-17", "2026-06-18", "2026-06-19"]
    with pytest.raises(ValueError):
        edition_dates(make_edition(start="2026-06-19", end="2026-06-17"))


def test_conftool_base_url_strips_entry_pages():
    assert conftool_base_url("https://www.conftool.com/efa2026") == (
        "https://www.conftool.com/efa2026"
    )
    assert conftool_base_url(
        "https://www.conftool.com/ifabs2026-london/index.php?page=browseSessions"
    ) == "https://www.conftool.com/ifabs2026-london"
    assert conftool_base_url("https://www.conftool.com/sfs-cavalcade-2026/sessions.php") == (
        "https://www.conftool.com/sfs-cavalcade-2026"
    )


def test_source_overrides_are_documented_and_target_registered_editions():
    known = {edition.id for edition in load_editions()}
    assert set(SOURCE_OVERRIDES) <= known
    for edition_id, override in SOURCE_OVERRIDES.items():
        assert override.get("reason"), edition_id
        assert (
            override.get("program_url")
            or override.get("conftool_base")
            or override.get("extra_urls")
        ), edition_id


def test_program_source_and_seeds_use_overrides():
    eea = next(e for e in load_editions() if e.id == "eea-2026")
    assert program_source(eea) == SOURCE_OVERRIDES["eea-2026"]["program_url"]
    assert SOURCE_OVERRIDES["eea-2026"]["program_url"] in seed_urls(eea)
    aea = next(e for e in load_editions() if e.id == "aea-2026")
    assert SOURCE_OVERRIDES["aea-2026"]["extra_urls"][0] in seed_urls(aea)
    conftool = next(e for e in load_editions() if e.id == "ifabs-2026")
    assert seed_urls(conftool) == [conftool.program_url]

    cmfr = next(e for e in load_editions() if e.id == "cmfr-2026")
    override = SOURCE_OVERRIDES["cmfr-2026"]
    cmfr_seeds = seed_urls(cmfr)
    assert program_source(cmfr) == override["program_url"]
    assert override["program_url"] in cmfr_seeds
    assert override["extra_urls"][0] in cmfr_seeds
    assert not any("dera/announcement" in url for url in cmfr_seeds)  # skip_website
    assert "@" in override["user_agent"]  # sec.gov requires a declared contact

    sfwfir = next(e for e in load_editions() if e.id == "sfwfir-2026")
    assert program_source(sfwfir).endswith("financial-intermediation-and-risk")
    assert effective_family(sfwfir) == "pdf"


def test_discover_links_keeps_same_host_program_links_only():
    body = b"""
    <a href="/sessions/one">session</a>
    <a href="files/program.pdf">pdf</a>
    <a href="https://elsewhere.test/session/two">foreign</a>
    <a href="mailto:someone@example.test">mail</a>
    <a href="#top">anchor</a>
    <a href="/assets/site.css">style</a>
    <a href="/about">unrelated</a>
    """
    links = discover_links(body, "https://example.test/program", ("session", ".pdf"))
    assert links == ["https://example.test/sessions/one", "https://example.test/files/program.pdf"]


def test_discover_links_reads_escaped_hrefs_in_json_payloads():
    body = b'{"html": "href=\\"/conference/2026/program/session/42\\""}'
    links = discover_links(body, "https://www.example.test/search", ("session",))
    assert links == ["https://www.example.test/conference/2026/program/session/42"]


def test_discover_links_skips_site_navigation():
    body = b"""
    <a href="/programs-projects/programs-working-groups/aging">nav</a>
    <a href="/calls-papers-and-proposals">nav</a>
    <a href="/wp-json/oembed/1.0/embed?url=x">api</a>
    <a href="/conference/sessions/day-1">real</a>
    """
    links = discover_links(body, "https://www.example.test/conference/2026", ("session", "program"))
    assert links == ["https://www.example.test/conference/sessions/day-1"]


def test_discover_links_skips_paper_and_powerpoint_attachments():
    body = b"""
    <a href="/conference/2026/program/2185?q=abc">session</a>
    <a href="/conference/2026/program/paper/3rGaFk8A">paper pdf</a>
    <a href="/conference/2026/program/powerpoint/39trsabE">slides</a>
    <a href="/files/handout.pptx">deck</a>
    """
    links = discover_links(
        body, "https://www.example.test/conference/2026/program", ("session", "program")
    )
    assert links == ["https://www.example.test/conference/2026/program/2185?q=abc"]


def test_discover_links_skips_session_return_backlinks():
    body = b"""
    <a href="../program?q=abc&amp;return=2307">back to listing</a>
    <a href="../program?q=abc&amp;return=1120">back to listing</a>
    <a href="/conference/2026/program/session/42">session</a>
    """
    links = discover_links(
        body, "https://www.example.test/conference/2026/program/92", ("session", "program")
    )
    assert links == ["https://www.example.test/conference/2026/program/session/42"]


def test_capture_edition_archives_http_error_body_as_evidence(tmp_path):
    import io
    from urllib.error import HTTPError

    class ErrorFetcher:
        def get(self, url: str) -> FetchResult:
            raise HTTPError(
                url,
                404,
                "Not Found",
                {"Content-Type": "text/html"},
                io.BytesIO(b"<html>" + b"gone" * 600 + b"</html>"),
            )

        def robots_allows(self, url: str) -> bool:
            return True

    summary = capture_edition(ErrorFetcher(), make_edition(), archive_root=tmp_path)
    assert summary["status"] == "failed"
    assert summary["page_count"] == 1
    assert summary["pages"][0]["http_status"] == 404
    assert summary["errors"][0]["error"] == "HTTP 404"
    assert list((tmp_path / "example-2026").glob("*.html"))


def test_effective_family_honours_overrides():
    cmfr = next(e for e in load_editions() if e.id == "cmfr-2026")
    assert cmfr.family == "editorial_express"
    assert effective_family(cmfr) == "static_html"
    assert effective_family(make_edition()) == "static_html"


def test_capture_edition_archives_seed_and_follows_links(tmp_path):
    program = b'<html><a href="/sessions/one">one</a><a href="/files/prog.pdf">pdf</a>' + PAD
    session = b"<html>session one" + PAD + b"</html>"
    pdf = b"%PDF-1.4 program bytes"
    fetcher = FakeFetcher(
        {
            "https://example.test/program": program,
            "https://example.test/sessions/one": session,
            "https://example.test/files/prog.pdf": pdf,
        }
    )
    summary = capture_edition(fetcher, make_edition(), archive_root=tmp_path)

    assert summary["status"] == "captured"
    assert summary["page_count"] == 3
    assert summary["new_payloads"] == 3
    assert summary["errors"] == []
    assert Path(summary["run_report"]).is_file()
    suffixes = {path.suffix for path in (tmp_path / "example-2026").iterdir()}
    assert {".html", ".pdf"} <= suffixes


def test_capture_edition_is_idempotent_for_identical_bytes(tmp_path):
    body = b"<html>program" + PAD + b"</html>"
    fetcher = FakeFetcher({"https://example.test/program": body})
    first = capture_edition(fetcher, make_edition(), archive_root=tmp_path)
    second = capture_edition(fetcher, make_edition(), archive_root=tmp_path)
    assert first["new_payloads"] == 1
    assert second["new_payloads"] == 0
    assert len(list((tmp_path / "example-2026").glob("*.html"))) == 1


def test_capture_edition_records_errors_without_aborting(tmp_path):
    fetcher = FakeFetcher({})
    summary = capture_edition(fetcher, make_edition(), archive_root=tmp_path)
    assert summary["status"] == "failed"
    assert summary["page_count"] == 0
    assert summary["errors"][0]["url"] == "https://example.test/program"


def test_capture_edition_flags_thin_pages(tmp_path):
    fetcher = FakeFetcher({"https://example.test/program": b"<html>coming soon</html>"})
    summary = capture_edition(fetcher, make_edition(), archive_root=tmp_path)
    assert summary["status"] == "thin"


class ConcurrencyFetcher(FakeFetcher):
    """FakeFetcher that records how many downloads overlap and adds latency."""

    def __init__(self, pages: dict[str, bytes]):
        super().__init__(pages)
        self._lock = threading.Lock()
        self.inflight = 0
        self.max_inflight = 0

    def get(self, url: str) -> FetchResult:
        with self._lock:
            self.inflight += 1
            self.max_inflight = max(self.max_inflight, self.inflight)
        try:
            time.sleep(0.05)
            return super().get(url)
        finally:
            with self._lock:
                self.inflight -= 1


def _fanout_fixture() -> dict[str, bytes]:
    links = "".join(f'<a href="/sessions/{i}">s{i}</a>' for i in range(12))
    pages = {"https://example.test/program": (b"<html>" + links.encode() + PAD + b"</html>")}
    for i in range(12):
        pages[f"https://example.test/sessions/{i}"] = (
            b"<html>session " + str(i).encode() + PAD + b"</html>"
        )
    return pages


def test_capture_edition_is_concurrent_and_deterministic(tmp_path):
    concurrent_fetcher = ConcurrencyFetcher(_fanout_fixture())
    parallel = capture_edition(
        concurrent_fetcher, make_edition(), archive_root=tmp_path / "parallel", workers=4
    )
    sequential = capture_edition(
        FakeFetcher(_fanout_fixture()), make_edition(), archive_root=tmp_path / "serial", workers=1
    )
    assert concurrent_fetcher.max_inflight >= 2
    assert parallel["page_count"] == sequential["page_count"] == 13
    assert parallel["new_payloads"] == sequential["new_payloads"] == 13
    assert parallel["errors"] == sequential["errors"] == []

    def snapshot(summary: dict) -> list[tuple[str, int]]:
        return sorted((page["sha256"], page["byte_size"]) for page in summary["pages"])

    assert snapshot(parallel) == snapshot(sequential)


def test_archive_page_tolerates_concurrent_identical_writes(tmp_path):
    result = FetchResult(
        url="https://example.test/program",
        final_url="https://example.test/program",
        http_status=200,
        content_type="text/html",
        body=b"<html>same bytes</html>",
        captured_at="2026-12-05T00:00:00+00:00",
    )
    with ThreadPoolExecutor(max_workers=8) as pool:
        archived = list(pool.map(lambda _: archive_page(result, tmp_path, "example-2026"), range(8)))
    assert sum(item.created for item in archived) == 1
    assert len(list((tmp_path / "example-2026").glob("*.html"))) == 1
    meta = json.loads(archived[0].meta_path.read_text())
    assert meta["sha256"] == archived[0].sha256



def test_capture_edition_without_source_is_reported(tmp_path):
    edition = make_edition(program_url=None, website_url=None)
    summary = capture_edition(FakeFetcher({}), edition, archive_root=tmp_path)
    assert summary["status"] == "no_source"


def test_capture_edition_reuses_conftool_crawl(tmp_path):
    day = (
        b"<html><a href='https://conf.test/conf/index.php?page=browseSessions"
        b"&form_date=2026-06-17&form_session=7&mode=list'>s</a></html>"
    )
    session = b"<html>session" + PAD + b"</html>"
    day_url = (
        "https://conf.test/conf/index.php?page=browseSessions&form_date=2026-06-17&mode=list"
    )
    session_url = (
        "https://conf.test/conf/index.php?page=browseSessions"
        "&form_date=2026-06-17&form_session=7&mode=table"
    )
    fetcher = FakeFetcher({day_url: day, session_url: session})
    edition = make_edition(
        family="conftool",
        program_url="https://conf.test/conf/index.php?page=browseSessions",
    )
    summary = capture_edition(fetcher, edition, archive_root=tmp_path)
    assert summary["status"] == "captured"
    assert summary["session_pages"] == 1


def test_capture_all_survives_a_broken_edition(tmp_path):
    good = FakeFetcher({"https://example.test/program": b"<html>x" + PAD + b"</html>"})
    summaries = capture_all([make_edition()], good, archive_root=tmp_path)
    assert summaries[0]["status"] == "captured"
    broken = capture_all(
        [make_edition(id="broken-2026")], FakeFetcher({}), archive_root=tmp_path
    )
    assert broken[0]["status"] == "failed"


def test_reports_are_written(tmp_path):
    summaries = [
        {
            "edition_id": "a-2026",
            "short_name": "A",
            "family": "pdf",
            "status": "captured",
            "page_count": 1,
            "new_payloads": 1,
            "bytes_total": 10,
            "errors": [],
            "notes": [],
        },
        {
            "edition_id": "b-2026",
            "short_name": "B",
            "family": "pdf",
            "status": "failed",
            "page_count": 0,
            "new_payloads": 0,
            "bytes_total": 0,
            "errors": [{"url": "https://x.test", "error": "boom"}],
            "notes": [],
        },
    ]
    paths = write_reports(summaries, tmp_path)
    payload = json.loads(Path(paths["json"]).read_text(encoding="utf-8"))
    assert len(payload["editions"]) == 2
    markdown = Path(paths["markdown"]).read_text(encoding="utf-8")
    assert "a-2026" in markdown and "b-2026" in markdown
    assert "boom" in markdown
    assert render_markdown(summaries, "now").startswith("# Re-scrape run report")
