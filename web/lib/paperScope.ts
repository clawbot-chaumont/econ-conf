/**
 * Client-safe paper filter contracts shared by the ProgrammeSheet toolbar and
 * the `/api/papers` loader. Kept free of any server imports so browser code can
 * use it without pulling in the server data layer.
 */

export type PaperScope =
  | { kind: "institution"; id: string }
  | { kind: "jel"; code: string };

export type PaperScopeParams = {
  q?: string;
  institution?: string;
  conference?: string;
  series?: string;
  jel?: string;
};

/** Serialise a scope into the `/api/papers` `scope` key. */
export function scopeKey(scope: PaperScope): string {
  return scope.kind === "institution" ? `institution:${scope.id}` : `jel:${scope.code}`;
}

export function parseScopeKey(key: string): PaperScope | null {
  if (key.startsWith("institution:")) return { kind: "institution", id: key.slice("institution:".length) };
  if (key.startsWith("jel:")) return { kind: "jel", code: key.slice("jel:".length) };
  return null;
}

/** Stable query string for a filter tuple (also used as the load cache key). */
export function paramsQuery(params: PaperScopeParams): string {
  const query = new URLSearchParams();
  const keys: (keyof PaperScopeParams)[] = ["q", "institution", "conference", "series", "jel"];
  for (const key of keys) {
    const value = params[key]?.trim();
    if (value) query.set(key, value);
  }
  return query.toString();
}
