"""Affiliation resolution: whole-first, conservative splits, ROR or flagged local.

One raw string may resolve to several institutions (a presenter can hold two
affiliations). The representation is one ``affiliation_match`` row per resolved
institution, all preserving the same ``affiliation_raw``.

Rules:
- try the whole string against ROR first;
- if it fails, recognize a department/unit inside a parent institution via a trailing
  comma segment (``Department of Economics, University of Michigan`` -> Michigan);
- split on ``;``/`` and ``/`` & `` only when every fragment resolves automatically;
- otherwise keep the whole string as a local institution with ``ror_status='unmatched'``.
  Ambiguous ROR candidates stay ``review`` with evidence instead of a silent guess.
"""
from __future__ import annotations

import html
import re
from dataclasses import dataclass, field

from normalize.ror import MatchDecision, RorIndex, RorInstitution, normalize_name

_SPLIT = re.compile(r"\s*(?:;|\s+and\s+|\s*&\s*)\s*", re.IGNORECASE)
_SEMICOLON = re.compile(r"\s*;\s*")
_COMMA_AND = re.compile(r"\s*,\s*and\s+", re.IGNORECASE)
_AND = re.compile(r"\s+and\s+", re.IGNORECASE)
_AMP = re.compile(r"\s*&\s*")
_SLASH = re.compile(r"\s*/\s*")
_DISCIPLINE = {
    "accounting",
    "business",
    "computer science",
    "econometrics",
    "economics",
    "engineering",
    "finance",
    "history",
    "law",
    "management",
    "marketing",
    "mathematics",
    "medicine",
    "philosophy",
    "political science",
    "psychology",
    "public policy",
    "sociology",
    "statistics",
}
_ROLE_PREFIX = re.compile(
    r"^(?:deputy\s+governor|vice\s+president|chief\s+economist|senior\s+economist|"
    r"research\s+fellow|governor|president|professor|director|dr\.?)\b[\s,;:.\-]*",
    re.IGNORECASE,
)
_NUMBER_PREFIX = re.compile(r"^\s*\d+\s*[:.)]\s*")
_COUNTRY_SUFFIX = re.compile(
    r",\s*(?:U\.?S\.?A\.?|United\s+States(?:\s+of\s+America)?|Canada|"
    r"Deutschland|Germany|U\.?K\.?|United\s+Kingdom|China|Italy|France|Spain|"
    r"Netherlands|Netherland|The\s+Netherlands|Switzerland|Austria|Österreich|"
    r"Oesterreich|Belgium|Sweden|Norway|Denmark|Finland|Japan|Australia|Brazil|"
    r"India|Türkiye|Turkey|Greece|Portugal|Ireland|Israel|Mexico|Chile|Colombia|"
    r"Peru|Argentina|South\s+Africa|Saudi\s+Arabia|New\s+Zealand|"
    r"South\s+Korea|Republic\s+of\s+Korea|Singapore|Hong\s+Kong)\s*$",
    re.IGNORECASE,
)
_TAG = re.compile(r"^[A-Z]{2,}[A-Za-z ]{0,20}:\s+\S")
_UNIT_FRAGMENT = re.compile(
    r"^(?:department|dept\.?|faculty|school\s+of|college\s+of|centre\s+for|"
    r"center\s+for|institute\s+(?:of|for)|chaire)\b", re.IGNORECASE
)
_LEADING_CONJUNCTION = re.compile(r"^(?:and|&)\s+", re.IGNORECASE)
_PARENT = re.compile(r"^(?:department|dept\.?|faculty|school|college|institute|centre|center)\b",
                     re.IGNORECASE)
_UNIT_END = re.compile(
    r"\s+(?:business\s+school|school\s+of\s+.+|college|faculty|department|institute|"
    r"research\s+(?:unit|group|department|division))$",
    re.IGNORECASE,
)
_INSTITUTION_ANCHOR = re.compile(
    r"\b(?:university|universit[a-zäöü]+|college|school|institute|institut|centre|"
    r"center|faculty|department|dept|bank|banco|banca|foundation|council|academy|"
    r"polytechnic)\b",
    re.IGNORECASE,
)
_ACRONYM = re.compile(r"^[A-Z][A-Z0-9&.\- ]{1,}$")


