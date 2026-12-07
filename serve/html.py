"""Deterministic static HTML pages for the CDN (no template engine dependency)."""
from __future__ import annotations

import html as html_lib
from pathlib import Path

CSS = """
:root { color-scheme: light; --ink:#10233a; --muted:#5b6b7c; --line:#e3e8ee;
        --accent:#1f6feb; --bg:#fbfcfe; --policy:#8a4fd8; }
* { box-sizing: border-box; }
body { margin:0; font:15px/1.5 -apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif;
       color:var(--ink); background:var(--bg); }
header { border-bottom:1px solid var(--line); background:#fff; }
header .wrap { display:flex; gap:18px; align-items:baseline; padding:14px 20px; }
header a { color:var(--ink); text-decoration:none; font-weight:600; }
header nav a { font-weight:400; color:var(--muted); }
.wrap { max-width:1040px; margin:0 auto; padding:22px 20px 60px; }
h1 { font-size:26px; margin:6px 0 4px; }
h2 { font-size:18px; margin:28px 0 10px; }
p.lead { color:var(--muted); margin-top:0; }
table { width:100%; border-collapse:collapse; font-size:14px; }
th,td { text-align:left; padding:7px 8px; border-bottom:1px solid var(--line); }
th { color:var(--muted); font-weight:600; }
td.num, th.num { text-align:right; font-variant-numeric:tabular-nums; }
.bar { height:10px; background:var(--accent); border-radius:5px; }
.bar.policy { background:var(--policy); }
.grid { display:grid; grid-template-columns:repeat(auto-fill,minmax(240px,1fr)); gap:14px; }
.card { border:1px solid var(--line); border-radius:10px; padding:14px 16px; background:#fff; }
.card a { color:var(--accent); text-decoration:none; }
.muted { color:var(--muted); }
.tag { display:inline-block; font-size:12px; padding:1px 7px; border-radius:10px;
       background:#eef3fb; color:var(--accent); margin:0 4px 4px 0; }
footer { color:var(--muted); font-size:13px; margin-top:40px; }
""".strip()


def esc(value) -> str:
    return html_lib.escape("" if value is None else str(value))


def pct(share: float) -> str:
    return f"{share * 100:.1f}%"


def page(title: str, body: str, *, prefix: str = "") -> str:
    return (
        "<!doctype html>\n<html lang=\"en\">\n<head>\n<meta charset=\"utf-8\">\n"
        f"<meta name=\"viewport\" content=\"width=device-width, initial-scale=1\">\n"
        f"<title>{esc(title)}</title>\n<style>{CSS}</style>\n</head>\n<body>\n"
        f"<header><div class=\"wrap\"><a href=\"{prefix}index.html\">Econ conferences</a>"
        f"<nav><a href=\"{prefix}conferences/index.html\">Conferences</a></nav>"
        "<nav><a href=\"{prefix}institutions/index.html\">Institutions</a></nav></div></header>\n".replace(
            "{prefix}", prefix
        )
        + f"<main class=\"wrap\">\n{body}\n</main>\n"
        "<footer>Built from the archived conference programmes. Affiliations are matched "
        "to ROR; only approved matches are shown.</footer>\n</body>\n</html>\n"
    )


def _bar_table(rows: list[dict], label_key: str, count_key: str, share_key: str) -> str:
    if not rows:
        return "<p class=\"muted\">No classified papers.</p>"
    output = [
        (
            "<table><thead><tr><th>Code</th><th class=\"num\">Papers</th>"
            "<th class=\"num\">Share</th><th></th></tr></thead><tbody>"
        )
    ]
    for row in rows:
        width = max(1, round(row[share_key] * 100))
        output.append(
            f"<tr><td>{esc(row[label_key])}</td><td class=\"num\">{row[count_key]}</td>"
            f"<td class=\"num\">{pct(row[share_key])}</td>"
            f"<td><div class=\"bar\" style=\"width:{width}%\"></div></td></tr>"
        )
    output.append("</tbody></table>")
    return "".join(output)


