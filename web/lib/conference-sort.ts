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

/** Coerce the `sort`/`dir` query params into a valid sort state. */
export function parseSort(sort?: string, dir?: string): SortState {
  const key = SORT_KEYS.includes(sort as SortKey) ? (sort as SortKey) : "papers";
  const direction = dir === "asc" || dir === "desc" ? (dir as SortDirection) : DEFAULT_SORT_DIR[key];
  return { key, dir: direction };
}
