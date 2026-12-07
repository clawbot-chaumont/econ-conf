"""
Institution name normalization pipeline.

Usage:
    from econ_conf.normalize.institutions import normalize_institution, split_affiliations

    normalized = normalize_institution("Federal Reserve Board, USA")
    # → "Federal Reserve Bank"

    affiliations = split_affiliations("Harvard University and NBER")
    # → ["Harvard University", "NBER"]
"""

import re
import unicodedata

from .abbreviations import ABBREVIATIONS
from .canonical_map import CANONICAL_MAP


# ── Pattern cleaning rules ──────────────────────────────────────────────────
PATTERN_RULES = [
    (r'[,.;:\s]+$',              ''),    # trailing punctuation/whitespace
    (r'\s{2,}',                   ' '),   # collapse multiple spaces
    (r'^The\s+',                  ''),    # leading "The "
    (r'[–—]',                     '-'),   # unify dashes
    (r'\.\s*,?\s*$',              ''),    # trailing dot artifacts
    (r'\s+\)',                    ')'),   # space before closing paren
]

# Country suffixes to strip before canonical mapping
COUNTRY_PATTERN = r',\s*(USA|United States|Canada|France|Germany|Italy|Spain|UK|United Kingdom|China|Japan|Switzerland|Netherlands|Sweden|Denmark|Norway|Austria|Belgium|Finland|Ireland|Portugal|Australia|New Zealand|Singapore|Brazil|India|Chile|Mexico|Taiwan|Poland|Turkey|Greece|Russia|South Korea|Israel|Czech Republic|Hungary|Romania|Argentina|Colombia|Peru|South Africa|Thailand|Indonesia|Malaysia|Philippines|Vietnam|Egypt|Nigeria|Kenya|Morocco|Tunisia|Algeria|Pakistan|Bangladesh|Sri Lanka|Hong Kong|Macau)\s*$'


def strip_diacritics(s: str) -> str:
    """é → e,  ü → u,  ñ → n, etc."""
    nfkd = unicodedata.normalize('NFKD', s)
    return ''.join(c for c in nfkd if unicodedata.category(c) != 'Mn')


def expand_abbreviations(name: str) -> str:
    """Expand known short forms, avoiding double-expansion."""
    for pattern, replacement in ABBREVIATIONS.items():
        if replacement.lower() in name.lower():
            continue
        name = re.sub(pattern, replacement, name)
    return name


def apply_pattern_rules(name: str) -> str:
    """Apply deterministic cleaning patterns."""
    for pattern, replacement in PATTERN_RULES:
        name = re.sub(pattern, replacement, name)
    return name.strip()


def apply_canonical_map(name: str) -> str:
    """Apply manual curated overrides. Exact match first, then case-insensitive."""
    if name in CANONICAL_MAP:
        return CANONICAL_MAP[name]
    for raw, canon in CANONICAL_MAP.items():
        if name.lower() == raw.lower():
            return canon
    return name


def normalize_institution(name: str) -> str:
    """
    Full normalization pipeline for a single institution name.

    Steps:
    1. Strip diacritics
    2. Expand abbreviations (ECB → European Central Bank, etc.)
    3. Apply pattern rules (trailing punctuation, dashes, spacing)
    4. Strip trailing country suffix
    5. Apply canonical map (manual overrides)
    6. Deduplicate consecutive repeated words
    """
    if not name:
        return name

    name = strip_diacritics(name)
    name = expand_abbreviations(name)
    name = apply_pattern_rules(name)

    # Strip trailing country before canonical map (so Fed Board, USA → Fed Board → Fed Bank)
    name = re.sub(COUNTRY_PATTERN, '', name)

    name = apply_canonical_map(name)

    # Deduplicate consecutive repeated words ("DIW Berlin Berlin" → "DIW Berlin")
    parts = name.split()
    deduped = []
    for p in parts:
        if not deduped or p.lower() != deduped[-1].lower():
            deduped.append(p)
    name = ' '.join(deduped)

    return name.strip()


