"""ConfTool program extractor: offline parsing of archived session pages.

Reads only HTML files (from ``data/raw/<edition_id>/``) and never touches the
network. Each paper's ``paper_organisation`` is a numbered list; each author's
``<sup>N</sup>`` maps that author to *their* institution(s). The legacy scraper
assigned the whole list to every author — that is intentionally not repeated.

Usage:
    python -m extract.conftool session.html --output session.json
    python -m extract.conftool --raw-dir data/raw/efa-2026 --output-dir data/outputs/efa-2026
"""
from __future__ import annotations

import argparse
import html
import json
import re
from pathlib import Path

COUNTRIES = (
    "USA|United States of America|United States|UK|United Kingdom|France|Germany|"
    "Italy|Spain|Switzerland|Netherlands|Belgium|Denmark|Sweden|Norway|Finland|"
    "Austria|Ireland|Portugal|Canada|China|Japan|Singapore|Australia|Brazil|India|"
    "Israel|Turkey|Poland|Czech Republic|Greece|Luxembourg|Hong Kong|South Korea|"
    "Mexico|Chile|Argentina|Colombia|Peru|New Zealand|South Africa|Russia"
)
COUNTRY_SUFFIX = re.compile(rf",\s*({COUNTRIES})\s*$", re.IGNORECASE)


def clean_text(value: str) -> str:
    value = re.sub(r"<br\s*/?>", " ", value)
    value = re.sub(r"<[^>]+>", "", value)
    value = html.unescape(value).replace("\xa0", " ")
    return re.sub(r"\s+", " ", value).strip()


def clean_institution(value: str) -> str:
    value = html.unescape(value).replace("\xa0", " ").strip()
    value = re.sub(r"^\d+\s*:\s*", "", value)
    value = COUNTRY_SUFFIX.sub("", value).strip()
    return re.sub(r"\s+", " ", value).strip(" ;,")


def parse_organisations(block: str) -> dict[int, str]:
    match = re.search(r'<p class="paper_organisation">(.*?)</p>', block, re.DOTALL)
    if not match:
        return {}
    raw = html.unescape(match.group(1)).replace("\xa0", " ")
    organisations: dict[int, str] = {}
    for part in raw.split(";"):
        part = part.strip()
        numbered = re.match(r"^(\d+)\s*:\s*(.*)$", part)
        if not numbered:
            continue
        organisations[int(numbered.group(1))] = clean_institution(numbered.group(2))
    if not organisations:
        # ConfTool's single-institution layout omits numbering and author <sup>
        # markers: one plain block applies to every author on the paper. Without
        # this branch the whole paper silently loses its affiliation.
        plain = clean_institution(raw)
        if plain:
            organisations[1] = plain
    return organisations


def parse_authors(block: str, organisations: dict[int, str]) -> list[dict]:
    match = re.search(r'<p class="paper_author">(.*?)</p>', block, re.DOTALL)
    if not match:
        return []
    # Protect <sup>1, 2</sup> from the comma split used to separate authors.
    protected = re.sub(
        r"<sup>(.*?)</sup>",
        lambda m: "\x00" + re.sub(r"[,\s]+", "|", m.group(1)) + "\x00",
        match.group(1),
        flags=re.DOTALL,
    )
    authors = []
    for segment in re.split(r",\s*", protected):
        segment = segment.strip()
        if not segment:
            continue
        is_presenter = "<u>" in segment
        numbers: list[int] = []
        for group in re.findall(r"\x00([^\x00]*)\x00", segment):
            numbers.extend(int(value) for value in re.findall(r"\d+", group))
        name = clean_text(re.sub(r"\x00[^\x00]*\x00", "", segment))
        name = name.strip(" ,;")
        if not name:
            continue
        if not numbers and len(organisations) == 1:
            numbers = [next(iter(organisations))]
        institutions = [
            organisations[number] for number in numbers if number in organisations
        ]
        authors.append(
            {
                "name": name,
                "institutions": institutions,
                "is_presenter": is_presenter,
                "raw": clean_text(re.sub(r"\x00([^\x00]*)\x00", r"\1", segment)),
                "supers": numbers,
            }
        )
    return authors



