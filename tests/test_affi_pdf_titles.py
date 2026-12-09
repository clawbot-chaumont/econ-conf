"""AFFI 2026 PDF program: wrapped titles are joined across table rows.

The programme is a borderless 4-column table whose wrapped titles interleave, in
y-order, with the speaker/author/discussant cells of the same row. The parser must
recover each paper's complete title, not just its first physical line. These
regressions pin the titles that were previously truncated at a colon or a line
break (e.g. "Tales that Cost:", "Liquidity transfer through trade credit: The",
"Does the gender gap in").
"""
from __future__ import annotations

import importlib.util
import re
from pathlib import Path

import pytest

pytest.importorskip("fitz")

PROJECT = Path(__file__).resolve().parents[1]
PARSER = PROJECT / "data" / "conferences" / "affi2026" / "parser_affi.py"
PROGRAM_DIR = PROJECT / "data" / "raw" / "affi-2026"


def _load_parser():
    spec = importlib.util.spec_from_file_location("parser_affi", PARSER)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def _program_pdf():
    pdfs = sorted(PROGRAM_DIR.glob("*.pdf"))
    if not pdfs:
        pytest.skip("AFFI 2026 program PDF is not archived")
    return pdfs[0]


@pytest.fixture(scope="module")
def titles():
    module = _load_parser()
    sessions = module.parse_affi_pdf(str(_program_pdf()))
    return [paper["title"] for session in sessions for paper in session["papers"]]


def test_named_titles_are_complete(titles):
    joined = "\n".join(titles)
    assert "Tales that Cost: Folklore and Bank Loan Spreads" in joined
    assert (
        "Liquidity transfer through trade credit: "
        "The case of the pandemic shock in France" in joined
    )
    assert (
        "Does the gender gap in financial literacy decrease over time?" in joined
    )


def test_no_title_is_truncated(titles):
    # A title must not end on a colon/comma/ampersand or a dangling connector word.
    dangling = re.compile(r"[:,&]$|\b(The|of|and|in|to|for|by|the)$")
    truncated = [t for t in titles if dangling.search(t.strip())]
    assert truncated == []


def test_titles_are_not_glued(titles):
    # Two papers glued together typically repeat a terminal question mark.
    assert [t for t in titles if t.count("?") > 1] == []


def test_expected_paper_count(titles):
    # The program lists 126 papers plus one presenter-less "I don't know" row.
    assert len(titles) == 127
