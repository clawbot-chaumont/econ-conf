"""Pre-computed aggregates materialised to JSON for the site.

The shapes mirror the planned ``mv_*`` materialised views (ADR-030) so the same data
can be served either from the CDN JSON or from Postgres. Every function returns a
plain JSON-serialisable structure.
"""
from __future__ import annotations

from collections import Counter, defaultdict

from serve.data import Institution, Paper, author_norm, level2

LEVEL2_TOP_N = 6


def _share(count: int, total: int) -> float:
    return round(count / total, 6) if total else 0.0


def global_jel_baseline(papers: list[Paper]) -> dict:
    classified = [p for p in papers if p.jel_code]
    total = len(classified)
    level1_counts: Counter[str] = Counter()
    level2_counts: Counter[str] = Counter()
    descriptions: dict[str, str] = {}
    for paper in classified:
        level1_counts[paper.jel_letter or ""] += 1
        key = level2(paper.jel_code)
        level2_counts[key] += 1
        descriptions[key] = _group_label(paper.jel_description, paper.jel_code)
    return {
        "total_papers": len(papers),
        "classified_papers": total,
        "level1": [
            {"letter": letter, "papers": count, "share": _share(count, total)}
            for letter, count in sorted(level1_counts.items(), key=lambda kv: (-kv[1], kv[0]))
        ],
        "level2": [
            {"code": code, "papers": count, "share": _share(count, total)}
            for code, count in sorted(level2_counts.items(), key=lambda kv: (-kv[1], kv[0]))
        ],
        "level2_labels": descriptions,
    }


def _group_label(description: str | None, code: str | None) -> str:
    if not description or not code:
        return code or ""
    # code_description looks like "G. Finance, G1. General Financial Markets, G12. ..."
    parts = [part.strip() for part in description.split(",") if part.strip()]
    for part in parts:
        if part.startswith(f"{code[:2]}.") and not part.startswith(f"{code}."):
            return part.split(".", 1)[1].strip()
    return parts[0] if parts else code


def _edition_lookup(papers: list[Paper]) -> dict[str, Counter[str]]:
    per_edition: dict[str, Counter[str]] = defaultdict(Counter)
    for paper in papers:
        if paper.jel_letter:
            per_edition[paper.edition_id][paper.jel_letter] += 1
    return per_edition


def institution_summaries(
    papers: list[Paper], institutions: dict[str, Institution]
) -> dict[str, dict]:
    papers_by_inst: dict[str, set[str]] = defaultdict(set)
    appearances: Counter[str] = Counter()
    conferences: dict[str, set[str]] = defaultdict(set)
    conf_papers: dict[str, Counter[str]] = defaultdict(Counter)
    jel1: dict[str, Counter[str]] = defaultdict(Counter)
    jel2: dict[str, Counter[str]] = defaultdict(Counter)
    for paper in papers:
        for institution_id in paper.institutions:
            papers_by_inst[institution_id].add(paper.paper_id)
            appearances[institution_id] += 1
            conferences[institution_id].add(paper.series_id)
            conf_papers[institution_id][paper.series_id] += 1
            if paper.jel_letter:
                jel1[institution_id][paper.jel_letter] += 1
            key = level2(paper.jel_code)
            if key:
                jel2[institution_id][key] += 1

    summaries: dict[str, dict] = {}
    for institution_id, paper_ids in papers_by_inst.items():
        institution = institutions[institution_id]
        total = len(paper_ids)
        top_conferences = [
            {
                "series_id": series_id,
                "papers": count,
                "share_of_institution": _share(count, total),
            }
            for series_id, count in sorted(
                conf_papers[institution_id].items(), key=lambda kv: (-kv[1], kv[0])
            )
        ]
        summaries[institution_id] = {
            "institution_id": institution_id,
            "canonical_name": institution.canonical_name,
            "ror_id": institution.ror_id,
            "ror_status": institution.ror_status,
            "country": institution.country,
            "is_policy": institution.is_policy,
            "papers": total,
            "appearances": appearances[institution_id],
            "conferences": len(conferences[institution_id]),
            "top_conferences": top_conferences,
            "jel_level1": _profile(jel1[institution_id], total),
            "jel_level2": _profile(jel2[institution_id], total, limit=None),
        }
    return summaries


