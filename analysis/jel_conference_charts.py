"""Render JEL composition charts per conference edition.

Two figures are written to ``data/analysis``:

* ``jel_level1_by_conference.png`` -- stacked vertical bars, one bar per
  conference, decomposed by JEL level-1 section letter.
* ``jel_level2_top3_by_conference.png`` -- horizontal stacked bars with each
  conference's three most frequent JEL level-2 groups (letter + first digit).

The legend carries the JEL meaning for every code that appears.

Example::

    python analysis/jel_conference_charts.py
"""
from __future__ import annotations

import argparse
import csv
import json
from collections import Counter, defaultdict
from pathlib import Path

import matplotlib

matplotlib.use("Agg")
import matplotlib.pyplot as plt
import yaml
from matplotlib.patches import Patch

ROOT = Path(__file__).resolve().parents[1]
DEFAULT_CLASSIFICATIONS = ROOT / "data" / "jel" / "classifications.csv"
DEFAULT_TAXONOMY = ROOT / "classify" / "data" / "jel_codes.json"
DEFAULT_REGISTRY = ROOT / "registry" / "conferences.yaml"
DEFAULT_OUT_DIR = ROOT / "data" / "analysis"


def load_conference_names(registry_path: Path) -> dict[str, str]:
    """Map series id to a short display name."""
    with registry_path.open() as handle:
        registry = yaml.safe_load(handle)
    names: dict[str, str] = {}
    for series in registry.get("series", []):
        series_id = series["id"]
        names[series_id] = series.get("short_name") or series["name"]
    return names


def edition_label(edition_id: str, names: dict[str, str]) -> str:
    series_id = edition_id.rsplit("-", 1)[0]
    return names.get(series_id, edition_id)


def load_rows(path: Path) -> list[dict[str, str]]:
    with path.open(newline="") as handle:
        return [row for row in csv.DictReader(handle) if row.get("letter")]


def level1_meanings(taxonomy: dict) -> dict[str, str]:
    return {
        letter: info["description"]
        for letter, info in taxonomy["letters"].items()
    }


def level2_meaning(taxonomy: dict, code: str) -> str:
    letter, digit = code[0], code[1]
    group = taxonomy["letters"][letter]["groups"][f"{letter}{digit}"]
    return group["description"]


def level1_chart(
    rows: list[dict[str, str]],
    labels: dict[str, str],
    meanings: dict[str, str],
    out_path: Path,
    dpi: int,
) -> None:
    counts: dict[str, Counter[str]] = defaultdict(Counter)
    for row in rows:
        counts[row["edition_id"]][row["letter"]] += 1

    editions = sorted(
        counts,
        key=lambda edition: (-sum(counts[edition].values()), labels[edition]),
    )
    letters = sorted({letter for counter in counts.values() for letter in counter})
    colors = plt.cm.tab20.colors
    color_map = {letter: colors[i % len(colors)] for i, letter in enumerate(letters)}

    totals = {edition: sum(counts[edition].values()) for edition in editions}
    fig, ax = plt.subplots(figsize=(22, 9))
    x_positions = range(len(editions))
    bottoms = [0.0] * len(editions)
    for letter in letters:
        heights = [
            100.0 * counts[edition].get(letter, 0) / totals[edition]
            for edition in editions
        ]
        ax.bar(
            x_positions,
            heights,
            bottom=bottoms,
            width=0.82,
            color=color_map[letter],
            edgecolor="white",
            linewidth=0.35,
            label=f"{letter} \u2014 {meanings[letter]}",
        )
        bottoms = [bottom + height for bottom, height in zip(bottoms, heights)]

    ax.set_xticks(list(x_positions))
    ax.set_xticklabels(
        [f"{labels[edition]} (n={totals[edition]})" for edition in editions],
        rotation=90,
        fontsize=8.5,
    )
    ax.set_ylim(0, 100)
    ax.set_ylabel("Share of papers (%)")
    ax.set_title(
        "JEL level-1 composition by conference (share of papers per section letter)",
        fontsize=15,
        pad=14,
    )
    ax.margins(x=0.01)
    ax.grid(axis="y", color="#dddddd", linewidth=0.6)
    ax.set_axisbelow(True)
    for spine in ("top", "right"):
        ax.spines[spine].set_visible(False)
    ax.legend(
        loc="upper center",
        bbox_to_anchor=(0.5, -0.20),
        ncol=4,
        frameon=False,
        fontsize=9,
        title="JEL section",
        title_fontsize=10,
    )
    fig.subplots_adjust(left=0.055, right=0.995, top=0.93, bottom=0.20)
    fig.savefig(out_path, dpi=dpi, bbox_inches="tight", facecolor="white")
    plt.close(fig)


