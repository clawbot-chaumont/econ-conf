"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import type { PaperFilterFacet } from "@/components/PaperFilterForm";
import { ProgrammeSheet } from "@/components/ProgrammeSheet";
import { scopeKey, paramsQuery, type PaperScope, type PaperScopeParams } from "@/lib/paperScope";
import type { PaperSearchRow } from "@/lib/types";

type PaperRowsPayload = { title: string; papers: PaperSearchRow[] };

/**
 * Client-side papers section: owns the Apply/Reset state so only the
 * ProgrammeSheet reloads instead of the whole page. Apply fetches the full
 * matching rows from `/api/papers` (complete corpus, not just one page) and
 * updates the URL query string with `history.replaceState` so links stay
 * shareable without a navigation. The unfiltered rows are passed in by the
 * server so Reset never needs a round-trip.
 */
export function PaperFilters({
  scope,
  initialPapers,
  initialTitle,
  descriptions,
  facets,
  values,
  basePath,
  showConference,
  emptyMessage,
  searchPlaceholder,
}: {
  scope: PaperScope;
  initialPapers: PaperSearchRow[];
  initialTitle: string;
  descriptions: { code: string; description: string }[];
  facets: PaperFilterFacet[];
  values: Record<string, string | undefined>;
  /** Route path (without query) to write the shareable filter URL to. */
  basePath: string;
  showConference?: boolean;
  emptyMessage?: string;
  searchPlaceholder?: string;
}) {
  const [payload, setPayload] = useState<PaperRowsPayload>({
    title: initialTitle,
    papers: initialPapers,
  });
  const [pending, setPending] = useState(false);
  const [hasActive, setHasActive] = useState(
    Boolean(values.q?.trim()) || facets.some((facet) => Boolean(values[facet.key])),
  );
  const latest = useRef(0);

  // Abort in-flight loads when the component unmounts.
  useEffect(() => () => void (latest.current += 1), []);

  const syncUrl = (params: PaperScopeParams) => {
    const qs = paramsQuery(params);
    if (typeof window !== "undefined") {
      window.history.replaceState(window.history.state, "", qs ? `${basePath}?${qs}` : basePath);
    }
  };

  const load = (params: PaperScopeParams) => {
    const qs = paramsQuery(params);
    syncUrl(params);
    // Invalidate any in-flight request so a stale response can't overwrite us.
    const request = ++latest.current;
    if (!qs) {
      // Empty filter = the unfiltered rows the server already handed us.
      setPending(false);
      setHasActive(false);
      setPayload({ title: initialTitle, papers: initialPapers });
      return;
    }

    setPending(true);
    setHasActive(true);
    const url = `/api/papers?scope=${encodeURIComponent(scopeKey(scope))}&${qs}`;
    fetch(url)
      .then((response) => (response.ok ? (response.json() as Promise<PaperRowsPayload>) : null))
      .then((next) => {
        if (request === latest.current && next) setPayload(next);
      })
      .catch(() => {
        // Keep the current rows on a failed load; the URL still reflects intent.
      })
      .finally(() => {
        if (request === latest.current) setPending(false);
      });
  };

  const total = useMemo(
    () => (payload.papers.length ? Number(payload.papers[0].total) : 0),
    [payload.papers],
  );
  const searchClass =
    "min-w-0 flex-1 rounded-md border border-stone-line bg-paper px-3 py-1.5 text-sm text-ink outline-none placeholder:text-slate-400 focus:border-navy";
  const selectClass =
    "w-full rounded-md border border-stone-line bg-paper px-2.5 py-1.5 text-xs text-ink outline-none focus:border-navy sm:w-auto sm:min-w-[10rem] sm:max-w-[14rem]";

  return (
    <>
      <form
        // Remount on Reset so the inputs/selects return to their initial values.
        key={hasActive ? "active" : "idle"}
        onSubmit={(event) => {
          event.preventDefault();
          const data = new FormData(event.currentTarget);
          const params: PaperScopeParams = {};
          for (const [key, value] of data.entries()) {
            if (typeof value === "string" && value) params[key as keyof PaperScopeParams] = value;
          }
          load(params);
        }}
        className="mb-3 flex flex-col gap-2 lg:flex-row lg:items-center"
        role="search"
      >
        <input
          name="q"
          defaultValue={values.q ?? ""}
          placeholder={searchPlaceholder ?? "Filter by title or author…"}
          aria-label="Filter by paper title or author"
          className={searchClass}
        />

        <div className="grid grid-cols-1 gap-2 sm:flex sm:flex-wrap sm:items-center">
          {facets.map((facet) => (
            <select
              key={facet.key}
              name={facet.key}
              aria-label={facet.label}
              defaultValue={values[facet.key] ?? ""}
              className={selectClass}
            >
              <option value="">{facet.placeholder}</option>
              {facet.options.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
          ))}

          <button
            type="submit"
            className="w-full rounded-md border border-navy bg-navy px-3 py-1.5 text-xs font-medium text-white hover:bg-navy/90 sm:w-auto"
          >
            Apply
          </button>

          {hasActive ? (
            <button
              type="button"
              onClick={() => load({})}
              className="w-full rounded-md border border-stone-line bg-paper px-2.5 py-1.5 text-center text-xs text-navy hover:border-navy sm:w-auto"
            >
              Reset
            </button>
          ) : null}
        </div>
      </form>

      <ProgrammeSheet
        papers={payload.papers}
        sessions={[]}
        view="papers"
        filter={null}
        onClear={basePath}
        total={total}
        descriptions={descriptions}
        title={payload.title}
        showConference={showConference}
        emptyMessage={emptyMessage}
        pending={pending}
        meta={`${payload.papers.length.toLocaleString()} of ${total.toLocaleString()} papers`}
      />
    </>
  );
}