def _profile(counter: Counter[str], total: int, limit: int | None = None) -> list[dict]:
    ordered = sorted(counter.items(), key=lambda kv: (-kv[1], kv[0]))
    if limit is not None:
        ordered = ordered[:limit]
    return [
        {"code": code, "papers": count, "share": _share(count, total)}
        for code, count in ordered
    ]


def _cosine(left: dict[str, float], right: dict[str, float]) -> float:
    keys = set(left) | set(right)
    dot = sum(left.get(key, 0.0) * right.get(key, 0.0) for key in keys)
    left_norm = sum(value * value for value in left.values()) ** 0.5
    right_norm = sum(value * value for value in right.values()) ** 0.5
    if not left_norm or not right_norm:
        return 0.0
    return dot / (left_norm * right_norm)


def conference_summaries(
    papers: list[Paper],
    institutions: dict[str, Institution],
    editions: list[dict],
) -> tuple[dict[str, dict], dict[str, list[dict]]]:
    per_edition: dict[str, list[Paper]] = defaultdict(list)
    for paper in papers:
        per_edition[paper.edition_id].append(paper)
    baseline = global_jel_baseline(papers)
    baseline_l1 = {item["letter"]: item["share"] for item in baseline["level1"]}

    summaries: dict[str, dict] = {}
    vectors: dict[str, dict[str, float]] = {}
    for edition in editions:
        edition_id = edition["edition_id"]
        edition_papers = per_edition.get(edition_id, [])
        total = len(edition_papers)
        inst_papers: Counter[str] = Counter()
        inst_pool: set[str] = set()
        policy_papers = 0
        jel1: Counter[str] = Counter()
        jel2: Counter[str] = Counter()
        for paper in edition_papers:
            for institution_id in paper.institutions:
                inst_papers[institution_id] += 1
                inst_pool.add(institution_id)
                if institutions[institution_id].is_policy:
                    policy_papers += 1
            if paper.jel_letter:
                jel1[paper.jel_letter] += 1
            key = level2(paper.jel_code)
            if key:
                jel2[key] += 1
        classified = sum(jel1.values())
        vectors[edition_id] = {
            code: _share(count, classified) for code, count in jel2.items()
        }
        top_institutions = [
            {
                "institution_id": institution_id,
                "canonical_name": institutions[institution_id].canonical_name,
                "is_policy": institutions[institution_id].is_policy,
                "papers": count,
                "share": _share(count, total),
            }
            for institution_id, count in sorted(
                inst_papers.items(), key=lambda kv: (-kv[1], kv[0])
            )[:15]
        ]
        summaries[edition_id] = {
            "edition_id": edition_id,
            "series_id": edition["series_id"],
            "series_name": edition["series_name"],
            "short_name": edition["series_short"],
            "year": edition["year"],
            "status": edition["status"],
            "city": edition["city"],
            "country": edition["country"],
            "start_date": edition["start_date"],
            "end_date": edition["end_date"],
            "program_url": edition["program_url"],
            "website_url": edition["website_url"],
            "host_institution": edition["host_institution"],
            "papers": total,
            "institutions": len(inst_pool),
            "policy_papers": policy_papers,
            "policy_share": _share(policy_papers, total),
            "top_institutions": top_institutions,
            "jel_level1": _profile(jel1, classified),
            "jel_level2": _profile(jel2, classified),
            "jel_level1_delta": [
                {
                    "letter": item["code"],
                    "share": item["share"],
                    "delta_vs_global": round(
                        item["share"] - baseline_l1.get(item["code"], 0.0), 6
                    ),
                }
                for item in _profile(jel1, classified)
            ],
        }

    similar: dict[str, list[dict]] = {}
    ids = [edition["edition_id"] for edition in editions]
    for edition_id in ids:
        scores = []
        for other in ids:
            if other == edition_id:
                continue
            score = _cosine(vectors[edition_id], vectors[other])
            scores.append((score, other))
        scores.sort(key=lambda item: (-item[0], item[1]))
        similar[edition_id] = [
            {"edition_id": other, "cosine": round(score, 6)}
            for score, other in scores[:3]
        ]
    return summaries, similar


