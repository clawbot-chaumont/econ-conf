#!/usr/bin/env python3
"""
Sync ALL_CONFERENCES_2026.json -> Supabase + local conference-list metadata.
Usage: python3 -m econ_conf.utils.sync_supabase
"""
import json, os, httpx
from datetime import datetime
from datetime import date as date_type
from collections import Counter, defaultdict

from openpyxl import load_workbook

try:
    from dotenv import load_dotenv
    load_dotenv(os.path.join(os.path.dirname(__file__), '..', '..', '.env'))
except ImportError:
    pass

SUPABASE_URL = os.environ.get("SUPABASE_URL", "https://hiqdoxzyxlytcdufokoa.supabase.co")
SERVICE_KEY = os.environ.get("SUPABASE_SERVICE_KEY", "")
from econ_conf.utils.paths import OUTPUTS_DIR

JSON_PATH = str(OUTPUTS_DIR / "ALL_CONFERENCES_2026.json")
CONFERENCE_LIST_PATH = os.path.join(
    os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__)))),
    "data", "Conference_list.xlsx",
)

HEADERS = {
    "apikey": SERVICE_KEY,
    "Authorization": f"Bearer {SERVICE_KEY}",
    "Content-Type": "application/json",
    "Prefer": "return=minimal"
}

BASE = f"{SUPABASE_URL}/rest/v1"


# ── Helpers: conference-list metadata ─────────────────────────

def fetch_conference_metadata(path=CONFERENCE_LIST_PATH):
    """Read the local XLSX and return ``{short_name: {column: value}}``."""
    if not os.path.exists(path):
        print(f"  [WARN] Conference list not found: {path}")
        return {}

    workbook = load_workbook(path, read_only=True, data_only=True)
    worksheet = workbook["Conferences"]
    rows = worksheet.iter_rows(values_only=True)
    headers = next(rows, None)
    if not headers:
        return {}

    # Build a map: short_name (column 2) -> dict of all columns.
    meta = {}
    for values in rows:
        if len(values) < 2 or values[1] is None:
            continue
        short = str(values[1]).strip()
        if not short:
            continue
        meta[short] = {
            header: value
            for header, value in zip(headers, values)
            if header is not None
        }
    workbook.close()
    print(f"  {len(meta)} conferences with XLSX metadata from {path}")
    return meta


# Backward-compatible name for callers importing the old helper.
fetch_spreadsheet_metadata = fetch_conference_metadata


# Column-name mapping: spreadsheet header -> Supabase column
SHEET_TO_DB = {
    "Name_conference_full":      "full_name",
    "Name_conference_short":     "short_name",
    "Year":                      "year",           # int
    "Host_institution":          "host_institution",
    "Website_link":              "website",
    "Event_location_country":    "country",
    "Event_location_city":       "city",
    "Submission_deadline_date":  "submission_deadline",  # DATE
    "Acceptance_date":           "acceptance_date",
    "Registration_deadline_date":"registration_deadline",
    "Publication_program_date":  "program_publication_date",
    "Event_start_date":          "start_date",
    "Event_end_date":            "end_date",
    "Lien_programme":            "program_url",
    "Entry_check_date":          "last_checked",
    "program_scrapped_with_success": "scrapped_with_success",
    "Program_json_link":         "program_json_link",
}


def parse_date(val):
    """Convert Excel/Python dates or common date strings to ISO dates."""
    if not val:
        return None
    if isinstance(val, (datetime, date_type)):
        return val.strftime("%Y-%m-%d")
    val = str(val).strip()
    for fmt in ("%d/%m/%Y", "%d/%m/%y", "%Y-%m-%d"):
        try:
            return datetime.strptime(val, fmt).strftime("%Y-%m-%d")
        except ValueError:
            continue
    return val  # fallback: return as-is


def convert_row(sheet_row):
    """Turn a spreadsheet row dict into a Supabase upsert dict."""
    row = {}
    for sheet_col, db_col in SHEET_TO_DB.items():
        raw = sheet_row.get(sheet_col)
        if db_col in ("year",):
            try:
                row[db_col] = int(raw) if raw else None
            except (ValueError, TypeError):
                row[db_col] = None
        elif db_col in (
            "submission_deadline", "acceptance_date", "registration_deadline",
            "program_publication_date", "start_date", "end_date", "last_checked"
        ):
            row[db_col] = parse_date(raw)
        else:
            row[db_col] = raw if raw else None
    return row


# ── Sync functions ────────────────────────────────────────────

