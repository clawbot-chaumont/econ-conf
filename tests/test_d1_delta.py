"""Offline lifecycle of scripts/phase2/d1_delta.py against a fake "live" SQLite file."""
from __future__ import annotations

import importlib.util
import re
import shutil
import sqlite3
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]


def _load(name: str):
    spec = importlib.util.spec_from_file_location(name, ROOT / "scripts/phase2" / f"{name}.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


d1 = _load("d1_delta")
builder = _load("build_slim_v2")


def make_db(path: Path, papers: list[dict], migrated: bool = True) -> Path:
    path.unlink(missing_ok=True)
    db = sqlite3.connect(path)
    db.executescript(builder.SCHEMA)
    for p in papers:
        row = {
            "id": p["id"], "paper_id": p["pid"], "edition_id": p.get("ed", "e-2026"), "series_id": "e",
            "series_name": "E", "year": 2026, "title": p["title"], "session_name": "S",
            "authors": p["authors"], "institutions": "U", "institution_slugs": '["u"]',
            "jel_code": p.get("jel", "I38"), "authors_detail": "[]",
            "search_text": f"{p['title']} {p['authors']}".lower(),
        }
        db.execute(f"INSERT INTO paper_search ({','.join(row)}) VALUES ({','.join('?' * len(row))})",
                   list(row.values()))
        db.execute("INSERT INTO paper_fts(rowid, search_text) VALUES (?, ?)", (p["id"], row["search_text"]))
        key = (row["year"], row["edition_id"], row["title"], p["id"])
        db.execute("INSERT INTO paper_edition_sort VALUES (?,?,?,?)", (row["edition_id"], key[0], key[2], key[3]))
        db.execute("INSERT INTO paper_institution_sort VALUES ('u',?,?,?,?)", key)
        db.execute("INSERT INTO paper_jel_sort VALUES (?,?,?,?,?)", (row["jel_code"], *key))
    db.execute("INSERT INTO paper_listing_totals SELECT 'edition', edition_id, -9999, COUNT(*) "
               "FROM paper_edition_sort GROUP BY edition_id")
    if migrated:
        db.executescript(builder.FILTER_MIGRATION.read_text())
    db.commit()
    db.close()
    return path


BASE = [
    {"id": 1, "pid": "p1", "title": "Housing and pregnancy", "authors": "Jessica Brwon"},
    {"id": 2, "pid": "p2", "title": "Trade costs", "authors": "Ann Lee", "jel": "F14"},
    {"id": 3, "pid": "p3", "title": "Obsolete paper", "authors": "Old Author"},
]
# Correction of an author name and a title, one removal, one addition. The slim
# build numbers rows by position, so ids differ from live on purpose.
TARGET = [
    {"id": 1, "pid": "p0", "title": "A new paper", "authors": "New Person", "jel": "F14"},
    {"id": 2, "pid": "p1", "title": "Housing and pregnancy", "authors": "Jessica Brown"},
    {"id": 3, "pid": "p2", "title": "Trade costs revisited", "authors": "Ann Lee", "jel": "F14"},
]


@pytest.fixture
def env(tmp_path, monkeypatch):
    live = make_db(tmp_path / "live.sqlite", BASE)
    slim = make_db(tmp_path / "slim.sqlite", TARGET)
    work = tmp_path / "work"
    work.mkdir()
    shutil.copy(live, work / "mirror.sqlite")
    log: list[str] = []

    def select_many(statements):
        log.extend(statements)
        db = sqlite3.connect(live)
        db.row_factory = sqlite3.Row
        out = [[dict(r) for r in db.execute(s)] for s in statements]
        db.close()
        return out

    def run_file(path):
        db = sqlite3.connect(live)
        db.executescript(path.read_text())
        db.commit()
        db.close()
        return {"success": True, "meta": {}}

    monkeypatch.setattr(d1, "remote_select_many", select_many)
    monkeypatch.setattr(d1, "remote_file", run_file)

    def run(command: str) -> int:
        return d1.main(["--work", str(work), "--slim", str(slim), command])

    return run, live, work, log


def match(path: Path, query: str) -> list[str]:
    db = sqlite3.connect(path)
    rows = db.execute("SELECT p.paper_id FROM paper_fts f JOIN paper_search p ON p.id = f.rowid "
                      "WHERE paper_fts MATCH ? ORDER BY 1", (query,)).fetchall()
    db.close()
    return [r[0] for r in rows]


def test_lifecycle_corrects_fts_without_reading_whole_tables(env):
    run, live, work, log = env
    assert run("delta") == 0
    assert log == [], "delta must not read the live database"
    assert run("rehearse") == 0
    assert run("apply") == 0
    assert run("verify") == 0
    assert match(live, "brown") == ["p1"]
    assert match(live, "brwon") == []
    assert match(live, "revisited") == ["p2"]
    assert match(live, "obsolete") == []
    db = sqlite3.connect(live)
    db.execute("INSERT INTO paper_fts(paper_fts, rank) VALUES('integrity-check', 1)")
    ids = dict(db.execute("SELECT paper_id, id FROM paper_search"))
    assert ids == {"p1": 1, "p2": 2, "p0": 4}, "live ids stay stable"
    db.close()
    for statement in log:
        assert re.search(r"\bWHERE\b", statement), f"unbounded read: {statement}"
        assert "OFFSET" not in statement
    # The mirror now equals live, so a second delta is empty.
    log.clear()
    assert run("delta") == 0
    assert d1.json.loads((work / "delta/summary.json").read_text())["total_statements"] == 0
    assert log == []


def test_apply_requires_a_passing_rehearsal(env):
    run, *_ = env
    run("delta")
    with pytest.raises(SystemExit, match="rehearse"):
        run("apply")


def test_apply_stops_when_an_affected_row_drifted(env):
    run, live, _, _ = env
    run("delta")
    run("rehearse")
    db = sqlite3.connect(live)
    db.execute("UPDATE paper_search SET session_name = 'edited by hand' WHERE id = 2")
    db.commit()
    db.close()
    with pytest.raises(SystemExit, match="differs from the mirror"):
        run("apply")
    assert match(live, "obsolete") == ["p3"], "nothing was written"


def test_delta_refuses_after_apply_without_verify(env):
    run, *_ = env
    for step in ("delta", "rehearse", "apply"):
        assert run(step) == 0
    with pytest.raises(SystemExit, match="verify"):
        run("delta")


def test_interrupted_apply_resumes(env, monkeypatch):
    run, live, *_ = env
    monkeypatch.setattr(d1, "PART_STATEMENTS", 3)
    run("delta")
    run("rehearse")
    real = d1.remote_file
    calls = []

    def fail_second(path):
        calls.append(path.name)
        if len(calls) == 2:
            raise SystemExit("network")
        return real(path)

    monkeypatch.setattr(d1, "remote_file", fail_second)
    with pytest.raises(SystemExit, match="network"):
        run("apply")
    monkeypatch.setattr(d1, "remote_file", real)
    assert run("apply") == 0
    assert run("verify") == 0
    assert match(live, "brown") == ["p1"]


def test_migrate_changes_live_and_mirror(env, tmp_path):
    _run, live, work, _ = env
    make_db(live, BASE, migrated=False)
    shutil.copy(live, work / "mirror.sqlite")
    assert d1.main(["--work", str(work), "migrate", str(builder.FILTER_MIGRATION)]) == 0
    for path in (live, work / "mirror.sqlite"):
        db = sqlite3.connect(path)
        assert db.execute("SELECT COUNT(*) FROM paper_filter_sort").fetchone()[0] == 6
        db.close()