@dataclass
class Resolution:
    raw: str
    status: str  # auto | review
    method: str  # exact | alias | fuzzy | none
    score: float
    institutions: list[RorInstitution] = field(default_factory=list)
    candidates: list[RorInstitution] = field(default_factory=list)
    ror_status: str = "unmatched"
    # Non-ROR fragments of a decomposed multi-affiliation (e.g. a private
    # employer or a consortium absent from ROR). They are kept as local
    # institutions alongside the matched ROR institutions.
    local_names: list[str] = field(default_factory=list)

    @property
    def institution(self) -> RorInstitution | None:
        return self.institutions[0] if len(self.institutions) == 1 else None


def _auto(decision: MatchDecision) -> bool:
    return decision.status == "auto" and decision.institution is not None


def _slash_separator(text: str) -> str:
    """Split ``A/B`` only when both sides look like multi-token names.

    This separates ``USI Lugano/Swiss Finance Institute`` and
    ``New York Fed/McGill University`` without breaking names such as
    ``University Witten/Herdecke``, ``UPV/EHU`` or ``n/a``.
    """
    if "/" not in text:
        return text
    parts = [part.strip() for part in _SLASH.split(text) if part.strip()]
    if len(parts) > 1 and all(" " in part for part in parts):
        return "; ".join(parts)
    return text


def _clean(raw: str) -> str:
    cleaned = html.unescape(raw or "").replace("\xa0", " ")
    cleaned = re.sub(r"\s+", " ", cleaned).strip()
    cleaned = _slash_separator(cleaned)
    cleaned = re.sub(r"\s+/\s+", "; ", cleaned)
    cleaned = re.sub(r"\s+@\s+", "; ", cleaned)
    cleaned = _NUMBER_PREFIX.sub("", cleaned)
    cleaned = _ROLE_PREFIX.sub("", cleaned)
    cleaned = _LEADING_CONJUNCTION.sub("", cleaned)
    cleaned = _COUNTRY_SUFFIX.sub("", cleaned)
    return cleaned.strip()


def _fragments(raw: str) -> list[str]:
    parts = []
    for part in _SPLIT.split(raw):
        part = _NUMBER_PREFIX.sub("", part.strip()).strip()
        if part:
            parts.append(part)
    return parts


def _ignorable(fragment: str, decision: MatchDecision) -> bool:
    """A fragment that is a session/country/unit tag rather than an institution."""
    if _auto(decision):
        return False
    low = fragment.strip()
    if _TAG.match(low):
        return True
    if low.casefold() in {
        "usa", "u.s.a.", "united states", "united states of america", "canada", "deutschland", "germany",
        "uk", "united kingdom", "china", "italy", "france", "spain", "japan",
        "australia", "brazil", "india", "netherlands", "netherland",
        "the netherlands", "österreich", "oesterreich", "saudi arabia",
        "new zealand", "south korea", "singapore", "hong kong", "research",
    }:
        return True
    return bool(_UNIT_FRAGMENT.match(low))


def _is_discipline(fragment: str) -> bool:
    return normalize_name(fragment) in _DISCIPLINE


def _decisions(raw: str, index: RorIndex) -> tuple[list[str], list[MatchDecision]]:
    fragments = _fragments(raw)
    return fragments, [index.match(fragment) for fragment in fragments]


def _resolution_from_decisions(
    cleaned: str, fragments: list[str], decisions: list[MatchDecision]
) -> Resolution | None:
    institutions: list[RorInstitution] = []
    for decision in decisions:
        institution = decision.institution
        if institution is not None and institution not in institutions:
            institutions.append(institution)
    if not institutions:
        return None
    if not all(_auto(decision) or _ignorable(fragment, decision)
               for fragment, decision in zip(fragments, decisions, strict=True)):
        return None
    return Resolution(
        cleaned, "auto", "alias", min(d.score for d in decisions if _auto(d)),
        institutions=institutions,
        candidates=institutions,
        ror_status="matched",
    )


def _as_parent(raw: str, decision: MatchDecision) -> MatchDecision:
    return MatchDecision(
        raw=raw,
        status="auto",
        method=decision.method,
        score=decision.score,
        candidates=decision.candidates,
        normalized=decision.normalized,
    )


