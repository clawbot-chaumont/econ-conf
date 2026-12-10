"""Shared helpers for the weekly registry sync (zero LLM tokens, stdlib + yaml only)."""
from __future__ import annotations

import datetime as dt
import re
import urllib.request
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[2]
REGISTRY_PATH = REPO_ROOT / "registry" / "conferences.yaml"
CACHE_DIR = REPO_ROOT / "data" / "sync_cache"
QUEUE_PATH = CACHE_DIR / "weekly_queue.json"
PROPOSED_PATH = CACHE_DIR / "proposed_updates.json"
AGGREGATOR_CACHE = CACHE_DIR / "aggregators.json"

USER_AGENT = "econ-conf-registry-sync/0.2 (academic conference tracker; weekly verification)"

# Pipeline status ordering (monotonic towards extracted; gone is terminal).
STATUS_ORDER = {"discovered": 0, "collected": 1, "extracted": 2, "gone": 3}

# Real-world lifecycle stages tracked in reports (never written into `status`).
LIFECYCLE_STAGES = (
    "announced",
    "cfp_open",
    "under_review",
    "acceptances_out",
    "program_published",
    "in_progress",
    "completed",
    "gone",
)

ADMIN_KEYS = (
    "submission_deadline",
    "acceptance_date",
    "registration_deadline",
    "program_publication",
)

EMBED_HOSTS = (
    "cepr.org",
    "conftool.com",
    "oxfordabstracts.com",
    "westernfinance-portal.org",
)

AGGREGATORS = (
    "https://econfepedia.com/",
    "https://www.faeconf.com/conferences-all",
    "https://www.faeconf.com/feeds/deadlines-all.ics",
)


def today() -> dt.date:
    return dt.datetime.now(dt.timezone.utc).date()


def now_iso() -> str:
    return dt.datetime.now(dt.timezone.utc).replace(microsecond=0).isoformat()


def parse_iso(value):
    if not value:
        return None
    try:
        return dt.date.fromisoformat(str(value)[:10])
    except ValueError:
        return None


def load_registry():
    import yaml

    with REGISTRY_PATH.open(encoding="utf-8") as fh:
        return yaml.safe_load(fh)


def iter_editions(registry):
    for series in registry["series"]:
        for edition in series.get("editions", []):
            yield series, edition


def host_of(url: str | None) -> str:
    if not url:
        return ""
    m = re.match(r"https?://([^/]+)", str(url))
    return m.group(1).lower() if m else ""


def needs_browser(*urls) -> bool:
    return any(any(h in host_of(u) for h in EMBED_HOSTS) for u in urls if u)


def fetch(url: str, timeout: int = 30) -> tuple[int, bytes, str]:
    req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
    with urllib.request.urlopen(req, timeout=timeout) as resp:  # noqa: S310 - https only
        return resp.status, resp.read(), resp.geturl()


def lifecycle_stage(edition, start: dt.date | None, end: dt.date | None, ref: dt.date) -> str:
    """Compute the real-world stage of an edition (report-only, never written to YAML)."""
    if edition.get("status") == "gone":
        return "gone"
    if start and end:
        if ref > end:
            return "completed"
        if start <= ref <= end:
            return "in_progress"
    if edition.get("program_url") and start and (start - ref).days <= 60:
        return "program_published"
    admin = edition.get("administrative") or {}
    accepted = parse_iso(admin.get("acceptance_date"))
    if accepted and accepted < ref:
        return "acceptances_out"
    deadline = parse_iso(admin.get("submission_deadline"))
    if deadline:
        return "cfp_open" if deadline >= ref else "under_review"
    return "announced"


def sha1(text: str) -> str:
    import hashlib

    return hashlib.sha1(text.encode("utf-8")).hexdigest()
