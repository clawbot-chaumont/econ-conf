"use client";

import Link from "next/link";
import { useMemo, useState } from "react";
import { StatusBadge } from "@/components/StatusBadge";
import { HairlineBar, Segmented, inputClass } from "@/components/ui";
import { fmtDate } from "@/lib/format";
import {
  DEFAULT_SORT_DIR,
  orderConferenceRows,
  rowMatchesJel,
  rowMatchesTerm,
  sortStateForClick,
  type ConferenceTableRow,
  type SortKey,
  type SortState,
} from "@/lib/conference-sort";

export type JelPickerOption = { code: string; label: string };

const COLUMNS: { key: SortKey; label: string; className: string }[] = [
  { key: "cfp", label: "Next CFP deadline", className: "px-4 py-3" },
  { key: "date", label: "Next Conference date", className: "hidden px-4 py-3 sm:table-cell" },
  { key: "papers", label: "Papers", className: "px-4 py-3" },
];

const SORT_OPTIONS: { value: SortKey; label: string; title: string }[] = [
  { value: "cfp", label: "Next CFP deadline", title: "Sort by next call-for-papers deadline" },
  { value: "date", label: "Next Conference date", title: "Sort by next conference start date" },
  { value: "papers", label: "Papers", title: "Sort by number of papers" },
];

/**
 * Rewrite `q`/`sort`/`dir`/`jel` in the address bar without a Next.js
 * navigation, so a filtered or re-sorted view stays shareable and survives a
 * refresh while filtering itself stays in-memory. A default
 * `?sort=papers&dir=desc` is omitted so the bare URL stays clean.
 */
export function writeListUrl(next: { q?: string; sort: SortState; jel?: string }): void {
  if (typeof window === "undefined") return;
  const params = new URLSearchParams(window.location.search);
  if (next.q) params.set("q", next.q);
  else params.delete("q");
  if (next.sort.key === "papers" && next.sort.dir === "desc") {
    params.delete("sort");
    params.delete("dir");
  } else {
    params.set("sort", next.sort.key);
    params.set("dir", next.sort.dir);
  }
  if (next.jel) params.set("jel", next.jel);
  else params.delete("jel");
  const qs = params.toString();
  window.history.replaceState(null, "", qs ? `?${qs}` : window.location.pathname);
}

function SortHeader({
  sortKey,
  sort,
  label,
  className,
  onSort,
}: {
  sortKey: SortKey;
  sort: SortState;
  label: string;
  className: string;
  onSort: (key: SortKey) => void;
}) {
  const active = sort.key === sortKey;
  const arrow = active ? (sort.dir === "asc" ? "↑" : "↓") : "↕";
  return (
    <th
      scope="col"
      className={`${className} font-normal`}
      aria-sort={active ? (sort.dir === "asc" ? "ascending" : "descending") : "none"}
    >
      <button
        type="button"
        onClick={() => onSort(sortKey)}
        className={`inline-flex items-center gap-1 whitespace-nowrap uppercase transition-colors hover:text-navy ${
          active ? "text-navy" : "text-muted"
        }`}
        title={`Sort by ${label.toLowerCase()}${active ? (sort.dir === "asc" ? " (descending)" : " (ascending)") : ""}`}
      >
        {label}
        <span aria-hidden className={active ? "text-terracotta" : "text-stone-400"}>
          {arrow}
        </span>
      </button>
    </th>
  );
}

/**
 * The conference listing table. Receives the whole (tiny — tens of rows)
 * series list from the server and filters/sorts it in memory: a search or a
 * sort click never triggers a server render or an RSC cache miss. `q` and
 * `sort` are initialised from the incoming URL so shared or refreshed links
 * render the same content on the server and after hydration (no mismatch —
 * only browser-only event handlers mutate state or the URL).
 */
