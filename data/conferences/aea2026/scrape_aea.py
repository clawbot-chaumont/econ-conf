#!/usr/bin/env python3
"""Scrape the JavaScript-rendered AEA/ASSA 2026 program.

The AEA page initially renders only 50 sessions and populates the results via
``/conf2026/preliminary/search/index``.  Selecting the page's ``All`` option
is more reliable than guessing pagination URLs.
"""

from __future__ import annotations

import json
import os
import sys
import time
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path
from urllib.parse import urljoin

PROJECT_ROOT = Path(__file__).resolve().parents[3]
if str(PROJECT_ROOT) not in sys.path:
    sys.path.insert(0, str(PROJECT_ROOT))

import requests
from bs4 import BeautifulSoup
from playwright.sync_api import TimeoutError as PlaywrightTimeoutError, sync_playwright

from econ_conf.utils.paths import CONFERENCES_DIR

BASE_URL = "https://www.aeaweb.org"
DEFAULT_PROGRAM_URL = "https://www.aeaweb.org/conference/2026/program"
DEFAULT_OUTPUT_DIR = CONFERENCES_DIR / "aea2026"
HEADERS = {"User-Agent": "econ-conf/1.0 (conference research data)"}


def _text(node) -> str:
    return node.get_text(" ", strip=True) if node else ""


def _session_from_article(article) -> dict:
    link = article.select_one("h3.title a")
    href = link.get("href", "") if link else ""
    session_url = urljoin(BASE_URL + "/conference/2026/program", href)
    title = _text(link)
    if not title:
        title = _text(article.select_one("h3.title"))

    date_node = article.select_one(".date")
    time_node = article.select_one(".date .time")
    # The first `.location` is the session type span; the room is the div.
    location = article.select_one("div.location")
    location_text = _text(location)
    date_text = _text(date_node)
    time_text = _text(time_node)
    if time_text and date_text.endswith(time_text):
        date_text = date_text[:-len(time_text)].strip()

    chairs = []
    for item in article.select("li.presiding"):
        name = _text(item.select_one(".name")).rstrip(",")
        institution = _text(item.select_one(".organization"))
        if name:
            chairs.append({"name": name, "institution": institution})

    return {
        "source_id": href,
        "title": title,
        "url": session_url,
        "type": _text(article.select_one("span.location")),
        "date": date_text,
        "time": time_text,
        "room": location_text,
        "chairs": chairs,
    }


def scrape_listing_page(program_url: str = DEFAULT_PROGRAM_URL) -> list[dict]:
    """Load the complete JS result set, not just the initial 50 sessions."""
    with sync_playwright() as playwright:
        browser = playwright.chromium.launch(headless=True)
        page = browser.new_page()
        try:
            page.goto(program_url, timeout=60000, wait_until="domcontentloaded")
            page.locator("#searchResults").wait_for(state="attached", timeout=30000)
            page.wait_for_timeout(2500)
            page.locator("#rppSelect").select_option("100000")
            page.wait_for_function(
                "document.querySelectorAll('#searchResults article.session-item').length > 50",
                timeout=60000,
            )
            page.wait_for_timeout(1000)
            soup = BeautifulSoup(page.locator("#searchResults").inner_html(), "html.parser")
            sessions = [_session_from_article(article) for article in soup.select("article.session-item")]
            unique = {}
            for session in sessions:
                if session["url"]:
                    unique[session["url"]] = session
            return list(unique.values())
        except PlaywrightTimeoutError as exc:
            raise RuntimeError("AEA program results did not load completely") from exc
        finally:
            browser.close()


def scrape_session_detail_http(session: requests.Session, session_url: str) -> list[dict]:
    """Fetch papers and authors from one AEA session detail page."""
    try:
        response = session.get(session_url, headers=HEADERS, timeout=30)
        response.raise_for_status()
        soup = BeautifulSoup(response.content, "html.parser")
    except requests.RequestException as exc:
        print(f"  ⚠️ Detail failed: {session_url}: {exc}")
        return []

    papers = []
    for paper_article in soup.select("article.paper"):
        title = _text(paper_article.select_one("h3.paper-title"))
        if not title:
            continue
        authors = []
        for author in paper_article.select(".author"):
            name = _text(author.select_one(".name")).rstrip(",")
            institution = _text(author.select_one(".organization"))
            if name:
                authors.append({"name": name, "institution": institution})
        papers.append({"title": title, "authors": authors})
    return papers


