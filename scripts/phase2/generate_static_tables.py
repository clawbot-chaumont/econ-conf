#!/usr/bin/env python3
"""Phase 2 offline: generate static tables / author buckets / suggestion shards
into web/public/payloads/v2 (0 D1 writes)."""
from __future__ import annotations

import gzip
import json
import re
import sqlite3
from collections import defaultdict
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
SEED = ROOT / "workers/api/src/corpus/seed.sqlite"
OUT = ROOT / "web/public/payloads/v2"
FOLD_FROM = "áàâäãåéèêëíìîïóòôöõúùûüñçÁÀÂÄÃÅÉÈÊËÍÌÎÏÓÒÔÖÕÚÙÛÜÑÇýÿÝ"
FOLD_TO = "aaaaaaeeeeiiiiooooouuuuncAAAAAAEEEEIIIIOOOOOUUUUNCyyY"
TRANS = str.maketrans(FOLD_FROM, FOLD_TO)


def fold(text: str) -> str:
    return " ".join((text or "").translate(TRANS).lower().split())


def author_bucket(slug: str) -> int:
    h = 2166136261
    for b in slug.encode("utf-8"):
        h ^= b
        h = (h * 16777619) & 0xFFFFFFFF
    return h % 512


def write_json(path: Path, value):
    path.parent.mkdir(parents=True, exist_ok=True)
    # Gzip generated JSON so Cloudflare asset deploys stay small; payloads.ts
    # transparently decompresses .json.gz and falls back to plain JSON.
    data = json.dumps(value, separators=(",", ":"), ensure_ascii=False).encode("utf-8")
    out = path.with_name(path.name + ".gz")
    out.write_bytes(gzip.compress(data, compresslevel=9, mtime=0))


