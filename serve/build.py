"""Orchestrate the production build: Postgres bundle, JSON, static HTML, manifest.

Usage::

    python -m serve.build --db data/conferences.sqlite --out data/serve

Reads the canonical SQLite database read-only. Output is deterministic (no
wall-clock values in file content) so re-running on the same database reproduces
byte-identical JSON and HTML.
"""
from __future__ import annotations

import argparse
import gzip
import hashlib
import json
import shutil
from pathlib import Path

from schema.db import DEFAULT_DB_PATH
from serve import aggregates, html, postgres, postgres_ddl
from serve import data as data_mod

DEFAULT_OUT = Path("data/serve")


def _write_json(path: Path, payload) -> dict:
    path.parent.mkdir(parents=True, exist_ok=True)
    text = json.dumps(payload, ensure_ascii=False, sort_keys=True, separators=(",", ":"))
    encoded = text.encode("utf-8")
    path.write_bytes(encoded)
    return {"sha256": hashlib.sha256(encoded).hexdigest(), "bytes": len(encoded)}


def _write_html(path: Path, text: str) -> dict:
    path.parent.mkdir(parents=True, exist_ok=True)
    encoded = text.encode("utf-8")
    path.write_bytes(encoded)
    return {"sha256": hashlib.sha256(encoded).hexdigest(), "bytes": len(encoded)}


def _gzip_index(path: Path, payload) -> dict:
    text = json.dumps(payload, ensure_ascii=False, sort_keys=True, separators=(",", ":"))
    encoded = text.encode("utf-8")
    path.parent.mkdir(parents=True, exist_ok=True)
    with gzip.GzipFile(path, "wb", mtime=0) as handle:
        handle.write(encoded)
    return {"sha256": hashlib.sha256(encoded).hexdigest(), "bytes": len(encoded)}


def build_postgres(database: Path, out: Path) -> dict:
    pg_dir = out / "postgres"
    if pg_dir.exists():
        shutil.rmtree(pg_dir)
    pg_dir.mkdir(parents=True, exist_ok=True)
    connection = data_mod.connect(database)
    try:
        tables_sql = postgres._create_tables(connection)
        columns = postgres._write_data(connection, pg_dir)
    finally:
        connection.close()
    (pg_dir / "schema.sql").write_text(
        postgres_ddl.build_schema_sql(tables_sql), encoding="utf-8"
    )
    (pg_dir / "load.sql").write_text(postgres._load_sql(columns), encoding="utf-8")
    (pg_dir / "verify.sql").write_text(postgres_ddl.verify_sql(), encoding="utf-8")
    files = {}
    for name in ("schema.sql", "load.sql", "verify.sql"):
        encoded = (pg_dir / name).read_bytes()
        files[f"postgres/{name}"] = {
            "sha256": hashlib.sha256(encoded).hexdigest(),
            "bytes": len(encoded),
        }
    for name in sorted(p.name for p in (pg_dir / "data").glob("*.csv")):
        encoded = (pg_dir / "data" / name).read_bytes()
        files[f"postgres/data/{name}"] = {
            "sha256": hashlib.sha256(encoded).hexdigest(),
            "bytes": len(encoded),
        }
    return files


def build(database: Path = DEFAULT_DB_PATH, out: Path = DEFAULT_OUT) -> dict:
    connection = data_mod.connect(database)
    try:
        institutions = {
            key: value
            for key, value in sorted(data_mod.load_institutions(connection).items())
        }
        papers = data_mod.load_papers(connection)
        editions = data_mod.load_editions(connection)
    finally:
        connection.close()

    baseline = aggregates.global_jel_baseline(papers)
    institution_summaries = aggregates.institution_summaries(papers, institutions)
    conference_summaries, similar = aggregates.conference_summaries(
        papers, institutions, editions
    )
    jel_pages, jel_by_conference, jel_labels = aggregates.jel_summaries(
        papers, institutions
    )
    deadlines = aggregates.home_deadlines(conference_summaries)
    search = aggregates.search_index(
        conference_summaries, institution_summaries, jel_labels, papers
    )

    json_dir = out / "json"
    files: dict[str, dict] = {}
    files["json/global_jel_baseline.json"] = _write_json(
        json_dir / "global_jel_baseline.json", baseline
    )
    files["json/institutions.json"] = _write_json(
        json_dir / "institutions.json",
        {key: institution_summaries[key] for key in sorted(institution_summaries)},
    )
    files["json/conferences.json"] = _write_json(
        json_dir / "conferences.json",
        {key: conference_summaries[key] for key in sorted(conference_summaries)},
    )
    files["json/similar_conferences.json"] = _write_json(
        json_dir / "similar_conferences.json", similar
    )
    files["json/jel.json"] = _write_json(
        json_dir / "jel.json",
        {
            "pages": {key: jel_pages[key] for key in sorted(jel_pages)},
            "labels": {key: jel_labels[key] for key in sorted(jel_labels)},
        },
    )
    files["json/jel_by_conference.json"] = _write_json(
        json_dir / "jel_by_conference.json",
        {key: jel_by_conference[key] for key in sorted(jel_by_conference)},
    )
    files["json/home_deadlines.json"] = _write_json(
        json_dir / "home_deadlines.json", deadlines
    )
    files["json/search_index.json.gz"] = _gzip_index(
        json_dir / "search_index.json.gz", search
    )

    html_dir = out / "html"
    if html_dir.exists():
        shutil.rmtree(html_dir)
    written: list[Path] = []
    html_dir.mkdir(parents=True, exist_ok=True)
    html.write_site(
        html_dir,
        baseline=baseline,
        institutions=institution_summaries,
        conferences=conference_summaries,
        similar=similar,
        deadlines=deadlines,
        papers=papers,
        institutions_raw=institutions,
        written=written,
    )
    for path in written:
        files[str(path.relative_to(out))] = {
            "sha256": hashlib.sha256(path.read_bytes()).hexdigest(),
            "bytes": path.stat().st_size,
        }

    files.update(build_postgres(database, out))

    manifest = {
        "schema_version": "v1",
        "source_db": str(database),
        "approved_filter": (
            "affiliation_match.status IN ('auto','confirmed') and not superseded"
        ),
        "counts": {
            "papers": len(papers),
            "classified_papers": baseline["classified_papers"],
            "institutions": len(institution_summaries),
            "conferences": len(conference_summaries),
            "jel_level2": len(jel_pages),
            "search_entities": len(search),
        },
        "files": dict(sorted(files.items())),
    }
    (out / "manifest.json").write_text(
        json.dumps(manifest, indent=2, ensure_ascii=False, sort_keys=True) + "\n",
        encoding="utf-8",
    )
    return manifest



def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Build the production serving bundle.")
    parser.add_argument("--db", default=str(DEFAULT_DB_PATH))
    parser.add_argument("--out", default=str(DEFAULT_OUT))
    args = parser.parse_args(argv)
    manifest = build(Path(args.db), Path(args.out))
    counts = manifest["counts"]
    print(
        f"built {len(manifest['files'])} files -> {args.out} "
        f"({counts['papers']} papers, {counts['institutions']} institutions, "
        f"{counts['conferences']} conferences, {counts['jel_level2']} JEL groups)"
    )
    return 0


if __name__ == "__main__":  # pragma: no cover
    raise SystemExit(main())
