"""Owner-supplied PDF ingestion keeps both an immutable and a readable copy."""
from __future__ import annotations

import json
from pathlib import Path

from collect.archive import save_program_pdf, sha256_bytes
from collect.ingest import ingest_program_pdf

PDF = b"%PDF-1.4\n" + b"x" * 3000 + b"\n%%EOF\n"


def test_save_program_pdf_keeps_readable_copy_and_is_idempotent(tmp_path: Path):
    url = "https://example.test/files/Programme%20A.pdf"
    first = save_program_pdf("eep-2026", PDF, url, programs_root=tmp_path)
    assert first == tmp_path / "eep-2026" / "Programme A.pdf"
    assert first.read_bytes() == PDF

    meta = json.loads((tmp_path / "eep-2026" / "Programme A.pdf.meta.json").read_text())
    assert meta["sha256"] == sha256_bytes(PDF)
    assert meta["source_url"] == url

    second = save_program_pdf("eep-2026", PDF, url, programs_root=tmp_path)
    assert second == first
    assert len(list((tmp_path / "eep-2026").glob("*.pdf"))) == 1


def test_save_program_pdf_ignores_non_pdf(tmp_path: Path):
    assert save_program_pdf("x-2026", b"<html>not a pdf</html>", "https://x/p", programs_root=tmp_path) is None


def test_ingest_program_pdf_archives_raw_and_readable(tmp_path: Path):
    source = tmp_path / "source.pdf"
    source.write_bytes(PDF)
    info = ingest_program_pdf(
        "mofir-2026",
        source,
        raw_root=tmp_path / "raw",
        programs_root=tmp_path / "programs",
        source_url="https://cepr.org/files/mofir.pdf",
        name="mofir.pdf",
    )
    raw = Path(info["raw_path"])
    assert raw.is_file() and raw.read_bytes() == PDF and raw.suffix == ".pdf"
    assert (raw.parent / f"{raw.stem}.meta.json").is_file()

    program = Path(info["program_path"])
    assert program == tmp_path / "programs" / "mofir-2026" / "mofir.pdf"
    assert program.read_bytes() == PDF
    assert info["sha256"] == sha256_bytes(PDF)


def test_ingest_rejects_non_pdf(tmp_path: Path):
    source = tmp_path / "not.pdf"
    source.write_bytes(b"hello")
    try:
        ingest_program_pdf(
            "x-2026", source, raw_root=tmp_path / "raw", programs_root=tmp_path / "programs"
        )
    except ValueError as exc:
        assert "not a PDF" in str(exc)
    else:  # pragma: no cover
        raise AssertionError("expected ValueError")


def test_ingest_cli(tmp_path: Path, capsys):
    from collect import ingest as ingest_mod

    source = tmp_path / "prog.pdf"
    source.write_bytes(PDF)
    code = ingest_mod.main(
        [
            "--edition", "mofir-2026",
            "--pdf", str(source),
            "--raw-root", str(tmp_path / "raw"),
            "--programs-root", str(tmp_path / "programs"),
        ]
    )
    assert code == 0
    payload = json.loads(capsys.readouterr().out)
    assert payload["edition_id"] == "mofir-2026"
    assert payload["program_path"].endswith("prog.pdf")
    assert payload["source_url"].startswith("file://")
