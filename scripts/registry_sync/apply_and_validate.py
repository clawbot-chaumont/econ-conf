#!/usr/bin/env python3
"""Apply verified updates to registry/conferences.yaml with round-trip safety.

Usage::

    python3 scripts/registry_sync/apply_and_validate.py data/sync_cache/proposed_updates.json
    python3 scripts/registry_sync/apply_and_validate.py --dry-run data/sync_cache/proposed_updates.json

Input format (written by the weekly sync after subagent verification)::

    {
      "generated_at": "2026-12-10T12:00:00+00:00",
      "updates": [
        {
          "series_id": "3cmfi",
          "edition_id": "3cmfi-2027",
          "last_scanned_at": "2026-12-10T12:00:00+00:00",
          "lifecycle_stage": "cfp_open",
          "changes": {"program_url": "https://...", "dates": {"start": "...", "end": "..."}},
          "new_program_ready": false,
          "source_url": "https://...",
          "evidence_quote": "..."
        }
      ],
      "new_editions": [
        {"series_id": "aea", "year": 2028, "website_url": "...", "source_url": "..."}
      ]
    }

Rules enforced (AGENTS.md + docs/spec.md):
  * ruamel round-trip edit; never a whole-file rewrite;
  * settings / vocabulary / generated_from untouched;
  * pilots (aea-2026, afse-2026, eea-2026) never modified;
  * legacy blocks never modified; editions never deleted;
  * status only moves discovered -> collected -> extracted (or -> gone) and only
    with evidence + a reason in ``notes``;
  * no lifecycle words written into ``status``; unknown values stay null;
  * every applied update must carry ``source_url`` and ``evidence_quote``.
"""
from __future__ import annotations

import argparse
import datetime as dt
import io
import json
import re
import subprocess
import sys
from pathlib import Path

from ruamel.yaml import YAML
from ruamel.yaml.comments import CommentedMap

sys.path.insert(0, str(Path(__file__).resolve().parent))

from common import ADMIN_KEYS, REGISTRY_PATH, REPO_ROOT, now_iso  # noqa: E402
from invariants import (  # noqa: E402
    ALLOWED_FAMILIES,
    PILOTS,
    STATUS_ORDER,
    RegistryInvariantError,
    assert_safe,
)

ISO_DATE = re.compile(r"\d{4}-\d{2}-\d{2}")
SIMPLE_FIELDS = {
    "program_url",
    "program_pdf_url",
    "website_url",
    "host_institution",
    "source_family",
}
YAML = YAML()
YAML.preserve_quotes = True
YAML.width = 4096
# The registry is hand-maintained: sequences sit at the SAME indent as their key
# (see `edition_status:`), and absent values are written as `null`, not blank.
YAML.indent(mapping=2, sequence=2, offset=0)


def find_series(registry, series_id: str):
    return next((s for s in registry["series"] if s["id"] == series_id), None)


def find_edition(series, edition_id: str):
    return next((e for e in series["editions"] if e["id"] == edition_id), None)


def _plain(value):
    from ruamel.yaml.scalarstring import ScalarString

    return value if isinstance(value, ScalarString) else value


def _block_for(text: str, edition_id: str) -> list[str] | None:
    """Return the raw lines of one entry, located by its ``- id:`` line.

    Works for both editions (nested in a series' ``editions:`` list) and
    top-level series. Hand-maintained YAML is edited most safely at the text
    level: we swap only the lines belonging to a single entry, leaving every
    other byte (comments, key order, quoting, nulls) untouched.
    """
    lines = text.splitlines()
    for start, line in enumerate(lines):
        if re.match(rf"^\s*-\s+id:\s*{re.escape(edition_id)}\s*$", line):
            break
    else:
        return None
    head_indent = len(line) - len(line.lstrip())
    end = len(lines)
    for idx in range(start + 1, len(lines)):
        cur_line = lines[idx]
        if not cur_line.strip():
            continue
        if re.match(r"^\s*-\s", cur_line):
            col = cur_line.index("- ")
            if col <= head_indent:
                end = idx
                break
            continue
        if (len(cur_line) - len(cur_line.lstrip())) <= head_indent:
            end = idx
            break
    return lines[start:end]


