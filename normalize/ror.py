"""Offline ROR v2.16 reference index and conservative name matcher (Stage 3).

Reads the local ROR CSV snapshot (``data/raw/ror/v2.16/...csv``) once, builds a
normalized name/acronym index, and returns one decision per raw affiliation string.
No network, no ROR API, no LLM. Raw strings are never modified.

The matcher is deliberately conservative: exact canonical/alias matches are automatic;
fuzzy matches require a unique candidate above a high threshold; anything ambiguous is
returned as ``review``. The caller keeps unmatched strings as flagged local
institutions (ADR-025).
"""
from __future__ import annotations

import csv
import json
import re
import unicodedata
from dataclasses import dataclass
from difflib import SequenceMatcher
from functools import lru_cache
from pathlib import Path

DEFAULT_ROR_CSV = Path(
    "data/raw/ror/v2.16/v2.16-2026-11-19-ror-data.csv"
)
DEFAULT_ROR_JSON = DEFAULT_ROR_CSV.with_suffix(".json")
FUZZY_THRESHOLD = 0.93
FUZZY_MARGIN = 0.02

_GENERIC = {
    "university",
    "univ",
    "college",
    "school",
    "institute",
    "institut",
    "department",
    "dept",
    "faculty",
    "center",
    "centre",
    "the",
    "of",
    "for",
    "and",
    "at",
    "in",
}
_LANG_PREFIX = re.compile(r"^(?:[a-z]{2,3}|no_lang_code):\s*", re.IGNORECASE)
DEFAULT_ALIASES = Path("registry/institution_aliases.yaml")


@dataclass(frozen=True)
class RorInstitution:
    ror_id: str
    name: str
    country: str | None
    types: str | None


@dataclass(frozen=True)
class MatchDecision:
    raw: str
    status: str  # auto | review
    method: str  # exact | alias | fuzzy | none
    score: float
    candidates: tuple[RorInstitution, ...]
    normalized: str

    @property
    def institution(self) -> RorInstitution | None:
        return self.candidates[0] if self.status == "auto" and self.candidates else None


def ror_institution_id(ror_id: str) -> str:
    """Return the stable local institution id for a ROR URL."""
    suffix = ror_id.rstrip("/").rsplit("/", 1)[-1]
    return f"ror_{suffix}"


def normalize_name(value: str) -> str:
    """Normalize for matching only; display strings stay untouched."""
    text = unicodedata.normalize("NFKD", value or "")
    text = "".join(char for char in text if not unicodedata.combining(char))
    text = text.casefold().replace("&", " and ")
    text = re.sub(r"[^a-z0-9]+", " ", text)
    return re.sub(r"\s+", " ", text).strip()


_TRANSLIT = str.maketrans(
    {"ä": "ae", "ö": "oe", "ü": "ue", "Ä": "Ae", "Ö": "Oe", "Ü": "Ue", "ß": "ss"}
)


def normalize_variants(value: str) -> set[str]:
    """Return diacritic-stripped and German-transliterated lookup keys.

    ROR mixes ``Österreichische Nationalbank`` and programme spellings such as
    ``Oesterreichische Nationalbank``; both forms must reach the same key.
    """
    base = normalize_name(value)
    transliterated = normalize_name((value or "").translate(_TRANSLIT))
    return {variant for variant in (base, transliterated) if variant}


@lru_cache(maxsize=4)
def _ror_json_names(path: str, _modified_ns: int) -> dict[str, tuple[str, ...]]:
    """Load structured ``names`` from the local ROR JSON snapshot.

    The CSV flattens same-language aliases into one comma-separated string, which is
    ambiguous for names such as ``University of California, Berkeley``. The JSON
    keeps every name as its own value.
    """
    with open(path, encoding="utf-8") as stream:
        payload = json.load(stream)
    names: dict[str, tuple[str, ...]] = {}
    for record in payload:
        ror_id = record.get("id") or ""
        values = tuple(
            str(name.get("value") or "").strip()
            for name in record.get("names") or []
            if str(name.get("value") or "").strip()
        )
        if ror_id and values:
            names[ror_id] = values
    return names


def core_tokens(value: str) -> tuple[str, ...]:
    return tuple(token for token in normalize_name(value).split() if token not in _GENERIC)