def _parent_match(raw: str, index: RorIndex) -> MatchDecision | None:
    """Recognize a unit inside a parent without splitting the raw string."""
    if _SPLIT.search(raw):
        return None
    parts = [part.strip() for part in raw.split(",") if part.strip()]
    if len(parts) >= 2:
        # ``Department of X, ..., Parent University`` -> first later part that matches
        if _PARENT.match(parts[0]):
            for candidate in reversed(parts[1:]):
                decision = index.match(candidate)
                if _auto(decision):
                    return _as_parent(raw, decision)
        # ``Parent University, Department of X`` -> parent
        if _UNIT_END.search(parts[-1]) or _PARENT.match(parts[-1]):
            decision = index.match(parts[0])
            if _auto(decision):
                return _as_parent(raw, decision)
    if "," in raw:
        return None
    # ``Columbia Business School`` -> Columbia -> Columbia University
    stripped = _UNIT_END.sub("", raw).strip()
    if stripped and stripped != raw:
        decision = index.match(stripped)
        if _auto(decision):
            return _as_parent(raw, decision)
        first = stripped.split()[0] if stripped.split() else ""
        if len(stripped.split()) > 1 and first:
            decision = index.match(first)
            if _auto(decision):
                return _as_parent(raw, decision)
    return None


def _is_single_place(part: str, index: RorIndex) -> bool:
    """True for a single-token city/subdivision/country name."""
    normalized = normalized_key(part)
    return bool(normalized) and " " not in normalized and normalized in index.place_tokens


def _is_institution_anchor(part: str, decision: MatchDecision) -> bool:
    """A full institution name or acronym, not a bare short name like ``Yale``."""
    if not _auto(decision):
        return False
    text = part.strip()
    if _ACRONYM.match(text) and any(char.isalpha() for char in text):
        return True
    return bool(_INSTITUTION_ANCHOR.search(text))


def _is_ignorable_fragment(fragment: str, index: RorIndex) -> bool:
    """True for unit, discipline, place or tag fragments inside a compound string."""
    low = fragment.strip()
    if _TAG.match(low):
        return True
    if _UNIT_FRAGMENT.match(low) or _is_discipline(fragment):
        return True
    if _is_single_place(fragment, index):
        return True
    return _ignorable(fragment, index.match(fragment))


def _strict_fragment(part: str, index: RorIndex) -> bool:
    """True when a fragment is a strong, unambiguous institution label.

    Used to decide whether an unpunctuated ``A and B`` is a co-affiliation. We
    require exact/alias matches (not fuzzy) and reject units/disciplines, so a
    name such as ``Frankfurt School of Finance and Management`` is not split.
    """
    cleaned = _clean(part)
    if not cleaned:
        return False
    if _is_discipline(cleaned) or _UNIT_FRAGMENT.match(cleaned):
        return False
    decision = index.match(cleaned)
    if _auto(decision) and decision.method in {"exact", "alias"}:
        return True
    if "," in cleaned:
        pieces = [piece.strip() for piece in cleaned.split(",") if piece.strip()]
        return len(pieces) > 1 and all(
            _strict_fragment(piece, index) or _is_ignorable_fragment(piece, index)
            for piece in pieces
        )
    return False


def _comma_segment(part: str, position: int) -> str:
    start = part.rfind(",", 0, position) + 1
    end = part.find(",", position)
    if end == -1:
        end = len(part)
    return part[start:end].strip()


def _split_and_amp(parts: list[str], index: RorIndex) -> list[str]:
    """Split ``A and B`` / ``A & B`` only when both sides are strong institutions.

    The rightmost valid conjunction is used first so a name such as
    ``Nova School of Business and Economics, ECGI and CEPR`` splits before
    ``CEPR``, not inside the school name. A conjunction inside a comma segment
    that is itself a known institution is never split.
    """
    expanded: list[str] = []
    for part in parts:
        split = False
        for pattern in (_AND, _AMP):
            matches = list(pattern.finditer(part))
            for match in reversed(matches):
                segment = _comma_segment(part, match.start())
                if _strict_fragment(segment, index):
                    continue
                left = part[: match.start()].strip()
                right = part[match.end() :].strip()
                if (
                    left
                    and right
                    and _strict_fragment(left, index)
                    and _strict_fragment(right, index)
                ):
                    expanded.extend([left, right])
                    split = True
                    break
            if split:
                break
        if not split:
            expanded.append(part)
    return expanded


