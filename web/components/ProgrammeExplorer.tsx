"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { capture } from "@/lib/analytics";
import type { PaperSearchRow } from "@/lib/types";
import { plural } from "@/lib/format";
import {
  facetsForScope,
  paramsQuery,
  scopeKey,
  type PaperScope,
  type PaperScopeParams,
  type PapersFacets,
} from "@/lib/paperScope";
import { ProgrammeSheet, type SlugMaps } from "@/components/ProgrammeSheet";

/**
 * Unified Papers section for the conference, institution and JEL pages. Owns
 * the search + dropdown state (facets adapt to `scope`), loads the full filtered
 * set and paginates 40 rows at a time via {@link ProgrammeSheet}. Only the sheet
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
      const value = initialParams[facet.param]?.trim();
      if (value) next[facet.param] = value;
    }
    if (initialParams.q?.trim()) next.q = initialParams.q.trim();
    return next;
  });
  const [payload, setPayload] = useState<{ title: string; papers: PaperSearchRow[] }>({
    title,
    papers: initialPapers,
  });
  const [pending, setPending] = useState(false);
  const latest = useRef(0);
  const scopeKeyString = scopeKey(scope);

  const hasParams = (next: PaperScopeParams) =>
    Boolean(next.q) || facets.some((facet) => Boolean(next[facet.param]));

  // The server sends only the first screenful (initialPapers) so the page paints
  // fast; when the full set is larger, hydrate the rest from the cached
  // /api/papers loader in the background so pagination covers every row. Skipped
  // when a filter is active — the filter load already returns the full set.
  const hydrated = useRef(false);
  const initialTotal = initialPapers.length ? Number(initialPapers[0].total) : total;
  useEffect(() => {
    if (hydrated.current) return;
    hydrated.current = true;
    if (hasParams(params)) return;
    if (initialPapers.length >= initialTotal) return;
    const request = latest.current + 1;
    fetch(`/api/papers?scope=${encodeURIComponent(scopeKeyString)}`)
      .then((response) =>
        response.ok ? (response.json() as Promise<{ title: string; papers: PaperSearchRow[] }>) : null,
      )
      .then((response) => {
        if (request === latest.current && response && response.papers.length) setPayload(response);
      })
      .catch(() => {
        // First screenful stays visible; pagination just covers it.
      });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Abort in-flight loads on unmount.
  useEffect(() => () => void (latest.current += 1), []);

  const hasActive =
    Boolean(params.q) || facets.some((facet) => Boolean(params[facet.param]));
  const visibleTotal = payload.papers.length ? Number(payload.papers[0].total) : total;

  const syncUrl = (next: PaperScopeParams) => {
    const qs = paramsQuery(next);
    if (typeof window !== "undefined") {
      window.history.replaceState(window.history.state, "", qs ? `${basePath}?${qs}` : basePath);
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

      if (!paramsQuery(clean)) {
        latest.current += 1;
        setPending(false);
        setPayload({ title, papers: initialPapers });
        return;
      }

      const request = ++latest.current;
      setPending(true);
      const qs = paramsQuery(clean);
      fetch(`/api/papers?scope=${encodeURIComponent(scopeKeyString)}&${qs}`)
        .then((response) =>
          response.ok ? (response.json() as Promise<{ title: string; papers: PaperSearchRow[] }>) : null,
        )
        .then((response) => {
          if (request === latest.current && response) setPayload(response);
        })
        .catch(() => {
          // Keep the current rows on failure; the URL still reflects intent.
        })
        .finally(() => {
          if (request === latest.current) setPending(false);
        });
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [scopeKeyString, basePath, title, initialPapers],
  );

  // Lazy author → institution detail for the rows on screen. The bulk payload
  // omits `authors_detail`; we fetch it for the current page in 100-row batches.
  const [details, setDetails] = useState<Record<string, PaperSearchRow["authors_detail"]>>({});
  const loadedIds = useRef<Set<string>>(new Set());
  const rowsKey = payload.papers;

  useEffect(() => {
    const pendingIds = rowsKey
      .filter((row) => !row.authors_detail && !loadedIds.current.has(row.paper_id))
      .map((row) => row.paper_id)
      .slice(0, 200);
    if (!pendingIds.length) return;
    pendingIds.forEach((id) => loadedIds.current.add(id));
    let cancelled = false;
    const loadBatch = async (ids: string[]) => {
      if (!ids.length) return;
      try {
        const response = await fetch(`/api/papers?authorsFor=${encodeURIComponent(ids.join(","))}`);
        if (!response.ok) throw new Error("detail fetch failed");
        const map = (await response.json()) as Record<string, PaperSearchRow["authors_detail"]>;
        if (!cancelled) setDetails((prev) => ({ ...prev, ...map }));
      } catch {
        ids.forEach((id) => loadedIds.current.delete(id));
      }
    };
    void loadBatch(pendingIds);
    return () => {
      cancelled = true;
    };
  }, [rowsKey, params]);

  const rowsWithDetails = useMemo(
    () =>
      Object.keys(details).length === 0
        ? payload.papers
        : payload.papers.map((row) =>
            row.authors_detail || !details[row.paper_id]
              ? row
              : { ...row, authors_detail: details[row.paper_id] },
          ),
    [payload.papers, details],
  );

  // Report filtering once the user settles on a filter/search.
  const filterReportSent = useRef("");
  useEffect(() => {
    if (!params.q && !facets.some((facet) => params[facet.param])) return;
    const signature = paramsQuery(params);
    if (filterReportSent.current === signature) return;
    const timer = setTimeout(() => {
      filterReportSent.current = signature;
      capture("programme_filtered", {
        scope: scope.kind,
        query_length: params.q?.length ?? 0,
        filters: Object.keys(params).filter((key) => key !== "q"),
        results: payload.papers.length,
        total: visibleTotal,
      });
    }, 800);
    return () => clearTimeout(timer);
  }, [params, payload.papers.length, visibleTotal, facets, scope.kind]);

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

      <ProgrammeSheet
        papers={rowsWithDetails}
        sessions={[]}
        view="papers"
        filter={activeLabel}
        onClear={basePath}
        onClearAction={clearFilters}
        total={visibleTotal}
        descriptions={descriptions}
        title={payload.title || title}
        showConference={showConference}
        emptyMessage={emptyMessage}
        pending={pending}
        slugs={slugs}
        meta={
          hasActive
            ? `${payload.papers.length.toLocaleString()} of ${plural(visibleTotal, "paper")}`
            : plural(visibleTotal, "paper")
        }
        resetKey={activeLabel ?? ""}
      />

      {hasActive && payload.papers.length < visibleTotal ? (
        <p className="mt-2 text-xs text-muted">
          Showing filtered rows only —{" "}
          <Link href={basePath} onClick={clearFilters} className="text-navy hover:underline">
            show all {plural(visibleTotal, "paper")}
          </Link>
          .
        </p>
      ) : null}
    </section>
  );
}