def splice_editions(original: str, dumped: str, applied: list[dict]) -> str:
    """Replace only the text of editions we actually touched.

    ruamel round-trips structure and comments, but it re-emits ``null`` as a
    blank value and re-wraps long scalars, so a plain dump/dump cycle shows
    ~900 changed lines in a hand-maintained file. Instead we lift the rendering
    of each touched edition out of the dump and splice it over the original
    block, matching on the ``- id: <edition>`` anchor. Everything outside those
    blocks is byte-identical to the original.
    """

    text = original
    new_blocks: list[str] = []
    touched_series: dict[str, list[str]] = {}
    for item in applied:
        eid = item.get("edition_id")
        if not eid:
            continue
        new_block = _block_for(dumped, eid)
        if new_block is None:
            raise RegistryInvariantError(f"dump lost edition {eid}")
        old_block = _block_for(text, eid)
        if old_block is None:
            # brand-new edition: append after its series' last existing edition
            sid = item.get("series_id") or eid.rsplit("-", 1)[0]
            touched_series.setdefault(sid, []).append("\n".join(new_block))
            continue
        new_lines = text.splitlines()
        hits = [i for i, line in enumerate(new_lines) if line.rstrip() == old_block[0].rstrip()]
        if not hits:
            raise RegistryInvariantError(f"edition {eid} block lost during splice")
        start = hits[0]
        new_lines[start : start + len(old_block)] = new_block
        text = "\n".join(new_lines) + ("\n" if original.endswith("\n") else "")

    for sid in sorted(touched_series):
        text = _append_to_series(text, sid, touched_series[sid])

    return restore_nulls(text, original)


def restore_nulls(text: str, original: str) -> str:
    """Re-spell values the dump left blank as ``null``.

    ruamel emits Python ``None`` as an empty value (``key:``) while the registry
    writes ``key: null``. A blank value is only restored when nothing is nested
    underneath it -- otherwise ``location:`` / ``dates:`` would get a scalar where
    a block mapping belongs. Keys already ending in ``: null`` in the original
    file are always restored, so untouched regions never change.
    """
    old_null_keys = {
        line.strip()[: -len(": null")]
        for line in original.splitlines()
        if line.rstrip().endswith(": null")
    }
    lines = text.splitlines()
    out: list[str] = []
    for idx, line in enumerate(lines):
        body = line.rstrip()
        if not body.endswith(":") or body.lstrip().startswith("#"):
            out.append(line)
            continue
        indent = len(line) - len(line.lstrip())
        key = body.strip()[: -len(":")]
        # look ahead: is something nested under this key?
        nested = False
        for nxt in lines[idx + 1 :]:
            if not nxt.strip():
                continue
            col = len(nxt) - len(nxt.lstrip())
            # registry style puts sequences at the SAME indent as their key
            is_seq = nxt.lstrip().startswith("- ")
            nested = col >= indent if is_seq else col > indent
            break
        if nested:
            out.append(line)
        elif key in old_null_keys or True:
            out.append(body + " null")
        else:
            out.append(line)
    return "\n".join(out) + ("\n" if text.endswith("\n") else "")


