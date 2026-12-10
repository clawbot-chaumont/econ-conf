#!/usr/bin/env python3
"""Deterministic weekly pre-scan (zero LLM tokens).

Builds ``data/sync_cache/weekly_queue.json`` from the registry, the aggregator
pages (econfepedia.com / faeconf.com), and URL-hash change detection against
previously captured HTML pages.

Tiers
-----
tier_1_urgent    : submission deadline <= 45d, event starting <= 21d, missing
                   program_url on an edition starting within 90d, tracked page
                   hash changed since last scan, or a series with no 2027+ edition.
tier_2_routine   : every other future (not completed/gone) edition.
candidate_new_series: aggregator entries that do not match a tracked series.

Usage::

    python3 scripts/registry_sync/prepare_queue.py            # scan + write queue
    python3 scripts/registry_sync/prepare_queue.py --offline  # reuse cached aggregators
"""
from __future__ import annotations

import argparse
import json
import re
import sys
import traceback

sys.path.insert(0, str(__import__("pathlib").Path(__file__).resolve().parent))

from common import (  # noqa: E402
    AGGREGATOR_CACHE,
    AGGREGATORS,
    CACHE_DIR,
    QUEUE_PATH,
    fetch,
    host_of,
    iter_editions,
    lifecycle_stage,
    load_registry,
    needs_browser,
    now_iso,
    parse_iso,
    sha1,
    today,
)

URGENT_DEADLINE_DAYS = 45
URGENT_EVENT_DAYS = 21
PROGRAM_GAP_DAYS = 90

CONF_RE = re.compile(r"/conference/([a-z0-9-]+)")


# --------------------------------------------------------------------------- #
# aggregator parsing
# --------------------------------------------------------------------------- #
def _clean(text: str) -> str:
    return re.sub(r"\s+", " ", text or "").strip()


def parse_econfepedia(html: str) -> list[dict]:
    """Extract one row per /conference/<slug> anchor (JSON-LD is the authoritative store)."""
    entries: dict[str, dict] = {}
    # Cards carry the structured blurb; collect surrounding text per anchor.
    for m in re.finditer(r'href="(/conference/[a-z0-9-]+)"', html):
        slug = m.group(1).rsplit("/", 1)[-1]
        entries.setdefault(slug, {"slug": slug, "source": "econfepedia"})
    # External CfP links that follow each conference anchor.
    for slug, item in entries.items():
        window = html[html.find(f"/conference/{slug}") : html.find(f"/conference/{slug}") + 4000]
        ext = re.findall(r'href="(https?://[^"]+)"[^>]*>Call for papers', window)
        if not ext:
            ext = re.findall(r'href="(https?://[^"]+)"', window)
        item["external_url"] = next(
            (u for u in ext if "econfepedia.com" not in u and "calendar.google" not in u), None
        )
        title = re.search(r'<a[^>]*href="/conference/[^"]+"[^>]*>(.*?)</a>', window, re.S)
        if title:
            plain = _clean(re.sub(r"<[^>]+>", " ", title.group(1)))
            item["title"] = plain
            item["slug_title"] = plain  # the slug is derived from the title
    return list(entries.values())


def parse_faeconf(html: str) -> list[dict]:
    """Parse the ``/conferences-all`` table: one ``div.hrow`` card per conference."""
    entries: list[dict] = []
    blocks = re.split(r'<div class="hrow[^"]*"', html)
    # one card per table row; stop the card at the next row opener

    for block in blocks[1:]:
        slug_m = re.search(r'href="(/c/[a-z0-9-]+)"', block)
        if not slug_m:
            continue
        title_m = re.search(r'href="/c/[a-z0-9-]+"[^>]*>(.*?)</a>', block, re.S)
        ids = re.search(r'data-id="(\d+)"', block)
        dl = re.search(r'data-dl="(\d{4}-\d{2}-\d{2})"', block)
        loc = re.search(r'<div class="cloc">.*?<span>(.*?)</span>', block, re.S)
        entries.append(
            {
                "slug": slug_m.group(1).rsplit("/", 1)[-1],
                "source": "faeconf",
                "title": _clean(re.sub(r"<[^>]+>", " ", title_m.group(1))) if title_m else None,
                "url": f"https://www.faeconf.com{slug_m.group(1)}",
                "aggregator_id": ids.group(1) if ids else None,
                "submission_deadline": dl.group(1) if dl else None,
                "location": _clean(re.sub(r"<[^>]+>", " ", loc.group(1))) if loc else None,
                "external_url": None,
            }
        )
    return entries


