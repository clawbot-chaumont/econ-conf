"""Three-stage, batched JEL classification pipeline."""

from __future__ import annotations

import csv
import json
import sqlite3
from collections.abc import Callable
from datetime import UTC, datetime
from pathlib import Path
from typing import TypeVar

from classify.client import DecisionClient, DecisionError
from classify.models import Paper
from classify.persist import current_paper_ids, save_rows
from classify.prompts import (
    TASK,
    build_state,
    stage1_questions,
    stage2_questions,
    stage3_questions,
)
from classify.taxonomy import Taxonomy

CSV_COLUMNS = [
    "paper_id",
    "edition_id",
    "title",
    "session",
    "program_jel",
    "program_jel_source",
    "letter",
    "code",
    "code_description",
    "letter_confidence",
    "code_confidence",
    "model",
    "classified_at",
]

Item = TypeVar("Item")


def load_papers(
    database: Path | str,
    editions: list[str] | None = None,
    limit: int | None = None,
) -> list[Paper]:
    connection = sqlite3.connect(f"file:{database}?mode=ro", uri=True)
    try:
        query = (
            "SELECT p.paper_id, s.edition_id, p.title, s.name "
            "FROM paper p JOIN session s ON s.session_id = p.session_id"
        )
        params: list[object] = []
        if editions:
            placeholders = ", ".join("?" for _ in editions)
            query += f" WHERE s.edition_id IN ({placeholders})"
            params.extend(editions)
        query += " ORDER BY s.edition_id, p.paper_id"
        if limit:
            query += " LIMIT ?"
            params.append(limit)
        rows = connection.execute(query, params).fetchall()
    finally:
        connection.close()
    return [
        Paper(
            paper_id=paper_id,
            edition_id=edition_id,
            title=title or "",
            session=name or "",
        )
        for paper_id, edition_id, title, name in rows
        if (title or "").strip()
    ]


def apply_program_jel(
    papers: list[Paper], hints: dict[str, tuple[str, str]]
) -> list[Paper]:
    enriched: list[Paper] = []
    for paper in papers:
        hint = hints.get(paper.paper_id)
        if hint:
            jel, source = hint
            enriched.append(
                Paper(
                    paper_id=paper.paper_id,
                    edition_id=paper.edition_id,
                    title=paper.title,
                    session=paper.session,
                    program_jel=jel,
                    program_jel_source=source,
                )
            )
        else:
            enriched.append(paper)
    return enriched


def estimate_tokens(payload: object) -> int:
    """Rough token estimate (4 characters per token) for sizing a request."""
    return len(json.dumps(payload, ensure_ascii=False)) // 4


def _chunks(items: list[Paper], size: int) -> list[list[Paper]]:
    size = max(1, size)
    return [items[index : index + size] for index in range(0, len(items), size)]


def _load_done(jsonl_path: Path) -> set[str]:
    if not jsonl_path.exists():
        return set()
    done: set[str] = set()
    with open(jsonl_path, encoding="utf-8") as handle:
        for line in handle:
            line = line.strip()
            if not line:
                continue
            try:
                done.add(json.loads(line)["paper_id"])
            except (ValueError, KeyError):
                continue
    return done


def _load_rows(jsonl_path: Path) -> list[dict]:
    rows: list[dict] = []
    if not jsonl_path.exists():
        return rows
    with open(jsonl_path, encoding="utf-8") as handle:
        for line in handle:
            line = line.strip()
            if line:
                try:
                    rows.append(json.loads(line))
                except ValueError:
                    continue
    return rows


def write_csv(rows: list[dict], path: Path) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    latest: dict[str, dict] = {}
    for row in rows:
        paper_id = row["paper_id"]
        current = latest.get(paper_id)
        if current is None or row.get("classified_at", "") >= current.get(
            "classified_at", ""
        ):
            latest[paper_id] = row
    ordered = sorted(
        latest.values(), key=lambda row: (row["edition_id"], row["paper_id"])
    )
    with open(path, "w", encoding="utf-8", newline="") as handle:
        writer = csv.DictWriter(handle, fieldnames=CSV_COLUMNS)
        writer.writeheader()
        for row in ordered:
            writer.writerow({column: row.get(column, "") for column in CSV_COLUMNS})