def write_site(
    out_dir: Path,
    *,
    baseline: dict,
    institutions: dict[str, dict],
    conferences: dict[str, dict],
    similar: dict[str, list[dict]],
    deadlines: list[dict],
    papers: list,
    institutions_raw: dict,
    written: list[Path],
) -> None:
    def write(relative: str, text: str) -> None:
        path = out_dir / relative
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(text, encoding="utf-8")
        written.append(path)

    write("index.html", page("Economics conference presentations", _home(deadlines, baseline)))
    write("institutions/index.html", page(
        "Institutions", _institution_index(institutions), prefix="../"
    ))
    for institution_id, summary in institutions.items():
        write(
            f"institution/{institution_id}.html",
            page(summary["canonical_name"], _institution(summary, institutions_raw), prefix="../"),
        )
    write("conferences/index.html", page(
        "Conferences", _conference_index(conferences), prefix="../"
    ))
    for edition_id, summary in conferences.items():
        write(
            f"conference/{edition_id}.html",
            page(
                f"{summary['short_name'] or summary['series_name']} {summary['year']}",
                _conference(summary, similar.get(edition_id, []), conferences),
                prefix="../",
            ),
        )
    labels = baseline["level2_labels"]
    for letter_row in baseline["level1"]:
        letter = letter_row["letter"]
        write(
            f"jel/{letter}.html",
            page(f"JEL {letter}", _jel(letter, baseline), prefix="../"),
        )
    for level2_code in labels:
        if len(level2_code) == 2 and level2_code[1].isdigit():
            write(
                f"jel/{level2_code}.html",
                page(f"JEL {level2_code}", _jel(level2_code, baseline), prefix="../"),
            )


def _home(deadlines: list[dict], baseline: dict) -> str:
    rows = []
    for row in deadlines:
        top_jel = " ".join(f"<span class=\"tag\">{esc(code)}</span>" for code in row["top_jel"])
        rows.append(
            f"<tr><td><a href=\"conference/{esc(row['edition_id'])}.html\">"
            f"{esc(row['short_name'] or row['series_name'])} {row['year']}</a></td>"
            f"<td>{esc(row['city'] or '')} {esc(row['country'] or '')}</td>"
            f"<td class=\"num\">{row['papers']}</td>"
            f"<td class=\"num\">{pct(row['percent_policy'])}</td>"
            f"<td>{top_jel}</td></tr>"
        )
    return (
        "<h1>Which institutions present economics research, where?</h1>"
        "<p class=\"lead\">Papers and affiliations extracted from archived conference "
        "programmes, matched to ROR institutions and classified by JEL.</p>"
        "<h2>Editions</h2><table><thead><tr><th>Conference</th><th>Place</th>"
        "<th class=\"num\">Papers</th><th class=\"num\">Policy/central bank</th><th>Top JEL</th>"
        "</tr></thead><tbody>" + "".join(rows) + "</tbody></table>"
        "<h2>Global JEL baseline</h2>"
        + _bar_table(baseline["level1"], "letter", "papers", "share")
    )


def _institution_index(institutions: dict[str, dict]) -> str:
    ordered = sorted(institutions.values(), key=lambda s: (-s["papers"], s["canonical_name"]))
    rows = [
        f"<tr><td><a href=\"../institution/{esc(s['institution_id'])}.html\">"
        f"{esc(s['canonical_name'])}</a></td><td class=\"num\">{s['papers']}</td>"
        f"<td class=\"num\">{s['conferences']}</td></tr>"
        for s in ordered[:200]
    ]
    return (
        "<h1>Institutions</h1><p class=\"lead\">Top institutions by number of papers.</p>"
        "<table><thead><tr><th>Institution</th><th class=\"num\">Papers</th>"
        "<th class=\"num\">Conferences</th></tr></thead><tbody>"
        + "".join(rows)
        + "</tbody></table>"
    )


def _institution(summary: dict, institutions_raw: dict) -> str:
    confs = [
        f"<tr><td>{esc(row['series_id'])}</td><td class=\"num\">{row['papers']}</td>"
        f"<td class=\"num\">{pct(row['share_of_institution'])}</td></tr>"
        for row in summary["top_conferences"][:10]
    ]
    tags = " ".join(f"<span class=\"tag\">{esc(item['code'])}</span>"
                    for item in summary["jel_level1"])
    kind = "policy / central bank" if summary["is_policy"] else "academic"
    return (
        f"<h1>{esc(summary['canonical_name'])}</h1>"
        f"<p class=\"lead\">{kind} · {esc(summary['ror_status'])}"
        f"{' · ' + esc(summary['ror_id']) if summary['ror_id'] else ''}</p>"
        "<div class=\"grid\">"
        f"<div class=\"card\"><div class=\"muted\">Papers</div><div>{summary['papers']}</div></div>"
        f"<div class=\"card\"><div class=\"muted\">Author appearances</div>"
        f"<div>{summary['appearances']}</div></div>"
        f"<div class=\"card\"><div class=\"muted\">Conferences</div>"
        f"<div>{summary['conferences']}</div></div></div>"
        "<h2>Top conferences</h2><table><thead><tr><th>Series</th>"
        "<th class=\"num\">Papers</th><th class=\"num\">Share of output</th></tr></thead><tbody>"
        + "".join(confs)
        + "</tbody></table>"
        "<h2>JEL profile (level 1)</h2><p>" + tags + "</p>"
        + _bar_table(summary["jel_level1"], "code", "papers", "share")
    )