export function ConferenceTable({
  rows,
  initialQ,
  initialSort,
  initialJel,
  initialJelLabel,
  jelOptions,
  reference,
  now,
  empty,
}: {
  rows: ConferenceTableRow[];
  initialQ: string;
  initialSort: SortState;
  /** JEL scope from the URL (`""` = all codes). Matching runs in the browser,
   *  so `?jel=` is answered from the same cached listing, not a server render. */
  initialJel: string;
  /** Display label for `initialJel`, resolved on the server so the scope chip
   *  and the select render identically before and after hydration. */
  initialJelLabel: string | null;
  jelOptions: JelPickerOption[];
  /** Reference day (UTC midnight) for date ordering; server-computed so the
   *  initial server order equals the client order. */
  reference: number;
  /** Reference day used to count open calls, again server-computed. */
  now: number;
  empty: React.ReactNode;
}) {
  const [query, setQuery] = useState(initialQ);
  const [sort, setSort] = useState<SortState>(initialSort);
  const [jel, setJel] = useState(initialJel);

  const maxPapers = useMemo(() => Math.max(1, ...rows.map((row) => row.papers)), [rows]);
  const term = query.trim().toLowerCase();
  const visible = useMemo(
    () =>
      orderConferenceRows(
        rows.filter((row) => rowMatchesJel(row.jelCodes, jel) && rowMatchesTerm(row, term)),
        sort,
        reference,
      ),
    [rows, jel, term, sort, reference],
  );
  const openCalls = useMemo(() => {
    const upcoming = (value: string | null) => {
      if (!value) return false;
      const ms = new Date(`${value.slice(0, 10)}T00:00:00Z`).getTime();
      return !Number.isNaN(ms) && ms >= now;
    };
    return rows.filter((row) => upcoming(row.cfpDeadline)).length;
  }, [rows, now]);
  const jelLabel = jel ? jelOptions.find((option) => option.code === jel)?.label ?? initialJelLabel ?? jel : null;

  const onSort = (key: SortKey) => {
    const next = sortStateForClick(sort, key);
    setSort(next);
    writeListUrl({ q: query.trim(), sort: next, jel });
  };

  const onQueryChange = (next: string) => {
    setQuery(next);
    writeListUrl({ q: next.trim(), sort, jel });
  };

  const onSegment = (key: SortKey) => {
    const next = { key, dir: DEFAULT_SORT_DIR[key] } satisfies SortState;
    setSort(next);
    writeListUrl({ q: query.trim(), sort: next, jel });
  };

  const onJelChange = (next: string) => {
    setJel(next);
    writeListUrl({ q: query.trim(), sort, jel: next });
  };

  return (
    <>
      <div className="flex flex-col gap-3 px-4 pb-4 pt-4">
        <div className="flex flex-col gap-2.5 sm:flex-row sm:flex-wrap sm:items-center">
          <label className="relative block w-full max-w-md sm:min-w-[220px] sm:flex-1">
            <span className="sr-only">Filter conferences</span>
            <input
              type="search"
              value={query}
              onChange={(event) => onQueryChange(event.target.value)}
              placeholder="Filter by name, acronym, city, or country"
              className={`${inputClass} box-border h-10 min-w-0`}
              autoComplete="off"
            />
          </label>
          <select
            value={jel}
            onChange={(event) => onJelChange(event.target.value)}
            aria-label="Filter conferences by JEL code"
            className={`${inputClass} box-border h-10 w-full cursor-pointer sm:w-56`}
          >
            <option value="">All JEL codes</option>
            {jelOptions.map((option) => (
              <option key={option.code} value={option.code}>
                {option.label}
              </option>
            ))}
          </select>
          <div className="flex flex-wrap items-center gap-3 sm:ml-auto">
            <p className="font-mono text-[10px] uppercase tracking-[0.14em] text-muted">Sort by</p>
            <div className="flex h-10 items-center [&_[role=tablist]]:h-10 [&_[role=tab]]:h-full [&_[role=tab]]:px-3">
              <Segmented options={SORT_OPTIONS} value={sort.key} onChange={onSegment} />
            </div>
          </div>
        </div>
        <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted" aria-live="polite">
          <span>
            {visible.length !== rows.length
              ? `${visible.length} of ${rows.length} conference series.`
              : `${rows.length} conference series, ${openCalls} with an open call for papers.`}
          </span>
          {jel && jelLabel ? (
            <button
              type="button"
              onClick={() => onJelChange("")}
              title={`${jelLabel} — click to show all JEL codes`}
              className="inline-flex items-center gap-1 rounded-full border border-stone-line px-2 py-0.5 font-mono text-[10px] uppercase tracking-[0.1em] text-navy hover:border-navy"
            >
              {jel}
              <span aria-hidden>×</span>
              <span className="sr-only">Remove JEL filter: {jelLabel}</span>
            </button>
          ) : null}
          <span>Each row links to the series hub with its papers, institutions and deadlines.</span>
        </p>
      </div>

      <table className="w-full min-w-[40rem] text-left text-sm">
        <thead className="border-b border-stone-line bg-shelf">
          <tr className="font-mono text-[10px] uppercase tracking-[0.14em] text-muted">
            <th scope="col" className="px-4 py-3 font-normal">
              Conference
            </th>
            {COLUMNS.map((column) => (
              <SortHeader
                key={column.key}
                sortKey={column.key}
                sort={sort}
                label={column.label}
                className={column.className}
                onSort={onSort}
              />
            ))}
          </tr>
        </thead>
        <tbody className="divide-y divide-stone-line">
          {visible.map((row) => (
            <tr key={row.series_id} className="cv-auto group align-top transition-colors hover:bg-row-hover">
              <td className="px-4 py-3">
                <Link
                  href={row.href}
                  prefetch={false}
                  className="font-serif text-[1.02rem] text-ink transition-colors hover:text-navy hover:underline"
                >
                  {row.name.trim()}
                  <span aria-hidden className="whitespace-nowrap text-xs text-stone-400 group-hover:text-navy">{"\u00a0→"}</span>
                </Link>
                <div className="mt-0.5 text-xs text-muted">{row.location || "Location TBA"}</div>
              </td>
              <td className="px-4 py-3">
                <div className="metric text-sm text-ink">
                  {row.cfpDeadline ? fmtDate(row.cfpDeadline) : <span className="text-muted">TBA</span>}
                </div>
                <div className="mt-1">
                  <StatusBadge
                    status={row.cfpStatus as "confirmed" | "estimated" | "tba" | null}
                    verifiedAt={row.cfpVerifiedAt}
                  />
                </div>
              </td>
              <td className="hidden px-4 py-3 sm:table-cell">
                <div className="metric text-sm text-ink">
                  {row.conferenceDate ? fmtDate(row.conferenceDate) : <span className="text-muted">TBA</span>}
                </div>
              </td>
              <td className="px-4 py-3">
                <span className="metric text-sm text-ink tabular-nums">{row.papers.toLocaleString()}</span>
                <div className="mt-1 w-20">
                  <HairlineBar value={row.papers} max={maxPapers} />
                </div>
              </td>
            </tr>
          ))}
          {visible.length === 0 ? (
            <tr>
              <td colSpan={4} className="px-4 py-12 text-center text-sm text-muted">
                {empty}
              </td>
            </tr>
          ) : null}
        </tbody>
      </table>
    </>
  );
}