def classify_papers(
    papers: list[Paper],
    taxonomy: Taxonomy,
    client: DecisionClient | None = None,
    *,
    batch_size: int = 20,
    out_dir: Path | str = Path("data/jel"),
    resume: bool = True,
    database: Path | str | None = None,
    persist: bool = False,
    max_input_tokens: int = 30_000,
    input_price_per_mtok: float = 0.01,
    dry_run: bool = False,
    log=print,
) -> list[dict]:
    """Classify each paper into one JEL code, three stages per batch."""
    out_path = Path(out_dir)
    jsonl_path = out_path / "classifications.jsonl"
    csv_path = out_path / "classifications.csv"

    done = _load_done(jsonl_path) if resume else set()
    if resume and database is not None:
        done |= current_paper_ids(database)
    pending = [paper for paper in papers if paper.paper_id not in done]
    batches = _chunks(pending, batch_size)

    if dry_run:
        _dry_run(
            batches,
            taxonomy,
            batch_size=batch_size,
            input_price_per_mtok=input_price_per_mtok,
            max_input_tokens=max_input_tokens,
            log=log,
        )
        return []

    if client is None:
        raise ValueError("a DecisionClient is required unless dry_run=True")

    out_path.mkdir(parents=True, exist_ok=True)
    new_rows: list[dict] = []
    with open(jsonl_path, "a", encoding="utf-8") as sink:
        for number, batch in enumerate(batches, 1):
            rows = _classify_batch(
                batch,
                taxonomy,
                client,
                max_input_tokens=max_input_tokens,
                log=log,
            )
            sink.writelines(json.dumps(row, ensure_ascii=False) + "\n" for row in rows)
            sink.flush()
            new_rows.extend(rows)
            log(
                f"batch {number}/{len(batches)}: {len(rows)} papers "
                f"({len(new_rows)}/{len(pending)} done)"
            )

    write_csv(_load_rows(jsonl_path), csv_path)
    if persist and database is not None and new_rows:
        inserted = save_rows(new_rows, database)
        log(f"persisted {inserted} classifications to paper_jel")
    log(f"wrote {csv_path}")
    return new_rows


def _size(state: dict, questions: list[dict]) -> int:
    return estimate_tokens(state) + estimate_tokens(questions)


def _pack(
    items: list[Item],
    size: Callable[[list[Item]], int],
    max_input_tokens: int,
    stage: str,
) -> list[list[Item]]:
    """Split items greedily so each chunk fits the request budget."""
    chunks: list[list[Item]] = []
    start = 0
    while start < len(items):
        end = start + 1
        while end < len(items) and size(items[start : end + 1]) <= max_input_tokens:
            end += 1
        chunk = items[start:end]
        if size(chunk) > max_input_tokens:
            raise DecisionError(
                f"{stage} needs more than --max-input-tokens for a single paper; "
                "raise the limit"
            )
        chunks.append(chunk)
        start = end
    return chunks


def _classify_batch(
    batch: list[Paper],
    taxonomy: Taxonomy,
    client: DecisionClient,
    *,
    max_input_tokens: int,
    log=print,
) -> list[dict]:
    if not batch:
        return []

    state1 = {"task": TASK, "data": build_state(batch)}
    questions1 = stage1_questions(batch, taxonomy)
    if _size(state1, questions1) > max_input_tokens:
        if len(batch) == 1:
            raise DecisionError("a single stage-1 request exceeds --max-input-tokens")
        middle = len(batch) // 2
        return _classify_batch(
            batch[:middle], taxonomy, client,
            max_input_tokens=max_input_tokens, log=log,
        ) + _classify_batch(
            batch[middle:], taxonomy, client,
            max_input_tokens=max_input_tokens, log=log,
        )

    decision1 = client.decide(state1, questions1)
    first_pass: list[tuple[Paper, str, object]] = []
    for index, paper in enumerate(batch, 1):
        answer = decision1.answers[f"p{index}_letter"]
        letter = answer.get("choice")
        if letter not in taxonomy.letters:
            raise DecisionError(f"invalid stage-1 choice {letter!r} for {paper.paper_id}")
        first_pass.append((paper, letter, answer.get("confidence", "")))

    groups: list[tuple[Paper, str, str, object]] = []
    for chunk in _pack(
        first_pass,
        lambda items: _stage2_size(items, taxonomy),
        max_input_tokens,
        "stage 2",
    ):
        papers = [item[0] for item in chunk]
        letters = [item[1] for item in chunk]
        state2 = {"task": TASK, "data": build_state(papers, letters)}
        decision2 = client.decide(state2, stage2_questions(papers, letters, taxonomy))
        for index, (paper, letter, letter_confidence) in enumerate(chunk, 1):
            answer = decision2.answers[f"p{index}_group"]
            group = answer.get("choice")
            if not taxonomy.has_group(letter, group):
                raise DecisionError(
                    f"invalid stage-2 choice {group!r} for {paper.paper_id} "
                    f"(section {letter})"
                )
            groups.append((paper, letter, group, letter_confidence))

    rows: list[dict] = []
    for chunk in _pack(
        groups,
        lambda items: _stage3_size(items, taxonomy),
        max_input_tokens,
        "stage 3",
    ):
        rows.extend(_stage3_rows(chunk, taxonomy, client))
    return rows


def _stage2_size(items: list[tuple[Paper, str, object]], taxonomy: Taxonomy) -> int:
    papers = [item[0] for item in items]
    letters = [item[1] for item in items]
    state = {"task": TASK, "data": build_state(papers, letters)}
    return _size(state, stage2_questions(papers, letters, taxonomy))