def split_affiliations(raw_inst: str) -> list:
    """
    Split a raw institution string into an array of normalized institutions.

    Handles:
    - Semicolon-separated:     "MIT; NBER" → ["MIT", "NBER"]
    - Spaced-dash:             "Bank of England - University of Oxford"
                               → ["Bank of England", "University of Oxford"]
    - Slash:                   "University of Oxford/Bank of England"
                               → ["University of Oxford", "Bank of England"]
    - Comma between distinct institutions (keyword heuristic):
                               "Central Bank of Ireland, Ghent University"
                               → ["Central Bank of Ireland", "Ghent University"]
                               "University of California, Los Angeles"
                               → ["University of California, Los Angeles"] (kept intact)
    - " and " separator:       "Brandeis University and Harvard University"
                               → ["Brandeis University", "Harvard University"]
                               "London School of Economics and Political Science"
                               → ["London School of Economics and Political Science"] (kept intact)
    - " & " separator:         "IESE & Wharton" → ["IESE", "Wharton"]
    - French/Spanish conjunctions: "ACCE et Kedge Business School" → split
    - Single:                  "Stanford University" → ["Stanford University"]

    Uses a keyword heuristic: split on comma, "and", "et", "y" only when
    BOTH sides contain known institution keywords (University, Bank, School,
    Institute, etc.) or acronyms, meaning they are two distinct institutions
    rather than a location suffix or compound name.
    """
    # Known institution keywords — if both sides of a separator have one,
    # it's two institutions
    INST_KEYWORDS = [
        'University', 'College', 'Institute', 'School', 'Bank',
        'Fund', 'Agency', 'Authority', 'Ministry', 'Department',
        'Commission', 'Reserve', 'Federal', 'National', 'Central',
        'Center', 'Centre', 'Laboratory', 'Lab', 'Observatory',
        'Council', 'Board', 'Office', 'Bureau', 'Academy',
        'Association', 'Society', 'Foundation', 'Corporation',
        'Inc', 'Ltd', 'GmbH', 'LLC', 'plc', 'Group', 'Partners', 'LLP',
        'Faculty', 'Division', 'Directorate', 'Committee',
        'Court', 'Parliament', 'Treasury', 'Treasurer',
        'Science', 'Sciences', 'Research', 'Studies',
        'Economic', 'Economics', 'Finance', 'Management',
        'University', 'Universite', 'Universitat', 'Universita',
        'Institut', 'Instituto', 'Instituto',
    ]
    # Build regex pattern for keyword matching (case-insensitive, word boundary)
    kw_pattern = r'\b(?:' + '|'.join(re.escape(kw) for kw in INST_KEYWORDS) + r')\b'

    # For compound words like "Nationalbank", "Bundesbank", "Universität":
    # check if any keyword appears as a substring (not just whole word)
    # This catches German/European compound institution names
    def _has_keyword(part: str) -> bool:
        """Check if a part contains any institution keyword (word or substring)."""
        if re.search(kw_pattern, part, re.IGNORECASE):
            return True
        # Substring match for compound words (Nationalbank → Bank, Universität → University)
        part_lower = part.lower()
        for kw in INST_KEYWORDS:
            if kw.lower() in part_lower and len(kw) >= 4:
                return True
        return False

    # Short acronyms (2-5 uppercase letters) also count as institution names
    acronym_pattern = r'\b[A-Z][A-Z0-9]{1,4}\b'

    if not raw_inst:
        return []

    # ------------------------------------------------------------------
    # Step 1: Split on unambiguous hard separators
    # ------------------------------------------------------------------
    # 1a: Semicolons (always separate institutions)
    parts = re.split(r'\s*;\s*', raw_inst)

    # 1b: Spaced-dash (always a separator — "Bank of England - University of Oxford"
    #     vs. compound "Martin-Luther-University" which has no spaces around the dash)
    dash_parts = []
    for part in parts:
        part = part.strip()
        if not part:
            continue
        sub = re.split(r'\s+-\s+', part)
        dash_parts.extend(s.strip() for s in sub if s.strip())

    # 1c: Slash (almost always a separator between institutions)
    slash_parts = []
    for part in dash_parts:
        sub = re.split(r'\s*/\s*', part)
        slash_parts.extend(s.strip() for s in sub if s.strip())

    # ------------------------------------------------------------------
    # Step 2: Comma splitting with keyword heuristic
    # ------------------------------------------------------------------
    # Commas are ambiguous:
    #   "Central Bank of Ireland, Ghent University"   → TWO institutions (split)
    #   "University of California, Los Angeles"        → ONE institution (keep)
    #   "Sciences Po, CNRS, CEPR"                      → THREE institutions (split all)
    #
    # Rule: split on comma when ≥2 parts have institution keywords or acronyms.
    # This correctly rejects campus suffixes (Los Angeles), country suffixes (France),
    # and chair/lab sub-units (Chaire économie du climat).
    comma_parts = []
    for part in slash_parts:
        sub = re.split(r',\s+', part)
        if len(sub) >= 2:
            kw_count = sum(
                1 for s in sub
                if _has_keyword(s) or re.match(acronym_pattern, s.strip())
            )
            if kw_count >= 2:
                # Two or more parts look like institutions → split
                comma_parts.extend(s.strip() for s in sub if s.strip())
            else:
                # Location/campus suffix or sub-unit → keep intact
                comma_parts.append(part)
        else:
            comma_parts.append(part)

    # ------------------------------------------------------------------
    # Step 3: Conjunction splitting (and/et/y) with keyword heuristic
    # ------------------------------------------------------------------
    # First pass: split unconditionally, then refine
    CONJUNCTIONS = r'\s+and\s+|\s+et\s+|\s+y\s+'
    expanded = []
    for part in comma_parts:
        part = part.strip()
        if not part:
            continue
        conj_parts = re.split(CONJUNCTIONS, part)
        if len(conj_parts) > 1:
            for sub in conj_parts:
                sub = sub.strip()
                if sub:
                    expanded.append(sub)
        else:
            expanded.append(part)

    # Refined pass: split only when both sides have keywords or acronyms
    CONJUNCTIONS = r'\s+(?:and|et|y)\s+'
    refined = []
    for part in comma_parts:
        part = part.strip()
        if not part:
            continue
        conj_parts = re.split(CONJUNCTIONS, part)
        if len(conj_parts) >= 2:
            kw_count = sum(
                1 for s in conj_parts
                if _has_keyword(s) or re.match(acronym_pattern, s.strip())
            )
            if kw_count >= 2:
                for s in conj_parts:
                    s = s.strip()
                    if s:
                        refined.append(s)
            else:
                refined.append(part)
        else:
            refined.append(part)

    # ------------------------------------------------------------------
    # Step 4: Split on " & " (with spaces, to avoid "A&M" false positive)
    # ------------------------------------------------------------------
    final = []
    for e in refined:
        sub = re.split(r'\s+&+\s+', e)
        final.extend(s.strip() for s in sub if s.strip())

    # ------------------------------------------------------------------
    # Step 5: Normalize each institution
    # ------------------------------------------------------------------
    normalized = []
    for inst in final:
        n = normalize_institution(inst)
        if n and n not in normalized:  # deduplicate within entry
            normalized.append(n)

    return normalized if normalized else []
