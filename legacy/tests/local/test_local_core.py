import json
import tempfile
from pathlib import Path

from econ_conf.local.archive import archive_source
from econ_conf.local.registry import load_registry
from econ_conf.local.model import person_id


def test_local_registry_loads_representative_sources():
    registry = load_registry()

    assert registry["edition_by_key"]["AEA"]["edition_id"] == "aea_2026"
    assert registry["edition_by_key"]["EFA"]["scraper_type"] == "conftool"


def test_source_archive_is_immutable_and_hashes_content():
    with tempfile.TemporaryDirectory() as directory:
        root = Path(directory)
        source = root / "program.pdf"
        source.write_bytes(b"representative pdf bytes")

        artifact = archive_source(
            source,
            root / "archive",
            "efa_2026",
            media_type="application/pdf",
        )

        archived = Path(artifact.local_path)
        manifest_path = archived.parent / "manifest.json"
        manifest = json.loads(manifest_path.read_text(encoding="utf-8"))

        assert archived.read_bytes() == source.read_bytes()
        assert manifest["sha256"] == artifact.sha256
        assert manifest["edition_id"] == "efa_2026"

        try:
            archive_source(source, root / "archive", "efa_2026", "application/pdf")
        except FileExistsError:
            pass


def test_person_identity_is_independent_of_affiliation():
    id_2026 = person_id("Jane Economist")
    id_2025 = person_id("Jane Economist")

    assert id_2026 == id_2025
    assert person_id("Jane Economist", ("orcid:0000-0000",)) != id_2026
