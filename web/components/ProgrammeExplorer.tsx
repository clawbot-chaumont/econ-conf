"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { jelFilterCode } from "@/lib/jel";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { PaperSearchRow } from "@/lib/types";
import { plural } from "@/lib/format";
import {
  facetsForScope,
  paramsQuery,
  scopeKey,
  PAPERS_PAGE_SIZE,
  type PaperScope,
  type PaperScopeParams,
  type PapersFacets,
} from "@/lib/paperScope";
import { ProgrammeSheet, type SlugMaps } from "@/components/ProgrammeSheet";

/**
 * Unified Papers section for the conference, institution and JEL pages. Owns
 * the search + dropdown state (facets adapt to `scope`), loads the full filtered
 * set and paginates a page (20 rows) at a time via {@link ProgrammeSheet}. Only the sheet
 * reloads on a filter change (no full navigation); the shareable URL is updated
 * with `history.replaceState`. See {@link facetsForScope} for which dropdowns
 * each scope shows.
 */
export function ProgrammeExplorer({
  scope,
  initialPapers,
  initialFacets,
  initialParams = {},
  descriptions,
  total,
  basePath,
  showConference = true,
  emptyMessage,
  title = "Papers",
  editionSwitcher,
  slugs,
}: {
  scope: PaperScope;
  initialPapers: PaperSearchRow[];
  initialFacets: PapersFacets;
  initialParams?: PaperScopeParams;
  descriptions: { code: string; description: string }[];
  total: number;
  /** Route path (without query) the shareable filter URL is written to. */
  basePath: string;
  /** Label each paper with its conference link (off on a conference page). */
  showConference?: boolean;
  emptyMessage?: string;
  title?: string;
  /** Optional control (e.g. an edition selector) placed before the search bar. */
  editionSwitcher?: React.ReactNode;
  /** Canonical author/institution slug lookups for the row links. */
  slugs?: SlugMaps;
}) {
  const router = useRouter();
  const facets = useMemo(() => facetsForScope(scope, initialFacets), [scope, initialFacets]);

  const [queryInput, setQueryInput] = useState(initialParams.q ?? "");
  const [params, setParams] = useState<PaperScopeParams>(() => {
    const next: PaperScopeParams = {};
    for (const facet of facets) {
      const raw = initialParams[facet.param]?.trim();
      // Older links may carry a level-3 code, which the dropdown no longer lists.
      const value = facet.param === "jel" ? jelFilterCode(raw) : raw;
      if (value) next[facet.param] = value;
    }
    if (initialParams.q?.trim()) next.q = initialParams.q.trim();
    return next;
  });

  // Server-side pagination: the browser only ever holds the rows for pages it
  // has visited, so transfer/parse/render stay O(page size) — independent of the
  // edition's paper count. Page 1 is seeded from the server-rendered
  // `initialPapers`; later pages are fetched on demand from `/api/papers`.
  const initialTotalRows = initialPapers.length ? Number(initialPapers[0].total) : total;
  const initialFirstPage = initialPapers.slice(0, PAPERS_PAGE_SIZE);
  const [pages, setPages] = useState<Record<number, PaperSearchRow[]>>({ 1: initialFirstPage });
  const [page, setPage] = useState(1);
  const [loadTitle, setLoadTitle] = useState(title);
  const [totalRows, setTotalRows] = useState(initialTotalRows > 0 ? initialTotalRows : initialFirstPage.length);
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);
  const latest = useRef(0);
  const scopeKeyString = scopeKey(scope);

  const requestPage = useCallback(
    (nextParams: PaperScopeParams, nextPage: number) => {
      const request = ++latest.current;
      setPending(true);
      setFailed(false);
      const qs = paramsQuery(nextParams);
      const offset = (nextPage - 1) * PAPERS_PAGE_SIZE;
      const url = `/api/papers/?scope=${encodeURIComponent(scopeKeyString)}&offset=${offset}&limit=${PAPERS_PAGE_SIZE}${qs ? `&${qs}` : ""}`;
      fetch(url)
        .then((response) =>
          response.ok
            ? (response.json() as Promise<{ title: string; papers: PaperSearchRow[]; total: number }>)
            : null,
        )
        .then((response) => {
          if (request !== latest.current) return;
          if (!response) {
            setFailed(true);
            return;
          }
          setPages((prev) => ({ ...prev, [nextPage]: response.papers }));
          setTotalRows(response.total);
          if (response.title) setLoadTitle(response.title);
        })
        .catch(() => {
          if (request === latest.current) setFailed(true);
        })
        .finally(() => {
          if (request === latest.current) setPending(false);
        });
    },
    [scopeKeyString],
  );

  // Fetch a page when it is missing from the cache.
  useEffect(() => {
    if (pages[page]) return;
    requestPage(params, page);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [page, pages]);

  // Abort / drop in-flight loads on unmount.
  useEffect(() => () => void (latest.current += 1), []);

  const currentRows = useMemo(() => pages[page] ?? [], [pages, page]);
  const pageCount = Math.max(1, Math.ceil(totalRows / PAPERS_PAGE_SIZE));

  const hasActive =
    Boolean(params.q) || facets.some((facet) => Boolean(params[facet.param]));

  const syncUrl = (next: PaperScopeParams) => {
    const qs = paramsQuery(next);
    if (typeof window !== "undefined") {
      const base = basePath.endsWith("/") ? basePath : `${basePath}/`;
      window.history.replaceState(window.history.state, "", qs ? `${base}?${qs}` : base);
    }
  };

  const load = useCallback(
    (next: PaperScopeParams) => {
      const clean: PaperScopeParams = {};
      for (const key of Object.keys(next) as (keyof PaperScopeParams)[]) {
        const value = next[key]?.trim();
        if (value) clean[key] = value;
      }
      setParams(clean);
      syncUrl(clean);
      latest.current += 1;
      setPage(1);

      if (!paramsQuery(clean)) {
        // Unfiltered reset: reuse the server-rendered first page.
        setPages({ 1: initialFirstPage });
        setTotalRows(initialTotalRows > 0 ? initialTotalRows : initialFirstPage.length);
        setLoadTitle(title);
        setPending(false);
        setFailed(false);
        return;
      }
      // Filtered: drop cached pages and load page 1 with the filter applied.
      setPages({});
      requestPage(clean, 1);
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [basePath, title, initialFirstPage, initialTotalRows, requestPage],
  );

  // Lazy author → institution detail for the rows on screen. The bulk payload
  // omits `authors_detail`; we fetch it in batches for the CURRENT page only, so
  // enrichment cost tracks the visible page (≤ PAGE_SIZE rows), not the edition.
  const [details, setDetails] = useState<Record<string, PaperSearchRow["authors_detail"]>>({});
  const loadedIds = useRef<Set<string>>(new Set());
  const rowsKey = currentRows;

  useEffect(() => {
    const controller = new AbortController();
    let cancelled = false;

    const run = async () => {
      // Loop until no unprocessed rows remain. `loadedIds` prevents re-fetching
      // a batch that is already in flight or done; failures are removed so a
      // later run can retry. An EMPTY `authors_detail` array (the compact
      // listing returns `[]`, not `undefined`) means "not enriched yet", so it
      // must be treated as missing.
      const hasDetail = (row: PaperSearchRow) =>
        Array.isArray(row.authors_detail) && row.authors_detail.length > 0;
      for (;;) {
        if (cancelled) return;
        const pendingIds = rowsKey
          .filter((row) => !hasDetail(row) && !loadedIds.current.has(row.paper_id))
          .map((row) => row.paper_id)
          .slice(0, 200);
        if (!pendingIds.length) return;
        pendingIds.forEach((id) => loadedIds.current.add(id));
        try {
          const response = await fetch(
            `/api/papers/?authorsFor=${encodeURIComponent(pendingIds.join(","))}`,
            { signal: controller.signal },
          );
          if (!response.ok) throw new Error("detail fetch failed");
          const map = (await response.json()) as Record<string, PaperSearchRow["authors_detail"]>;
          if (cancelled) return;
          setDetails((prev) => ({ ...prev, ...map }));
        } catch {
          pendingIds.forEach((id) => loadedIds.current.delete(id));
          return; // network/abort error: stop draining; the next run retries
        }
      }
    };
    void run();
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [rowsKey, params]);

  const rowsWithDetails = useMemo(
    () =>
      Object.keys(details).length === 0
        ? currentRows
        : currentRows.map((row) => {
            // Treat an empty `authors_detail` array as "not enriched" (the
            // compact listing returns `[]`), so the lazily-fetched detail wins.
            const existing = Array.isArray(row.authors_detail) ? row.authors_detail : undefined;
            const fetched = details[row.paper_id];
            if ((existing && existing.length > 0) || !fetched) return row;
            return { ...row, authors_detail: fetched };
          }),
    [currentRows, details],
  );

  // Report filtering once the user settles on a filter/search.
  const applyQuery = (event?: { preventDefault: () => void }) => {
    event?.preventDefault();
    const next = { ...params };
    const trimmed = queryInput.trim();
    if (trimmed) next.q = trimmed;
    else delete next.q;
    load(next);
  };

  const setFacet = (param: keyof PaperScopeParams, value: string) => {
    const next = { ...params };
    if (value) next[param] = value;
    else delete next[param];
    load(next);
  };

  const clearFilters = useCallback(() => {
    setQueryInput("");
    load({});
    router.replace(basePath, { scroll: false });
  }, [basePath, load, router]);

  const activeLabel = paramsQuery(params) || null;

  return (
    <section id="papers" className="scroll-mt-24">
      <div className="mb-3 flex flex-col gap-2 lg:flex-row lg:items-center">
        {editionSwitcher ? <div className="shrink-0 self-start">{editionSwitcher}</div> : null}

        <div className="flex flex-1 flex-col gap-2 sm:flex-row sm:items-center">
          <form onSubmit={applyQuery} role="search" className="flex min-w-0 flex-1 items-stretch gap-2">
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
              disabled={queryInput.trim() === (params.q ?? "")}
            >
              Search
            </button>
          </form>

          {facets.map((facet) => (
            <select
              key={facet.param}
              aria-label={facet.label}
              value={params[facet.param] ?? ""}
              onChange={(event) => setFacet(facet.param, event.target.value)}
              className="box-border h-10 w-full rounded-md border border-stone-line bg-paper px-2.5 text-xs text-ink outline-none focus:border-navy sm:w-auto sm:min-w-[10rem] sm:max-w-[14rem]"
            >
              <option value="">{facet.empty}</option>
              {/* A value from a link or chart may not be listed (JEL letter, unmatched institution). */}
              {params[facet.param] && !facet.options.some((option) => option.value === params[facet.param]) ? (
                <option value={params[facet.param]}>
                  {initialFacets.institutions.find((row) => row.id === params[facet.param])?.name ?? params[facet.param]}
                </option>
              ) : null}
              {facet.options.map((option, index) => (
                // Value + index: facet values are deduped upstream, but indexing
                // guards against any residual duplicate so React keys stay unique.
                <option key={`${option.value}-${index}`} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
          ))}

          {hasActive ? (
            <button
              type="button"
              onClick={clearFilters}
              className="box-border h-10 w-full shrink-0 rounded-md border border-stone-line bg-paper px-2.5 text-xs text-navy hover:border-navy sm:w-auto"
            >
              Reset
            </button>
          ) : null}
        </div>
      </div>

      {failed ? (
        <div role="alert" className="mb-3 flex items-center gap-3 border-y border-stone-line py-3 text-sm text-ink">
          <span>Papers are temporarily unavailable. Please try again later.</span>
          <button type="button" className="text-navy underline" onClick={() => requestPage(params, page)}>
            Retry
          </button>
        </div>
      ) : null}

      <ProgrammeSheet
        papers={rowsWithDetails}
        sessions={[]}
        view="papers"
        filter={activeLabel}
        onClear={basePath}
        onClearAction={clearFilters}
        total={totalRows}
        descriptions={descriptions}
        title={loadTitle || title}
        showConference={showConference}
        emptyMessage={failed && !currentRows.length ? "Not loaded." : emptyMessage}
        pending={pending}
        slugs={slugs}
        meta={plural(totalRows, "paper")}
        resetKey={activeLabel ?? ""}
        page={page}
        pageCount={pageCount}
        onPageChange={setPage}
        serverPaged
      />

      {typeof window !== "undefined" && pages[page] === undefined && !failed ? (
        <p className="mt-2 text-xs text-muted">Loading page {page}…</p>
      ) : null}
    </section>
  );
}
