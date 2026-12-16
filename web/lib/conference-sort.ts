export type SortKey = "cfp" | "date" | "papers";
export type SortDirection = "asc" | "desc";
export type SortState = { key: SortKey; dir: SortDirection };

export type ConferenceTableRow = {
  series_id: string;
  name: string;
  href: string;
  location: string;
  /** CFP deadline of the next announced edition (null when none is upcoming). */
  cfpDeadline: string | null;
  cfpStatus: string | null;
  cfpVerifiedAt: string | null;
  /** Start date of the next announced edition (null when none is upcoming). */
  conferenceDate: string | null;
  papers: number;
  /** Series that already have a published programme (stable tie-break). */
  hasProgram: boolean;
  /** Level-2 JEL codes featured in the series' programme, most frequent first. */
  jelCodes: string[];
};

const DATE_EPOCH = (value: string | null): number | null => {
  if (!value) return null;
  const ms = new Date(`${value.slice(0, 10)}T00:00:00Z`).getTime();
  return Number.isNaN(ms) ? null : ms;
};

/**
 * Date ordering: dates at or after the reference day come first, nearest
 * first; then past dates, most recent first; missing/TBA values last. The
 * `dir` only flips which side of each group is shown first (asc: nearest
 * upcoming → oldest past; desc: oldest past → nearest upcoming), so missing
 * values always sink to the bottom.
 */
export function compareDates(a: string | null, b: string | null, reference: number, dir: SortDirection): number {
  const ta = DATE_EPOCH(a);
  const tb = DATE_EPOCH(b);
  if (ta === null && tb === null) return 0;
  if (ta === null) return 1;
  if (tb === null) return -1;
  const group = (t: number) => (t >= reference ? 0 : 1);
  const ga = group(ta);
  const gb = group(tb);
  if (ga !== gb) return dir === "asc" ? ga - gb : gb - ga;
  if (dir === "asc") return ta - tb;
  return tb - ta;
}

/**
 * Case-insensitive substring match over the columns the listing shows (name,
 * location, id). Shared by the server render and the client table so the same
 * `?q=` yields the same rows before and after hydration.
 */
export function rowMatchesTerm(row: ConferenceTableRow, term: string): boolean {
  if (!term) return true;
  return [row.name, row.location, row.series_id]
    .join(" ")
    .toLowerCase()
    .includes(term);
}

/**
 * Does the series match the picked JEL code? A one-letter code matches every
 * level-2 code in that section; a level-2 code matches itself or a finer code
 * in the same two-digit group (`E5` also covers `E51`…). Empty pick matches all.
 */
export function rowMatchesJel(codes: readonly string[] | undefined, pick: string): boolean {
  if (!pick) return true;
  if (!codes?.length) return false;
  const group = pick.slice(0, 2);
  return codes.some((code) => {
    if (pick.length === 1) return code.startsWith(pick);
    return code === pick || code.startsWith(group);
  });
}

/** The row's edition is upcoming: its start date is on/after the reference day. */
export function isUpcoming(row: ConferenceTableRow, reference: number): boolean {
  const ms = DATE_EPOCH(row.conferenceDate ?? null);
  return ms !== null && ms >= reference;
}

/** Days from the reference day until the deadline (negative: already closed). */
export function cfpDaysLeft(row: ConferenceTableRow, reference: number): number | null {
  const ms = DATE_EPOCH(row.cfpDeadline ?? null);
  return ms === null ? null : Math.round((ms - reference) / 86_400_000);
}

/**
 * The listing's ordering: the requested column, then series with a published
 * programme first, then alphabetically so the table is stable. "All
 * conferences" is the default view — open calls are surfaced by the "Open CFPs
 * only" toggle and the per-row deadline countdowns, not by reordering. Single
 * source of truth for the server render and the client table.
 */
export function orderConferenceRows(rows: readonly ConferenceTableRow[], sort: SortState, reference: number): ConferenceTableRow[] {
  const compare = (a: ConferenceTableRow, b: ConferenceTableRow): number =>
    sort.key === "papers"
      ? sort.dir === "asc"
        ? a.papers - b.papers
        : b.papers - a.papers
      : compareDates(
          sort.key === "cfp" ? a.cfpDeadline : a.conferenceDate,
          sort.key === "cfp" ? b.cfpDeadline : b.conferenceDate,
          reference,
          sort.dir,
        );
  return [...rows].sort((a, b) => {
    const primary = compare(a, b);
    if (primary !== 0) return primary;
    if (a.hasProgram !== b.hasProgram) return a.hasProgram ? -1 : 1;
    return a.name.localeCompare(b.name);
  });
}

/** Start of today (UTC) used as the reference day for sorting and countdowns. */
export function todayUtc(): number {
  const now = new Date();
  return Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
}

export const SORT_KEYS: readonly SortKey[] = ["cfp", "date", "papers"];

export const DEFAULT_SORT_DIR: Record<SortKey, SortDirection> = {
  cfp: "asc",
  date: "asc",
  papers: "desc",
};

/** Next direction when a header/sort control for `key` is activated. */
export function nextSortDir(sort: SortState, key: SortKey): SortDirection {
  return sort.key === key && sort.dir === "desc" ? "asc" : "desc";
}

