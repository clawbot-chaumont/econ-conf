"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import posthog from "posthog-js";
import type { PaperSearchRow } from "@/lib/types";
import { isJelCode, normalizeJel } from "@/lib/jel";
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
  const router = useRouter();
  // `queryInput` is what the user is typing; `query` is the committed term that
  // actually filters the list. They only diverge while editing — pressing Enter
  // or the Search button commits the input into `query` (no per-keystroke work).
  const [queryInput, setQueryInput] = useState("");
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<Filter>(initialFilter);
  const [view, setView] = useState<"papers" | "sessions">("papers");
  const bySession = showSessions ? view : "papers";

  // The server renders only the first screenful (FIRST_SCREEN_ROWS) for an
  // instant paint. After hydration we fetch the complete edition ONCE from the
  // CDN-cached /api/papers route and keep it here; filtering then runs entirely
  // client-side against this blob (no per-keystroke server round-trips).
  const [fullRows, setFullRows] = useState<PaperSearchRow[] | null>(null);
  const [pending, setPending] = useState(false);
  const latest = useRef(0);

  const hasActive = Boolean(query.trim()) || Boolean(filter);
  const needsFullSet = papers.length < total;

  // Seed the JEL filter from ?jel= on the client (the page no longer reads
  // searchParams, so the HTML stays cacheable). Runs once after hydration.
  useEffect(() => {
    if (initialFilter) return;
    const jel = new URLSearchParams(window.location.search).get("jel");
    if (jel && isJelCode(jel)) setFilter({ kind: "jel", value: normalizeJel(jel) });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Load the full edition once when the server page is shorter than the total.
  // Deferred to an idle slot so it never competes with the first paint.
  useEffect(() => {
    if (!needsFullSet || fullRows) {
      if (!needsFullSet) setPending(false);
      return;
    }
    const request = ++latest.current;
    setPending(true);
    const run = () => {
      fetch(`/api/papers?scope=${encodeURIComponent(`conference:${editionId}`)}`)
        .then((response) => (response.ok ? (response.json() as Promise<{ papers: PaperSearchRow[] }>) : null))
        .then((payload) => {
          if (request === latest.current && payload) setFullRows(payload.papers);
        })
        .catch(() => {
          // Keep the first page on failure; the first screenful still renders.
        })
        .finally(() => {
          if (request === latest.current) setPending(false);
        });
    };
    const idle = window.requestIdleCallback
      ? window.requestIdleCallback(run, { timeout: 1500 })
      : window.setTimeout(run, 0);
    return () => {
      if (window.cancelIdleCallback) window.cancelIdleCallback(idle);
      else window.clearTimeout(idle);
    };
  }, [editionId, needsFullSet, fullRows]);

  // The complete set to filter against: the fetched blob, else the first page.
  const allRows = fullRows ?? papers;

  // Client-side filtering against the cached blob. Text matches title/authors;
  // institution matches the row's institution ids set; JEL matches prefix.
  const visibleRows = useMemo(
    () =>
      !hasActive
        ? allRows
        : allRows.filter((row) => {
            const q = query.trim().toLowerCase();
            if (q) {
              const hay = `${row.title} ${row.authors ?? ""} ${row.institutions ?? ""}`.toLowerCase();
              if (!hay.includes(q)) return false;
            }
            if (filter?.kind === "institution") {
              if (!row.institution_ids?.includes(filter.value)) return false;
            } else if (filter?.kind === "jel") {
              const code = filter.value.toUpperCase();
              if (!row.jel_codes?.some((c) => c.toUpperCase().startsWith(code))) return false;
            }
            return true;
          }),
    [allRows, hasActive, query, filter],
  );
  const visibleTotal = total;

  // The server-rendered first screen already carries authors_detail. The bulk
  // blob (and filtered results) do not, to keep the payload small, so we
  // lazy-load author → institution detail and merge it back in. The first rows
  // (what the user sees first) are prioritised; the rest fill in the background
  // in 100-row batches. Details are tiny (~1 KB/row) and cached.
  const [details, setDetails] = useState<Record<string, PaperSearchRow["authors_detail"]>>({});
  const loadedIds = useRef<Set<string>>(new Set());

  useEffect(() => {
    if (!visibleRows.length) return;
    let cancelled = false;

    const loadBatch = async (ids: string[]) => {
      if (!ids.length) return;
      ids.forEach((id) => loadedIds.current.add(id));
      try {
        const response = await fetch(`/api/papers?authorsFor=${encodeURIComponent(ids.join(","))}`);
        if (!response.ok) throw new Error("detail fetch failed");
        const map = (await response.json()) as Record<string, PaperSearchRow["authors_detail"]>;
        if (!cancelled) setDetails((prev) => ({ ...prev, ...map }));
      } catch {
        // Degrade to text-only author lines; the page keeps working.
        ids.forEach((id) => loadedIds.current.delete(id));
      }
    };

    // Prioritise the first screenful, then stream the rest on idle.
    const pending = visibleRows
      .filter((row) => !row.authors_detail && !loadedIds.current.has(row.paper_id))
      .map((row) => row.paper_id);
    const first = pending.slice(0, 40);
    const rest = pending.slice(40);

    void loadBatch(first);
    const idle = window.requestIdleCallback
      ? window.requestIdleCallback(() => {
          for (let i = 0; i < rest.length && !cancelled; i += 100) {
            void loadBatch(rest.slice(i, i + 100));
          }
        }, { timeout: 3000 })
      : undefined;
    if (!idle) {
      for (let i = 0; i < rest.length; i += 100) void loadBatch(rest.slice(i, i + 100));
    }

    return () => {
      cancelled = true;
      if (idle && window.cancelIdleCallback) window.cancelIdleCallback(idle);
    };
  }, [visibleRows]);

  // Merge lazy details into the rows handed to the sheet.
  const rowsWithDetails = useMemo(
    () =>
      Object.keys(details).length === 0
        ? visibleRows
        : visibleRows.map((row) =>
            row.authors_detail || !details[row.paper_id]
              ? row
              : { ...row, authors_detail: details[row.paper_id] },
          ),
    [visibleRows, details],
  );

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

  // A non-null value disables pagination in the sheet (show every match). Both a
  // select filter and a free-text search count as an active filter.
  const activeFilterLabel = filterLabel ?? (query.trim() ? `“${query.trim()}”` : null);

  // Clear every active filter: reset the client-side query/select state (which
  // is what the user sees immediately) and drop the ?jel= URL param so a
  // reload or share does not re-seed the filter on hydration.
  const clearFilters = useCallback(() => {
    setQueryInput("");
    setQuery("");
    setFilter(null);
    router.replace(clearHref, { scroll: false });
  }, [router, clearHref]);

  // Commit the typed text as the active filter (Enter or the Search button).
  const applyQuery = useCallback(
    (event?: { preventDefault: () => void }) => {
      event?.preventDefault();
      setQuery(queryInput.trim());
    },
    [queryInput],
  );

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
          <form
            onSubmit={applyQuery}
            role="search"
            className="flex min-w-0 flex-1 items-stretch gap-2"
          >
            <input
              value={queryInput}
              onChange={(event) => setQueryInput(event.target.value)}
              placeholder="Filter by title or author…"
              aria-label="Filter by paper title or author"
              className="box-border h-10 min-w-0 flex-1 rounded-md border border-stone-line bg-paper px-3 text-sm leading-none text-ink outline-none placeholder:text-slate-400 focus:border-navy"
            />
            <button
              type="submit"
              className="box-border h-10 shrink-0 rounded-md border border-stone-line bg-paper px-3 font-mono text-[11px] uppercase tracking-[0.12em] text-navy transition hover:border-navy disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:border-stone-line"
              disabled={queryInput.trim() === query.trim()}
            >
              Search
            </button>
          </form>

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
        papers={rowsWithDetails}
        sessions={showSessions ? visibleSessions : []}
        view={bySession}
        filter={activeFilterLabel}
        onClear={clearHref}
        onClearAction={clearFilters}
        total={visibleTotal}
        descriptions={descriptions}
        title={title}
        pending={pending}
        meta={
          hasActive
            ? `${visibleRows.length.toLocaleString()} of ${visibleTotal.toLocaleString()} papers`
            : `${visibleTotal.toLocaleString()} papers`
        }
        resetKey={`${view}:${query}:${filter?.kind ?? ""}:${filter?.value ?? ""}`}
      />

      {hasActive && visibleRows.length < visibleTotal ? (
        <p className="mt-2 text-xs text-muted">
          Showing filtered rows only —{" "}
          <Link href={clearHref} onClick={clearFilters} className="text-navy hover:underline">
            show all {visibleTotal.toLocaleString()} papers
          </Link>
          .
        </p>
      ) : null}
    </section>
  );
}