def _token_match(left: str, right: str) -> bool:
    """Match inflections such as ``hungary`` / ``hungarian`` for candidate ranking."""
    if left == right:
        return True
    common = 0
    for left_char, right_char in zip(left, right):
        if left_char != right_char:
            break
        common += 1
    return common >= 4 and common >= min(len(left), len(right)) - 2


_COUNTRY_TAIL = re.compile(
    r",\s*(?:deutschland|germany|ger|usa|u\.s\.a\.?|united states(?: of america)?|"
    r"uk|united kingdom|england|scotland|france|switzerland|schweiz|suisse|"
    r"netherlands|the netherlands|the|italy|spain|portugal|belgium|austria|"
    r"canada|australia|china|hong kong|singapore|japan|india|brazil|"
    r"republic of ireland|ireland|azerbaijan|malaysia|people's republic of|"
    r"republic of|österreich|oesterreich|suisse|schweiz)\s*$",
    re.IGNORECASE,
)


def _variants(value: str) -> list[str]:
    base = re.sub(r"\s+", " ", (value or "").replace("\xa0", " ")).strip()
    variants = [base]
    current = base
    for _ in range(3):
        for candidate in (
            re.sub(r"^the\s+", "", current, flags=re.IGNORECASE),
            _COUNTRY_TAIL.sub("", current),
            re.sub(r"\s*\([^)]*\)\s*$", "", current),
            re.sub(r"\s+-\s+.*$", "", current),
        ):
            candidate = candidate.strip()
            if candidate and candidate not in variants:
                variants.append(candidate)
                current = candidate
    return variants


def _names(field: str, *, split_commas: bool = False) -> list[str]:
    names: list[str] = []
    for line in (field or "").splitlines():
        cleaned = _LANG_PREFIX.sub("", line).strip()
        if not cleaned:
            continue
        parts = cleaned.split(";")
        for part in parts:
            part = part.strip()
            if not part:
                continue
            if split_commas:
                names.extend(piece.strip() for piece in part.split(",") if piece.strip())
            else:
                names.append(part)
    return names


