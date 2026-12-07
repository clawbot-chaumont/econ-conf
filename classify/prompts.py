"""Billing-aware prompts for the three-stage JEL decision.

The shared ``state`` (papers and earlier-stage answers) is sent once per request
and is billed once. Every question's instructions and choices are billed as part
of that request, so instructions stay short while hierarchy labels stay complete.

Stage 1 picks the letter, stage 2 the level-2 group, and stage 3 the final
3-character code. Choice labels keep the full AEA hierarchy so the decision model
sees the parent context at every step.
"""

from __future__ import annotations

from classify.models import Paper
from classify.taxonomy import Taxonomy

TASK = (
    "Classify each paper into exactly one JEL code. Use the paper title, its session "
    "name, and any JEL already given by the conference program, then choose the single "
    "best code. Return one code per paper, not several."
)


def paper_state(index: int, paper: Paper) -> dict[str, object]:
    state: dict[str, object] = {
        "index": index,
        "id": paper.paper_id,
        "title": paper.title,
        "session": paper.session,
    }
    if paper.program_jel:
        state["program_jel"] = paper.program_jel
    return state


def build_state(
    papers: list[Paper],
    letters: list[str] | None = None,
    groups: list[str] | None = None,
) -> dict[str, object]:
    """Shared input for one batch. Sent once and billed once per request."""
    state: dict[str, object] = {
        "papers": [paper_state(index, paper) for index, paper in enumerate(papers, 1)],
    }
    if letters is not None:
        state["stage1"] = [
            {"index": index, "letter": letter}
            for index, letter in enumerate(letters, 1)
        ]
    if groups is not None:
        if letters is None:
            raise ValueError("groups require the stage-1 letters")
        state["stage2"] = [
            {"index": index, "letter": letter, "group": group}
            for index, (letter, group) in enumerate(zip(letters, groups, strict=True), 1)
        ]
    return state


def stage1_questions(papers: list[Paper], taxonomy: Taxonomy) -> list[dict[str, object]]:
    """One choice per paper over the 20 level-1 JEL sections (letters)."""
    return [
        {
            "type": "choice",
            "name": f"p{index}_letter",
            "instructions": (
                f"Paper {index} (id {paper.paper_id}): choose the one JEL top-level "
                "section (letter) that best matches the paper's main topic and contribution."
            ),
            "choices": taxonomy.letter_choices(),
        }
        for index, paper in enumerate(papers, 1)
    ]


def stage2_questions(
    papers: list[Paper], letters: list[str], taxonomy: Taxonomy
) -> list[dict[str, object]]:
    """One choice per paper over the level-2 groups inside its stage-1 letter."""
    questions: list[dict[str, object]] = []
    for index, (paper, letter) in enumerate(zip(papers, letters, strict=True), 1):
        questions.append(
            {
                "type": "choice",
                "name": f"p{index}_group",
                "instructions": (
                    f"Paper {index} (id {paper.paper_id}): stage 1 chose section {letter} "
                    f"({taxonomy.letter_description(letter)}). Choose the single level-2 "
                    f"group under section {letter} that best matches this paper. Choose "
                    "the General or Other group only when no specific group fits."
                ),
                "choices": taxonomy.group_choices(letter),
            }
        )
    return questions


def stage3_questions(
    papers: list[Paper],
    letters: list[str],
    groups: list[str],
    taxonomy: Taxonomy,
) -> list[dict[str, object]]:
    """One choice per paper over the 3-character codes inside its stage-2 group."""
    questions: list[dict[str, object]] = []
    for index, (paper, letter, group) in enumerate(
        zip(papers, letters, groups, strict=True), 1
    ):
        questions.append(
            {
                "type": "choice",
                "name": f"p{index}_code",
                "instructions": (
                    f"Paper {index} (id {paper.paper_id}): stage 1 chose section {letter} "
                    f"({taxonomy.letter_description(letter)}) and stage 2 chose group "
                    f"{group} ({taxonomy.group_description(group)}). Choose the single most "
                    f"specific 3-character JEL code under group {group} for this paper. "
                    "Choose a General or Other code only when no specific code fits."
                ),
                "choices": taxonomy.code_choices_in_group(letter, group),
            }
        )
    return questions
