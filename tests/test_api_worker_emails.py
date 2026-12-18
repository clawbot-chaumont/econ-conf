"""econ-conf-api emails subscribers only to create and validate their account."""

import json
import re
from pathlib import Path

API = Path(__file__).resolve().parents[1] / "workers" / "api"
INDEX = (API / "src" / "index.ts").read_text(encoding="utf-8")


def test_no_scheduled_job():
    config = json.loads((API / "wrangler.jsonc").read_text(encoding="utf-8"))
    # An explicit empty list: a missing key would leave the deployed cron in place.
    assert config["triggers"]["crons"] == []
    assert "triggers.scheduled" not in (API / "cloudflare.config.ts").read_text(encoding="utf-8")
    assert not re.search(r"\bscheduled\s*\(", INDEX)


def test_no_reminder_route_or_bulk_sender():
    for gone in ("send-deadline-reminders", "DeadlineReminders", "sendEmailBatch", "emails/batch"):
        assert gone not in INDEX, gone


def test_only_account_and_admin_emails_remain():
    recipients = re.findall(r"await sendEmail\(env, \{\s*to: ([^,\n]+),", INDEX)
    assert sorted(recipients) == ["String(sub.email)", "admin", "email"]