def upsert_conferences(confs_data, sheet_meta):
    # All expected columns (must be identical for every row)
    ALL_COLS = [
        "short_name", "full_name", "year", "participant_count",
        "host_institution", "website", "country", "city",
        "submission_deadline", "acceptance_date", "registration_deadline",
        "program_publication_date", "start_date", "end_date",
        "program_url", "last_checked", "scrapped_with_success",
        "program_json_link",
    ]

    rows = []
    for conf_key, conf in sorted(confs_data.items()):
        name = conf.get("conference_name", conf_key)
        short = conf_key.split(" (")[0].split(" 20")[0]
        year = conf.get("year", 2026)
        pcount = len(conf.get("participants", []))

        # Row with all columns (None by default)
        row = {col: None for col in ALL_COLS}
        row.update({
            "short_name": short,
            "full_name": name,
            "year": year,
            "participant_count": pcount,
        })

        # Merge spreadsheet metadata
        if short in sheet_meta:
            merged = convert_row(sheet_meta[short])
            # Keep participant_count from JSON (it's dynamic)
            merged.pop("participant_count", None)
            merged.pop("year", None)  # year from JSON is fine
            for k, v in merged.items():
                if v is not None and k in ALL_COLS:
                    row[k] = v

        rows.append(row)

    resp = httpx.post(
        f"{BASE}/conferences?on_conflict=short_name",
        headers={**HEADERS, "Prefer": "resolution=merge-duplicates,return=representation"},
        json=rows,
        timeout=60
    )
    if resp.status_code not in (200, 201):
        print(f"Conferences upsert failed: {resp.status_code} {resp.text[:300]}")
        return {}

    result = resp.json()
    name_to_id = {r["short_name"]: r["id"] for r in result}
    print(f"  {len(result)} conferences upserted")
    return name_to_id

def upsert_participants(confs_data, conf_id_map):
    batch = []
    for conf_key, conf in sorted(confs_data.items()):
        short_name = conf_key.split(" (")[0].split(" 20")[0]
        conf_id = conf_id_map.get(short_name)
        if not conf_id:
            print(f"  No conf_id for {conf_key}")
            continue
        for p in conf.get("participants", []):
            insts = [i for i in p.get("institutions", []) if i]
            papers = [pp for pp in p.get("papers", []) if pp]
            sessions = [ss for ss in p.get("sessions", []) if ss]
            batch.append({
                "conference_id": conf_id,
                "name": p["name"],
                "institutions": insts,
                "papers": papers,
                "sessions": sessions
            })

    print("  Clearing existing participants...")
    httpx.delete(f"{BASE}/participants", headers=HEADERS, timeout=30)

    total = 0
    for i in range(0, len(batch), 1000):
        chunk = batch[i:i+1000]
        resp = httpx.post(f"{BASE}/participants", headers={**HEADERS, "Prefer": "return=minimal"}, json=chunk, timeout=120)
        if resp.status_code in (200, 201, 204):
            total += len(chunk)
            print(f"  {total}/{len(batch)} participants...")
        else:
            print(f"  Batch failed at {i}: {resp.status_code} {resp.text[:200]}")
            return
    print(f"  {total} participants inserted")

def upsert_institutions(confs_data):
    counter = Counter()
    for conf in confs_data.values():
        for p in conf.get("participants", []):
            for inst in p.get("institutions", []):
                if inst:
                    counter[inst] += 1

    rows = [{"name": name, "participant_count": count} for name, count in counter.most_common()]

    print("  Clearing existing institutions...")
    httpx.delete(f"{BASE}/institutions", headers=HEADERS, timeout=30)

    total = 0
    for i in range(0, len(rows), 500):
        chunk = rows[i:i+500]
        resp = httpx.post(f"{BASE}/institutions", headers={**HEADERS, "Prefer": "return=minimal"}, json=chunk, timeout=60)
        if resp.status_code in (200, 201, 204):
            total += len(chunk)
    print(f"  {total} institutions inserted")

def main():
    print(f"Loading {JSON_PATH}...")
    with open(JSON_PATH) as f:
        data = json.load(f)
    print(f"{len(data)} conferences, {sum(len(c.get('participants',[])) for c in data.values())} participants")

    print("\\nLoading conference-list metadata...")
    sheet_meta = fetch_conference_metadata()

    print("\\n1 Conferences...")
    conf_id_map = upsert_conferences(data, sheet_meta)

    print("\n2 Participants...")
    upsert_participants(data, conf_id_map)

    print("\n3 Institutions...")
    upsert_institutions(data)

    print("\nSync complete!")

if __name__ == "__main__":
    main()
