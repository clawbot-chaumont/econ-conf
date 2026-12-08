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
