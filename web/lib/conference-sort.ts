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

export function compareConferenceRows(a: ConferenceTableRow, b: ConferenceTableRow, sort: SortState, reference: number): number {
  if (sort.key === "papers") {
    const delta = a.papers - b.papers;
    return sort.dir === "asc" ? delta : -delta;
  }
  if (sort.key === "cfp") return compareDates(a.cfpDeadline, b.cfpDeadline, reference, sort.dir);
  return compareDates(a.conferenceDate, b.conferenceDate, reference, sort.dir);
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
 * Does the series match the picked JEL code? Same rule as the SQL
 * `get_conferences_by_jel`: a one-letter code matches every level-2 code in
 * that section, a full level-2 code matches itself, and any code whose two-digit
 * group equals the pick also counts (so `E5` extends to `E51`…). An empty pick
 * matches everything.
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

/**
 * The listing's ordering: the requested column, then series with a published
 * programme first, then alphabetically so the table is stable. Single source of
 * truth for the server render and the client table.
 */
export function orderConferenceRows(rows: readonly ConferenceTableRow[], sort: SortState, reference: number): ConferenceTableRow[] {
  return [...rows].sort((a, b) => {
    const primary = compareConferenceRows(a, b, sort, reference);
    if (primary !== 0) return primary;
    if (a.hasProgram !== b.hasProgram) return a.hasProgram ? -1 : 1;
    return a.name.localeCompare(b.name);
  });
}

/** Start of today (UTC) used as the reference day for date sorting. */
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
 * column flips its direction (ascending arrows toggle to descending), while a
 * freshly chosen column starts descending — the order the segmented control
 * advertises. This is deliberately different from {@link parseSort}'s
 * "sort link href" semantics, so a clicked `?sort=` URL renders the same rows
 * on refresh.
 */
export function sortStateForClick(current: SortState, key: SortKey): SortState {
  if (current.key === key) return { key, dir: current.dir === "asc" ? "desc" : "asc" };
  return { key, dir: "desc" };
}

/** Coerce the `sort`/`dir` query params into a valid sort state. */
export function parseSort(sort?: string, dir?: string): SortState {
  const key = SORT_KEYS.includes(sort as SortKey) ? (sort as SortKey) : "papers";
  const direction = dir === "asc" || dir === "desc" ? (dir as SortDirection) : DEFAULT_SORT_DIR[key];
  return { key, dir: direction };
}

/** Ordering shown when the URL carries no `sort` param (papers, descending). */
export function defaultSort(): SortState {
  return { key: "papers", dir: DEFAULT_SORT_DIR.papers };
}

/**
 * URL init state: unlike {@link parseSort} (which is built for "next sort"
 * links), a bare `?sort=<key>` uses the direction a *click* on that column
 * produces, so a clicked link renders the same order on refresh.
 */
export function initialSortFromParams(sort?: string, dir?: string): SortState {
  if (!SORT_KEYS.includes(sort as SortKey)) return parseSort(sort, dir);
  const key = sort as SortKey;
  const direction = dir === "asc" || dir === "desc" ? (dir as SortDirection) : "desc";
  return { key, dir: direction };
}