def main() -> int:
    db = sqlite3.connect(f"file:{SEED}?mode=ro", uri=True)
    db.row_factory = sqlite3.Row

    tables_dir = OUT / "tables"
    tables_dir.mkdir(parents=True, exist_ok=True)
    for old in tables_dir.glob("*"):
        if old.is_file():
            old.unlink()
    for old in OUT.glob("*.json*"):
        if old.is_file():
            old.unlink()

    # ---- slug maps ------------------------------------------------------
    slug_rows = [dict(r) for r in db.execute("select institution_id, slug from entity_slug_institution")]
    write_json(tables_dir / "slug_institution.json", slug_rows)
    id_by_slug = {}
    slug_by_id = {}
    for r in slug_rows:
        id_by_slug[r["slug"]] = r["institution_id"]
        slug_by_id[r["institution_id"]] = r["slug"]

    # local seed swapped columns: author_key = display raw, author_name_raw = folded key
    author_slug_by_fold = {}
    author_raw_by_slug = {}
    author_slug_by_rawlower = {}
    for r in db.execute("select author_key, author_name_raw, slug from entity_slug_author"):
        display_raw, folded_key, slug = r["author_key"], r["author_name_raw"], r["slug"]
        author_slug_by_fold[folded_key] = slug
        author_raw_by_slug[slug] = display_raw
        author_slug_by_rawlower[(display_raw or "").strip().lower()] = slug

    # ---- tables ---------------------------------------------------------
    home_counts = {
        "papers": db.execute("select count(*) from mv_paper_facts").fetchone()[0],
        "editions": db.execute("select count(*) from edition").fetchone()[0],
        "institutions": db.execute("select count(*) from mv_institution_summary").fetchone()[0],
        "jelFields": db.execute("select count(*) from mv_global_jel_baseline where level='level2'").fetchone()[0],
    }
    write_json(tables_dir / "home_counts.json", home_counts)

    write_json(tables_dir / "jel_baseline.json", [
        {"level": r["level"], "code": r["code"], "level2": r["level2"], "papers": r["papers"], "share": r["share"]}
        for r in db.execute("select level, code, level2, papers, share from mv_global_jel_baseline order by level, code")
    ])

    series_rows = [dict(r) for r in db.execute("select series_id, name, short_name from series order by series_id")]
    write_json(tables_dir / "series_index.json", series_rows)
    series_by_id = {r["series_id"]: r for r in series_rows}

    # institutions: summary rows + slug
    inst_rows = []
    for r in db.execute("""
        select s.institution_id, s.canonical_name, s.ror_id, s.country, s.papers, s.appearances, s.conferences, s.editions, s.ror_status
        from mv_institution_summary s order by s.papers desc, s.institution_id
    """):
        row = dict(r)
        row["slug"] = slug_by_id.get(row["institution_id"])
        inst_rows.append(row)
    write_json(tables_dir / "institutions.json", inst_rows)

    editions = []
    for r in db.execute("""
        select e.edition_id, e.series_id, e.year, e.status, e.city, e.country, e.start_date, e.end_date,
               e.host_institution, e.website_url, e.program_url, e.cfp_deadline, e.cfp_status,
               e.cfp_verified_at, e.last_scanned_at, se.name as series_name, se.short_name as series_short_name
        from edition e left join series se on se.series_id = e.series_id
        order by e.year desc, e.edition_id
    """):
        row = dict(r)
        row["year"] = int(row["year"] or 0)
        editions.append(row)
    write_json(tables_dir / "editions.json", editions)

    # series editions
    series_editions = defaultdict(list)
    for r in db.execute("""
        select e.edition_id, e.year, e.status, e.city, e.country, e.start_date, e.end_date,
               e.host_institution, e.website_url, e.program_url,
               exists(select 1 from session s where s.edition_id = e.edition_id) as has_program
        from edition e where e.status <> 'gone' order by e.year
    """):
        row = dict(r)
        row["year"] = int(row["year"] or 0)
        row["has_program"] = bool(row["has_program"])
        series_id = row["edition_id"].rsplit("-", 1)[0]
        # use real series from editions map below
    # proper grouping via series_id
    series_editions = defaultdict(list)
    ed_series = {e["edition_id"]: e["series_id"] for e in editions}
    for r in db.execute("""
        select e.edition_id, e.series_id, e.year, e.status, e.city, e.country, e.start_date, e.end_date,
               e.host_institution, e.website_url, e.program_url,
               exists(select 1 from session s where s.edition_id = e.edition_id) as has_program
        from edition e where e.status <> 'gone' order by e.year
    """):
        row = dict(r)
        sid = row.pop("series_id")
        row["year"] = int(row["year"] or 0)
        row["has_program"] = bool(row["has_program"])
        series_editions[sid].append(row)
    write_json(tables_dir / "series_editions.json", dict(series_editions))

    # latest edition per series with published programme preference (matches D1Repository SQL)
    summaries = {r["edition_id"]: r for r in db.execute("select * from mv_conference_summary")}
    latest = {}
    for e in editions:
        if e["status"] == "gone":
            continue
        s = summaries.get(e["edition_id"])
        has_prog = bool(s and int(s["papers"] or 0) > 0)
        cur = latest.get(e["series_id"])
        if cur is None or (has_prog and not cur[1]) or (has_prog == cur[1] and e["year"] > cur[2]):
            latest[e["series_id"]] = (e["edition_id"], has_prog, e["year"])
    write_json(tables_dir / "series_latest_editions.json", [
        {"series_id": k, "edition_id": v[0]} for k, v in sorted(latest.items())
    ])

    fallback_editions = []
    for r in db.execute("""
        select e.edition_id, e.series_id, e.year, e.city, e.country, e.start_date, e.created_at,
               se.name as series_name, se.short_name as series_short_name
        from edition e left join series se on se.series_id = e.series_id
        where e.start_date is not null order by e.start_date desc limit 60
    """):
        fallback_editions.append({
            "edition_id": r["edition_id"], "series_id": r["series_id"], "year": int(r["year"] or 0),
            "city": r["city"], "country": r["country"], "start_date": r["start_date"],
            "created_at": r["created_at"],
            "series": {"name": r["series_name"], "short_name": r["series_short_name"]} if r["series_name"] else None,
        })
    write_json(tables_dir / "corpus_fallback_editions.json", fallback_editions)

    # scope counts for skipping expensive COUNT(*) scans on paginated D1 queries
    inst_counts = {}
    for r in db.execute("select institution_id, count(distinct paper_id) n from mv_paper_institutions group by institution_id"):
        sl = slug_by_id.get(r["institution_id"])
        if sl:
            inst_counts[sl] = int(r["n"])
    write_json(tables_dir / "institution_paper_counts.json", inst_counts)
    jel_counts = {}
    for r in db.execute("select code, count(*) n from mv_current_paper_jel where code is not null group by code"):
        jel_counts[r["code"]] = int(r["n"])
    write_json(tables_dir / "jel_code_counts.json", jel_counts)
    write_json(tables_dir / "edition_paper_counts.json", {
        r["edition_id"]: int(r["n"] or 0)
        for r in db.execute("select edition_id, count(distinct paper_id) n from mv_paper_facts where edition_id is not null group by edition_id")
    })

    write_json(tables_dir / "conference_summaries.json", [
        {"edition_id": r["edition_id"], "papers": int(r["papers"] or 0), "institutions": int(r["institutions"] or 0)}
        for r in db.execute("select edition_id, papers, institutions from mv_conference_summary")
    ])
    write_json(tables_dir / "conference_top_institutions.json", [
        {"edition_id": r["edition_id"], "institution_id": r["institution_id"], "canonical_name": r["canonical_name"],
         "country": r["country"], "papers": int(r["papers"] or 0), "share": float(r["share"] or 0)}
        for r in db.execute("select edition_id, institution_id, canonical_name, country, papers, share from mv_conference_top_institutions order by papers desc")
    ])
    write_json(tables_dir / "conference_jel_profile.json", [
        {"edition_id": r["edition_id"], "jel_letter": r["jel_letter"], "jel_level2": r["jel_level2"], "papers": int(r["papers"] or 0)}
        for r in db.execute("select edition_id, jel_letter, jel_level2, papers from mv_conference_jel_profile")
    ])
    country_breakdown = defaultdict(list)
    for r in db.execute("""
        select f.edition_id, i.country, count(distinct f.paper_id) as papers
        from mv_paper_facts f
        join mv_paper_institutions pi on pi.paper_id = f.paper_id
        join institution i on i.institution_id = pi.institution_id
        where i.ror_id is not null and i.country is not null
        group by f.edition_id, i.country
        order by f.edition_id, papers desc, i.country
    """):
        country_breakdown[r["edition_id"]].append({"country": r["country"], "papers": int(r["papers"] or 0)})
    openness_rows = []
    for r in db.execute("select * from mv_conference_openness"):
        row = dict(r)
        row["country_breakdown"] = country_breakdown.get(r["edition_id"], [])
        openness_rows.append(row)
    write_json(tables_dir / "conference_openness.json", openness_rows)
    write_json(tables_dir / "jel_by_conference.json", [
        {"jel_level2": r["jel_level2"], "papers": int(r["papers"] or 0), "edition": {"series_id": r["series_id"], "status": r["status"]}}
        for r in db.execute("""
            select b.jel_level2, b.papers, e.series_id, e.status from mv_jel_by_conference b
            join edition e on e.edition_id = b.edition_id where b.jel_level2 is not null
        """)
    ])
    # all authors table for sitemap/slugs (raw name + counts)
    write_json(tables_dir / "all_authors.json", [
        {"author_name_raw": r["author_name_raw"], "appearances": int(r["appearances"] or 0), "papers": int(r["papers"] or 0)}
        for r in db.execute("select author_name_raw, appearances, papers from mv_author_summary order by appearances desc, author_name_raw")
    ])

    print("tables written:", len(list(tables_dir.glob("*.json.gz"))), "files")

    # ---- author buckets -------------------------------------------------
    authors_dir = OUT / "authors"
    authors_dir.mkdir(parents=True, exist_ok=True)
    for f in authors_dir.glob("*.json*"):
        f.unlink()
    buckets = defaultdict(dict)
    # fetch all qualifying appearances with approved institutions string
    rows = db.execute("""
        select pa.paper_id, pa.author_name_raw, pa.affiliation_raw,
               p.title, e.edition_id, e.series_id, se.name as series_name, e.year, s.name as session_name,
               (select group_concat(name, '; ') from (
                    select distinct i.canonical_name as name
                    from affiliation_match am join institution i on i.institution_id = am.institution_id
                    where am.paper_author_id = pa.paper_author_id and am.institution_id is not null
                      and am.status in ('auto','confirmed')
                      and not exists (select 1 from affiliation_match newer where newer.supersedes = am.affiliation_match_id)
                    order by i.canonical_name)) as institutions
        from paper_author pa
        join paper p on p.paper_id = pa.paper_id
        join session s on s.session_id = p.session_id
        join edition e on e.edition_id = s.edition_id
        join series se on se.series_id = e.series_id
        where (pa.role is null or pa.role not in ('discussant','chair','organizer'))
    """).fetchall()
    by_slug = defaultdict(list)
    for r in rows:
        name = r["author_name_raw"]
        slug = author_slug_by_rawlower.get((name or "").strip().lower()) or author_slug_by_fold.get(fold(name))
        if not slug:
            # fallback deterministic slug
            slug = re.sub(r"[^a-z0-9]+", "-", fold(name)).strip("-")
        by_slug[slug].append({
            "paper_id": r["paper_id"], "title": r["title"], "edition_id": r["edition_id"],
            "series_id": r["series_id"], "series_name": r["series_name"], "year": int(r["year"] or 0),
            "session_name": r["session_name"], "author_name_raw": r["author_name_raw"],
            "affiliation_raw": r["affiliation_raw"], "institutions": r["institutions"],
        })
    total_author_rows = 0
    for slug, apps in by_slug.items():
        apps.sort(key=lambda a: (-a["year"], a["edition_id"] or "", a["title"] or ""))
        apps = apps[:200]
        total_author_rows += len(apps)
        raw = author_raw_by_slug.get(slug) or apps[0]["author_name_raw"]
        b = author_bucket(slug)
        buckets[f"{b:03d}"][slug] = {"slug": slug, "raw": raw, "appearances": apps}
    for bucket, obj in buckets.items():
        write_json(authors_dir / f"{bucket}.json", obj)
    print(f"authors: {len(by_slug)} slugs in {len(buckets)} bucket files, {total_author_rows} appearances")

    # ---- suggestion shards ---------------------------------------------
    sug_dir = OUT / "suggest" / "2"
    sug_dir.mkdir(parents=True, exist_ok=True)
    for f in sug_dir.glob("*.json*"):
        f.unlink()
    shards = defaultdict(dict)
    n_entities = 0
    for r in db.execute("select entity_type, entity_id, label, sublabel, search_text, aliases, weight from mv_search_entities"):
        etype = r["entity_type"]
        orig_id = r["entity_id"]
        label = r["label"] or orig_id or ""
        if etype == "author":
            slug = author_slug_by_rawlower.get((orig_id or "").strip().lower()) or author_slug_by_rawlower.get((label or "").strip().lower()) or author_slug_by_fold.get(fold(orig_id or label))
            eid = slug or re.sub(r"[^a-z0-9]+", "-", fold(label)).strip("-")
        elif etype == "institution":
            eid = slug_by_id.get(orig_id) or orig_id
        else:
            eid = orig_id
        try:
            aliases = json.loads(r["aliases"] or "[]")
        except Exception:
            aliases = []
        text = fold(f"{r['search_text'] or ''} {label} {' '.join(str(a) for a in aliases)}")
        compact = [etype, eid, label, r["sublabel"] or "", text, aliases, float(r["weight"] or 1)]
        toks = set(re.findall(r"[a-z0-9]+", text))
        prefixes = {t[:2] for t in toks if len(t) >= 2}
        # also index first char? only 2-char query prefixes needed; keep 2-char only
        for p in prefixes:
            if not re.fullmatch(r"[a-z0-9]{2}", p):
                continue
            shards[p][f"{etype}|{eid}"] = compact
        n_entities += 1
    for prefix, obj in shards.items():
        write_json(sug_dir / f"{prefix}.json", list(obj.values()))
    print(f"suggestions: {n_entities} entities in {len(shards)} 2-char prefix shard files")

    # ---- legacy redirects map (old ids / ror -> canonical slug) --------
    redirects = {}
    for r in slug_rows:
        redirects[r["institution_id"]] = r["slug"]
    for r in db.execute("select i.institution_id, i.ror_id, s.slug from institution i join entity_slug_institution s on s.institution_id=i.institution_id"):
        if r["ror_id"]:
            redirects[r["ror_id"]] = r["slug"]
    write_json(OUT / "redirects.json", redirects)
    print("redirects entries:", len(redirects))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