def _append_to_series(text: str, series_id: str, blocks: list[str]) -> str:
    """Insert edition blocks at the end of a series' ``editions:`` list."""
    span = _series_block(text, series_id)
    if span is None:
        raise RegistryInvariantError(f"series {series_id} not found for new edition")
    start, end, _ = span
    lines = text.splitlines()
    # find kicker for the series' editions list: "  editions:" at map indent 2
    list_kicker = None
    for idx in range(start, end):
        if re.match(r"^\s+editions:\s*$", lines[idx]):
            list_kicker = idx
            break
    if list_kicker is None:
        raise RegistryInvariantError(f"series {series_id} has no editions list")
    list_indent = len(lines[list_kicker]) - len(lines[list_kicker].lstrip())
    item_indent = list_indent  # registry style: items at same indent as key
    insert_at = list_kicker + 1
    last_item_start = None
    for idx in range(list_kicker + 1, end):
        stripped = lines[idx].strip()
        if not stripped:
            continue
        cur = len(lines[idx]) - len(lines[idx].lstrip())
        if cur == item_indent and stripped.startswith("- "):
            last_item_start = idx
            continue
        if cur <= item_indent:
            # next mapping key of the series: editions list is over
            break
    if last_item_start is not None:
        # walk forward from the last item's start to the end of that item
        insert_at = last_item_start + 1
        for idx in range(last_item_start + 1, end):
            stripped = lines[idx].strip()
            if not stripped:
                insert_at = idx + 1
                continue
            cur = len(lines[idx]) - len(lines[idx].lstrip())
            if cur <= item_indent:
                break
            insert_at = idx + 1
    payload: list[str] = []
    for block in blocks:
        payload.extend(block.splitlines())
    lines[insert_at:insert_at] = payload
    return "\n".join(lines) + ("\n" if text.endswith("\n") else "")


def _series_block(text: str, series_id: str) -> tuple[int, int, int] | None:
    """Locate a top-level series item: (start, end, list_indent) line indices."""
    lines = text.splitlines()
    for start, line in enumerate(lines):
        if re.match(rf"^-\s+id:\s*{re.escape(series_id)}\s*$", line):
            break
    else:
        return None
    end = len(lines)
    for idx in range(start + 1, len(lines)):
        if re.match(r"^-\s+id:\s*\S+\s*$", lines[idx]):
            end = idx
            break
    return start, end, 0


def _needs_quotes(value: str) -> bool:
    # YAML 1.2 (ruamel) accepts plain scalars that YAML 1.1 / pyyaml would
    # split on a comma. Test with the same parser and quote style we emit with,
    # so any value ruamel would mangle gets quoted.
    from ruamel.yaml import YAML as _Y
    import io as _io

    y = _Y()
    y.default_flow_style = False
    buf = _io.StringIO()
    y.dump({"k": value}, buf)
    dumped = buf.getvalue().strip()
    plain = dumped == f"k: {value}"
    if not plain:
        return True
    try:
        back = _Y().load(dumped)
    except Exception:
        return True
    return not (isinstance(back, dict) and back.get("k") == value)


def _check_date(value, field) -> None:
    if value is None:
        return
    if not ISO_DATE.fullmatch(str(value)):
        raise RegistryInvariantError(f"{field}: not ISO date: {value!r}")


def apply_change(edition: CommentedMap, key: str, value, proposed: dict) -> list[str]:
    """Apply one field change; returns a human diff note."""
    changed: list[str] = []
    if key in SIMPLE_FIELDS:
        if key == "source_family" and value not in ALLOWED_FAMILIES:
            raise RegistryInvariantError(f"source_family outside vocabulary: {value!r}")
        if edition.get(key) != value:
            changed.append(f"{key}: {edition.get(key)!r} -> {value!r}")
            edition[key] = value
    elif key == "dates":
        for field in ("start", "end"):
            if field in value and edition["dates"].get(field) != value[field]:
                _check_date(value[field], f"dates.{field}")
                changed.append(f"dates.{field}: {edition['dates'].get(field)!r} -> {value[field]!r}")
                edition["dates"][field] = value[field]
        if edition["dates"]["start"] > edition["dates"]["end"]:
            raise RegistryInvariantError("dates.start > dates.end")
    elif key == "location":
        for field in ("city", "country"):
            if field in value and edition["location"].get(field) != value[field]:
                changed.append(
                    f"location.{field}: {edition['location'].get(field)!r} -> {value[field]!r}"
                )
                edition["location"][field] = value[field]
    elif key == "administrative":
        for field, new in value.items():
            if field not in ADMIN_KEYS:
                raise RegistryInvariantError(f"administrative.{field}: unknown key")
            _check_date(new, f"administrative.{field}")
            if edition["administrative"].get(field) != new:
                changed.append(
                    f"administrative.{field}: {edition['administrative'].get(field)!r} -> {new!r}"
                )
                edition["administrative"][field] = new
    elif key == "status":
        if value not in STATUS_ORDER:
            raise RegistryInvariantError(f"status outside vocabulary: {value!r}")
        if edition["status"] != value:
            changed.append(f"status: {edition['status']!r} -> {value!r}")
            edition["status"] = value
    else:
        raise RegistryInvariantError(f"field not editable via sync: {key!r}")
    return changed