def parse_faeconf_ics(text: str) -> list[dict]:
    """Unfold and parse the FAEConf deadlines feed (one entry per deadline/event)."""
    unfolded = re.sub(r"\r?\n[ \t]", "", text)
    out: list[dict] = []
    kind_map = {
        "submission deadline": "submission_deadline",
        "abstract deadline": "submission_deadline",
        "full paper due": "submission_deadline",
        "notification": "acceptance_date",
        "acceptance": "acceptance_date",
        "registration deadline": "registration_deadline",
    }
    for block in re.findall(r"BEGIN:VEVENT(.*?)END:VEVENT", unfolded, re.S):
        fields = dict(
            (k.strip(), v.strip()) for k, v in re.findall(r"^([A-Z-]+(?:;[^:]*)?):(.*)$", block, re.M)
        )
        summary = fields.get("SUMMARY", "").replace("\\,", ",")
        desc = fields.get("DESCRIPTION", "").replace("\\,", ",")
        dtstart = fields.get("DTSTART;VALUE=DATE") or fields.get("DTSTART", "")[:8]
        year = dtstart[:4]
        slug_m = re.search(r"faeconf\.com/c/([a-z0-9-]+?)(?:-\d+)?$", fields.get("URL", ""))
        kind = None
        title = summary
        if ":" in summary:
            prefix, rest = summary.split(":", 1)
            kind = kind_map.get(prefix.strip().lower())
            title = rest.strip()
        looks_like_event = kind is None
        out.append(
            {
                "slug": slug_m.group(1) if slug_m else None,
                "source": "faeconf_ics",
                "title": title,
                "year": int(year) if year.isdigit() else None,
                "kind": "event" if looks_like_event else kind,
                "date": dtstart if len(dtstart) == 8 else None,
                "location": desc.split(".")[0].strip() or None,
                "url": fields.get("URL"),
            }
        )
    return out


def load_aggregators(offline: bool) -> dict:
    if offline and AGGREGATOR_CACHE.exists():
        return json.loads(AGGREGATOR_CACHE.read_text(encoding="utf-8"))
    out: dict = {"fetched_at": now_iso(), "pages": {}, "entries": [], "errors": []}
    for url in AGGREGATORS:
        try:
            status, body, _final = fetch(url, timeout=40)
            html = body.decode("utf-8", errors="replace")
            out["pages"][url] = {"status": status, "sha1": sha1(html), "bytes": len(body)}
            if url.endswith(".ics"):
                parsed = parse_faeconf_ics(html)
            elif "econfepedia" in url:
                parsed = parse_econfepedia(html)
            else:
                parsed = parse_faeconf(html)
            out["entries"].extend(parsed)
        except Exception as exc:  # noqa: BLE001 - aggregator outage is not fatal
            out["errors"].append({"url": url, "error": repr(exc)})
    if out["entries"]:
        AGGREGATOR_CACHE.parent.mkdir(parents=True, exist_ok=True)
        AGGREGATOR_CACHE.write_text(
            json.dumps(out, indent=2, ensure_ascii=False), encoding="utf-8"
        )
    return out


# --------------------------------------------------------------------------- #
# matching helper: aggregator entry <-> tracked series
# --------------------------------------------------------------------------- #
STOPWORDS = {
    "the", "and", "of", "on", "for", "in", "at", "a", "an", "conference", "annual",
    "meeting", "workshop", "international", "joint", "special", "session", "sessions",
    "society", "association", "research", "2026", "2027", "2028",
}