def parse_papers(document: str) -> list[dict]:
    papers = []
    for chunk in re.split(r"(?=<div id=['\"]paperID\d+['\"]>)", document):
        id_match = re.match(r"<div id=['\"]paperID(\d+)['\"]>", chunk)
        if not id_match:
            continue
        organisations = parse_organisations(chunk)
        title_match = re.search(r'<p class="paper_title">(.*?)</p>', chunk, re.DOTALL)
        abstracts = [
            clean_text(value)
            for value in re.findall(r'<p class="paper_abstract">(.*?)</p>', chunk, re.DOTALL)
        ]
        discussants = []
        for block in re.findall(
            r'<p class="paper_symposium_authors">(.*?)</p>', chunk, re.DOTALL
        ):
            if "discussant" not in clean_text(block).lower():
                continue
            for name, institution in re.findall(
                r'<span class="paper_symposium_author">(.*?)</span>'
                r'(?:<span class="paper_symposium_organisation">\s*\((.*?)\)</span>)?',
                block,
                re.DOTALL,
            ):
                discussants.append(
                    {
                        "name": clean_text(name),
                        "institution": clean_institution(institution) or None,
                    }
                )
        pdf = re.search(r'<a title="([^"]+\.pdf)"\s+href="([^"]+)"', chunk)
        authors = parse_authors(chunk, organisations)
        unresolved = sorted(
            {
                number
                for author in authors
                for number in author["supers"]
                if number not in organisations
            }
        )
        papers.append(
            {
                "external_id": int(id_match.group(1)),
                "title": clean_text(title_match.group(1)) if title_match else "",
                "abstract": "\n\n".join(value for value in abstracts if value) or None,
                "authors": authors,
                "discussants": discussants,
                "pdf_url": html.unescape(pdf.group(2)) if pdf else None,
                "organisation_count": len(organisations),
                "unresolved_supers": unresolved,
            }
        )
    return papers


def parse_session(
    document: str,
    source_url: str | None = None,
    source_sha256: str | None = None,
) -> dict:
    title = re.search(r"<span class='font11'><b>(.*?)</b></span>", document, re.DOTALL)
    chair_match = re.search(
        r"<i>Session Chair:\s*</i></span><span class=['\"]font8 ?['\"]>(.*?)</span>",
        document,
        re.DOTALL,
    )
    chair = None
    if chair_match:
        chair_html = chair_match.group(1)
        name = re.search(r"<b>(.*?)</b>", chair_html, re.DOTALL)
        institution = re.sub(r"<b>.*?</b>", "", chair_html, flags=re.DOTALL).strip(" ,")
        chair = {
            "name": clean_text(name.group(1)) if name else clean_text(chair_html),
            "institution": clean_institution(institution) or None,
        }
    date = re.search(
        r"(Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday),\s*(\d+/\w+/\d+)",
        document,
    )
    time_match = re.search(r"<b>(\d+:\d+[ap]m\s*-\s*\d+:\d+[ap]m)</b>", document)
    room = re.search(
        r"<i>Location:</i></span>\s*<span class=['\"]font8['\"]><b>(.*?)</b>",
        document,
        re.DOTALL,
    )
    return {
        "source": {"url": source_url, "sha256": source_sha256},
        "session": {
            "title": clean_text(title.group(1)) if title else None,
            "chair": chair,
            "date": date.group(0) if date else None,
            "time": clean_text(time_match.group(1)) if time_match else None,
            "room": clean_text(room.group(1)) if room else None,
        },
        "papers": parse_papers(document),
    }


def validate_session(
    document: dict,
    expected_papers: int | None = None,
    require_papers: bool = True,
) -> list[str]:
    errors: list[str] = []
    session = document.get("session") or {}
    if not session.get("title"):
        errors.append("session title is missing")
    papers = document.get("papers") or []
    if require_papers and not papers:
        errors.append("session has no papers")
    if expected_papers is not None and len(papers) != expected_papers:
        errors.append(f"expected {expected_papers} papers, found {len(papers)}")
    seen_ids = set()
    for paper in papers:
        label = f"paper {paper.get('external_id')}"
        if not paper.get("external_id"):
            errors.append(f"{label}: external id is missing")
        if not paper.get("title"):
            errors.append(f"{label}: title is missing")
        if not paper.get("authors"):
            errors.append(f"{label}: no authors")
        if paper.get("unresolved_supers"):
            errors.append(f"{label}: unresolved superscripts {paper['unresolved_supers']}")
        if paper.get("external_id") in seen_ids:
            errors.append(f"{label}: duplicate external id")
        seen_ids.add(paper.get("external_id"))
        for author in paper.get("authors") or []:
            name = author.get("name")
            if not name:
                errors.append(f"{label}: author without a name")
            institutions = author.get("institutions") or []
            if paper.get("organisation_count") and not institutions:
                errors.append(f"{label}: {name} has no institution mapped")
            for institution in institutions:
                if "&nbsp;" in institution or ":&nbsp;" in institution:
                    errors.append(f"{label}: {name} institution has HTML artefacts")
                if re.match(r"^\d+\s*:", institution):
                    errors.append(f"{label}: {name} institution keeps a number prefix")
    return errors


def _session_key(metadata: dict) -> str:
    match = re.search(r"form_session=(\d+)", metadata.get("source_url") or "")
    return match.group(1) if match else metadata["sha256"][:16]


def _session_date(metadata: dict) -> str | None:
    match = re.search(r"form_date=([0-9-]+)", metadata.get("source_url") or "")
    return match.group(1) if match else None


