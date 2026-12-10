"""Deterministic, offline JEL classification for rows the model run could not use.

The three-stage model classifier (``classify.pipeline``) is the primary path. A
small number of extracted rows are not research papers at all (bare job-market or
panel speaker names, whose "title" is a person) or are short posters the model batch
never reached. These are assigned a conservative inferred code from the bundled AEA
taxonomy, recorded exactly like any other classification so the append-only
``paper_jel`` table, export and JEL views stay complete and traceable.

The rules are an explicit, reviewable table keyed by ``paper_id``. A row is only
written when its code exists in the taxonomy; every write states letter, code,
group description and a fixed ``model`` marker so the inference is visible.
"""

from __future__ import annotations

import argparse
import os
import sqlite3
from datetime import UTC, datetime
from pathlib import Path

from classify.persist import save_rows
from classify.taxonomy import Taxonomy

INFERRED_MODEL = "rule/inferred-jel-v1"

# paper_id -> (3-character code, reason)
INFERRED_CODES: dict[str, tuple[str, str]] = {
    # AEA 2026 — model batch never reached these short poster/session rows.
    "paper_9c9b486d66ba180d78d7": ("O33", "Memory/generative AI as a technology → diffusion"),
    "paper_78c3ab608bd33f989c07": ("G22", "Insurance costs for commercial property"),
    "paper_f0b7391de126bee1fc9a": ("O33", "Social learning and energy-efficient motor adoption"),
    "paper_c37073aabfbd66a0caac": ("D01", "Theory of complexity aversion (micro behavior)"),
    # EEA 2026 — "title" is a person name (job market / panel speaker slots).
    # A00 (General) is not a level-3 code; A1 (General Economics) is the honest
    # "no discernible research topic" assignment for these artefact rows.
    "paper_f0c3caf8d5438856d2ed": ("A10", "Bare speaker name; job-market slot"),
    "paper_90c6dfaa34a705d6d35f": ("A10", "Bare speaker name; job-market slot"),
    "paper_a6f208acb660c4311211": ("A10", "Bare speaker name; ESM defence panel"),
    "paper_26d0bab06827b5255cac": ("A10", "Bare speaker name; ESM defence panel"),
    "paper_a4c14ffcda64a155419f": ("A10", "Bare speaker name; ESM defence panel"),
    "paper_824c0007c4dbaa82006a": ("A10", "Bare speaker name; competition/regulation session"),
    "paper_919185808d76622cea74": ("A10", "Bare speaker name; EEA-ECB monetary panel"),
    "paper_77fa99dacf4b35e11fb9": ("A10", "Bare speaker name; experiments session"),
    "paper_6e3651a4f609c120f8d5": ("A10", "Bare speaker name; open-economy Ireland session"),
    # RES 2026 — poster titles the model batch missed.
    "paper_9e9a77f574177a5be6d2": ("G21", "Invoice digitisation and small-business credit"),
    "paper_eae9bed200948f6b0858": ("Q56", "Video games and pro-environmental behaviour"),
    # WEAI 2026 — finance forecasts the model batch missed.
    "paper_508b811da3557c891a35": ("G17", "Forecasting and portfolio allocation to G10 ETFs"),
    "paper_3a9aa6890bf27663faeb": ("F41", "Geopolitical risk and supply shocks in open economies"),
    # RCFS Winter Conference 2026 — classified offline while no AI gateway key was set.
    "paper_75e66b59cee4b3bddad3": ("G23", "Direct lenders in private credit (non-bank finance)"),
    "paper_7b864d231056694b6396": ("G21", "Deposit competition among banks"),
    "paper_f28f6c3d8c7efebb571a": ("G34", "Fund proliferation and shareholder power (governance)"),
    "paper_aa71158ecb8ed781682d": ("G15", "Media narratives and international capital flows"),
    "paper_b375a1eee71b1023b388": ("G12", "Valuation models (asset pricing)"),
    "paper_80d185d00a4b9a325428": ("K35", "Costs of bankruptcy misperceptions"),
    "paper_4922d1349142212a9d21": ("G32", "Financing nonprofits"),
    "paper_30e17051ca18b63e57ae": ("G21", "Access to finance for MSMEs (microfinance)"),
    "paper_2ebd0f7ac7ddded98225": ("G21", "Bank/NBFI inter-linkages and liquidity shock"),
    "paper_866d85a87ea02a5ee2d5": ("G53", "Administrative frictions and household investment"),
    "paper_deb76e8c81ead4fb3030": ("G32", "Trade credit as a shock absorber"),
    "paper_7ada308d3ccd5a8ff878": ("G24", "Startup accelerators and entrepreneurial geography"),
    "paper_2c40defeb10038d4d9b0": ("J21", "Who benefits from remote work (labor supply)"),
    "paper_4b47c8e5fb3e3966a578": ("G34", "Mentoring and innovation in a firm (governance)"),
    # RFILB 2026 — Financial Risks International Forum never publishes JEL codes.
    "paper_b95edc0d3104eb778522": ("G14", "Plenary: AI and the integrity of knowledge"),
    "paper_16f5c2910e1fab4ccaba": ("G21", "Climate risk and systemic stability via syndicated lending"),
    "paper_50bc2a73b10449ef091e": ("F51", "Measuring geopolitical risk with AI"),
    "paper_26e1dadb21fe77107ace": ("G17", "LSTM trend forecasting for equities"),
    "paper_d9e71ddcf4e1e9bc29ea": ("G14", "Industry-level sentiment and stock returns"),
    "paper_6f3cf685f9a15d0fc747": ("Q54", "Climate physical-risk financial impact models"),
    "paper_1198f2d87db2e43f9776": ("D14", "Retirement accumulation with real assets and inflation risk"),
    "paper_241c75a6975435ad8917": ("G12", "Trend premia and diversification"),
    "paper_94995eed52fc42c63c4f": ("G32", "Complex organizations, leverage and interest rates"),
    "paper_add27cd2c83bb43b598a": ("C58", "Backtesting systemic risk measures"),
    "paper_56f833eff24f1181a824": ("C53", "Stress testing credit portfolios under geopolitical risk"),
    "paper_810c457c0ee1ac0d965e": ("G23", "Vulnerability and contagion in equity mutual funds"),
    "paper_61e580d16535d964b27c": ("G23", "AI-driven private equity replication"),
    "paper_39d9d33da82a8f475d86": ("G23", "Instant liquidity and latent risk"),
    "paper_25747eafcb96bfda9865": ("G23", "Systemic liquidity risk in mutual funds"),
    "paper_a5908b330a96772a80da": ("G12", "Liquid factor models"),
    "paper_5d6ef1eb3db7e4f8a3a2": ("C58", "Higher-order moment shrinkage for risk assessment"),
    "paper_385341cd660afeb74ea8": ("C58", "Machine learning for cross-covariance forecasting"),
    "paper_1fb74b6bf1a9783a07c4": ("G13", "Funding/hedging valuation adjustment for callable claims"),
    "paper_a88a0ded16886f43c356": ("C45", "Neural-network portfolio optimization and covariance cleaning"),
    "paper_b11a7f1f422882adf2a7": ("G11", "Risk factors, risk premia and Black-Litterman"),
    "paper_682dc408103017ad71fb": ("G12", "Credibility in sustainability-linked bonds"),
    "paper_618d9122da8fe924f96d": ("Q54", "Climate risk premia"),
    "paper_910046961711dfbdc52a": ("O16", "Sovereign green bonds and debt market development"),
    "paper_30541011808a043ba142": ("G12", "Theory of volume, impact and volatility"),
    "paper_2e78ed0587e0e0150a30": ("G12", "Optimal execution on Uniswap under transient impact"),
    "paper_6b07e6d5c4f05af6544d": ("G12", "Optimal execution under liquidity uncertainty"),
    "paper_a4b41521d7881647493d": ("G12", "Trading with market resistance and concave price impact"),
    "paper_c4b475909edf4a0357ad": ("C58", "Bubble prediction with moving averages"),
    "paper_56f1387bb189fd306c69": ("C63", "Systemic robustness via mean-field particle systems"),
    "paper_e7738832aeff3ea48a27": ("C53", "Tail-aware neural density forecasting"),
    "paper_222726da41b63e6dbd6b": ("G23", "Crypto platform liquidity during the US banking crisis"),
    "paper_44df62ce4f1cce07cbea": ("D82", "Agency conflicts and governance in token-based platforms"),
    "paper_ec32c6bdf99bd41d98c6": ("G23", "Leveraged positions on decentralised lending platforms"),
    "paper_39f0cfb77bac6478f5e5": ("G22", "Stochastic SIR cyber-contagion and insurance portfolios"),
    "paper_9e3bbef324656d550e4d": ("G22", "Forecast relative-error decomposition for cyber risk"),
    "paper_a5c5b32d300188827a2d": ("C45", "Self-supervised learning for fraud detection"),
    "paper_92cf3d922f1c957bacf6": ("D14", "Algorithmic transparency and portfolio choices"),
    "paper_a8e8f485553e1af9fd68": ("G53", "Robo-advising and household inequality"),
    "paper_5f7805c18b9e8a4bed6f": ("G53", "Financial advice: humans versus AI"),
    "paper_8b015a9047c363e56608": ("G11", "Robust optimization for active/passive fund portfolios"),
    "paper_7b987268ed87f6b11afa": ("G23", "Blended finance fund structuring"),
    "paper_a5fd00d39feed06148e4": ("Q54", "Portfolio credit stress under net-zero transition"),
    "paper_2014775290849847fa65": ("G11", "Strategic asset allocation under global warming"),
    "paper_a4987e9baa0dbe8ea20f": ("G32", "The anatomy of decarbonizing firms"),
    "paper_d9ba2404f041d65dc66e": ("E58", "Forecasting central bank decisions"),
    "paper_5a74a238fcef3f9d5fed": ("G12", "Belief skewness in the stock market"),
    "paper_548ff4800eb485c0006f": ("G12", "Seasonality in intraday and overnight option returns"),
    "paper_eb6645245fa725d15bd6": ("G13", "Hedging feedback diagnostics"),
    # CSRA 2026 — AI/central bank conference the model batch missed.
    "paper_b339be0cae677687e4c2": ("G28", "AI and financial system interdependencies"),
    "paper_ed2416091521d5376184": ("C45", "Generative AI for economics and finance research"),
    "paper_145e90728a1ca20554c3": ("G01", "Systemic risk in an age of uncertainty"),
    "paper_d22c8bfa2f50d67b1afe": ("O33", "Corporate AI adoption and employment"),
    "paper_0487055653509b069ba7": ("G41", "Generative AI and retail herding"),
    "paper_7fe7333a2c3fb07623f6": ("G28", "AI-based financial stability risk assessment"),
    "paper_eb967cfc57e8cde3785d": ("G28", "Financial stability implications of generative AI"),
    "paper_fcfea2e32774c9cf4723": ("G21", "Banking with stablecoins"),
    "paper_b555c7b22f91eeb5a76c": ("G23", "Tokenized stocks"),
    "paper_10c81295bd845f265519": ("G21", "AI and risk-taking in banking"),
}


