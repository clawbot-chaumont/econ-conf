import json
import tempfile
import unittest
from pathlib import Path

from econ_conf.pipeline.stages import parse_document, normalize_document, stage_run
from econ_conf.utils.schema import validate_v2


class StageAndIdTests(unittest.TestCase):
    registry = {
        "name": "Test Conference",
        "short_name": "TEST",
        "year": 2026,
        "website": "https://example.test",
        "folder": "test2026",
    }

    def test_ids_are_deterministic_and_link_authors(self):
        raw = {
            "conference": {"name": "Test Conference", "short_name": "wrong", "year": 1900},
            "sessions": [{"title": "Session", "papers": [{"title": "Paper", "authors": ["Ada Lovelace"]}]}],
            "participants": [{"name": "Ada Lovelace", "institution": "MIT"}],
        }
        first = normalize_document(parse_document(raw, self.registry))
        second = normalize_document(parse_document(raw, self.registry))
        self.assertEqual(first["conference"]["conference_id"], second["conference"]["conference_id"])
        self.assertEqual(first["sessions"][0]["session_id"], second["sessions"][0]["session_id"])
        self.assertEqual(first["sessions"][0]["papers"][0]["paper_id"], second["sessions"][0]["papers"][0]["paper_id"])
        self.assertEqual(first["participants"][0]["person_id"], second["participants"][0]["person_id"])
        self.assertEqual(first["conference"]["short_name"], "TEST")
        paper = first["sessions"][0]["papers"][0]
        person = first["participants"][0]
        self.assertEqual(paper["author_ids"], [person["person_id"]])
        self.assertEqual(validate_v2(first, require_ids=True), [])

    def test_stage_run_writes_all_stages(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            output = root / "data.json"
            output.write_text(json.dumps({
                "conference": {"name": "Test Conference"},
                "sessions": [{"session_title": "S", "papers": [{"title": "P", "authors": []}]}],
                "participants": [],
            }))
            result = stage_run(output, "run-1", self.registry)
            self.assertEqual(result["status"], "published")
            self.assertTrue((root / "raw/run-1/source.json").exists())
            self.assertTrue((root / "parsed/run-1/data.json").exists())
            self.assertTrue((root / "normalized/data.json").exists())
            self.assertTrue((root / "published/data.json").exists())
            published = json.loads((root / "published/data.json").read_text())
            self.assertTrue(published["sessions"][0]["session_id"])


if __name__ == "__main__":
    unittest.main()