def parse_archive(raw_dir: str | Path, output_dir: str | Path) -> dict:
    """Parse every archived ConfTool session page and write one JSON per capture.

    Output names include the session date, id and a short sha so a changed capture
    never overwrites an older one. Summary metrics are computed once per session,
    using the most recent capture (rescan-safe and append-only friendly).
    """
    raw_root = Path(raw_dir)
    out_root = Path(output_dir)
    out_root.mkdir(parents=True, exist_ok=True)
    summary = {
        "captures": 0,
        "sessions": 0,
        "duplicate_captures": 0,
        "papers": 0,
        "authors": 0,
        "unique_authors": 0,
        "authors_with_affiliation": 0,
        "authors_without_affiliation": 0,
        "institutions": 0,
        "discussants": 0,
        "papers_without_authors": 0,
        "sessions_without_papers": 0,
        "validation_errors": 0,
        "errors": [],
    }
    latest: dict[str, dict] = {}
    for meta_path in sorted(raw_root.glob("*.meta.json")):
        metadata = json.loads(meta_path.read_text(encoding="utf-8"))
        if metadata.get("kind") != "session":
            continue
        storage = Path(metadata.get("storage_path", ""))
        if not storage.is_file():
            storage = meta_path.with_name(meta_path.name.replace(".meta.json", ".html"))
        if not storage.is_file():
            summary["errors"].append(f"missing payload for {meta_path.name}")
            continue
        document = parse_session(
            storage.read_text(encoding="utf-8", errors="replace"),
            source_url=metadata.get("source_url"),
            source_sha256=metadata.get("sha256"),
        )
        errors = validate_session(document, require_papers=False)
        key = _session_key(metadata)
        date = _session_date(metadata)
        prefix = f"session-{date}-{key}" if date else f"session-{key}"
        stem = f"{prefix}-{metadata['sha256'][:8]}"
        record = {
            "raw_file": metadata,
            "document": document,
            "validation_errors": errors,
        }
        (out_root / f"{stem}.json").write_text(
            json.dumps(record, indent=2, ensure_ascii=False) + "\n", encoding="utf-8"
        )
        summary["captures"] += 1
        candidate = {
            "captured_at": metadata.get("captured_at", ""),
            "document": document,
            "errors": errors,
        }
        if key not in latest or candidate["captured_at"] >= latest[key]["captured_at"]:
            latest[key] = candidate

    summary["duplicate_captures"] = summary["captures"] - len(latest)
    summary["sessions"] = len(latest)
    institutions: set[str] = set()
    author_names: set[str] = set()
    for candidate in latest.values():
        document = candidate["document"]
        errors = candidate["errors"]
        summary["papers"] += len(document["papers"])
        summary["validation_errors"] += len(errors)
        if not document["papers"]:
            summary["sessions_without_papers"] += 1
        for paper in document["papers"]:
            if not paper["authors"]:
                summary["papers_without_authors"] += 1
            summary["discussants"] += len(paper["discussants"])
            for author in paper["authors"]:
                summary["authors"] += 1
                author_names.add(author["name"])
                if author["institutions"]:
                    summary["authors_with_affiliation"] += 1
                    institutions.update(author["institutions"])
                else:
                    summary["authors_without_affiliation"] += 1
    summary["institutions"] = len(institutions)
    summary["unique_authors"] = len(author_names)
    (out_root / "summary.json").write_text(
        json.dumps(summary, indent=2, ensure_ascii=False) + "\n", encoding="utf-8"
    )
    return summary



def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Parse archived ConfTool session pages")
    parser.add_argument("html", nargs="?", help="single archived HTML file")
    parser.add_argument("--raw-dir", default=None)
    parser.add_argument("--output-dir", default=None)
    parser.add_argument("--output", default=None, help="output JSON for a single file")
    parser.add_argument("--source-url", default=None)
    parser.add_argument("--source-sha256", default=None)
    parser.add_argument("--expected-papers", type=int, default=None)
    parser.add_argument("--strict", action="store_true")
    args = parser.parse_args(argv)

    if args.html:
        text = Path(args.html).read_text(encoding="utf-8", errors="replace")
        document = parse_session(text, args.source_url, args.source_sha256)
        errors = validate_session(document, args.expected_papers)
        payload = {"document": document, "validation_errors": errors}
        rendered = json.dumps(payload, indent=2, ensure_ascii=False) + "\n"
        if args.output:
            Path(args.output).write_text(rendered, encoding="utf-8")
            print(f"wrote {args.output}")
        else:
            print(rendered)
        for error in errors:
            print(f"ERROR: {error}")
        return 1 if args.strict and errors else 0

    if args.raw_dir and args.output_dir:
        summary = parse_archive(args.raw_dir, args.output_dir)
        print(json.dumps(summary, indent=2, ensure_ascii=False))
        return 1 if args.strict and summary["validation_errors"] else 0

    parser.error("provide an HTML file or --raw-dir/--output-dir")
    return 2


if __name__ == "__main__":
    raise SystemExit(main())


