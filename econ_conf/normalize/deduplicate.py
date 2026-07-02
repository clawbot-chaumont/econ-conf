"""
Institution name deduplication using rapidfuzz.

Called BEFORE pushing to Supabase, on the JSON data directly.
Merges similar institution names, updates participant entries, and produces a report.
"""

import re
from rapidfuzz import fuzz
from collections import defaultdict

# Words too generic to count as a meaningful shared identifier
GENERIC_WORDS = {
    'university', 'universite', 'universitat', 'universita',
    'school', 'college', 'institute', 'institut', 'instituto',
    'of', 'the', 'and', 'for', 'in', 'at', 'by', 'with',
    'department', 'faculty', 'division', 'directorate',
    'center', 'centre', 'laboratory', 'lab', 'observatory',
    'council', 'board', 'office', 'bureau', 'academy',
    'association', 'society', 'foundation', 'corporation',
    'group', 'partners', 'fund', 'agency', 'authority',
    'ministry', 'commission', 'reserve', 'federal', 'national',
    'central', 'bank', 'school', 'program', 'programme',
    'london', 'paris', 'new', 'york', 'city', 'san', 'los',
    'st', 'saint', 'mt', 'mount',
    'north', 'south', 'east', 'west',
    'chicago', 'boston', 'berkeley', 'madrid', 'barcelona',
    'tokyo', 'beijing', 'shanghai', 'hong', 'kong',
    'michigan', 'texas', 'florida', 'virginia', 'pennsylvania',
    'washington', 'california', 'colorado', 'ohio', 'illinois',
    'united', 'kingdom', 'states', 'china', 'japan',
    'canada', 'france', 'germany', 'italy', 'spain',
    'universite', 'universitat',
}

# Known academic "schools" within universities that should merge to parent
# Pattern: "Harvard [X] School" → "Harvard University"
SCHOOL_OF_PREFIXES = {
    'business school', 'law school', 'medical school',
    'kennedy school', 'school of government', 'school of law',
    'school of business', 'school of medicine', 'school of public health',
    'school of engineering', 'school of education',
    'graduate school', 'school of management',
}


def _unique_tokens(name: str) -> set:
    """Return tokens that are NOT in the generic set."""
    tokens = set(re.sub(r'[^a-z0-9\s]', ' ', name.lower()).split())
    return {t for t in tokens if t not in GENERIC_WORDS and len(t) > 1}


def _contains_school_of(name: str) -> bool:
    """Check if name matches 'Harvard [X] School' or '[X] School of [Y]' pattern."""
    lower = name.lower()
    for suffix in SCHOOL_OF_PREFIXES:
        if lower.endswith(suffix) or suffix in lower:
            return True
    return False


def _extract_parent(name: str) -> str | None:
    """
    Guess the parent university from a variant like 'Harvard Business School'.
    Returns the parent name (e.g., 'Harvard University') or None.

    Rule: '[University Name], [X] School' → '[University Name]'
          '[University Name] [X] School' → '[University Name]'
          ... but only when the first part looks like a university name.
    """
    lower = name.lower()

    # Pattern: ends with "X School" (e.g., "Harvard Business School")
    for suffix in SCHOOL_OF_PREFIXES:
        if lower.endswith(f' {suffix}'):
            parent = name[:-len(suffix)-1].strip()
            # Check the parent is long enough to be a real name
            if len(parent) >= 4:
                return f"{parent} University"

    return None


def _get_core_tokens(tokens: set, generic: set, structural: set) -> set:
    """Extract meaningful non-generic, non-structural tokens from a token set."""
    cleaned = set()
    for w in tokens:
        w_clean = re.sub(r"^[ldmts]'|[()'\"-,.;:!?]", '', w)
        if not w_clean or len(w_clean) <= 1:
            continue
        if w_clean not in generic and w_clean not in structural:
            cleaned.add(w_clean)
    return cleaned