def _collect_resolution_parts(
    cleaned: str, parts: list[str], index: RorIndex
) -> Resolution | None:
    institutions: list[RorInstitution] = []
    local_names: list[str] = []
    scores: list[float] = []
    for part in parts:
        part = _LEADING_CONJUNCTION.sub("", part).strip()
        if not part:
            continue
        sub = resolve(part, index)
        if sub.institutions:
            for institution in sub.institutions:
                if institution not in institutions:
                    institutions.append(institution)
            for name in sub.local_names:
                if name not in local_names:
                    local_names.append(name)
            scores.append(sub.score)
        elif sub.local_names:
            for name in sub.local_names:
                if name not in local_names:
                    local_names.append(name)
        elif _is_ignorable_fragment(part, index):
            continue
        else:
            if part not in local_names:
                local_names.append(part)
    if not institutions and not local_names:
        return None
    if institutions:
        return Resolution(
            cleaned,
            "auto",
            "alias",
            min(scores) if scores else 0.0,
            institutions=institutions,
            candidates=institutions,
            ror_status="matched",
            local_names=local_names,
        )
    return Resolution(
        cleaned,
        "auto",
        "manual",
        0.0,
        local_names=local_names,
        ror_status="unmatched",
    )


def _comma_resolution(cleaned: str, index: RorIndex) -> Resolution | None:
    """Split comma-separated co-affiliations when they resolve to >1 entity.

    This runs before fuzzy whole-string matching, so a string such as
    ``Nova School of Business and Economics, ECGI`` keeps the ECGI affiliation
    instead of fuzzy-collapsing to the school name.
    """
    if "," not in cleaned:
        return None
    parts = [_clean(part) for part in cleaned.split(",") if _clean(part)]
    if len(parts) <= 1:
        return None
    while parts and _is_ignorable_fragment(parts[-1], index):
        parts.pop()
    if (
        len(parts) >= 2
        and _is_single_place(parts[-1], index)
        and _is_institution_anchor(parts[-2], index.match(parts[-2]))
    ):
        parts = parts[:-1]
    resolution = _collect_resolution_parts(cleaned, parts, index)
    if resolution is None or not resolution.institutions:
        return None
    if len(resolution.institutions) + len(resolution.local_names) <= 1:
        return None
    return resolution


def _separator_resolution(cleaned: str, index: RorIndex) -> Resolution | None:
    """Decompose explicit multi-affiliations, including partial ROR matches.

    Semicolons and ``, and`` are always separators. Bare ``and``/``&`` and
    no-space ``/`` are split more cautiously. Fragments that are not in ROR are
    retained as local institutions instead of blocking the ROR matches.
    """
    parts = [part.strip() for part in _SEMICOLON.split(cleaned) if part.strip()]
    if len(parts) <= 1:
        parts = [cleaned]

    expanded: list[str] = []
    for part in parts:
        expanded.extend(
            piece.strip() for piece in _COMMA_AND.split(part) if piece.strip()
        )
    parts = _split_and_amp(expanded, index)

    unique: list[str] = []
    for part in parts:
        if part and part not in unique:
            unique.append(part)
    parts = unique
    if len(parts) <= 1:
        return None

    institutions: list[RorInstitution] = []
    local_names: list[str] = []
    scores: list[float] = []
    for part in parts:
        part = _LEADING_CONJUNCTION.sub("", part).strip()
        if not part:
            continue
        sub = resolve(part, index)
        if sub.institutions:
            for institution in sub.institutions:
                if institution not in institutions:
                    institutions.append(institution)
            for name in sub.local_names:
                if name not in local_names:
                    local_names.append(name)
            scores.append(sub.score)
        elif sub.local_names:
            for name in sub.local_names:
                if name not in local_names:
                    local_names.append(name)
        elif _is_ignorable_fragment(part, index):
            continue
        else:
            if part not in local_names:
                local_names.append(part)
    if not institutions and not local_names:
        return None
    if institutions:
        return Resolution(
            cleaned,
            "auto",
            "alias",
            min(scores) if scores else 0.0,
            institutions=institutions,
            candidates=institutions,
            ror_status="matched",
            local_names=local_names,
        )
    return Resolution(
        cleaned,
        "auto",
        "manual",
        0.0,
        local_names=local_names,
        ror_status="unmatched",
    )


