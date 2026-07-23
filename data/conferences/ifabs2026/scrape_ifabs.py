#!/usr/bin/env python3
"""
Scrape IFABS 2026 London — ConfTool programme.

Fetches all 3 days (13-15 July 2026) from:
  https://www.conftool.com/ifabs2026-london/

Produces data.json conforming to v2 schema.
"""

import json
import os
import re
import time
import urllib.request
import urllib.error
from datetime import datetime, timezone

BASE_URL = "https://www.conftool.com/ifabs2026-london"
DATES = ["2026-07-13", "2026-07-14", "2026-07-15"]
# Map date -> short day name
DATE_DAY = {
    "2026-07-13": "Monday",
    "2026-07-14": "Tuesday",
    "2026-07-15": "Wednesday",
}

OUTPUT_DIR = os.path.dirname(os.path.abspath(__file__))


def fetch(url, retries=3, delay=0.5):
    """Fetch a URL with retry and rate limiting."""
    for attempt in range(retries):
        try:
            req = urllib.request.Request(
                url,
                headers={
                    "User-Agent": "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36"
                },
            )
            with urllib.request.urlopen(req, timeout=30) as resp:
                return resp.read().decode("utf-8", errors="replace")
        except Exception as e:
            if attempt < retries - 1:
                time.sleep(delay * (attempt + 1))
                continue
            raise
    return ""


def clean_name(name):
    """Remove trailing superscript numbers/commas from name."""
    name = re.sub(r"[\d,\s]+$", "", name).strip()
    name = re.sub(r"\s+", " ", name)
    return name


def parse_day_overview(html, date_str):
    """Parse the daily overview page. Returns list of session dicts."""
    sessions = []

    # Find all session blocks
    session_blocks = re.findall(
        r"<tbody\s+id='session_(\d+)'[^>]*>(.*?)</tbody>",
        html,
        re.DOTALL,
    )

    for sid, block in session_blocks:
        # Extract time
        time_match = re.search(
            r'<span\s+class="fontbold">\s*(.*?)\s*</span>', block
        )
        time_str = time_match.group(1).strip() if time_match else ""

        # Extract session title - from <b> inside <a> or standalone <b>
        title = ""
        title_match = re.search(
            r"<a[^>]*><b>(.*?)</b></a>", block, re.DOTALL
        )
        if title_match:
            title = re.sub(r"<[^>]+>", "", title_match.group(1)).strip()
        else:
            # Non-session entries (breaks, keynote, etc.) - <b> without <a>
            title_match2 = re.search(
                r'<span\s+class=\'font10\'><b>(.*?)</b></span>', block, re.DOTALL
            )
            if title_match2:
                title = re.sub(r"<[^>]+>", "", title_match2.group(1)).strip()
            else:
                title_match3 = re.search(
                    r'<b>\s*([^<]+?)\s*</b>', block
                )
                if title_match3:
                    title = title_match3.group(1).strip()

        # Extract session chair
        chair = ""
        chair_match = re.search(
            r"Session Chair:\s*</span><span[^>]*><b>(.*?)</b>", block, re.DOTALL
        )
        if chair_match:
            chair = chair_match.group(1).strip()
        else:
            # Alternative chair pattern
            chair_match2 = re.search(
                r"<b>([^<]+)</b>,\s*<span[^>]*>[^<]*</span></span>\s*$",
                block,
                re.DOTALL,
            )
            pass  # keep as empty string

        # Extract location
        loc_match = re.search(
            r"Location:\s*</span><a[^>]*><b>(.*?)</b></a>", block
        )
        location = loc_match.group(1).strip() if loc_match else ""

        # Determine if this is an academic session (has a session title with MON/TUE/WED prefix)
        academic = bool(
            re.search(r"\b(MON|TUE|WED)\d", title)
            or re.search(r"\bKEYNOTE", title, re.IGNORECASE)
            or re.search(r"\b(KEYNOTE|Special Session|Bank of England|Opening Remarks|Welcoming)", title, re.IGNORECASE)
        )
        # Social events / breaks are NOT academic sessions
        is_break = bool(
            re.search(
                r"(Coffee|Lunch|Break|Registration|Networking)",
                title,
                re.IGNORECASE,
            )
        )

        # Build session URL
        session_url = (
            f"{BASE_URL}/index.php?page=browseSessions"
            f"&form_date={date_str}&form_session={sid}&presentations=show"
        )

        sessions.append(
            {
                "id": sid,
                "title": title,
                "time": time_str,
                "chair": chair,
                "location": location,
                "is_academic": academic and not is_break,
                "is_break": is_break,
                "url": session_url,
                "date": date_str,
            }
        )

    return sessions


