export function parseJelName(description: string | null | undefined, code: string): string | null {
  if (!description) return null;
  const target = code.trim().toUpperCase();
  const segments = description.split(/,\s*/);
  const escape = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const exact = segments.find((segment) => new RegExp(`^${escape(target)}\\.\\s`, "i").test(segment));
  if (exact) return exact.replace(new RegExp(`^${escape(target)}\\.\\s*`, "i"), "").trim();
  if (target.length > 1) {
    const shorter = segments.find((segment) =>
      new RegExp(`^${escape(target.slice(0, 2))}\\.\\s`, "i").test(segment),
    );
    if (shorter) return shorter.replace(new RegExp(`^${escape(target.slice(0, 2))}\\.\\s*`, "i"), "").trim();
  }
  return null;
}

export function level1Name(description: string | null | undefined, code: string): string | null {
  return parseJelName(description, code.slice(0, 1).toUpperCase());
}

export function isJelCode(value: string): boolean {
  return /^[A-Z]\d{0,2}$/i.test(value.trim());
}

export function normalizeJel(value: string): string {
  return value.trim().toUpperCase();
}

/** A paper-filter value: a letter or a level-2 code. Level-3 codes are cut to level 2. */
export function jelFilterCode(value: string | null | undefined): string | null {
  return value && isJelCode(value) ? normalizeJel(value).slice(0, 2) : null;
}

/**
 * Build a code → human name lookup in a single pass over the taxonomy.
 * Each description line contains its ancestors, so a row for E52 also yields
 * names for E and E5. Callers can then resolve any code in O(1).
 */
export function createJelNamer(
  rows: { code: string; description: string }[],
): (code: string) => string | null {
  // The taxonomy ships only leaf rows (e.g. C11), whose description carries
  // every ancestor ("C. Mathematical and Quantitative Methods, C1. ..., C11.
  // ..."). Resolve children first, then derive each parent from a child's chain
  // so level-1 ("C") and level-2 ("C3") always have a full definition too.
  const names = new Map<string, string>();
  for (const row of rows) {
    const code = row.code.toUpperCase().trim();
    if (!code) continue;
    const name = parseJelName(row.description, code);
    if (name) names.set(code, name);
    for (let length = 1; length < code.length; length += 1) {
      const prefix = code.slice(0, length);
      if (names.has(prefix)) continue;
      const prefixName = parseJelName(row.description, prefix);
      if (prefixName) names.set(prefix, prefixName);
    }
  }
  return (code: string) => names.get(code.trim().toUpperCase()) ?? null;
}

/**
 * Trim the full JEL description table down to the rows relevant to a set of
 * codes, for shipping to client components. The taxonomy is only ~679 rows but
 * serialises to ~110 KB of props on every programme page; a conference's visible
 * papers typically touch <50 codes, so sending the whole dictionary dominates the
 * page HTML. We keep a row when its code is one of `codes`, or is a prefix
 * (ancestor) of one of them — `createJelNamer` derives level-1/level-2 names from
 * a leaf row's description, so keeping the relevant leaves is enough. Codes not
 * retained simply render without a tooltip name (the sheet already falls back to
 * the raw code), so nothing breaks.
 */
export function trimJelDescriptions(
  rows: { code: string; description: string }[],
  codes: Iterable<string>,
): { code: string; description: string }[] {
  const wanted = new Set<string>();
  for (const raw of codes) {
    const code = raw?.toUpperCase().trim();
    if (!code) continue;
    wanted.add(code);
    for (let length = 1; length < code.length; length += 1) wanted.add(code.slice(0, length));
  }
  if (!wanted.size) return [];
  return rows.filter((row) => {
    const code = row.code.toUpperCase().trim();
    if (wanted.has(code)) return true;
    // Keep ancestor rows too (a needed code that is a prefix of this leaf).
    for (let length = 1; length < code.length; length += 1) {
      if (wanted.has(code.slice(0, length))) return true;
    }
    return false;
  });
}

export type JelExplanationRow = { code: string; name: string | null };

/** Build the level-1 → level-2 → level-3 explanation chain for a JEL code. */
export function explainJel(
  code: string,
  nameFor: (code: string) => string | null,
): JelExplanationRow[] {
  const upper = normalizeJel(code);
  if (!upper) return [];
  const rows: JelExplanationRow[] = [
    { code: upper.slice(0, 1), name: nameFor(upper.slice(0, 1)) },
  ];
  if (upper.length >= 2) {
    rows.push({ code: upper.slice(0, 2), name: nameFor(upper.slice(0, 2)) });
  }
  if (upper.length >= 3) {
    rows.push({ code: upper, name: nameFor(upper) });
  }
  return rows.filter((row, index) => rows.findIndex((r) => r.code === row.code) === index);
}