def resolve(raw: str, index: RorIndex) -> Resolution:
    """Resolve one affiliation string, keeping every raw string and ROR flag."""
    cleaned = _clean(raw)
    if not cleaned:
        return Resolution(cleaned, "review", "none", 0.0)

    if normalized_key(cleaned) in index.review_overrides:
        return Resolution(cleaned, "review", "manual", 1.0, ror_status="unmatched")

    # Try the raw string too: _clean() drops a trailing place token (", Chile"), which
    # is exactly what disambiguates an alias such as "Universidad de los Andes, Chile".
    curated = index.curated_record(raw) or index.curated_record(cleaned)
    if curated is not None:
        # Owner-confirmed whole-string mappings are authoritative and win over
        # ambiguity from shared normalized keys (e.g. "PSL (ENS PSL)").
        return Resolution(
            cleaned, "auto", "alias", 1.0,
            institutions=[curated],
            candidates=[curated],
            ror_status="matched",
        )

    whole = index.match(cleaned)
    if _auto(whole) and whole.method == "exact":
        # Exact ROR names and owner-confirmed whole-string aliases win over
        # decomposition (e.g. a malformed duplicated LSE string).
        return Resolution(
            cleaned, "auto", whole.method, whole.score,
            institutions=[whole.institution],
            candidates=list(whole.candidates),
            ror_status="matched",
        )

    separated = _separator_resolution(cleaned, index)
    if separated is not None and (separated.institutions or not _auto(whole)):
        # A local-only split loses to a strong whole-string fuzzy match, which
        # handles names such as "Shanghai University of Finance; Economics".
        return separated

    comma = _comma_resolution(cleaned, index)
    if comma is not None:
        return comma

    if _auto(whole):
        return Resolution(
            cleaned, "auto", whole.method, whole.score,
            institutions=[whole.institution],
            candidates=list(whole.candidates),
            ror_status="matched",
        )

    parent = _parent_match(cleaned, index)
    if parent is not None:
        return Resolution(
            cleaned, "auto", parent.method, parent.score,
            institutions=[parent.institution],
            candidates=list(parent.candidates),
            ror_status="matched",
        )

    fragments = _fragments(cleaned)
    if len(fragments) > 1:
        decisions = [index.match(fragment) for fragment in fragments]
        resolved = _resolution_from_decisions(cleaned, fragments, decisions)
        if resolved is not None:
            return resolved

    if len(fragments) == 1 and "," in cleaned:
        parts = [
            _NUMBER_PREFIX.sub("", part.strip()).strip()
            for part in cleaned.split(",")
            if part.strip()
        ]
        decisions = [index.match(part) for part in parts]
        if len(parts) > 1:
            kept = list(zip(parts, decisions, strict=True))
            if (
                _is_single_place(kept[-1][0], index)
                and _is_institution_anchor(kept[-2][0], kept[-2][1])
            ):
                kept = kept[:-1]
            resolved = _resolution_from_decisions(
                cleaned,
                [part for part, _decision in kept],
                [decision for _part, decision in kept],
            )
            if resolved is not None:
                return resolved

    if len(fragments) > 1 and "," in cleaned:
        # Mixed separators such as ``A, B; C`` or ``A, B, and C``.
        atomic = [
            _LEADING_CONJUNCTION.sub(
                "", _NUMBER_PREFIX.sub("", part.strip()).strip()
            ).strip()
            for part in _SPLIT.split(cleaned.replace(",", ";"))
            if part.strip()
        ]
        decisions = [index.match(part) for part in atomic]
        resolved = _resolution_from_decisions(cleaned, atomic, decisions)
        if resolved is not None and resolved.institutions:
            return resolved

    if whole.candidates:
        # Ambiguous ROR candidates: keep the string, but require review before exposure.
        return Resolution(
            cleaned, "review", whole.method, whole.score,
            candidates=list(whole.candidates),
            ror_status="unmatched",
        )
    return Resolution(cleaned, "auto", "none", 0.0, ror_status="unmatched")


def local_institution_id(normalized: str) -> str:
    """Stable id for an unmatched local institution."""
    from extract.document import stable_id

    return stable_id("inst", normalized)


def local_institution_name(raw: str) -> str:
    return re.sub(r"\s+", " ", raw).strip()


def normalized_key(raw: str) -> str:
    return normalize_name(raw)
