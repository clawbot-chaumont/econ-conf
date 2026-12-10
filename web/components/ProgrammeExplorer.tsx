"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import posthog from "posthog-js";
import type { PaperSearchRow } from "@/lib/types";
import { ProgrammeSheet, type ProgrammeSession } from "@/components/ProgrammeSheet";

type Filter = { kind: "institution" | "jel"; value: string } | null;

export function ProgrammeExplorer({
  editionId,
  papers,
  sessions,
  descriptions,
  total,
  institutions,
  jelOptions,
  initialFilter,
  clearHref,
  editionSwitcher,
  showSessions = true,
  title = "Programme",
  showFilters = true,
}: {
  editionId: string;
  papers: PaperSearchRow[];
  sessions: ProgrammeSession[];
  descriptions: { code: string; description: string }[];
  total: number;
  institutions: { id: string; name: string }[];
  jelOptions: { code: string; name: string }[];
  initialFilter: Filter;
  clearHref: string;
  /** Optional control (e.g. an edition selector) placed before the view toggle. */
  editionSwitcher?: React.ReactNode;
  /** Sessions are edition-scoped; hide the toggle/grouping on multi-edition lists. */
  showSessions?: boolean;
  title?: string;
  /** When false, only the edition switcher and the sheet are shown. */
  showFilters?: boolean;
}) {
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<Filter>(initialFilter);
  const [view, setView] = useState<"papers" | "sessions">("papers");
  const bySession = showSessions ? view : "papers";

  // Rows shown when a filter or query is active. The initial `papers` prop only
  // carries the first page of the edition, so filtering it client-side would
  // undercount institutions on large editions; instead we ask the server for the
  // full matching set (the same set the institution tallies are computed over).
  const [filteredRows, setFilteredRows] = useState<PaperSearchRow[] | null>(null);
  const [pending, setPending] = useState(false);
  const latest = useRef(0);

  const hasActive = Boolean(query.trim()) || Boolean(filter);

  // The server hands us only the first page of an edition. If it is shorter than
  // the edition total (large editions), load the full set after hydration so the
  // unfiltered programme, counts and session grouping cover every paper.
  const needsFullSet = papers.length < total;

  useEffect(() => {
    const q = query.trim();

    // No filter/query and the initial page is already complete: nothing to load.
    if (!hasActive && !needsFullSet) {
      latest.current += 1;
      setFilteredRows(null);
      setPending(false);
      return;
    }

    const params = new URLSearchParams({ scope: `conference:${editionId}` });
    if (filter?.kind === "institution") params.set("institution", filter.value);
    if (filter?.kind === "jel") params.set("jel", filter.value);
    if (q) params.set("q", q);

    const request = ++latest.current;
    setPending(true);
    const timer = setTimeout(() => {
      fetch(`/api/papers?${params.toString()}`)
        .then((response) => (response.ok ? (response.json() as Promise<{ papers: PaperSearchRow[] }>) : null))
        .then((payload) => {
          if (request === latest.current && payload) setFilteredRows(payload.papers);
        })
        .catch(() => {
          // Keep the previous rows on failure; the controls still reflect intent.
        })
        .finally(() => {
          if (request === latest.current) setPending(false);
        });
    }, 200);

    return () => clearTimeout(timer);
  }, [editionId, query, filter, hasActive, needsFullSet]);

  // Rows to render: the server result once loaded, else the initial page. When
  // filtered, the server result is the complete matching set; when unfiltered on
  // a large edition it is the complete edition, otherwise the initial page.
  const visibleRows = filteredRows ?? papers;
  const visibleTotal = total;

  // Show every known session so the grouped view never goes blank; papers with
  // no session name simply belong to no group and surface in the flat view.
  const visibleSessions = sessions;

  // Report programme filtering once the user stops typing (or changes a filter).
  const filterReportSent = useRef("");
  useEffect(() => {
    if (!query.trim() && !filter) return;
    if (filterReportSent.current === `${query}|${filter?.kind}|${filter?.value}`) return;
    const timer = setTimeout(() => {
      filterReportSent.current = `${query}|${filter?.kind}|${filter?.value}`;
      posthog.capture("programme_filtered", {
        query_length: query.trim().length,
        filter_kind: filter?.kind ?? null,
        filter_value: filter?.value ?? null,
        results: visibleRows.length,
        total: visibleTotal,
      });
    }, 800);
    return () => clearTimeout(timer);
  }, [query, filter, visibleRows.length, visibleTotal]);

  const filterLabel = filter
    ? filter.kind === "institution"
      ? institutions.find((row) => row.id === filter.value)?.name ?? filter.value
      : `${filter.value} · ${jelOptions.find((row) => row.code === filter.value)?.name ?? ""}`.replace(" · ", " ")
    : null;

  return (
    <section id="programme" className="scroll-mt-24">
      <div className="mb-3 flex flex-col gap-2 lg:flex-row lg:items-center">
        {editionSwitcher ? <div className="shrink-0 self-start">{editionSwitcher}</div> : null}
        {/* View toggle stays compact and never stretches. */}
        {showSessions ? (
        <div className="box-border inline-flex h-10 shrink-0 items-center self-start rounded-md border border-stone-line bg-paper p-0.5 text-xs">
          <button
            type="button"
            onClick={() => {
              setView("papers");
              posthog.capture("programme_view_changed", { view: "papers" });
            }}
            aria-pressed={view === "papers"}
            className={`box-border h-full rounded px-3 ${view === "papers" ? "bg-navy text-white" : "text-muted hover:text-navy"}`}
          >
            Papers ({visibleRows.length.toLocaleString()})
          </button>
          {sessions.length ? (
            <button
              type="button"
              onClick={() => {
                setView("sessions");
                posthog.capture("programme_view_changed", { view: "sessions" });
              }}
              aria-pressed={view === "sessions"}
              className={`box-border h-full rounded px-3 ${view === "sessions" ? "bg-navy text-white" : "text-muted hover:text-navy"}`}
            >
              By session ({sessions.length})
            </button>
          ) : null}
        </div>
        ) : null}

        {/* Search takes the free space; selects stay compact beside it. */}
        {showFilters ? (
        <div className="flex flex-1 flex-col gap-2 sm:flex-row sm:items-center">
          <input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Filter by title or author…"
            aria-label="Filter by paper title or author"
            className="box-border h-10 min-w-0 flex-1 rounded-md border border-stone-line bg-paper px-3 text-sm leading-none text-ink outline-none placeholder:text-slate-400 focus:border-navy"
          />

          <select
            aria-label="Filter by institution"
            value={filter?.kind === "institution" ? filter.value : ""}
            onChange={(event) =>
              setFilter(event.target.value ? { kind: "institution", value: event.target.value } : null)
            }
            className="box-border h-10 w-full rounded-md border border-stone-line bg-paper px-2.5 text-xs text-ink outline-none focus:border-navy sm:w-auto sm:min-w-[10rem] sm:max-w-[14rem]"
          >
            <option value="">All institutions</option>
            {institutions.map((row) => (
              <option key={row.id} value={row.id}>
                {row.name}
              </option>
            ))}
          </select>

          <select
            aria-label="Filter by JEL field"
            value={filter?.kind === "jel" ? filter.value : ""}
            onChange={(event) =>
              setFilter(event.target.value ? { kind: "jel", value: event.target.value } : null)
            }
            className="box-border h-10 w-full rounded-md border border-stone-line bg-paper px-2.5 text-xs text-ink outline-none focus:border-navy sm:w-auto sm:min-w-[10rem] sm:max-w-[14rem]"
          >
            <option value="">All JEL codes</option>
            {jelOptions.map((row) => (
              <option key={row.code} value={row.code}>
                {row.code} · {row.name}
              </option>
            ))}
          </select>
        </div>
        ) : null}
      </div>

      <ProgrammeSheet
        papers={visibleRows}
        sessions={showSessions ? visibleSessions : []}
        view={bySession}
        filter={filterLabel}
        onClear={clearHref}
        total={visibleTotal}
        descriptions={descriptions}
        title={title}
        pending={pending}
        meta={`${visibleRows.length.toLocaleString()} of ${visibleTotal.toLocaleString()} papers`}
        resetKey={`${view}:${query}:${filter?.kind ?? ""}:${filter?.value ?? ""}`}
      />

      {hasActive && visibleRows.length < visibleTotal ? (
        <p className="mt-2 text-xs text-muted">
          Showing filtered rows only —{" "}
          <Link href={clearHref} className="text-navy hover:underline">
            show all {visibleTotal.toLocaleString()} papers
          </Link>
          .
        </p>
      ) : null}
    </section>
  );
}
