import unittest
from unittest.mock import patch

from scripts.run_all_scrapers import (
    ScraperPlan,
    conference_registry,
    execute,
    plans_for,
    resolve_plan,
)


class ScraperLauncherTests(unittest.TestCase):
    def test_all_registered_conferences_are_classified(self):
        plans = plans_for()
        self.assertEqual(len(plans), 47)
        self.assertEqual({plan.key for plan in plans}, set(conference_registry()))

    def test_eea_resolves_to_dedicated_scraper(self):
        plan = resolve_plan("EEA", conference_registry())
        self.assertEqual(plan.kind, "dedicated")
        self.assertTrue(plan.command[-1].endswith("data/conferences/eea2026/eea_scraper_v3.py"))

    def test_sciencesconf_uses_configured_url_and_output_directory(self):
        plan = resolve_plan("AFSE", conference_registry())
        self.assertEqual(plan.kind, "shared")
        self.assertIn("https://afse2026.sciencesconf.org/", plan.command)
        self.assertTrue(plan.command[1].endswith("econ_conf/scrapers/sciencesconf_scraper.py"))
        self.assertTrue(plan.command[-1].endswith("data/conferences/afse2026"))

    def test_conftool_prefers_explicit_conftool_url(self):
        plan = resolve_plan("IFABS", conference_registry())
        self.assertEqual(plan.kind, "shared")
        self.assertIn("https://www.conftool.com/ifabs2026-london", plan.command)
        self.assertTrue(plan.command[1].endswith("econ_conf/scrapers/conftool_scraper.py"))

    def test_utility_only_folder_is_not_auto_executed(self):
        plan = resolve_plan("IRMC", conference_registry())
        self.assertEqual(plan.kind, "missing")
        self.assertIn("scraper_type='web'", plan.reason)

    @patch("scripts.run_all_scrapers.subprocess.run")
    def test_execute_continues_and_returns_failure_for_missing_or_failed(self, run):
        run.return_value.returncode = 2
        plans = [
            ScraperPlan("OK", "ok", "dedicated", ("python", "ok.py")),
            ScraperPlan("MISSING", "missing", "missing", reason="not implemented"),
            ScraperPlan("FAIL", "fail", "dedicated", ("python", "fail.py")),
        ]

        status = execute(plans)

        self.assertEqual(status, 1)
        self.assertEqual(run.call_count, 2)


if __name__ == "__main__":
    unittest.main()
