"use client";

import Link from "next/link";
import { useMemo, useState } from "react";
import { HairlineBar, Segmented, inputClass } from "@/components/ui";
import { countdown, fmtDate } from "@/lib/format";
import {
  DEFAULT_SORT_DIR,
  REGIONS,
  cfpDaysLeft,
  isUpcoming,
  orderConferenceRows,
  regionLabel,
  rowMatchesJel,
  rowMatchesRegion,
  rowMatchesTerm,
  sortStateForClick,
  type ConferenceTableRow,
  type Region,
  type SortKey,
  type SortState,
} from "@/lib/conference-sort";

export type JelPickerOption = {
  code: string;
  label: string;
  /** Section (level-1) options are optgroups; level-2 codes are their entries. */
  section?: boolean;
};

/** Quick-select research fields shown as chips (label + JEL letter). */
const FIELD_CHIPS: { code: string; label: string }[] = [
  { code: "E", label: "Macro" },
  { code: "G", label: "Finance" },
  { code: "J", label: "Labor" },
  { code: "Q", label: "Climate" },
  { code: "F", label: "Trade" },
  { code: "I", label: "Health" },
  { code: "H", label: "Public" },
  { code: "D", label: "Micro" },
];

const COLUMNS: { key: SortKey; label: string; className: string }[] = [
  { key: "cfp", label: "Next CFP deadline", className: "px-4 py-3" },
  { key: "date", label: "Next Conference date", className: "hidden px-4 py-3 sm:table-cell" },
  { key: "papers", label: "Papers", className: "px-4 py-3" },
];

const SORT_OPTIONS: { value: SortKey; label: string; title: string }[] = [
  { value: "date", label: "Next Conference date", title: "Sort by next conference start date (soonest first)" },
  { value: "cfp", label: "Next CFP deadline", title: "Sort by next call-for-papers deadline" },
  { value: "papers", label: "Papers", title: "Sort by number of papers" },
];

const chipClass = (active: boolean) =>
  `inline-flex items-center gap-1 rounded-full border px-2.5 py-1 font-mono text-[10px] uppercase tracking-[0.1em] transition ${
    active
      ? "border-navy bg-navy text-white"
      : "border-stone-line text-muted hover:border-navy hover:text-navy"
  }`;

/**
 * Rewrite `q`/`sort`/`dir`/`jel`/`region`/`open` in the address bar without a
 * Next.js navigation, so a filtered view stays shareable and survives a refresh
 * while filtering itself stays in-memory. Defaults (soonest conference date,
 * region "all") are omitted so the bare URL stays clean.
 */