def parse_session_detail(html, session_info):
    """Parse a session detail page for papers."""
    papers = []

    # Find all paper blocks — flexible end patterns
    paper_blocks = re.findall(
        r"<div\s+id='paperID(\d+)'>(.*?)</div>\s*</div>(?:\s*</div>)?",
        html,
        re.DOTALL,
    )

    for pid, block in paper_blocks:
        # Paper title
        title_match = re.search(
            r'<p\s+class="paper_title">(.*?)</p>', block, re.DOTALL
        )
        if not title_match:
            continue
        title = re.sub(r"<[^>]+>", "", title_match.group(1)).strip()
        # Clean HTML entities
        title = title.replace("&#39;", "'").replace("&amp;", "&").replace("&lt;", "<").replace("&gt;", ">")

        # Paper authors
        author_match = re.search(
            r'<p\s+class="paper_author">(.*?)</p>', block, re.DOTALL
        )
        author_html = author_match.group(1) if author_match else ""

        # Check for <u> tag (presenter marking)
        has_u_presenter = "<u>" in author_html

        # Extract presenter name from <u> tags
        presenter = ""
        if has_u_presenter:
            u_matches = re.findall(r"<u>(.*?)</u>", author_html, re.DOTALL)
            for um in u_matches:
                pname = re.sub(r"<sup>[^<]*</sup>", "", um).strip()
                pname = re.sub(r"[\d,\s]+$", "", pname).strip()
                if pname:
                    presenter = pname

        # Extract authors: remove <u> for uniformity, then handle <sup> notation
        # Strategy: split by comma, but be careful with superscripts
        author_clean = re.sub(r"</?u>", "", author_html)
        # Remove <sup> tags but keep the content position for splitting
        author_clean = re.sub(r"<sup>[^<]*</sup>", "", author_clean)
        author_clean = re.sub(r"<[^>]+>", "", author_clean).strip()

        raw_authors = [a.strip() for a in author_clean.split(",") if a.strip()]
        authors = [clean_name(a) for a in raw_authors if clean_name(a)]

        # Institution
        org_match = re.search(
            r'<p\s+class="paper_organisation">(.*?)</p>', block, re.DOTALL
        )
        institution = ""
        if org_match:
            org_html = org_match.group(1)
            # Remove <sup> tags from organisation
            org_html = re.sub(r"<sup>[^<]*</sup>", "", org_html)
            institution = re.sub(r"<[^>]+>", "", org_html).strip()
            institution = institution.replace("&#39;", "'").replace("&amp;", "&")

        papers.append(
            {
                "title": title,
                "authors": authors,
                "presenter": presenter,
                "institution": institution,
                "paper_id": pid,
            }
        )

    return papers