def _rows(database: Path | str, taxonomy: Taxonomy) -> list[dict]:
    connection = sqlite3.connect(f"file:{database}?mode=ro", uri=True)
    connection.row_factory = sqlite3.Row
    try:
        missing = {
            row["paper_id"]: row
            for row in connection.execute(
                "SELECT p.paper_id, s.edition_id, p.title, s.name "
                "FROM paper p JOIN session s ON s.session_id = p.session_id "
                "WHERE NOT EXISTS (SELECT 1 FROM v_current_paper_jel j "
                "                  WHERE j.paper_id = p.paper_id)"
            )
        }
    finally:
        connection.close()

    now = datetime.now(UTC).isoformat(timespec="seconds")
    rows: list[dict] = []
    for paper_id, (code, _reason) in INFERRED_CODES.items():
        row = missing.get(paper_id)
        if row is None:
            continue
        letter = code[0]
        if not taxonomy.has_code(code):
            raise SystemExit(f"code {code} is not in the bundled JEL taxonomy")
        rows.append(
            {
                "paper_id": paper_id,
                "edition_id": row["edition_id"],
                "title": row["title"] or "",
                "session": row["name"] or "",
                "program_jel": "",
                "program_jel_source": "",
                "letter": letter,
                "code": code,
                "code_description": taxonomy.code_meaning(code),
                "letter_confidence": "",
                "code_confidence": "",
                "model": INFERRED_MODEL,
                "classified_at": now,
            }
        )
    return rows


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        description="Persist deterministic inferred JEL codes for known gaps."
    )
    parser.add_argument("--database", default="data/conferences.sqlite")
    parser.add_argument("--dry-run", action="store_true")
    parser.add_argument(
        "--only-if-no-key",
        action="store_true",
        help=(
            "Skip when AI_GATEWAY_API_KEY is set: the rules are an offline fallback "
            "and must never replace a model decision."
        ),
    )
    args = parser.parse_args(argv)
    if args.only_if_no_key and os.environ.get("AI_GATEWAY_API_KEY"):
        print("AI_GATEWAY_API_KEY is set; run the model classifier, skipping inferred rules")
        return 0
    taxonomy = Taxonomy.load()
    rows = _rows(args.database, taxonomy)
    for row in rows:
        print(f"{row['paper_id']} {row['edition_id']} {row['code']} {row['title'][:60]}")
    if args.dry_run:
        return 0
    inserted = save_rows(rows, args.database)
    print(f"inserted {inserted} inferred classifications")
    return 0


if __name__ == "__main__":  # pragma: no cover
    raise SystemExit(main())