def smart_similarity(a: str, b: str) -> float:
    """
    Score 0-100. A score >= 92 means "safe to auto-merge" with QRatio.

    Strategy: ultra-conservative. Uses fuzz.QRatio (Levenshtein-based,
    no token reordering) with a high threshold. Most merges should come
    from the manual CANONICAL_MAP and explicit rules below.

    Special cases (bypass QRatio):
    - PhD suffix stripping → exact match after cleanup
    - Substring containment with matching core identifiers → 98
    - School-of-University pattern → 95
    - Short acronym matching → 92+
    - Structural variant (Board/Bank, same core tokens) → 86
    """
    # 0. Exact match
    if a.lower() == b.lower():
        return 100.0

    # ── Word sets ──────────────────────────────────────────────────────
    structural = {'board', 'bank', 'system', 'bureau', 'office',
                  'division', 'department', 'center', 'centre',
                  'institute', 'school', 'college', 'authority',
                  'agency', 'commission', 'committee', 'council',
                  'federal', 'reserve', 'national', 'central',
                  'management', 'program', 'programme', 'faculty',
                  'laboratory', 'lab', 'observatory',
                  'technology', 'science', 'research', 'economic',
                  'finance', 'studies', 'academy', 'institution',
                  'ecole', 'federale', 'polytechnique', 'superieure',
                  'universite', 'universitat', 'universita', 'universidad', 'universidade',
                  'university', 'college', 'institute', 'school',
                  'fakultat', 'departement'}

    generic = {'of', 'the', 'and', 'for', 'in', 'at', 'by', 'with', 'a', 'an',
               'st', 'st.', 'saint', 'mt', 'mount', 'de', 'la', 'le', 'les', 'du', 'des',
               'et', 'y', 'und', 'da', 'do', 'das', 'dos',
               'european', 'international', 'global', 'american',
               'united', 'kingdom', 'states', 'america',
               'china', 'japan', 'canada', 'france', 'germany', 'italy', 'spain',
               'university', 'universite', 'universitat', 'universita',
               'college', 'institute', 'school',
               # City / region words — many universities share locations
               'london', 'paris', 'new', 'york', 'city', 'san', 'los',
               'hong', 'kong', 'tokyo', 'beijing', 'shanghai',
               'berlin', 'moscow', 'rome', 'madrid', 'barcelona',
               'toronto', 'montreal', 'vancouver', 'ottawa',
               'sydney', 'melbourne', 'singapore', 'dubai',
               'chicago', 'boston', 'berkeley', 'washington',
               'michigan', 'texas', 'florida', 'virginia',
               'california', 'colorado', 'ohio', 'illinois',
               'north', 'south', 'east', 'west',
               'state', 'central', 'federal', 'national',
               # Portuguese / Spanish cities
               'lisboa', 'porto', 'coimbra', 'braga',
               'torino', 'trento', 'turin', 'bologna', 'milan', 'milano',
               'naples', 'napoli', 'florence', 'firenze', 'genoa', 'genova',
               'vienna', 'athens', 'amsterdam', 'brussels', 'dublin',
               'copenhagen', 'oslo', 'stockholm', 'helsinki', 'luxembourg',
               'seoul', 'taipei', 'mumbai', 'delhi', 'bangalore',
               # US states and regions
               'carolina', 'dakota', 'hampshire', 'jersey', 'mexico',
               'kansas', 'iowa', 'nebraska', 'kentucky', 'alabama',
               'arkansas', 'missouri', 'oklahoma', 'minnesota', 'wisconsin',
               'indiana', 'mississippi', 'louisiana', 'georgia',
               'tennessee', 'arizona', 'nevada', 'oregon', 'utah',
               'maryland', 'delaware', 'connecticut', 'rhode', 'vermont',
               'wyoming', 'montana', 'idaho', 'alaska', 'hawaii',
               'middle', 'western', 'eastern', 'northern', 'southern',
               # Academic / research field words
               'applied', 'engineering', 'mathematics', 'medical',
               'health', 'public', 'social', 'political',
               'business', 'management', 'finance', 'accounting',
               'law', 'education', 'environmental', 'natural',
               'agricultural', 'veterinary', 'pharmacy', 'nursing',
               'architecture', 'design', 'music', 'arts',
               'employment', 'policy', 'energy', 'climate',
               'population', 'development', 'innovation', 'digital',
               'nova',
               # Countries
               'cyprus', 'chile', 'poland', 'hungary', 'czech',
               'slovakia', 'croatia', 'romania', 'bulgaria',
               'turkey', 'turkiye', 'israel', 'egypt', 'morocco',
               'tunisia', 'nigeria', 'kenya', 'africa',
               # UK / Ireland cities
               'belfast', 'cardiff', 'edinburgh', 'glasgow',
               'birmingham', 'manchester', 'liverpool',
               # More campus city names
               'kingston', 'ramapo', 'pomona', 'claremont',
               'ann', 'arbor', 'west', 'lafayette',
               'college', 'station', 'blacksburg',
               # Canadian provinces / cities
               'quebec', 'alberta', 'saskatchewan', 'manitoba',
               'nova', 'scotia', 'newfoundland', 'labrador',
               'prince', 'edward', 'island',
               'calgary', 'winnipeg', 'halifax', 'hamilton',
               'london', 'sarnia', 'windsor', 'peterborough'}

    # ── Case 0: PhD/student suffix removal ─────────────────────────────
    cleaned_a = re.sub(r'\s*\([^)]*phd[^)]*\)\s*$', '', a, flags=re.IGNORECASE).strip()
    cleaned_b = re.sub(r'\s*\([^)]*phd[^)]*\)\s*$', '', b, flags=re.IGNORECASE).strip()
    if cleaned_a != a or cleaned_b != b:
        if cleaned_a.lower() == b.lower() or cleaned_b.lower() == a.lower():
            return 100.0

    # ── Case 1: Substring containment ─────────────────────────────────
    if len(a) >= 10 and len(b) >= 10:
        shorter, longer = (a, b) if len(a) <= len(b) else (b, a)
        if shorter.lower() in longer.lower():
            tok_short = set(shorter.lower().split())
            tok_long = set(longer.lower().split())
            core_short = _get_core_tokens(tok_short, generic, structural)
            core_long = _get_core_tokens(tok_long, generic, structural)

            # If shorter has NO core identifiers → too vague → don't merge
            if not core_short:
                return max(70.0, fuzz.QRatio(a, b) - 15.0)

            # If shorter has too few core identifiers compared to longer → suspicious
            # e.g., "College of New Jersey" (1 core: jersey) ⊂ "Ramapo College of New Jersey"
            #       "Technology" (1 core: technology) ⊂ "Georgia Institute of Technology"
            #       "University of Munich" (1 core: munich) ⊂ "Technical University of Munich"
            #       (LMU ≠ TUM — different universities sharing a city name)
            # We require shorter core count >= 2. A single core token is too
            # ambiguous (often a city name shared by multiple institutions).
            if len(core_short) < 2:
                return max(70.0, fuzz.QRatio(a, b) - 15.0)

            # Only merge if all of shorter's core tokens are in the longer name
            if not core_long or core_short.issubset(core_long):
                # Extra safety: if cores are IDENTICAL (same set), check if the
                # longer name has ONLY extra generic/location tokens.
                # e.g., "Queen's University" ⊂ "Queen's University Belfast"
                # core_short = core_long = {'queen'}, extra = {'belfast'} → generic
                # These could be different institutions at different locations.
                if core_short == core_long and len(tok_long) > len(tok_short):
                    # Clean punctuation from tokens for extra comparison
                    extra_raw = tok_long - tok_short
                    extra_clean = {re.sub(r"[()'\"-,.;:!?]", '', w) for w in extra_raw}
                    extra_clean = {w for w in extra_clean if len(w) > 1}
                    # If ALL extra tokens are generic/structural → suspicious
                    if extra_raw and extra_clean and all(w in generic or w in structural for w in extra_clean):
                        return max(70.0, fuzz.QRatio(a, b) - 15.0)
                return 98.0
            return max(70.0, fuzz.QRatio(a, b) - 15.0)

    # ── Case 2: School-of-University pattern ────────────────────────────
    parent_a = _extract_parent(a)
    parent_b = _extract_parent(b)
    if parent_a:
        if parent_a.lower() == b.lower():
            return 95.0
    if parent_b:
        if parent_b.lower() == a.lower():
            return 95.0

    # ── Case 3: Short acronym matching ─────────────────────────────────
    if len(a) <= 6 and a.isupper() and not any(c.isdigit() for c in a):
        score = fuzz.partial_ratio(a, b)
        if score > 90 and fuzz.QRatio(a, b) > 50:
            return max(92.0, min(100.0, score + 5))
    if len(b) <= 6 and b.isupper() and not any(c.isdigit() for c in b):
        score = fuzz.partial_ratio(b, a)
        if score > 90 and fuzz.QRatio(a, b) > 50:
            return max(92.0, min(100.0, score + 5))

    # ── Case 4: QRatio >= 92 with core identity check ──────────────────
    base = fuzz.QRatio(a, b)
    if base >= 92:
        tok_a = set(a.lower().split())
        tok_b = set(b.lower().split())
        core_a = _get_core_tokens(tok_a, generic, structural)
        core_b = _get_core_tokens(tok_b, generic, structural)

        # Penalty if cores differ
        if core_a and core_b and core_a != core_b:
            return max(70.0, base - 15.0)
        # Also penalize if ONE side has core tokens and the other has NONE
        if (core_a and not core_b) or (core_b and not core_a):
            return max(70.0, base - 15.0)

        # Both cores empty — names differ only by direction/location/state
        # words in the generic set. These are usually different institutions
        # (North Carolina State ≠ South Carolina State).
        if not core_a and not core_b:
            diff = tok_a.symmetric_difference(tok_b)
            if diff:
                # Check if the differing words would be meaningful identifiers
                # if we removed them from generic — if all differ by direction
                # words, they're different schools.
                return max(70.0, base - 15.0)

        return base

    # ── Case 5: Structural variant (Board/Bank, same core) ─────────────
    if base >= 65:
        rem_a = set(w for w in a.lower().split()
                   if w not in generic and w not in structural and len(w) > 1)
        rem_b = set(w for w in b.lower().split()
                   if w not in generic and w not in structural and len(w) > 1)
        if rem_a == rem_b and len(rem_a) >= 1:
            return 86.0

    elif 70 <= base < 92:
        tok_a = set(a.lower().split())
        tok_b = set(b.lower().split())
        bare_a = _get_core_tokens(tok_a, generic, structural)
        bare_b = _get_core_tokens(tok_b, generic, structural)
        if bare_a == bare_b and len(bare_a) >= 1:
            common_non_generic = bare_a & tok_b
            if len(common_non_generic) > 0:
                return 86.0

    return base