def main():
    all_sessions = []
    all_participants = {}
    all_errors = []

    for date_str in DATES:
        day_name = DATE_DAY[date_str]
        print(f"\n{'='*60}")
        print(f"📅 {day_name} ({date_str})")
        print(f"{'='*60}")

        # Fetch daily overview
        overview_url = (
            f"{BASE_URL}/index.php?page=browseSessions"
            f"&form_date={date_str}&presentations=hide"
        )
        print(f"  Fetching overview: {overview_url}")
        html = fetch(overview_url)
        if not html:
            all_errors.append(f"Failed to fetch overview for {date_str}")
            continue

        sessions = parse_day_overview(html, date_str)
        print(f"  Found {len(sessions)} sessions/events")

        for sess in sessions:
            # Skip non-academic sessions (coffee breaks, lunch, etc.)
            if sess["is_break"] and not sess["is_academic"]:
                print(f"    ⏭️  Skipping break: {sess['title']}")
                continue

            print(f"    🔍 Session {sess['id']}: {sess['title']}")

            # If we have a session URL with presentations, fetch it
            try:
                detail_html = fetch(sess["url"])
            except Exception as e:
                all_errors.append(
                    f"Failed to fetch session {sess['id']}: {e}"
                )
                continue

            if not detail_html:
                all_errors.append(
                    f"Empty response for session {sess['id']}"
                )
                continue

            # --- Extract time from detail page ---
            time_match_d = re.search(
                r'Time:.*?<b>([^<]+)</b>\s*</div>\s*<div[^>]*>\s*<b>(\d+:\d+[ap]m\s*-\s*\d+:\d+[ap]m)</b>',
                detail_html,
                re.DOTALL | re.IGNORECASE,
            )
            if time_match_d:
                sess["time"] = time_match_d.group(2).strip()
            else:
                time_match_d2 = re.search(
                    r'<b>(\d+:\d+[ap]m\s*-\s*\d+:\d+[ap]m)</b>',
                    detail_html,
                    re.IGNORECASE,
                )
                if time_match_d2:
                    sess["time"] = time_match_d2.group(1)

            # --- Extract room from detail page ---
            room_match = re.search(
                r"Location:</i></span>\s*<span[^>]*>\s*<b>(.*?)</b>",
                detail_html,
                re.DOTALL,
            )
            if room_match:
                sess["location"] = room_match.group(1).strip()

            # --- Extract session chair from detail page ---
            chair_match_d = re.search(
                r"Session Chair:\s*</i></span><span[^>]*>\s*<b>(.*?)</b>",
                detail_html,
                re.DOTALL,
            )
            if chair_match_d:
                sess["chair"] = chair_match_d.group(1).strip()

            papers = parse_session_detail(detail_html, sess)
            print(f"       → {len(papers)} papers found")

            # Convert to v2 session format
            v2_session = {
                "session_title": sess["title"],
                "session_type": "Contributed",
                "chair": sess["chair"],
                "date": date_str,
                "time": sess["time"],
                "room": sess["location"],
                "papers": [],
            }

            for p in papers:
                paper_entry = {
                    "title": p["title"],
                    "authors": p["authors"],
                }
                if p["presenter"]:
                    paper_entry["presenter"] = p["presenter"]
                v2_session["papers"].append(paper_entry)

                # Build participant index
                institution = p["institution"]
                for author in p["authors"]:
                    if author not in all_participants:
                        all_participants[author] = {
                            "name": author,
                            "institution": institution if institution else "",
                            "is_presenter": (
                                author == p["presenter"]
                            ),
                            "papers": [],
                        }
                    else:
                        if p["presenter"] and author == p["presenter"]:
                            all_participants[author][
                                "is_presenter"
                            ] = True

                    if p["title"] not in all_participants[author]["papers"]:
                        all_participants[author]["papers"].append(
                            p["title"]
                        )

            all_sessions.append(v2_session)

    # Build output
    output = {
        "conference": {
            "name": "International Finance and Banking Society (IFABS) 2026 Annual Conference",
            "short_name": "IFABS",
            "year": 2026,
            "start_date": "2026-07-13",
            "end_date": "2026-07-15",
            "location": "London, United Kingdom",
            "extras": {
                "host": "Bayes Business School (City St George's, University of London)",
                "keynote_speaker": "Huw Pill, Chief Economist, Bank of England",
            },
        },
        "scrape_metadata": {
            "scraped_at": datetime.now(timezone.utc).strftime(
                "%Y-%m-%dT%H:%M:%S.%fZ"
            ),
            "source_url": "https://www.conftool.com/ifabs2026-london/",
            "program_available": True,
            "program_type": "web",
            "errors": all_errors,
        },
        "sessions": all_sessions,
        "participants": list(all_participants.values()),
        "papers": [],
    }

    # Write output
    output_path = os.path.join(OUTPUT_DIR, "data.json")
    with open(output_path, "w", encoding="utf-8") as f:
        json.dump(output, f, indent=2, ensure_ascii=False)

    # Stats
    total_papers = sum(len(s["papers"]) for s in all_sessions)
    print(f"\n{'='*60}")
    print(f"✅ Done! Wrote data.json")
    print(f"   Sessions: {len(all_sessions)}")
    print(f"   Papers: {total_papers}")
    print(f"   Participants: {len(all_participants)}")
    if all_errors:
        print(f"   Errors: {len(all_errors)}")
        for e in all_errors:
            print(f"     ⚠️  {e}")
    print(f"   Output: {output_path}")
    print(f"{'='*60}")


if __name__ == "__main__":
    main()