def level2_chart(
    rows: list[dict[str, str]],
    labels: dict[str, str],
    taxonomy: dict,
    out_path: Path,
    dpi: int,
) -> None:
    counts: dict[str, Counter[str]] = defaultdict(Counter)
    for row in rows:
        counts[row["edition_id"]][row["code"][:2]] += 1

    top: dict[str, list[tuple[str, int]]] = {
        edition: counter.most_common(3) for edition, counter in counts.items()
    }
    totals = {edition: sum(counts[edition].values()) for edition in counts}
    editions = sorted(
        counts,
        key=lambda edition: (-totals[edition], labels[edition]),
    )
    codes = sorted({code for items in top.values() for code, _ in items})
    palette = list(plt.cm.tab20.colors) + list(plt.cm.tab20b.colors)
    color_map = {code: palette[i % len(palette)] for i, code in enumerate(codes)}
    other_color = "#b8b8b8"

    fig, ax = plt.subplots(figsize=(18, 15))
    y_positions = list(range(len(editions)))
    lefts = [0.0] * len(editions)
    for rank in range(3):
        widths: list[float] = []
        rank_codes: list[str | None] = []
        for edition in editions:
            items = top[edition]
            if rank < len(items):
                code, value = items[rank]
                share = 100.0 * value / totals[edition]
            else:
                code, share = None, 0.0
            rank_codes.append(code)
            widths.append(share)
        for index, edition in enumerate(editions):
            code = rank_codes[index]
            width = widths[index]
            if not width:
                continue
            ax.barh(
                y_positions[index],
                width,
                left=lefts[index],
                height=0.72,
                color=color_map[code],
                edgecolor="white",
                linewidth=0.4,
            )
            if width >= 6:
                ax.text(
                    lefts[index] + width / 2,
                    y_positions[index],
                    code,
                    ha="center",
                    va="center",
                    fontsize=6.5,
                    color="#1a1a1a",
                )
        lefts = [left + width for left, width in zip(lefts, widths)]

    other_widths = [100.0 - left for left in lefts]
    for index, width in enumerate(other_widths):
        if width <= 0:
            continue
        ax.barh(
            y_positions[index],
            width,
            left=lefts[index],
            height=0.72,
            color=other_color,
            edgecolor="white",
            linewidth=0.4,
        )
        if width >= 6:
            ax.text(
                lefts[index] + width / 2,
                y_positions[index],
                "Other",
                ha="center",
                va="center",
                fontsize=6.5,
                color="#333333",
            )

    ax.set_yticks(y_positions)
    ax.set_yticklabels(
        [f"{labels[edition]} (n={totals[edition]})" for edition in editions],
        fontsize=8.5,
    )
    ax.invert_yaxis()
    ax.set_xlim(0, 100)
    ax.set_xlabel("Share of papers (%)")
    ax.set_title(
        "Top 3 JEL level-2 groups by conference, remainder as Other "
        "(letter + first digit)",
        fontsize=15,
        pad=14,
    )
    ax.grid(axis="x", color="#dddddd", linewidth=0.6)
    ax.set_axisbelow(True)
    for spine in ("top", "right"):
        ax.spines[spine].set_visible(False)
    handles = [
        Patch(
            facecolor=color_map[code],
            edgecolor="white",
            label=f"{code} \u2014 {level2_meaning(taxonomy, code)}",
        )
        for code in codes
    ]
    handles.append(
        Patch(
            facecolor=other_color,
            edgecolor="white",
            label="Other \u2014 remaining level-2 groups",
        )
    )
    ax.legend(
        handles=handles,
        loc="upper left",
        bbox_to_anchor=(1.01, 1.0),
        frameon=False,
        fontsize=8.5,
        title="JEL group",
        title_fontsize=10,
    )
    fig.subplots_adjust(left=0.09, right=0.68, top=0.95, bottom=0.05)
    fig.savefig(out_path, dpi=dpi, bbox_inches="tight", facecolor="white")
    plt.close(fig)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--classifications", type=Path, default=DEFAULT_CLASSIFICATIONS)
    parser.add_argument("--taxonomy", type=Path, default=DEFAULT_TAXONOMY)
    parser.add_argument("--registry", type=Path, default=DEFAULT_REGISTRY)
    parser.add_argument("--out-dir", type=Path, default=DEFAULT_OUT_DIR)
    parser.add_argument("--dpi", type=int, default=200)
    args = parser.parse_args()

    rows = load_rows(args.classifications)
    with args.taxonomy.open() as handle:
        taxonomy = json.load(handle)
    name_map = load_conference_names(args.registry)
    labels = {
        edition: edition_label(edition, name_map)
        for edition in sorted({row["edition_id"] for row in rows})
    }

    args.out_dir.mkdir(parents=True, exist_ok=True)
    level1_path = args.out_dir / "jel_level1_by_conference.png"
    level2_path = args.out_dir / "jel_level2_top3_by_conference.png"
    level1_chart(rows, labels, level1_meanings(taxonomy), level1_path, args.dpi)
    level2_chart(rows, labels, taxonomy, level2_path, args.dpi)
    print(level1_path)
    print(level2_path)


if __name__ == "__main__":
    main()
