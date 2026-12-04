"""Registry invariants: the YAML is the human-edited source of conference metadata."""
from __future__ import annotations

import re
from pathlib import Path

import pytest

from tests.support.dataset import published_path

ROOT = Path(__file__).resolve().parents[1]
REGISTRY_PATH = ROOT / "registry" / "conferences.yaml"

ALLOWED_STATUSES = {"discovered", "collected", "extracted", "gone"}
ALLOWED_FAMILIES = {
    "pdf",
    "static_html",
    "conftool",
    "sciencesconf",
    "editorial_express",
    "wfa_portal",
    "custom",
    "unknown",
}
PILOTS = {
    "afse-2026": {"folder": "afse2026", "family": "sciencesconf"},
    "aea-2026": {"folder": "aea2026", "family": "custom"},
    "eea-2026": {"folder": "eea2026", "family": "static_html"},
}
KNOWN_MISSING_FOLDERS = {"eea_america2026", "mea2026"}
EXPECTED_EDITIONS = 47
EXPECTED_FOLDERS_ON_DISK = 45

EDITION_REQUIRED = {
    "id",
    "year",
    "status",
    "program_url",
    "website_url",
    "host_institution",
    "location",
    "dates",
    "administrative",
    "source_family",
    "last_scanned_at",
    "legacy",
}
EDITION_OPTIONAL = {"pilot", "series_id", "series_name", "short_name", "aliases"}
SERIES_REQUIRED = {"id", "name", "short_name", "aliases", "editions"}
SERIES_OPTIONAL = {"notes"}
TOP_LEVEL = {"schema_version", "generated_from", "settings", "vocabulary", "series"}
LEGACY_REQUIRED = {
    "folder",
    "scraper_type",
    "scraper_script",
    "scraper_url",
    "program_json_url",
    "program_scraped",
    "published_json",
}
ADMINISTRATIVE_KEYS = {
    "submission_deadline",
    "acceptance_date",
    "registration_deadline",
    "program_publication",
}


def test_registry_file_and_top_level(registry):
    assert REGISTRY_PATH.is_file()
    assert set(registry) == TOP_LEVEL
    assert registry["schema_version"] == 1
    assert registry["generated_from"]["file"] == "data/Conferences_list.xlsx"
    assert registry["generated_from"]["sheet"] == "Conferences"
    assert registry["generated_from"]["selected_year"] == 2026


def test_settings_are_local_only(registry):
    settings = registry["settings"]
    assert settings["default_year"] == 2025
    assert settings["database"] == "data/conferences.sqlite"
    assert settings["raw_archive"] == "data/raw"
    assert "://" not in settings["database"]
    assert not settings["database"].startswith("~")


def test_vocabulary_is_documented(registry):
    vocabulary = registry["vocabulary"]
    assert set(vocabulary["edition_status"]) == ALLOWED_STATUSES
    assert set(vocabulary["source_family"]) == ALLOWED_FAMILIES


def test_series_and_edition_counts(series, editions):
    assert len(series) == EXPECTED_EDITIONS
    assert len(editions) == EXPECTED_EDITIONS


def test_series_ids_are_unique_slugs(series):
    ids = [s["id"] for s in series]
    assert len(ids) == len(set(ids))
    for series_id in ids:
        assert re.fullmatch(r"[a-z0-9][a-z0-9-]*", series_id), series_id


def test_series_fields(series):
    for item in series:
        assert SERIES_REQUIRED <= set(item), item["id"]
        assert set(item) <= SERIES_REQUIRED | SERIES_OPTIONAL, item["id"]
        assert item["name"].strip()
        assert item["short_name"] == item["short_name"].upper()
        assert isinstance(item["aliases"], list)
        assert item["editions"], item["id"]
        for alias in item["aliases"]:
            assert isinstance(alias, str) and alias.strip()


def test_series_and_edition_identifiers_are_unique(series, editions):
    short_names = [s["short_name"] for s in series]
    assert len(short_names) == len(set(short_names))
    edition_ids = [e["id"] for e in editions]
    assert len(edition_ids) == len(set(edition_ids))
    folders = [e["legacy"]["folder"] for e in editions]
    assert len(folders) == len(set(folders))


def test_edition_fields_and_id_convention(editions):
    for edition in editions:
        assert EDITION_REQUIRED <= set(edition), edition["id"]
        assert set(edition) <= EDITION_REQUIRED | EDITION_OPTIONAL, edition["id"]
        assert edition["id"] == f"{edition['series_id']}-{edition['year']}"
        assert isinstance(edition["year"], int)


def test_one_edition_per_series_and_year(editions):
    keys = [(e["series_id"], e["year"]) for e in editions]
    assert len(keys) == len(set(keys))


def test_statuses_and_current_truth(editions):
    for edition in editions:
        assert edition["status"] in ALLOWED_STATUSES, edition["id"]
    # The new pipeline has not run yet: nothing may claim to be collected/extracted.
    assert {e["status"] for e in editions} == {"discovered"}


def test_source_families(editions):
    for edition in editions:
        assert edition["source_family"] in ALLOWED_FAMILIES, edition["id"]


