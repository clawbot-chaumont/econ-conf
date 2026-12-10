"""Invariants for a safe registry mutation (shared by apply_and_validate and its tests).

The three pilot editions, the settings/vocabulary blocks, legacy blocks and the
status vocabulary are owner-frozen. Lifecycle words ("CFP open", ...) belong in
reports, never in ``editions[].status``.
"""
from __future__ import annotations

import copy
import re

STATUS_ORDER = {"discovered": 0, "collected": 1, "extracted": 2, "gone": 3}
PILOTS = {"aea-2026", "afse-2026", "eea-2026"}
ADMIN_KEYS = {
    "submission_deadline",
    "acceptance_date",
    "registration_deadline",
    "program_publication",
}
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
FUTURE_EDITION_KEYS = {
    "id",
    "year",
    "status",
    "program_url",
    "program_pdf_url",
    "website_url",
    "host_institution",
    "location",
    "dates",
    "administrative",
    "source_family",
    "last_scanned_at",
}
ISO_DATE = re.compile(r"\d{4}-\d{2}-\d{2}")


class RegistryInvariantError(RuntimeError):
    pass


def _index(registry: dict) -> dict[str, dict]:
    out = {}
    for series in registry["series"]:
        for edition in series["editions"]:
            out[edition["id"]] = edition
    return out


def assert_frozen_blocks(old: dict, new: dict) -> None:
    for key in ("settings", "vocabulary", "schema_version", "generated_from"):
        if old.get(key) != new.get(key):
            raise RegistryInvariantError(f"protected block changed: {key}")
    old_s, new_s = _index(old), _index(new)
    if PILOTS - set(new_s):
        raise RegistryInvariantError(f"pilot editions removed: {sorted(PILOTS - set(new_s))}")
    for pid in PILOTS:
        if old_s[pid] != new_s[pid]:
            raise RegistryInvariantError(f"pilot edition modified: {pid}")
    for sid in old_s:
        if sid not in new_s:
            raise RegistryInvariantError(f"edition deleted: {sid}")
        old_legacy = old_s[sid].get("legacy")
        if old_legacy is not None and new_s[sid].get("legacy") != old_legacy:
            raise RegistryInvariantError(f"legacy block modified: {sid}")
    if len(old["series"]) != len(new["series"]) or [s["id"] for s in old["series"]] != [
        s["id"] for s in new["series"]
    ]:
        raise RegistryInvariantError("series list/order changed (no series added or removed)")


def assert_status_monotonic(old: dict, new: dict) -> None:
    old_s, new_s = _index(old), _index(new)
    for eid, edition in new_s.items():
        if eid not in old_s:
            continue
        before, after = old_s[eid]["status"], edition["status"]
        if after not in STATUS_ORDER:
            raise RegistryInvariantError(f"{eid}: status outside vocabulary: {after!r}")
        if STATUS_ORDER[after] < STATUS_ORDER[before]:
            raise RegistryInvariantError(f"{eid}: status downgraded {before} -> {after}")


def assert_new_edition_shape(edition: dict, series_id: str) -> None:
    if edition["id"] != f"{series_id}-{edition['year']}":
        raise RegistryInvariantError(f"{edition['id']}: id != series-year")
    if edition.get("legacy"):
        raise RegistryInvariantError(f"{edition['id']}: new editions carry no legacy block")
    extra = set(edition) - FUTURE_EDITION_KEYS
    if extra:
        raise RegistryInvariantError(f"{edition['id']}: unexpected keys {sorted(extra)}")
    if edition["status"] not in STATUS_ORDER:
        raise RegistryInvariantError(f"{edition['id']}: bad status")
    if edition.get("source_family") not in ALLOWED_FAMILIES:
        raise RegistryInvariantError(f"{edition['id']}: bad source_family")
    dates = edition.get("dates") or {}
    for field in ("start", "end"):
        value = dates.get(field)
        if not value or not ISO_DATE.fullmatch(str(value)):
            raise RegistryInvariantError(f"{edition['id']}: dates.{field} missing/not ISO")
        if not str(value).startswith(str(edition["year"])):
            raise RegistryInvariantError(f"{edition['id']}: dates outside the edition year")
    admin = edition.get("administrative") or {}
    if set(admin) != ADMIN_KEYS:
        raise RegistryInvariantError(f"{edition['id']}: administrative keys mismatch")
    for field, value in admin.items():
        if value is not None and not ISO_DATE.fullmatch(str(value)):
            raise RegistryInvariantError(f"{edition['id']}: administrative.{field} not ISO")


def assert_safe(old: dict, new: dict) -> None:
    assert_frozen_blocks(old, new)
    assert_status_monotonic(old, new)
    new_series = {s["id"]: s for s in new["series"]}
    for eid in set(_index(new)) - set(_index(old)):
        series_id = eid.rsplit("-", 1)[0]
        assert_new_edition_shape(new_series[series_id]["editions"][-1], series_id)


def clone(registry: dict) -> dict:
    return copy.deepcopy(registry)