export function writeListUrl(next: {
  q?: string;
  sort: SortState;
  jel?: string;
  region?: string;
  open?: boolean;
}): void {
  if (typeof window === "undefined") return;
  const params = new URLSearchParams(window.location.search);
  if (next.q) params.set("q", next.q);
  else params.delete("q");
  if (next.sort.key === "date" && next.sort.dir === "asc") {
    params.delete("sort");
    params.delete("dir");
  } else {
    params.set("sort", next.sort.key);
    params.set("dir", next.sort.dir);
  }
  if (next.jel) params.set("jel", next.jel);
  else params.delete("jel");
  if (next.region) params.set("region", next.region);
  else params.delete("region");
  if (next.open) params.set("open", "1");
  else params.delete("open");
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

/** "Closes in 6 days" / "Closed 12 days ago" badge for the CFP column. */
function CfpCountdown({ days }: { days: number | null }) {
  if (days === null) return null;
  const open = days >= 0;
  const text = countdown(days);
  return (
    <span
      className={`inline-flex items-center whitespace-nowrap rounded-full px-2 py-0.5 text-xs font-medium ${
        open
          ? "bg-emerald-flag-soft text-emerald-flag"
          : "bg-shelf text-muted"
      }`}
    >
      {open ? `Closes ${text}` : `Closed ${text}`}
    </span>
  );
}

/** "In 6 days" / "Starts in 2 months" badge for the conference-date column. */
function DateCountdown({ days }: { days: number | null }) {
  if (days === null || days < 0) return null;
  return (
    <span className="inline-flex items-center whitespace-nowrap rounded-full bg-accent-soft px-2 py-0.5 text-xs font-medium text-navy">
      {days === 0 ? "Today" : days === 1 ? "Tomorrow" : `In ${countdown(days).replace(/^in /, "")}`}
    </span>
  );
}

/**
 * The conference listing table. Receives the whole (tiny — tens of rows)
 * series list from the server and filters/sorts it in memory: a search, a JEL
 * or region pick and the open-CFP toggle never trigger a server render or an
 * RSC cache miss. All filters are initialised from the incoming URL so shared
 * or refreshed links render the same content on the server and after hydration.
 */
export function ConferenceTable({
  rows,
  initialQ,
  initialSort,
  initialJel,
  initialJelLabel,
  initialRegion,
  initialOpen,
  jelOptions,
  reference,
  empty,
}: {
  rows: ConferenceTableRow[];
  initialQ: string;
  initialSort: SortState;
  /** JEL scope from the URL (`""` = all codes). */
  initialJel: string;
  /** Display label for `initialJel`, resolved on the server. */
  initialJelLabel: string | null;
  initialRegion: string;
  initialOpen: boolean;
  jelOptions: JelPickerOption[];
  /** Reference day (UTC midnight); server-computed so the initial server order
   *  equals the client order and countdowns agree. */
  reference: number;
  empty: React.ReactNode;
}) {
  const [query, setQuery] = useState(initialQ);
  const [sort, setSort] = useState<SortState>(initialSort);
  const [jel, setJel] = useState(initialJel);
  const [region, setRegion] = useState(initialRegion);
  const [openOnly, setOpenOnly] = useState(initialOpen);

  const maxPapers = useMemo(() => Math.max(1, ...rows.map((row) => row.papers)), [rows]);
  const term = query.trim().toLowerCase();
  const openCalls = useMemo(
    () =>
      rows.filter((row) => {
        const days = cfpDaysLeft(row, reference);
        return isUpcoming(row, reference) && days !== null && days >= 0;
      }).length,
    [rows, reference],
  );
  const matches = useMemo(
    () =>
      rows.filter(
        (row) =>
          rowMatchesJel(row.jelCodes, jel) &&
          rowMatchesTerm(row, term) &&
          rowMatchesRegion(row, region) &&
          (!openOnly || (isUpcoming(row, reference) && (cfpDaysLeft(row, reference) ?? -1) >= 0)),
      ),
    [rows, jel, term, region, openOnly, reference],
  );
  const visible = useMemo(() => orderConferenceRows(matches, sort, reference), [matches, sort, reference]);
  const jelLabel = jel ? jelOptions.find((option) => option.code === jel)?.label ?? initialJelLabel ?? jel : null;
  const regionCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const row of rows) {
      const label = regionLabel(row);
      if (!label) continue;
      const continent = label.match(/\(([^)]+)\)$/)?.[1] ?? null;
      if (continent) counts.set(continent, (counts.get(continent) ?? 0) + 1);
      const country = label.replace(/\s*\(.*\)$/, "");
      counts.set(country, (counts.get(country) ?? 0) + 1);
    }
    return counts;
  }, [rows]);
  const regionOptions = useMemo(
    () => ({
      continents: REGIONS.filter((name) => regionCounts.has(name)),
      countries: [...regionCounts.keys()]
        .filter((name) => !REGIONS.includes(name as Region))
        .sort((a, b) => a.localeCompare(b)),
    }),
    [regionCounts],
  );

  const writeAll = (next: { sort?: SortState; jel?: string; region?: string; open?: boolean; q?: string }) =>
    writeListUrl({
      q: (next.q ?? query).trim(),
      sort: next.sort ?? sort,
      jel: next.jel ?? jel,
      region: next.region ?? region,
      open: next.open ?? openOnly,
    });

  const onSort = (key: SortKey) => {
    const next = sortStateForClick(sort, key);
    setSort(next);
    writeAll({ sort: next });
  };
  const onSegment = (key: SortKey) => {
    const next = { key, dir: DEFAULT_SORT_DIR[key] } satisfies SortState;
    setSort(next);
    writeAll({ sort: next });
  };
  const onQueryChange = (next: string) => {
    setQuery(next);
    writeAll({ q: next });
  };
  const onJelChange = (next: string) => {
    setJel(next);
    writeAll({ jel: next });
  };
  const onRegionChange = (next: string) => {
    setRegion(next);
    writeAll({ region: next });
  };
  const toggleOpen = () => {
    setOpenOnly(!openOnly);
    writeAll({ open: !openOnly });
  };
  const toggleField = (code: string) => {
    const next = jel === code ? "" : code;
    setJel(next);
    writeAll({ jel: next });
  };
  const clearAll = () => {
    setJel("");
    setRegion("");
    setOpenOnly(false);
    writeListUrl({ q: query.trim(), sort });
  };

  const filtered = jel !== "" || region !== "" || openOnly || term !== "";
  const sections = jelOptions.filter((option) => option.section);
  const codes = jelOptions.filter((option) => !option.section);

  return (
    <>
      <div className="flex flex-col gap-3 px-4 pb-4 pt-4">
        {/* Row 1: text search, region, JEL combobox, sort */}
        <div className="flex flex-col gap-2.5 md:flex-row md:flex-wrap md:items-center">
          <label className="relative block w-full max-w-md md:min-w-[200px] md:flex-1">
            <span className="sr-only">Filter conferences by name, city or country</span>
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
            value={region}
            onChange={(event) => onRegionChange(event.target.value)}
            aria-label="Filter conferences by region or country"
            className={`${inputClass} box-border h-10 w-full cursor-pointer md:w-44`}
          >
            <option value="">All regions</option>
            {regionOptions.continents.length ? (
              <optgroup label="Continents">
                {regionOptions.continents.map((name) => (
                  <option key={name} value={name}>
                    {name} ({regionCounts.get(name) ?? 0})
                  </option>
                ))}
              </optgroup>
            ) : null}
            {regionOptions.countries.length ? (
              <optgroup label="Countries">
                {regionOptions.countries.map((name) => (
                  <option key={name} value={name}>
                    {name} ({regionCounts.get(name) ?? 0})
                  </option>
                ))}
              </optgroup>
            ) : null}
          </select>
          <select
            value={jel}
            onChange={(event) => onJelChange(event.target.value)}
            aria-label="Filter conferences by JEL field"
            className={`${inputClass} box-border h-10 w-full cursor-pointer md:w-52`}
          >
            <option value="">All JEL fields</option>
            <optgroup label="Sections (all sub-codes)">
              {sections.map((option) => (
                <option key={option.code} value={option.code}>
                  {option.label}
                </option>
              ))}
            </optgroup>
            <optgroup label="JEL codes">
              {codes.map((option) => (
                <option key={option.code} value={option.code}>
                  {option.label}
                </option>
              ))}
            </optgroup>
          </select>
          <div className="flex flex-wrap items-center gap-3 md:ml-auto">
            <p className="font-mono text-[10px] uppercase tracking-[0.14em] text-muted">Sort by</p>
            <div className="flex h-10 items-center [&_[role=tablist]]:h-10 [&_[role=tab]]:h-full [&_[role=tab]]:px-3">
              <Segmented options={SORT_OPTIONS} value={sort.key} onChange={onSegment} />
            </div>
          </div>
        </div>

        {/* Row 2: open-CFP toggle + quick research fields */}
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={toggleOpen}
            aria-pressed={openOnly}
            className={`inline-flex h-8 items-center gap-1.5 rounded-full border px-3 text-xs font-medium transition ${
              openOnly
                ? "border-emerald-flag bg-emerald-flag text-white"
                : "border-emerald-flag/60 bg-emerald-flag-soft text-emerald-flag hover:border-emerald-flag"
            }`}
          >
            <span aria-hidden className={`h-1.5 w-1.5 rounded-full ${openOnly ? "bg-white" : "bg-emerald-flag"}`} />
            Open CFPs only ({openCalls})
          </button>
          <span aria-hidden className="mx-1 hidden h-5 w-px bg-stone-line sm:block" />
          <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Quick filter by research field">
            {FIELD_CHIPS.map((chip) => (
              <button
                key={chip.code}
                type="button"
                onClick={() => toggleField(chip.code)}
                aria-pressed={jel === chip.code}
                title={`${chip.label} (JEL ${chip.code})`}
                className={chipClass(jel === chip.code)}
              >
                <span className="font-semibold">{chip.code}</span>
                <span className="normal-case tracking-normal">{chip.label}</span>
              </button>
            ))}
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
              title={`${jelLabel} — click to show all JEL fields`}
              className={chipClass(true)}
            >
              {jel}
              <span aria-hidden>×</span>
              <span className="sr-only">Remove JEL filter: {jelLabel}</span>
            </button>
          ) : null}
          {region ? (
            <button
              type="button"
              onClick={() => onRegionChange("")}
              title={`${region} — click to show all regions`}
              className={chipClass(true)}
            >
              <span className="normal-case tracking-normal">{region.replace(/\s*\(.*\)$/, "")}</span>
              <span aria-hidden>×</span>
              <span className="sr-only">Remove region filter</span>
            </button>
          ) : null}
          {filtered ? (
            <button type="button" onClick={clearAll} className="text-navy underline-offset-2 hover:underline">
              Clear filters
            </button>
          ) : (
            <span>Sorted by the soonest next conference date; each row links to the series hub with its papers and institutions.</span>
          )}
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
          {visible.map((row) => {
            const cfpDays = cfpDaysLeft(row, reference);
            const daysToStart =
              row.conferenceDate === null
                ? null
                : Math.round((Date.parse(`${row.conferenceDate.slice(0, 10)}T00:00:00Z`) - reference) / 86_400_000);
            return (
              <tr key={row.series_id} className="cv-auto group align-top transition-colors hover:bg-row-hover">
                <td className="px-4 py-3">
                  <Link
                    href={row.href}
                    prefetch={false}
                    className="font-serif text-[1.02rem] text-ink transition-colors hover:text-navy hover:underline"
                  >
                    {row.name.trim()}
                    <span aria-hidden className="whitespace-nowrap text-xs text-stone-400 group-hover:text-navy">
                      {"\u00a0→"}
                    </span>
                  </Link>
                  <div className="mt-0.5 text-xs text-muted">{row.location || "Location TBA"}</div>
                </td>
                <td className="px-4 py-3">
                  <div className="metric text-sm text-ink">
                    {row.cfpDeadline ? fmtDate(row.cfpDeadline) : <span className="text-muted">TBA</span>}
                  </div>
                  <div className="mt-1">
                    <CfpCountdown days={cfpDays} />
                  </div>
                </td>
                <td className="hidden px-4 py-3 sm:table-cell">
                  <div className="metric text-sm text-ink">
                    {row.conferenceDate ? fmtDate(row.conferenceDate) : <span className="text-muted">TBA</span>}
                  </div>
                  <div className="mt-1">
                    <DateCountdown days={daysToStart} />
                  </div>
                </td>
                <td className="px-4 py-3">
                  <span className="metric text-sm text-ink tabular-nums">{row.papers.toLocaleString()}</span>
                  <div className="mt-1 w-20">
                    <HairlineBar value={row.papers} max={maxPapers} />
                  </div>
                </td>
              </tr>
            );
          })}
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