def jel_summaries(
    papers: list[Paper], institutions: dict[str, Institution]
) -> tuple[dict[str, list[dict]], dict[str, list[dict]], dict[str, str]]:
    by_level2: dict[str, list[Paper]] = defaultdict(list)
    labels: dict[str, str] = {}
    for paper in papers:
        key = level2(paper.jel_code)
        if key:
            by_level2[key].append(paper)
            labels[key] = _group_label(paper.jel_description, paper.jel_code)
            labels.setdefault(paper.jel_letter, paper.jel_description.split(",")[0])

    jel_pages: dict[str, list[dict]] = {}
    jel_by_conference: dict[str, list[dict]] = {}
    for key, items in by_level2.items():
        sub_codes: Counter[str] = Counter()
        per_edition: Counter[str] = Counter()
        inst_papers: Counter[str] = Counter()
        for paper in items:
            sub_codes[paper.jel_code] += 1
            per_edition[paper.edition_id] += 1
            for institution_id in paper.institutions:
                inst_papers[institution_id] += 1
        jel_pages[key] = [
            {
                "code": code,
                "description": next(
                    (p.jel_description for p in items if p.jel_code == code), code
                ),
                "papers": count,
                "share_of_level2": _share(count, len(items)),
            }
            for code, count in sorted(sub_codes.items(), key=lambda kv: (-kv[1], kv[0]))
        ]
        edition_total: Counter[str] = Counter()
        for paper in papers:
            edition_total[paper.edition_id] += 1
        ranked = [
            {
                "edition_id": edition_id,
                "papers": count,
                "share_of_conference": _share(count, edition_total.get(edition_id, 0)),
                "share_of_global_level2": _share(count, len(items)),
            }
            for edition_id, count in sorted(
                per_edition.items(), key=lambda kv: (-kv[1], kv[0])
            )
        ]
        jel_by_conference[key] = ranked
    return jel_pages, jel_by_conference, labels


def home_deadlines(
    edition_summaries: dict[str, dict],
) -> list[dict]:
    rows = []
    for summary in edition_summaries.values():
        rows.append(
            {
                "edition_id": summary["edition_id"],
                "series_id": summary["series_id"],
                "short_name": summary["short_name"],
                "series_name": summary["series_name"],
                "year": summary["year"],
                "status": summary["status"],
                "start_date": summary["start_date"],
                "end_date": summary["end_date"],
                "city": summary["city"],
                "country": summary["country"],
                "papers": summary["papers"],
                "percent_policy": summary["policy_share"],
                "top_jel": [item["code"] for item in summary["jel_level2"][:5]],
                "top_institutions": [
                    item["canonical_name"] for item in summary["top_institutions"][:5]
                ],
            }
        )
    rows.sort(key=lambda row: (row["series_id"], row["year"]))
    return rows


def search_index(
    edition_summaries: dict[str, dict],
    institution_summaries: dict[str, dict],
    jel_labels: dict[str, str],
    papers: list[Paper],
) -> list[dict]:
    entities: list[dict] = []
    for edition in sorted(
        edition_summaries.values(), key=lambda s: s["edition_id"]
    ):
        entities.append(
            {
                "type": "conference",
                "id": edition["edition_id"],
                "label": f"{edition['short_name'] or edition['series_name']} {edition['year']}",
                "url": f"/conference/{edition['edition_id']}.html",
            }
        )
    for summary in sorted(
        institution_summaries.values(), key=lambda s: s["institution_id"]
    ):
        entities.append(
            {
                "type": "institution",
                "id": summary["institution_id"],
                "label": summary["canonical_name"],
                "url": f"/institution/{summary['institution_id']}.html",
            }
        )
    for key, description in sorted(jel_labels.items()):
        if len(key) == 2 and not key.isalpha():
            entities.append(
                {
                    "type": "jel",
                    "id": key,
                    "label": f"{key} — {description}",
                    "url": f"/jel/{key}.html",
                }
            )
    seen_authors: dict[str, str] = {}
    for paper in papers:
        for name in paper.authors:
            key = author_norm(name)
            if key and key not in seen_authors:
                seen_authors[key] = name
    for key, name in sorted(seen_authors.items()):
        entities.append(
            {
                "type": "author",
                "id": key,
                "label": name,
                "url": f"/author/{key.replace(' ', '-')}.html",
            }
        )
    return entities