def test_urls_are_null_or_http(editions):
    for edition in editions:
        for field in ("program_url", "website_url"):
            value = edition[field]
            if value is not None:
                assert str(value).startswith(("http://", "https://")), (
                    edition["id"],
                    field,
                    value,
                )


def test_dates_are_iso_and_inside_the_edition_year(editions):
    for edition in editions:
        dates = edition["dates"]
        assert set(dates) == {"start", "end"}, edition["id"]
        for field in ("start", "end"):
            value = dates[field]
            assert value is not None, (edition["id"], field)
            assert re.fullmatch(r"\d{4}-\d{2}-\d{2}", value), (edition["id"], value)
            assert value.startswith(str(edition["year"])), (edition["id"], value)
        assert dates["start"] <= dates["end"], edition["id"]


def test_administrative_dates_are_iso_or_null(editions):
    for edition in editions:
        administrative = edition["administrative"]
        assert set(administrative) == ADMINISTRATIVE_KEYS, edition["id"]
        for field, value in administrative.items():
            if value is not None:
                assert re.fullmatch(r"\d{4}-\d{2}-\d{2}", value), (
                    edition["id"],
                    field,
                    value,
                )


def test_location_and_host_fields(editions):
    for edition in editions:
        assert isinstance(edition["location"], dict)
        assert set(edition["location"]) == {"city", "country"}
        host = edition["host_institution"]
        assert host is None or isinstance(host, str)
        assert edition["last_scanned_at"] is None


def test_pilots_are_the_three_owner_selected_editions(editions):
    pilots = {e["id"]: e for e in editions if e.get("pilot")}
    assert set(pilots) == set(PILOTS)
    for edition_id, expected in PILOTS.items():
        edition = pilots[edition_id]
        assert edition["legacy"]["folder"] == expected["folder"]
        assert edition["source_family"] == expected["family"]
        path = published_path(ROOT, edition)
        assert path is not None and path.is_file()


def test_pilot_aliases_cover_assA(series):
    aea = next(s for s in series if s["short_name"] == "AEA")
    aliases = {a.lower() for a in aea["aliases"]}
    assert "assa" in aliases
    all_aliases = [a.lower() for s in series for a in s["aliases"]]
    short_names = {s["short_name"].lower() for s in series}
    assert not (set(all_aliases) & short_names)
    assert len(all_aliases) == len(set(all_aliases))


def test_efa_program_url_is_the_actual_conftool_source(editions):
    efa = next(edition for edition in editions if edition["id"] == "efa-2026")
    assert efa["program_url"] == "https://www.conftool.com/efa2026"
    assert efa["website_url"] == "https://efa2026.org/"
    assert efa["legacy"]["scraper_url"] == "https://www.conftool.com/efa2026"
    assert efa["source_family"] == "conftool"


def test_conftool_collector_defaults_match_the_registry(editions):
    from collect.conftool import EFA

    efa = next(edition for edition in editions if edition["id"] == "efa-2026")
    assert EFA["edition_id"] == efa["id"]
    assert EFA["base_url"] == efa["program_url"]


def test_legacy_references_and_folders(editions, repo_root):
    for edition in editions:
        legacy = edition["legacy"]
        assert LEGACY_REQUIRED <= set(legacy), edition["id"]
        assert legacy["folder"]
        assert isinstance(legacy["program_scraped"], bool)
        if legacy["published_json"] is not None:
            assert (repo_root / legacy["published_json"]).is_file()
        if legacy["program_json_url"] is not None:
            assert str(legacy["program_json_url"]).startswith(("http://", "https://"))

    folders = {e["legacy"]["folder"] for e in editions}
    on_disk = {
        path.name
        for path in (repo_root / "data" / "conferences").iterdir()
        if path.is_dir()
    }
    assert folders - on_disk == KNOWN_MISSING_FOLDERS
    assert len(folders & on_disk) == EXPECTED_FOLDERS_ON_DISK


def test_registry_matches_the_frozen_workbook(editions, repo_root):
    openpyxl = pytest.importorskip("openpyxl")
    workbook = openpyxl.load_workbook(
        repo_root / "data" / "Conferences_list.xlsx", read_only=True, data_only=True
    )
    worksheet = workbook["Conferences"]
    rows = list(worksheet.iter_rows(values_only=True))
    headers = list(rows[0])
    workbook.close()

    index = {name: position for position, name in enumerate(headers) if name}
    width = max(index.values()) + 1
    workbook_rows = [
        row
        for row in rows[1:]
        if len(row) >= width
        and str(row[index["Year"]]).strip() == "2026"
        and str(row[index["Name_conference_short"]] or "").strip()
    ]
    assert len(workbook_rows) == EXPECTED_EDITIONS

    workbook_short = {
        str(row[index["Name_conference_short"]]).strip().upper() for row in workbook_rows
    }
    workbook_folders = {str(row[index["Data_folder"]]).strip() for row in workbook_rows}
    assert workbook_short == {e["short_name"] for e in editions}
    assert workbook_folders == {e["legacy"]["folder"] for e in editions}