def deduplicate_institutions(data: dict, threshold: float = 92.0) -> tuple[dict, list]:
    """
    Deduplicate institution names across ALL conferences in the dataset.

    Args:
        data: JSON data dict {conference_short: {participants: [...]}}
        threshold: similarity score (0-100) above which to merge (default 92)

    Returns:
        (deduplicated_data, report_entries)
        report_entries: list of dicts with merge info
    """
    # Step 1: Collect all institution names and their occurrence counts
    inst_counts = defaultdict(int)
    for conf in data.values():
        for p in conf.get('participants', []):
            for inst in p.get('institutions', []):
                if inst:
                    inst_counts[inst] += 1

    names = sorted(inst_counts.keys())
    print(f"  📊 {len(names)} unique institution names before dedup")

    # Step 2: Build similarity graph
    merge_map = {}

    for i in range(len(names)):
        if names[i] in merge_map:
            continue
        for j in range(i + 1, len(names)):
            if names[j] in merge_map:
                continue
            score = smart_similarity(names[i], names[j])
            if score >= threshold:
                if inst_counts[names[i]] >= inst_counts[names[j]]:
                    merge_map[names[j]] = names[i]
                else:
                    merge_map[names[i]] = names[j]

    # Step 3: Apply merge_map to participant institution arrays
    reverse_map = {}
    for old, canon in merge_map.items():
        while canon in merge_map:
            canon = merge_map[canon]
        merge_map[old] = canon
        reverse_map[old.lower()] = canon

    updates = 0
    for conf in data.values():
        for p in conf.get('participants', []):
            insts = p.get('institutions', [])
            changed = False
            for k, inst in enumerate(insts):
                if inst.lower() in reverse_map:
                    insts[k] = reverse_map[inst.lower()]
                    changed = True
            if changed:
                updates += 1
                seen = []
                for inst in insts:
                    if inst not in seen:
                        seen.append(inst)
                p['institutions'] = seen

    # Step 4: Generate report
    report = []
    for old, canon in sorted(merge_map.items(), key=lambda x: -inst_counts.get(x[1], 0)):
        report.append({
            'old_name': old,
            'canonical_name': canon,
            'old_count': inst_counts.get(old, 0),
            'canonical_count_old': inst_counts.get(canon, 0),
            'similarity': smart_similarity(old, canon),
        })

    print(f"  🔗 {len(merge_map)} institutions merged")
    print(f"  🔄 {updates} participant entries updated")
    print(f"  🏛️  {len(names) - len(merge_map)} unique institutions after dedup")

    return data, report


def print_report(report: list):
    """Pretty-print the dedup report."""
    if not report:
        print("  ✅ No duplicates found")
        return

    print(f"\n  {'='*70}")
    print(f"  📋 INSTITUTION DEDUP REPORT — {len(report)} merges")
    print(f"  {'='*70}")
    for r in sorted(report, key=lambda x: -x['similarity']):
        arrow = "→" if r['similarity'] >= 70 else "─"
        print(f"    {r['similarity']:>5.0f}%  {r['old_name']:50s} {arrow} {r['canonical_name']}")
    print(f"  {'='*70}\n")