def _conference_index(conferences: dict[str, dict]) -> str:
    ordered = sorted(conferences.values(), key=lambda s: (s["edition_id"]))
    rows = [
        f"<tr><td><a href=\"../conference/{esc(s['edition_id'])}.html\">"
        f"{esc(s['short_name'] or s['series_name'])} {s['year']}</a></td>"
        f"<td class=\"num\">{s['papers']}</td><td class=\"num\">{s['institutions']}</td>"
        f"<td class=\"num\">{pct(s['policy_share'])}</td></tr>"
        for s in ordered
    ]
    return (
        "<h1>Conferences</h1><table><thead><tr><th>Edition</th>"
        "<th class=\"num\">Papers</th><th class=\"num\">Institutions</th>"
        "<th class=\"num\">Policy share</th></tr></thead><tbody>"
        + "".join(rows)
        + "</tbody></table>"
    )


def policy_tag(is_policy: bool) -> str:
    return "<span class=\"tag\">policy</span>" if is_policy else ""


def _conference(summary: dict, similar: list[dict], conferences: dict[str, dict]) -> str:
    top = [
        f"<tr><td>{esc(row['canonical_name'])}</td><td class=\"num\">{row['papers']}</td>"
        f"<td class=\"num\">{pct(row['share'])}</td>"
        f"<td>{policy_tag(row['is_policy'])}</td></tr>"
        for row in summary["top_institutions"]
    ]
    similar_html = " ".join(
        f"<a class=\"tag\" href=\"{esc(item['edition_id'])}.html\">"
        f"{esc(conferences[item['edition_id']]['short_name'] or item['edition_id'])} "
        f"(cos {item['cosine']:.2f})</a>"
        for item in similar
        if item["edition_id"] in conferences
    ) or "<span class=\"muted\">n/a</span>"
    return (
        f"<h1>{esc(summary['short_name'] or summary['series_name'])} {summary['year']}</h1>"
        f"<p class=\"lead\">{esc(summary['city'] or '')} {esc(summary['country'] or '')} · "
        f"{esc(summary['status'])}</p>"
        "<div class=\"grid\">"
        f"<div class=\"card\"><div class=\"muted\">Papers</div><div>{summary['papers']}</div></div>"
        f"<div class=\"card\"><div class=\"muted\">Institutions</div>"
        f"<div>{summary['institutions']}</div></div>"
        f"<div class=\"card\"><div class=\"muted\">Policy / central bank</div>"
        f"<div>{pct(summary['policy_share'])}</div></div></div>"
        f"<p class=\"muted\">Similar conferences: {similar_html}</p>"
        "<h2>Top institutions</h2><table><thead><tr><th>Institution</th>"
        "<th class=\"num\">Papers</th><th class=\"num\">Share</th><th></th></tr></thead><tbody>"
        + "".join(top)
        + "</tbody></table>"
        "<h2>JEL composition vs global baseline</h2>"
        + _bar_table(
            [
                {"code": row["letter"], "papers": row["share"], "share": abs(row["delta_vs_global"])}
                for row in summary["jel_level1_delta"]
            ],
            "code",
            "papers",
            "share",
        )
    )


def _jel(code: str, baseline: dict) -> str:
    if len(code) == 1:
        rows = [
            {"code": item["letter"], "papers": item["papers"], "share": item["share"]}
            for item in baseline["level1"]
            if item["letter"] == code
        ]
        sub = [
            {"code": item["code"], "papers": item["papers"], "share": item["share"]}
            for item in baseline["level2"]
            if item["code"].startswith(code)
        ]
        title = f"JEL {code}"
    else:
        rows = [
            {"code": item["code"], "papers": item["papers"], "share": item["share"]}
            for item in baseline["level2"]
            if item["code"] == code
        ]
        sub = []
        title = f"JEL {code}"
    label = baseline["level2_labels"].get(code, "")
    return (
        f"<h1>{esc(title)}</h1><p class=\"lead\">{esc(label)}</p>"
        + _bar_table(rows, "code", "papers", "share")
        + ("<h2>Sub-codes</h2>" + _bar_table(sub, "code", "papers", "share") if sub else "")
    )
