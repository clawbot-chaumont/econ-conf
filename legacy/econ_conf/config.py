"""Load conference metadata from the workbook.

The workbook is the sole registry. This module is only a loader and contains
no conference-specific configuration.
"""

from __future__ import annotations

from datetime import date, datetime
from pathlib import Path
from typing import Any

from openpyxl import load_workbook

PROJECT_DIR = Path(__file__).resolve().parents[1]
CONFERENCE_LIST_PATH = PROJECT_DIR / "data" / "Conferences_list.xlsx"


def _date_value(value: Any) -> str | None:
    if isinstance(value, (datetime, date)):
        return value.isoformat()
    return str(value) if value else None


def load_conferences(path: str | Path = CONFERENCE_LIST_PATH, year: int = 2026) -> dict[str, dict[str, Any]]:
    """Return workbook rows in the mapping shape expected by the pipeline."""
    workbook = load_workbook(path, read_only=True, data_only=True)
    worksheet = workbook["Conferences"]
    rows = worksheet.iter_rows(values_only=True)
    headers = list(next(rows))
    result: dict[str, dict[str, Any]] = {}
    for values in rows:
        row = {h: v for h, v in zip(headers, values) if h}
        key = str(row.get("Name_conference_short") or "").strip().upper()
        if not key or str(row.get("Year")) != str(year):
            continue
        country = row.get("Event_location_country") or ""
        city = row.get("Event_location_city") or ""
        location = ", ".join(str(x) for x in (city, country) if x)
        result[key] = {
            "name": row.get("Name_conference_full", key),
            "short_name": key,
            "year": int(row.get("Year", year)),
            "website": row.get("Website_link", ""),
            "program_url": row.get("Lien_programme", ""),
            "start_date": _date_value(row.get("Event_start_date")),
            "end_date": _date_value(row.get("Event_end_date")),
            "location": location,
            "scraper_type": row.get("Scraper_type", "unknown"),
            "folder": row.get("Data_folder", ""),
            "scraper_script": row.get("Scraper_script", ""),
            "scraper_url": row.get("Scraper_url", ""),
        }
    workbook.close()
    return result


# Compatibility for existing imports; values still originate only in Excel.
CONFERENCES_2026 = load_conferences()