def _stage3_size(
    items: list[tuple[Paper, str, str, object]], taxonomy: Taxonomy
) -> int:
    papers = [item[0] for item in items]
    letters = [item[1] for item in items]
    groups = [item[2] for item in items]
    state = {"task": TASK, "data": build_state(papers, letters, groups)}
    return _size(state, stage3_questions(papers, letters, groups, taxonomy))


def _stage3_rows(
    items: list[tuple[Paper, str, str, object]],
    taxonomy: Taxonomy,
    client: DecisionClient,
) -> list[dict]:
    papers = [item[0] for item in items]
    letters = [item[1] for item in items]
    groups = [item[2] for item in items]
    state = {"task": TASK, "data": build_state(papers, letters, groups)}
    decision = client.decide(state, stage3_questions(papers, letters, groups, taxonomy))

    now = datetime.now(UTC).isoformat(timespec="seconds")
    rows: list[dict] = []
    for index, (paper, letter, group, letter_confidence) in enumerate(items, 1):
        answer = decision.answers[f"p{index}_code"]
        code = answer.get("choice")
        if code not in taxonomy.codes_in_group(letter, group):
            raise DecisionError(
                f"invalid stage-3 choice {code!r} for {paper.paper_id} "
                f"(section {letter}, group {group})"
            )
        rows.append(
            {
                "paper_id": paper.paper_id,
                "edition_id": paper.edition_id,
                "title": paper.title,
                "session": paper.session,
                "program_jel": paper.program_jel or "",
                "program_jel_source": paper.program_jel_source or "",
                "letter": letter,
                "code": code,
                "code_description": taxonomy.code_meaning(code),
                "letter_confidence": letter_confidence,
                "code_confidence": answer.get("confidence", ""),
                "model": decision.model,
                "classified_at": now,
            }
        )
    return rows


def _largest_letter(taxonomy: Taxonomy) -> str:
    return max(taxonomy.letters, key=lambda letter: len(taxonomy.groups_under(letter)))


def _largest_group(taxonomy: Taxonomy) -> tuple[str, str]:
    options = [
        (letter, group)
        for letter in taxonomy.letters
        for group in taxonomy.groups_under(letter)
    ]
    return max(options, key=lambda item: len(taxonomy.codes_in_group(*item)))


def _dry_run(
    batches: list[list[Paper]],
    taxonomy: Taxonomy,
    *,
    batch_size: int,
    input_price_per_mtok: float,
    max_input_tokens: int,
    log=print,
) -> None:
    worst_letter = _largest_letter(taxonomy)
    worst_group = _largest_group(taxonomy)
    total_tokens = 0
    for batch in batches:
        state1 = {"task": TASK, "data": build_state(batch)}
        questions1 = stage1_questions(batch, taxonomy)
        stage1_tokens = _size(state1, questions1)
        if stage1_tokens > max_input_tokens and len(batch) > 1:
            log(f"warning: stage 1 would split a batch of {len(batch)} papers")

        # Worst case: every paper lands in the largest section, then its largest group.
        items2 = [(paper, worst_letter, "") for paper in batch]
        stage2_tokens = 0
        start = 0
        while start < len(items2):
            end = start + 1
            while (
                end < len(items2)
                and _stage2_size(items2[start : end + 1], taxonomy) <= max_input_tokens
            ):
                end += 1
            chunk = items2[start:end]
            size = _stage2_size(chunk, taxonomy)
            if size > max_input_tokens:
                log(
                    f"warning: one paper needs ~{size} tokens in stage 2 "
                    f"(worst section {worst_letter}); above {max_input_tokens}"
                )
            stage2_tokens += size
            start = end

        items3 = [(paper, worst_group[0], worst_group[1], "") for paper in batch]
        stage3_tokens = 0
        start = 0
        while start < len(items3):
            end = start + 1
            while (
                end < len(items3)
                and _stage3_size(items3[start : end + 1], taxonomy) <= max_input_tokens
            ):
                end += 1
            chunk = items3[start:end]
            size = _stage3_size(chunk, taxonomy)
            if size > max_input_tokens:
                log(
                    f"warning: one paper needs ~{size} tokens in stage 3 "
                    f"(worst group {worst_group[0]}{worst_group[1]}); "
                    f"above {max_input_tokens}"
                )
            stage3_tokens += size
            start = end

        total_tokens += stage1_tokens + stage2_tokens + stage3_tokens
    cost = total_tokens * input_price_per_mtok / 1_000_000
    log(
        f"dry run: {sum(len(b) for b in batches)} papers in {len(batches)} batches "
        f"(size {batch_size}), ~{total_tokens:,} input tokens, "
        f"~${cost:.3f} at ${input_price_per_mtok}/M"
    )
