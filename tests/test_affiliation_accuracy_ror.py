"""Hand-checked ROR accuracy fixture: ≥95% correct and zero false splits.

Requires the local ROR v2.16 CSV (gitignored). `make stage3-check` fails clearly when
it is absent; the rest of the suite still runs.
"""
from __future__ import annotations

from pathlib import Path

import pytest
import yaml

from normalize.matcher import resolve
from normalize.ror import DEFAULT_ROR_CSV, RorIndex

FIXTURE = Path(__file__).resolve().parent / "fixtures" / "affiliation_accuracy.yaml"


@pytest.mark.skipif(
    not DEFAULT_ROR_CSV.is_file(),
    reason=f"local ROR snapshot missing at {DEFAULT_ROR_CSV}",
)
def test_affiliation_accuracy_and_zero_false_splits():
    index = RorIndex.build()
    document = yaml.safe_load(FIXTURE.read_text(encoding="utf-8"))
    expected = document["expected"]
    correct = 0
    failures: list[str] = []
    false_splits: list[str] = []

    for raw, want in expected.items():
        resolution = resolve(raw, index)
        actual = sorted(item.name for item in resolution.institutions)
        if want == "review":
            ok = resolution.status == "review"
        elif want == "unmatched":
            ok = resolution.ror_status == "unmatched" and resolution.status == "auto"
        else:
            ok = actual == sorted(want)
            if len(actual) > len(want):
                false_splits.append(f"{raw}: {actual} split beyond {want}")
        correct += int(ok)
        if not ok:
            failures.append(f"{raw}: wanted {want}, got {resolution.status}/"
                            f"{resolution.ror_status} {actual}")

    accuracy = correct / len(expected)
    assert not false_splits, "\n".join(false_splits[:10])
    assert accuracy >= 0.95, (
        f"accuracy {accuracy:.3f} < 0.95; failures:\n" + "\n".join(failures[:20])
    )
