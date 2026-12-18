/**
 * Client-safe paper filter contracts shared by the ProgrammeSheet toolbar and
 * the `/api/papers` loader. Kept free of any server imports so browser code can
 * use it without pulling in the server data layer.
 */

import { jelFilterCode } from "./jel";

export type PaperScope =
  | { kind: "institution"; id: string }
  | { kind: "jel"; code: string }
  | { kind: "conference"; editionId: string };

export type PaperScopeParams = {
  q?: string;
  institution?: string;
  conference?: string;
  series?: string;
  jel?: string;
};

/** Rows per page in the programme listing (shared by server paging + the sheet). */
export const PAPERS_PAGE_SIZE = 20;

/** Serialise a scope into the `/api/papers` `scope` key. */
export function scopeKey(scope: PaperScope): string {
  if (scope.kind === "institution") return `institution:${scope.id}`;
  if (scope.kind === "conference") return `conference:${scope.editionId}`;
  return `jel:${scope.code}`;
}

export function parseScopeKey(key: string): PaperScope | null {
  if (key.startsWith("institution:")) return { kind: "institution", id: key.slice("institution:".length) };
  if (key.startsWith("conference:"))
    return { kind: "conference", editionId: key.slice("conference:".length) };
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

/**
 * One dropdown in the Papers toolbar. `param` is the URL / filter key it writes
 * (`institution`, `conference`, `jel`, …); `empty` is the "All …" option label.
 */
export type FacetOption = { value: string; label: string };

export type PapersFacet = {
  param: keyof PaperScopeParams;
  label: string;
  empty: string;
  options: FacetOption[];
};

/**
 * The scope-adaptive set of facets shared by the conference, institution and
 * JEL papers sections. A route never offers the dimension that defines it:
 *
 *   conference  → All institutions · All JEL codes
 *   institution → All conferences  · All JEL codes
 *   JEL         → All conferences  · All institutions
 *
 * Options come from the full distinct set for the scope (see the
 * `get_*_paper_facets` RPCs), never from the current page of papers.
 *
 * The conference dropdown writes `series` on the institution scope (the RPC
 * narrows by series) and `conference` (edition id) on the JEL scope.
 */
export function facetsForScope(
  scope: PaperScope,
  data: PapersFacets,
): PapersFacet[] {
  // `data.conferences` is one row per edition, so the series dropdown would emit
  // the same `series_id` once per edition (e.g. "aea" ×N) — React duplicate keys
  // and a repeated <option>. Dedupe by `value` (first label wins), preserving order.
  const dedupe = (options: FacetOption[]): FacetOption[] => {
    const seen = new Set<string>();
    const out: FacetOption[] = [];
    for (const option of options) {
      if (seen.has(option.value)) continue;
      seen.add(option.value);
      out.push(option);
    }
    return out;
  };

  const byLabel = (a: FacetOption, b: FacetOption) => a.label.localeCompare(b.label, "en", { sensitivity: "base" });

  const institutionConferences: PapersFacet = {
    param: "series",
    label: "Filter by conference",
    empty: "All conferences",
    options: dedupe(
      data.conferences.map((row) => ({
        value: row.series_id,
        label: row.name,
      })),
    ).sort(byLabel),
  };
  const editionConferences: PapersFacet = {
    param: "conference",
    label: "Filter by conference",
    empty: "All conferences",
    options: dedupe(
      data.conferences.map((row) => ({
        value: row.edition_id,
        label: `${row.name} ${row.year}`,
      })),
    ).sort(byLabel),
  };
  const institutions: PapersFacet = {
    param: "institution",
    label: "Filter by institution",
    empty: "All institutions",
    // Only ROR-matched institutions are offered; unmatched ones ("inst_…") stay on the paper rows.
    options: dedupe(
      data.institutions.filter((row) => row.id.startsWith("ror_")).map((row) => ({ value: row.id, label: row.name })),
    ).sort(byLabel),
  };
  const jel: PapersFacet = {
    param: "jel",
    label: "Filter by JEL code",
    empty: "All JEL codes",
    options: dedupe(
      data.jel.map((row) => ({
        value: row.code,
        label: row.name ? `${row.code} · ${row.name}` : row.code,
      })),
    ),
  };

  if (scope.kind === "conference") return [institutions, jel];
  if (scope.kind === "institution") return [institutionConferences, jel];
  return [editionConferences, institutions];
}

/** Full distinct filter options for one scope, loaded server-side. */
export type PapersFacets = {
  conferences: { edition_id: string; series_id: string; name: string; year: number; papers: number }[];
  institutions: { id: string; name: string; papers: number }[];
  jel: { code: string; name: string | null }[];
};

const EMPTY_FACETS: PapersFacets = { conferences: [], institutions: [], jel: [] };

/** Shared empty facet set (also the fallback when a facet RPC is absent). */
export const EMPTY_PAPER_FACETS: PapersFacets = EMPTY_FACETS;

/** Shape returned by the `get_*_paper_facets` RPCs (raw codes, no names). */
type RawEdition = Omit<PapersFacets["conferences"][number], "name"> & { name?: string | null };
type RawFacetPayload = {
  conferences?: RawEdition[];
  institutions?: PapersFacets["institutions"];
  jel?: string[];
};

/**
 * Turn a raw facet RPC blob into {@link PapersFacets}, resolving JEL code names
 * against the taxonomy and defaulting missing series names.
 */
export function buildPapersFacets(
  payload: unknown,
  nameFor: (code: string) => string | null,
): PapersFacets {
  if (!payload || typeof payload !== "object") return EMPTY_FACETS;
  const raw = payload as RawFacetPayload;
  return {
    conferences: (raw.conferences ?? []).map((row) => ({
      ...row,
      name: row.name ?? row.series_id.toUpperCase(),
    })),
    institutions: raw.institutions ?? [],
    // The RPC returns the papers' own (level-3) codes; the filter offers level 2.
    jel: [...new Set((raw.jel ?? []).map((code) => jelFilterCode(code) ?? code))]
      .sort()
      .map((code) => ({ code, name: nameFor(code) })),
  };
}