class RorIndex:
    """Normalized in-memory view of the local ROR snapshot."""

    def __init__(
        self,
        records: list[RorInstitution],
        exact: dict[str, set[int]],
        tokens: dict[str, set[int]],
        token_sets: list[frozenset[str]],
        short: dict[str, set[int]],
        curated_aliases: dict[str, str] | None = None,
        review_overrides: set[str] | None = None,
        place_tokens: set[str] | None = None,
        name_values: list[tuple[str, ...]] | None = None,
        name_norms: list[tuple[str, ...]] | None = None,
        country_tokens: dict[str, set[int]] | None = None,
    ) -> None:
        self.records = records
        self.exact = exact
        self.tokens = tokens
        self.token_sets = token_sets
        self.short = short
        self.curated_aliases = curated_aliases or {}
        self.review_overrides = review_overrides or set()
        self.place_tokens = place_tokens or set()
        self.display_norm = [normalize_name(record.name) for record in records]
        self.name_values = name_values or [(record.name,) for record in records]
        self.name_norms = name_norms or [
            (normalize_name(record.name),) for record in records
        ]
        self.country_tokens = country_tokens or {}

    @classmethod
    def build(
        cls,
        csv_path: str | Path = DEFAULT_ROR_CSV,
        aliases_path: str | Path | None = DEFAULT_ALIASES,
        json_path: str | Path | None = None,
    ) -> RorIndex:
        path = Path(csv_path)
        if not path.is_file():
            raise FileNotFoundError(
                f"ROR snapshot not found at {path}; copy the local ROR v2.16 CSV"
            )
        records: list[RorInstitution] = []
        exact: dict[str, set[int]] = {}
        tokens: dict[str, set[int]] = {}
        token_sets: list[frozenset[str]] = []
        short: dict[str, set[int]] = {}
        place_tokens: set[str] = set()
        name_values: list[tuple[str, ...]] = []
        name_norms: list[tuple[str, ...]] = []
        country_tokens: dict[str, set[int]] = {}
        json_file = (
            Path(json_path) if json_path is not None else path.with_suffix(".json")
        )
        json_names = (
            _ror_json_names(str(json_file), json_file.stat().st_mtime_ns)
            if json_file.is_file()
            else {}
        )

        def _add_place(value: str | None) -> None:
            normalized = normalize_name(value or "")
            if normalized and " " not in normalized and len(normalized) >= 3:
                place_tokens.add(normalized)

        with path.open(newline="", encoding="utf-8") as stream:
            for row in csv.DictReader(stream):
                if (row.get("status") or "").lower() != "active":
                    continue
                ror_id = row.get("id") or ""
                name = (row.get("names.types.ror_display") or "").strip()
                if not ror_id or not name:
                    continue
                record = RorInstitution(
                    ror_id=ror_id,
                    name=name,
                    country=(row.get("locations.geonames_details.country_name") or None),
                    types=(row.get("types") or None),
                )
                _add_place(row.get("locations.geonames_details.country_name"))
                _add_place(row.get("locations.geonames_details.country_subdivision_name"))
                _add_place(row.get("locations.geonames_details.name"))
                index = len(records)
                records.append(record)
                if record.country:
                    for country_key in normalize_variants(record.country):
                        country_tokens.setdefault(country_key, set()).add(index)
                names = {name}
                json_record_names = json_names.get(ror_id, ())
                if json_record_names:
                    names.update(json_record_names)
                else:
                    names.update(_names(row.get("names.types.label") or ""))
                    names.update(_names(row.get("names.types.alias") or ""))
                    names.update(
                        _names(row.get("names.types.acronym") or "", split_commas=True)
                    )
                keys: set[str] = set()
                for candidate in names:
                    keys.update(normalize_variants(candidate))
                for key in keys:
                    exact.setdefault(key, set()).add(index)
                    if key.startswith("the "):
                        exact.setdefault(key[4:], set()).add(index)
                core = core_tokens(name)
                if core and len(core[0]) >= 3:
                    short.setdefault(core[0], set()).add(index)
                token_set = frozenset(core)
                for alias in names:
                    for variant in normalize_variants(alias):
                        token_set |= frozenset(core_tokens(variant))
                token_sets.append(frozenset(token_set))
                for token in token_set:
                    tokens.setdefault(token, set()).add(index)
                name_values.append(tuple(sorted(names)))
                name_norms.append(
                    tuple(
                        sorted(
                            {
                                variant
                                for candidate in names
                                for variant in normalize_variants(candidate)
                            }
                        )
                    )
                )
        index = cls(
            records,
            exact,
            tokens,
            token_sets,
            short,
            {},
            set(),
            place_tokens,
            name_values=name_values,
            name_norms=name_norms,
            country_tokens=country_tokens,
        )
        if aliases_path is not None:
            index._apply_aliases(Path(aliases_path))
        return index

    def _apply_aliases(self, path: Path) -> None:
        """Apply a small human-curated override for ambiguous acronyms (ROR-based)."""
        if not path.is_file():
            return
        import yaml

        document = yaml.safe_load(path.read_text(encoding="utf-8")) or {}
        by_ror = {record.ror_id: index for index, record in enumerate(self.records)}
        for alias, ror_id in (document.get("aliases") or {}).items():
            index = by_ror.get(ror_id)
            if index is None:
                continue
            self.curated_aliases[str(alias).strip()] = ror_id
            for key in normalize_variants(str(alias)):
                self.exact[key] = {index}
        for raw in document.get("review_overrides") or []:
            key = normalize_name(str(raw))
            if key:
                self.review_overrides.add(key)

    def curated_record(self, raw: str) -> RorInstitution | None:
        """Return the curated-alias target for ``raw`` (owner-confirmed mapping)."""
        alias = str(raw).strip()
        ror_id = self.curated_aliases.get(alias)
        if ror_id is None:
            return None
        for record in self.records:
            if record.ror_id == ror_id:
                return record
        return None

    def match(self, raw: str) -> MatchDecision:
        normalized = normalize_name(raw)
        exact_indices: set[int] = set()
        for variant in _variants(raw):
            for key in normalize_variants(variant):
                exact_indices |= self.exact.get(key, set())
        if len(exact_indices) == 1:
            record = self.records[next(iter(exact_indices))]
            return MatchDecision(raw, "auto", "exact", 1.0, (record,), normalized)
        if len(exact_indices) > 1:
            return MatchDecision(
                raw, "review", "exact", 1.0,
                tuple(self.records[index] for index in sorted(exact_indices)), normalized,
            )

        raw_core = core_tokens(raw)
        if len(raw_core) == 1 and len(raw_core[0]) >= 3:
            short = self.short.get(raw_core[0], set())
            if len(short) == 1:
                record = self.records[next(iter(short))]
                return MatchDecision(raw, "auto", "alias", 0.98, (record,), normalized)
            if len(short) > 1:
                parent_key = f"{raw_core[0]} university"
                parents = [
                    index for index in short
                    if self.display_norm[index] == parent_key
                ]
                if len(parents) == 1:
                    record = self.records[parents[0]]
                    return MatchDecision(
                        raw, "auto", "alias", 0.99, (record,), normalized
                    )
                return MatchDecision(
                    raw, "review", "alias", 0.98,
                    tuple(self.records[index] for index in sorted(short)), normalized,
                )

        raw_tokens = frozenset(raw_core)
        if not raw_tokens:
            return MatchDecision(raw, "review", "none", 0.0, (), normalized)
        candidate_ids: set[int] = set()
        for token in raw_tokens:
            candidate_ids |= self.tokens.get(token, set())
        blocked: list[tuple[float, int]] = []
        for index in candidate_ids:
            candidate_tokens = self.token_sets[index]
            if not candidate_tokens:
                continue
            overlap = len(raw_tokens & candidate_tokens)
            if not overlap:
                continue
            union = len(raw_tokens | candidate_tokens)
            blocked.append((overlap / union, index))
        # Score only the most promising blocked candidates; this keeps a full-corpus
        # run fast without changing the conservative threshold.
        blocked.sort(reverse=True)
        scored: list[tuple[float, int]] = []
        for _jaccard, index in blocked[:80]:
            ratio = SequenceMatcher(
                None, normalized, self.display_norm[index]
            ).ratio()
            if ratio >= FUZZY_THRESHOLD:
                scored.append((ratio, index))
        scored.sort(reverse=True)
        if not scored:
            return MatchDecision(raw, "review", "none", 0.0, (), normalized)
        best_score, best_index = scored[0]
        margin = best_score - scored[1][0] if len(scored) > 1 else 1.0
        if margin < FUZZY_MARGIN:
            return MatchDecision(
                raw, "review", "fuzzy", round(best_score, 4),
                tuple(self.records[index] for _score, index in scored[:5]), normalized,
            )
        return MatchDecision(
            raw, "auto", "fuzzy", round(best_score, 4),
            (self.records[best_index],), normalized,
        )

    def search(
        self, raw: str, *, limit: int = 5, min_score: float = 0.55
    ) -> list[tuple[float, RorInstitution, str]]:
        """Return scored ROR candidates using every structured name, not just display.

        This is a review aid for unmatched programme strings; it never merges.
        """
        query_variants = {
            variant
            for part in _variants(raw)
            for variant in normalize_variants(part)
        }
        raw_tokens = frozenset(core_tokens(raw))
        country_matches: set[int] = set()
        for token in raw_tokens:
            country_matches |= self.country_tokens.get(token, set())
        candidate_ids: set[int] = set(country_matches)
        if raw_tokens:
            for _count, token in sorted(
                (len(self.tokens.get(token, ())), token) for token in raw_tokens
            ):
                candidate_ids |= self.tokens.get(token, set())
                if len(candidate_ids) >= 5000:
                    break
        scored: list[tuple[int, int, float, int, str]] = []
        for index in candidate_ids:
            best_score = 0.0
            for query in query_variants:
                for norm in self.name_norms[index]:
                    ratio = SequenceMatcher(None, query, norm).ratio()
                    best_score = max(best_score, ratio)
            overlap = sum(
                1
                for token in raw_tokens
                if any(_token_match(token, candidate) for candidate in self.token_sets[index])
            )
            if best_score >= min_score or overlap >= 2:
                scored.append(
                    (
                        overlap,
                        1 if index in country_matches else 0,
                        best_score,
                        index,
                        self.records[index].name,
                    )
                )
        scored.sort(reverse=True)
        return [
            (round(score, 3), self.records[index], name)
            for _overlap, _country, score, index, name in scored[:limit]
        ]