/**
 * State after *clicking* a sort control for `key`. Clicking the already-active
 * column flips its direction, while a freshly chosen column starts in its
 * natural direction (soonest first for dates/deadlines, largest first for
 * papers). This is deliberately different from {@link parseSort}'s "sort link
 * href" semantics, so a clicked `?sort=` URL renders the same rows on refresh.
 */
export function sortStateForClick(current: SortState, key: SortKey): SortState {
  if (current.key === key) return { key, dir: current.dir === "asc" ? "desc" : "asc" };
  return { key, dir: DEFAULT_SORT_DIR[key] };
}

/** Coerce the `sort`/`dir` query params into a valid sort state. */
export function parseSort(sort?: string, dir?: string): SortState {
  const key = SORT_KEYS.includes(sort as SortKey) ? (sort as SortKey) : "date";
  const direction = dir === "asc" || dir === "desc" ? (dir as SortDirection) : DEFAULT_SORT_DIR[key];
  return { key, dir: direction };
}

/**
 * Ordering shown when the URL carries no `sort` param: the soonest upcoming
 * conference date first (past dates after, TBA last).
 */
export function defaultSort(): SortState {
  return { key: "date", dir: DEFAULT_SORT_DIR.date };
}

/**
 * URL init state: unlike {@link parseSort} (which is built for "next sort"
 * links), a bare `?sort=<key>` uses the direction a *click* on that column
 * produces, so a clicked link renders the same order on refresh.
 */
export function initialSortFromParams(sort?: string, dir?: string): SortState {
  if (!SORT_KEYS.includes(sort as SortKey)) return parseSort(sort, dir);
  const key = sort as SortKey;
  const direction = dir === "asc" || dir === "desc" ? (dir as SortDirection) : DEFAULT_SORT_DIR[key];
  return { key, dir: direction };
}



/**
 * Does the row's region match the picked country or continent? Matches against
 * the visible `City, Country` label (and the country on its own), so "Germany"
 * and "Europe" (via `countryRegions`) both resolve. Empty pick = everything.
 */
export function regionLabel(row: ConferenceTableRow): string {
  const parts = row.location.split(",");
  const country = parts.length > 1 ? parts[parts.length - 1].trim() : "";
  return countryRegions(country) ? `${country} (${countryRegions(country)})` : country;
}

/** Map a country name to its continent, for the region picker. */
export function countryRegions(country: string | null | undefined): string | null {
  if (!country) return null;
  return COUNTRY_REGION[country.trim()] ?? null;
}

export function rowMatchesRegion(row: ConferenceTableRow, region: string): boolean {
  if (!region) return true;
  const place = row.location.toLowerCase();
  const country = row.location.split(",").slice(-1)[0]?.trim() ?? "";
  return (
    place.includes(region.toLowerCase()) ||
    (countryRegions(country) ?? "").toLowerCase() === region.toLowerCase()
  );
}

/** Continents used by the region filter, in display order. */
export const REGIONS = ["Europe", "North America", "Asia", "Latin America", "Africa", "Oceania"] as const;
export type Region = (typeof REGIONS)[number];

// Country → continent for the countries the corpus actually lists. Kept small:
// unknown countries simply never match a continent and fall back to country-name
// matching against the location label.
const COUNTRY_REGION: Record<string, Region> = {
  ...Object.fromEntries(
    (
      "Albania,Andorra,Austria,Belgium,Bosnia and Herzegovina,Bulgaria,Croatia,Cyprus,Czech Republic,Czechia,Denmark,Estonia,Finland,France,Germany,Greece,Hungary,Iceland,Ireland,Italy,Kosovo,Latvia,Liechtenstein,Lithuania,Luxembourg,Malta,Moldova,Monaco,Montenegro,Netherlands,North Macedonia,Norway,Poland,Portugal,Romania,Russia,Serbia,Slovakia,Slovenia,Spain,Sweden,Switzerland,Turkey,Ukraine,United Kingdom,England,Scotland,Wales,Northern Ireland"
    )
      .split(",")
      .map((name) => [name, "Europe"] as const),
  ),
  ...Object.fromEntries(
    "Canada,United States,USA,US,Mexico".split(",").map((name) => [name, name === "Mexico" ? "Latin America" : "North America"] as const),
  ),
  ...Object.fromEntries(
    "China,Japan,South Korea,Korea,Singapore,India,Indonesia,Malaysia,Thailand,Vietnam,Philippines,Hong Kong,Taiwan,Israel,United Arab Emirates,Qatar,Saudi Arabia,Pakistan,Bangladesh,Sri Lanka,Nepal".split(",").map((name) => [name, "Asia"] as const),
  ),
  ...Object.fromEntries(
    "Argentina,Brazil,Chile,Colombia,Peru,Uruguay,Paraguay,Bolivia,Ecuador,Venezuela,Costa Rica,Panama,Guatemala,Dominican Republic,Cuba,Jamaica,Trinidad and Tobago".split(",").map((name) => [name, "Latin America"] as const),
  ),
  ...Object.fromEntries(
    "South Africa,Kenya,Nigeria,Ghana,Egypt,Morocco,Tunisia,Ethiopia,Tanzania,Uganda,Rwanda,Senegal,Ivory Coast,Cameroon,Botswana,Namibia,Zambia,Zimbabwe,Mozambique,Algeria".split(",").map((name) => [name, "Africa"] as const),
  ),
  ...Object.fromEntries(
    "Australia,New Zealand,Fiji,Papua New Guinea".split(",").map((name) => [name, "Oceania"] as const),
  ),
};