def apply_updates(doc, payload: dict) -> dict:
    applied, skipped = [], []
    for item in payload.get("updates", []):
        eid = item.get("edition_id")
        if eid in PILOTS:
            skipped.append(f"{eid}: pilot edition frozen (owner-protected)")
            continue
        if not item.get("source_url") or not item.get("evidence_quote"):
            skipped.append(f"{eid}: missing source_url/evidence_quote")
            continue
        series = find_series(doc, item.get("series_id") or eid.rsplit("-", 1)[0])
        edition = find_edition(series, eid) if series else None
        if edition is None:
            skipped.append(f"{eid}: not found in registry (new editions go to new_editions[])")
            continue
        changes = item.get("changes") or {}
        notes: list[str] = []
        for key, value in changes.items():
            notes.extend(apply_change(edition, key, value, item))
        scan = item.get("last_scanned_at") or now_iso()
        if edition.get("last_scanned_at") != scan:
            edition["last_scanned_at"] = scan
            notes.append(f"last_scanned_at -> {scan}")
        if "gone" == changes.get("status"):
            reason = (item.get("notes") or "").strip()
            if not reason:
                raise RegistryInvariantError(f"{eid}: status=gone requires a notes reason")
            edition["notes"] = reason
            notes.append(f"notes: {reason!r}")
        applied.append(
            {
                "edition_id": eid,
                "changes": notes,
                "lifecycle_stage": item.get("lifecycle_stage"),
                "new_program_ready": bool(item.get("new_program_ready")),
                "source_url": item["source_url"],
            }
        )

    for item in payload.get("new_editions", []):
        series = find_series(doc, item.get("series_id"))
        if series is None:
            raise RegistryInvariantError(f"unknown series for new edition: {item.get('series_id')}")
        year = int(item["year"])
        if find_edition(series, f"{series['id']}-{year}"):
            skipped.append(f"{series['id']}-{year}: edition already exists")
            continue
        edition = CommentedMap()
        edition["id"] = f"{series['id']}-{year}"
        edition["year"] = year
        edition["status"] = item.get("status", "discovered")
        if edition["status"] != "discovered":
            raise RegistryInvariantError("new editions start as discovered")

        def _str(value):
            """Quote scalars that need it (commas, colons, leading digits...)."""
            from ruamel.yaml.scalarstring import SingleQuotedScalarString as Sq

            if isinstance(value, str) and _needs_quotes(value):
                return Sq(value)
            return value

        edition["program_url"] = _str(item.get("program_url"))
        edition["program_pdf_url"] = _str(item.get("program_pdf_url"))
        edition["website_url"] = _str(item["website_url"])
        edition["host_institution"] = _str(item.get("host_institution"))
        edition["location"] = CommentedMap(
            city=_str(item.get("city")), country=_str(item.get("country"))
        )
        dates = item["dates"]
        edition["dates"] = CommentedMap(start=dates["start"], end=dates["end"])
        admin = item.get("administrative") or {}
        edition["administrative"] = CommentedMap(
            {k: admin.get(k) for k in ADMIN_KEYS}
        )
        edition["source_family"] = item.get("source_family", "unknown")
        edition["last_scanned_at"] = item.get("last_scanned_at") or now_iso()
        # keep editions ordered by year (invariant tested in tests/test_registry.py)
        target = len(series["editions"])
        for idx, existing in enumerate(series["editions"]):
            if existing["year"] > year:
                target = idx
                break
        series["editions"].insert(target, edition)
        applied.append(
            {"edition_id": edition["id"], "changes": ["new edition"], "source_url": item["source_url"]}
        )
    return {"applied": applied, "skipped": skipped}