def build_output(sessions: list[dict], details: dict[str, list[dict]], source_url: str) -> dict:
    v2_sessions = []
    participants = {}
    for session in sessions:
        chair = "; ".join(item["name"] for item in session["chairs"])
        papers = []
        for source_paper in details.get(session["url"], []):
            authors = [author["name"] for author in source_paper["authors"]]
            papers.append({
                "title": source_paper["title"],
                "authors": authors,
                "presenter": authors[0] if authors else "",
            })
            for author in source_paper["authors"]:
                person = participants.setdefault(author["name"], {
                    "name": author["name"],
                    "institution": author["institution"],
                    "is_presenter": False,
                    "papers": [],
                })
                if author["institution"] and not person["institution"]:
                    person["institution"] = author["institution"]
                if source_paper["title"] not in person["papers"]:
                    person["papers"].append(source_paper["title"])
                if authors and author["name"] == authors[0]:
                    person["is_presenter"] = True

        item = {
            "session_title": session["title"],
            "papers": papers,
        }
        for key in ("type", "date", "time", "room"):
            if session.get(key):
                item[{"type": "session_type"}.get(key, key)] = session[key]
        if chair:
            item["chair"] = chair
        v2_sessions.append(item)

    return {
        "conference": {
            "name": "American Economic Association Annual Meeting",
            "short_name": "AEA",
            "year": 2026,
            "start_date": "2026-01-03",
            "end_date": "2026-01-05",
            "location": "Philadelphia, PA, USA",
        },
        "scrape_metadata": {
            "scraped_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
            "source_url": source_url,
            "program_available": bool(v2_sessions),
            "program_type": "javascript_search_results",
            "errors": [],
        },
        "sessions": v2_sessions,
        "participants": sorted(participants.values(), key=lambda item: item["name"].casefold()),
    }


def main(program_url: str = DEFAULT_PROGRAM_URL, output_dir: str | Path = DEFAULT_OUTPUT_DIR) -> int:
    output_dir = Path(output_dir)
    output_dir.mkdir(parents=True, exist_ok=True)
    print(f"=== AEA 2026 scraper ===\nSource: {program_url}")
    sessions = scrape_listing_page(program_url)
    print(f"Found {len(sessions)} sessions")
    if not sessions:
        raise RuntimeError("AEA scraper found no sessions")

    details = {}
    failures = 0
    with requests.Session() as http, ThreadPoolExecutor(max_workers=8) as executor:
        futures = {executor.submit(scrape_session_detail_http, http, item["url"]): item for item in sessions}
        for index, future in enumerate(as_completed(futures), 1):
            item = futures[future]
            try:
                details[item["url"]] = future.result()
            except Exception as exc:
                print(f"  ⚠️ Detail failed: {item['url']}: {exc}")
                details[item["url"]] = []
                failures += 1
            if index % 50 == 0 or index == len(futures):
                print(f"Details: {index}/{len(futures)}")

    output = build_output(sessions, details, program_url)
    output_path = output_dir / "data.json"
    output_path.write_text(json.dumps(output, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    (output_dir / "sessions_meta.json").write_text(json.dumps(sessions, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    paper_count = sum(len(session["papers"]) for session in output["sessions"])
    print(f"Wrote {output_path}: {len(sessions)} sessions, {paper_count} papers, {len(output['participants'])} participants, {failures} failures")
    return 0


if __name__ == "__main__":
    url = sys.argv[1] if len(sys.argv) > 1 else DEFAULT_PROGRAM_URL
    destination = sys.argv[2] if len(sys.argv) > 2 else DEFAULT_OUTPUT_DIR
    raise SystemExit(main(url, destination))
