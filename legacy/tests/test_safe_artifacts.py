import json
import tempfile
import unittest
from pathlib import Path

from econ_conf.pipeline.safe_artifacts import capture_run


class SafeArtifactTests(unittest.TestCase):
    def test_bad_export_keeps_previous_and_is_snapshotted(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            output = root / "data.json"
            previous = {
                "conference": {"name": "Test", "short_name": "T", "year": 2026},
                "sessions": [{"session_title": "S", "papers": [{"title": "P", "authors": []}]}],
                "participants": [{"name": "A"}],
            }
            output.write_text(json.dumps({"conference": previous["conference"], "sessions": [], "participants": []}))

            result = capture_run(output, True, "T", previous=previous)

            self.assertEqual(result["status"], "rejected")
            self.assertEqual(json.loads(output.read_text()), previous)
            run_dir = root / "raw" / result["run_id"]
            self.assertTrue((run_dir / "source.json").exists())
            self.assertTrue((run_dir / "manifest.json").exists())

    def test_valid_export_is_published_and_best_candidate_kept(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            output = root / "data.json"
            data = {
                "conference": {"name": "Test", "short_name": "T", "year": 2026},
                "sessions": [{"session_title": "S", "papers": [{"title": "P", "authors": []}]}],
                "participants": [{"name": "A"}],
            }
            output.write_text(json.dumps(data))

            result = capture_run(output, True, "T")

            self.assertEqual(result["status"], "published")
            self.assertEqual(json.loads((root / "candidates" / "best.json").read_text()), data)


if __name__ == "__main__":
    unittest.main()