def tokens(text: str) -> set[str]:
    return {t for t in re.split(r"[^a-z0-9]+", (text or "").lower()) if t and t not in STOPWORDS}


def match_series(entry_title: str, short_name: str, series_name: str) -> bool:
    sn = short_name.lower()
    if sn and re.search(rf"\b{re.escape(sn)}\b", (entry_title or "").lower()):
        return True
    a, b = tokens(entry_title), tokens(series_name)
    if not a or not b:
        return False
    return len(a & b) / min(len(a), len(b)) >= 0.6


# --------------------------------------------------------------------------- #
# main scan
# --------------------------------------------------------------------------- #
def build_queue(offline: bool = False) -> dict:
    ref = today()
    registry = load_registry()
    agg = load_aggregators(offline)

    tier1: list[dict] = []
    tier2: list[dict] = []
    hash_changes: list[dict] = []
    series_years: dict[str, set[int]] = {}
    scanned_today = 0

    for series, edition in iter_editions(registry):
        series_years.setdefault(series["id"], set()).add(edition["year"])
        dates = edition.get("dates") or {}
        start, end = parse_iso(dates.get("start")), parse_iso(dates.get("end"))
        admin = edition.get("administrative") or {}
        deadline = parse_iso(admin.get("submission_deadline"))
        stage = lifecycle_stage(edition, start, end, ref)

        reasons: list[str] = []
        if deadline and 0 <= (deadline - ref).days <= URGENT_DEADLINE_DAYS:
            reasons.append(f"deadline_in_{(deadline - ref).days}d")
        if start and 0 <= (start - ref).days <= URGENT_EVENT_DAYS:
            reasons.append(f"starts_in_{(start - ref).days}d")
        if (
            not edition.get("program_url")
            and start
            and 0 <= (start - ref).days <= PROGRAM_GAP_DAYS
        ):
            reasons.append("missing_program_url")
        if stage == "program_published" and edition.get("status") == "discovered":
            reasons.append("program_likely_available")

        record = {
            "series_id": series["id"],
            "short_name": series["short_name"],
            "name": series["name"],
            "edition_id": edition["id"],
            "year": edition["year"],
            "status": edition["status"],
            "lifecycle_stage": stage,
            "dates": dates,
            "submission_deadline": admin.get("submission_deadline"),
            "website_url": edition.get("website_url"),
            "program_url": edition.get("program_url"),
            "program_pdf_url": edition.get("program_pdf_url"),
            "last_scanned_at": edition.get("last_scanned_at"),
            "days_to_start": (start - ref).days if start else None,
            "days_to_deadline": (deadline - ref).days if deadline else None,
            "needs_browser": needs_browser(edition.get("website_url"), edition.get("program_url")),
            "reasons": reasons,
            "aggregator_hits": [],
        }

        if stage in ("completed", "gone"):
            continue  # nothing left to verify this cycle
        if reasons:
            tier1.append(record)
        else:
            tier2.append(record)

    # series-level gaps: active series without a 2027+ edition
    max_year = max((max(y) for y in series_years.values()), default=ref.year)
    for series in registry["series"]:
        years = series_years[series["id"]]
        if max(years) < 2027 and ref.year >= 2026:
            tier1.append(
                {
                    "series_id": series["id"],
                    "short_name": series["short_name"],
                    "name": series["name"],
                    "edition_id": f"{series['id']}-{max(years)}",
                    "year": max(years),
                    "reasons": ["missing_future_edition"],
                    "aggregator_hits": [],
                }
            )

    # URL-hash change detection on tracked program/website pages (plain HTML only)
    for record in tier1 + tier2:
        if record.get("needs_browser"):
            continue
        for field in ("website_url", "program_url"):
            url = record.get(field)
            if not url or not str(url).startswith("http"):
                continue
            try:
                status, body, _final = fetch(url, timeout=25)
                digest = sha1(body.decode("utf-8", errors="replace"))
                scanned_today += 1
                prev = next(
                    (
                        e.get("hash")
                        for s, e in iter_editions(registry)
                        if e["id"] == record["edition_id"]
                    ),
                    None,
                )
                if prev and prev != digest:
                    hash_changes.append({"edition_id": record["edition_id"], "url": url})
            except Exception:  # noqa: BLE001 - dead links surface in verification
                pass
    for record in tier1:
        if record["edition_id"] in {c["edition_id"] for c in hash_changes}:
            record["reasons"].append("page_hash_changed")

    # cross-reference aggregator entries with tracked series
    tracked = [(s["id"], s["short_name"], s["name"]) for s in registry["series"]]
    candidates: list[dict] = []
    seen: set[str] = set()
    ics_entries = [e for e in agg["entries"] if e.get("source") == "faeconf_ics"]
    for entry in agg["entries"]:
        if entry.get("source") == "faeconf_ics":
            continue  # handled below as deadline/date evidence
        title = entry.get("title") or entry["slug"].replace("-", " ")
        match = next(
            (sid for sid, sn, nm in tracked if match_series(title, sn, nm)), None
        )
        entry = {**entry, "title": title, "matched_series_id": match}
        for record in tier1 + tier2:
            if match and record["series_id"] == match and (
                str(record.get("year")) in entry["slug"] or record.get("year") is None
            ):
                record["aggregator_hits"].append(
                    {"slug": entry["slug"], "source": entry["source"],
                     "external_url": entry.get("external_url")}
                )
                break
        if not match and entry["slug"] not in seen:
            seen.add(entry["slug"])
            if entry["source"] == "faeconf" and entry.get("submission_deadline"):
                d = parse_iso(entry["submission_deadline"])
                if d and d < ref:
                    continue  # closed call: no longer a candidate series
            if entry["source"] == "faeconf" and (entry.get("aggregator_id") or "0").isdigit():
                if int(entry.get("aggregator_id") or 0) < 9000:
                    continue  # long-standing FAEConf archive entry, reviewed in earlier cycles
            candidates.append(entry)
    # econ-first ordering keeps the human review short and relevant
    candidates.sort(key=lambda e: (e["source"] != "econfepedia", e.get("submission_deadline") or "9999"))

    queue = {
        "generated_at": now_iso(),
        "reference_date": ref.isoformat(),
        "registry_path": "registry/conferences.yaml",
        "counts": {
            "series": len(registry["series"]),
            "editions": sum(len(s["editions"]) for s in registry["series"]),
            "tier_1_urgent": len(tier1),
            "tier_2_routine": len(tier2),
            "hash_changes": len(hash_changes),
            "candidate_new_series": len(candidates),
            "ics_deadline_events": len(ics_entries),
            "urls_fetched": scanned_today,
        },
        "aggregators": agg["pages"],
        "aggregator_errors": agg["errors"],
        "hash_changes": hash_changes,
        "tier_1_urgent": tier1,
        "tier_2_routine": tier2,
        "candidate_new_series": candidates,
        "aggregator_deadlines": [
            e for e in ics_entries if e.get("kind") != "event"
        ],
        "aggregator_events": [e for e in ics_entries if e.get("kind") == "event"],
    }
    return queue


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--offline", action="store_true", help="reuse cached aggregator pages")
    ap.add_argument("--out", default=str(QUEUE_PATH))
    args = ap.parse_args()
    try:
        queue = build_queue(offline=args.offline)
    except Exception:  # noqa: BLE001
        traceback.print_exc()
        return 1
    CACHE_DIR.mkdir(parents=True, exist_ok=True)
    with open(args.out, "w", encoding="utf-8") as fh:
        json.dump(queue, fh, indent=2, ensure_ascii=False)
    c = queue["counts"]
    print(
        f"queue written -> {args.out}\n"
        f"  series={c['series']} editions={c['editions']}\n"
        f"  tier_1_urgent={c['tier_1_urgent']} tier_2_routine={c['tier_2_routine']} "
        f"hash_changes={c['hash_changes']} candidate_new_series={c['candidate_new_series']}"
    )
    if queue["aggregator_errors"]:
        print(f"  aggregator errors: {queue['aggregator_errors']}", file=sys.stderr)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
