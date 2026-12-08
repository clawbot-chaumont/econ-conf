"use client";

import Link from "next/link";
import { useEffect, useMemo, useRef, useState } from "react";
import posthog from "posthog-js";
import type { PaperSearchRow } from "@/lib/types";
import { ProgrammeSheet, type ProgrammeSession } from "@/components/ProgrammeSheet";

type Filter = { kind: "institution" | "jel"; value: string } | null;

export function ProgrammeExplorer({
  papers,
  sessions,
  descriptions,
  total,
  institutions,
  jelOptions,
  initialFilter,
  clearHref,
}: {
  papers: PaperSearchRow[];
  sessions: ProgrammeSession[];
  descriptions: { code: string; description: string }[];
  total: number;
  institutions: { id: string; name: string }[];
  jelOptions: { code: string; name: string }[];
  initialFilter: Filter;
  clearHref: string;
}) {
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<Filter>(initialFilter);
  const [view, setView] = useState<"papers" | "sessions">("papers");

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return papers.filter((paper) => {
      if (filter?.kind === "institution") {
        if (!paper.institution_ids?.includes(filter.value)) return false;
      }
      if (filter?.kind === "jel") {
        const prefix = filter.value.toUpperCase();
        const has = paper.jel_codes?.some((code) => code.toUpperCase().startsWith(prefix));
        if (!has) return false;
      }
      if (q) {
        const haystack = `${paper.title} ${paper.authors ?? ""} ${
          paper.authors_detail?.map((author) => author.name).join(" ") ?? ""
        }`.toLowerCase();
        if (!haystack.includes(q)) return false;
      }
      return true;
    });
  }, [papers, query, filter]);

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
        results: filtered.length,
        total,
      });
    }, 800);
    return () => clearTimeout(timer);
  }, [query, filter, filtered.length, total]);

  const filterLabel = filter
    ? filter.kind === "institution"
      ? institutions.find((row) => row.id === filter.value)?.name ?? filter.value
      : `${filter.value} · ${jelOptions.find((row) => row.code === filter.value)?.name ?? ""}`.replace(" · ", " ")
    : null;

  return (
    <section id="programme" className="scroll-mt-24">
      <div className="mb-3 flex flex-col gap-2 lg:flex-row lg:items-center">
        {/* View toggle stays compact and never stretches. */}
        <div className="inline-flex shrink-0 self-start rounded-md border border-stone-line bg-paper p-0.5 text-xs">
          <button
            type="button"
            onClick={() => {
              setView("papers");
              posthog.capture("programme_view_changed", { view: "papers" });
            }}
            aria-pressed={view === "papers"}
            className={`rounded px-3 py-1.5 ${view === "papers" ? "bg-navy text-white" : "text-muted hover:text-navy"}`}
          >
            Papers ({papers.length.toLocaleString()})
          </button>
          {sessions.length ? (
            <button
              type="button"
              onClick={() => {
                setView("sessions");
                posthog.capture("programme_view_changed", { view: "sessions" });
              }}
              aria-pressed={view === "sessions"}
              className={`rounded px-3 py-1.5 ${view === "sessions" ? "bg-navy text-white" : "text-muted hover:text-navy"}`}
            >
              By session ({sessions.length})
            </button>
          ) : null}
        </div>

        {/* Search takes the free space; selects stay compact beside it. */}
        <div className="flex flex-1 flex-col gap-2 sm:flex-row sm:items-center">
          <input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Filter by title or author…"
            aria-label="Filter by paper title or author"
            className="min-w-0 flex-1 rounded-md border border-stone-line bg-paper px-3 py-1.5 text-sm text-ink outline-none placeholder:text-slate-400 focus:border-navy"
          />

          <select
            aria-label="Filter by institution"
            value={filter?.kind === "institution" ? filter.value : ""}
            onChange={(event) =>
              setFilter(event.target.value ? { kind: "institution", value: event.target.value } : null)
            }
            className="w-full rounded-md border border-stone-line bg-paper px-2.5 py-1.5 text-xs text-ink outline-none focus:border-navy sm:w-auto sm:min-w-[10rem] sm:max-w-[14rem]"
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
            className="w-full rounded-md border border-stone-line bg-paper px-2.5 py-1.5 text-xs text-ink outline-none focus:border-navy sm:w-auto sm:min-w-[10rem] sm:max-w-[14rem]"
          >
            <option value="">All JEL codes</option>
            {jelOptions.map((row) => (
              <option key={row.code} value={row.code}>
                {row.code} · {row.name}
              </option>
            ))}
          </select>
        </div>
      </div>

      <ProgrammeSheet
        papers={filtered}
        sessions={visibleSessions}
        view={view}
        filter={filterLabel}
        onClear={clearHref}
        total={total}
        descriptions={descriptions}
        title="Programme"
        meta={`${filtered.length.toLocaleString()} of ${total.toLocaleString()} papers`}
        resetKey={`${view}:${query}:${filter?.kind ?? ""}:${filter?.value ?? ""}`}
      />

      {filter && filtered.length < papers.length ? (
        <p className="mt-2 text-xs text-muted">
          Showing filtered rows only —{" "}
          <Link href={clearHref} className="text-navy hover:underline">
            show all {papers.length} papers
          </Link>
          .
        </p>
      ) : null}
    </section>
  );
}