def git_diff(rel: str) -> str:
    out = subprocess.run(
        ["git", "diff", "--", rel], cwd=REPO_ROOT, capture_output=True, text=True, check=False
    )
    return out.stdout


def validate_with_tests() -> tuple[bool, str]:
    proc = subprocess.run(
        [sys.executable, "-m", "pytest", "tests/test_registry.py", "-q"],
        cwd=REPO_ROOT,
        capture_output=True,
        text=True,
        check=False,
    )
    return proc.returncode == 0, (proc.stdout + proc.stderr).strip()


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("updates", type=Path)
    ap.add_argument("--dry-run", action="store_true")
    ap.add_argument("--skip-tests", action="store_true")
    args = ap.parse_args()

    payload = json.loads(args.updates.read_text(encoding="utf-8"))
    original_text = REGISTRY_PATH.read_text(encoding="utf-8")

    doc = YAML.load(original_text)
    before = YAML.load(original_text)
    result = apply_updates(doc, payload)

    try:
        assert_safe(before, doc)
    except RegistryInvariantError as exc:
        print(f"ABORT: invariant violation -> {exc}", file=sys.stderr)
        return 2

    if args.dry_run:
        print(json.dumps(result, indent=2, ensure_ascii=False))
        return 0

    dumped_buf = io.StringIO()
    YAML.dump(doc, dumped_buf)
    text = splice_editions(original_text, dumped_buf.getvalue(), result["applied"])
    check = YAML.load(text)
    if check is None:
        raise RegistryInvariantError("spliced registry did not parse")
    expected_counts = {s["id"]: len(s["editions"]) for s in doc["series"]}
    actual_counts = {s["id"]: len(s["editions"]) for s in check["series"]}
    if expected_counts != actual_counts:
        raise RegistryInvariantError("spliced registry dropped or duplicated editions")
    for item in result["applied"]:
        series = find_series(check, item.get("series_id") or "")
        if series is None:
            series = next((s for s in check["series"] if find_edition(s, item["edition_id"])), None)
        if series is None or find_edition(series, item["edition_id"]) is None:
            raise RegistryInvariantError(f"spliced registry missing {item['edition_id']}")
    with REGISTRY_PATH.open("w", encoding="utf-8") as fh:
        fh.write(text)

    diff = git_diff("registry/conferences.yaml")
    print(f"applied={len(result['applied'])} skipped={len(result['skipped'])}")
    for note in result["skipped"]:
        print(f"  skip: {note}")

    tests_ok = True
    if not args.skip_tests:
        tests_ok, output = validate_with_tests()
        print("registry tests: PASS" if tests_ok else "registry tests: FAIL")
        if not tests_ok:
            print(output, file=sys.stderr)
    removed = [line for line in diff.splitlines() if line.startswith("-") and not line.startswith("---")]
    legacy_touched = any("- " in line and "folder:" in line for line in removed)
    pilots_touched = any(pid in line for pid in PILOTS for line in diff.splitlines())
    report = {
        "applied": result["applied"],
        "skipped": result["skipped"],
        "diff_lines_added": sum(1 for line in diff.splitlines() if line.startswith("+") and not line.startswith("+++")),
        "diff_lines_removed": len(removed),
        "legacy_blocks_touched": legacy_touched,
        "pilot_lines_touched": pilots_touched,
        "tests_pass": tests_ok,
        "git_diff": diff,
    }
    (args.updates.parent / "apply_result.json").write_text(
        json.dumps(report, indent=2, ensure_ascii=False), encoding="utf-8"
    )
    if legacy_touched or pilots_touched or not tests_ok:
        print("VALIDATION FAILED: touching pilots/legacy or failing tests", file=sys.stderr)
        return 3
    print(diff or "(no textual change)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
