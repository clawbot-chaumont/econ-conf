export type InstitutionKind = "policy" | "university" | "other";

const POLICY = /bank|federal reserve|central bank|european central|ecb\b|imf\b|international monetary|bis\b|bank for international|oecd|treasury|ministry|authority|think tank|policy|institute|foundation|fund\b|commission|agency/i;
const UNIVERSITY = /univers|college|school|polytechnic|academy|hochschule|université|universidad|università|wirtschaf|faculty/i;

export function institutionKind(name: string): InstitutionKind {
  if (POLICY.test(name)) return "policy";
  if (UNIVERSITY.test(name)) return "university";
  return "other";
}

export function kindLabel(kind: InstitutionKind): string {
  if (kind === "policy") return "Central banks & policy";
  if (kind === "university") return "University";
  return "Other";
}

/**
 * Known short forms for long institution names, matched case-insensitively
 * against the full canonical name. Used to keep search snippets compact
 * ("UPenn #1"). Only confident, well-known abbreviations — nothing invented.
 */
const SHORT_LABELS: { match: RegExp; label: string }[] = [
  { match: /^university of pennsylvania$/i, label: "UPenn" },
  { match: /^massachusetts institute of technology$/i, label: "MIT" },
  { match: /^harvard university$/i, label: "Harvard" },
  { match: /^stanford university$/i, label: "Stanford" },
  { match: /^yale university$/i, label: "Yale" },
  { match: /^princeton university$/i, label: "Princeton" },
  { match: /^columbia university$/i, label: "Columbia" },
  { match: /^university of chicago$/i, label: "UChicago" },
  { match: /^national bureau of economic research$/i, label: "NBER" },
  { match: /^federal reserve system$/i, label: "Fed" },
  { match: /^federal reserve board$/i, label: "Fed" },
  { match: /^european central bank$/i, label: "ECB" },
  { match: /^bank for international settlements$/i, label: "BIS" },
  { match: /^international monetary fund$/i, label: "IMF" },
  { match: /^organisation for economic co-operation and development$/i, label: "OECD" },
  { match: /^london school of economics and political science$/i, label: "LSE" },
];

/**
 * A compact label for an institution, for tight UI spaces (snippet parentheticals,
 * chart tooltips). Falls back to the full canonical name — never fabricates.
 */
export function institutionShortLabel(name: string): string {
  const trimmed = name.trim();
  const known = SHORT_LABELS.find((entry) => entry.match.test(trimmed));
  return known ? known.label : trimmed;
}
