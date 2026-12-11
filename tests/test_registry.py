"""Registry invariants: the YAML is the human-edited source of conference metadata."""
from __future__ import annotations

import re
from pathlib import Path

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
KNOWN_MISSING_FOLDERS: set[str] = set()
EXPECTED_SERIES = 60
EXPECTED_EDITIONS = 102
EXPECTED_FOLDERS_ON_DISK = 58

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
EDITION_OPTIONAL = {"pilot", "series_id", "series_name", "short_name", "aliases", "program_pdf_url"}
# Editions registered ahead of collection (e.g. a future year) have no legacy capture yet.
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
    assert registry["generated_from"]["file"] == "registry/conferences.yaml"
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
    assert len(series) == EXPECTED_SERIES
    assert len(editions) == EXPECTED_EDITIONS


def test_future_editions_are_unique_years_without_legacy(editions):
    # Editions without a legacy block are the ones added from research. They are
    # future editions (2027), except series whose first collected edition is 2025.
    for edition in editions:
        if "legacy" not in edition and edition["year"] >= 2027:
            assert edition["status"] == "discovered", edition["id"]


def test_editions_are_ordered_by_year_per_series(series):
    for item in series:
        years = [edition["year"] for edition in item["editions"]]
        assert years == sorted(years), item["id"]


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
    folders = [e["legacy"]["folder"] for e in editions if "legacy" in e]
    assert len(folders) == len(set(folders))


def test_edition_fields_and_id_convention(editions):
    for edition in editions:
        required = EDITION_REQUIRED - {"legacy"} if "legacy" not in edition else EDITION_REQUIRED
        assert required <= set(edition), edition["id"]
        assert set(edition) <= EDITION_REQUIRED | EDITION_OPTIONAL, edition["id"]
        assert edition["id"] == f"{edition['series_id']}-{edition['year']}"
        assert isinstance(edition["year"], int)


def test_one_edition_per_series_and_year(editions):
    keys = [(e["series_id"], e["year"]) for e in editions]
    assert len(keys) == len(set(keys))


def test_statuses_and_current_truth(editions):
    for edition in editions:
        assert edition["status"] in ALLOWED_STATUSES, edition["id"]
    # Most editions are still discovered; eight have been extracted so far.
    statuses = {e["status"] for e in editions}
    assert statuses <= ALLOWED_STATUSES
    assert "discovered" in statuses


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
        assert edition["last_scanned_at"] is None or isinstance(
            edition["last_scanned_at"], str
        )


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


def test_conftool_collector_loads_its_edition_from_the_registry(editions):
    from collect import conftool

    efa = next(edition for edition in editions if edition["id"] == "efa-2026")
    assert not hasattr(conftool, "EFA")
    loaded = conftool.find_registry_edition("efa-2026")
    assert loaded["id"] == efa["id"]
    assert conftool.conftool_base_url(loaded["program_url"]) == efa["program_url"]
    assert conftool.edition_dates(loaded) == ["2026-08-24", "2026-08-25", "2026-08-26"]


def test_legacy_references_and_folders(editions, repo_root):
    collected = [e for e in editions if "legacy" in e]
    for edition in collected:
        legacy = edition["legacy"]
        assert LEGACY_REQUIRED <= set(legacy), edition["id"]
        assert legacy["folder"]
        assert isinstance(legacy["program_scraped"], bool)
        if legacy["published_json"] is not None:
            assert (repo_root / legacy["published_json"]).is_file()
        if legacy["program_json_url"] is not None:
            assert str(legacy["program_json_url"]).startswith(("http://", "https://"))

    folders = {e["legacy"]["folder"] for e in collected}
    on_disk = {
        path.name
        for path in (repo_root / "data" / "conferences").iterdir()
        if path.is_dir()
    }
    assert folders - on_disk == KNOWN_MISSING_FOLDERS
    assert len(folders & on_disk) == EXPECTED_FOLDERS_ON_DISK


def test_registry_short_names_and_folders_are_one_to_one(editions):
    collected = [e for e in editions if "legacy" in e]
    assert len(collected) == EXPECTED_FOLDERS_ON_DISK
    # A series keeps one short_name across its editions; uniqueness is per series.
    series_short_names = {e["series_id"]: e["short_name"] for e in collected}.values()
    folders = [e["legacy"]["folder"] for e in collected]
    assert len(list(series_short_names)) == len(set(series_short_names))
    assert len(folders) == len(set(folders))

