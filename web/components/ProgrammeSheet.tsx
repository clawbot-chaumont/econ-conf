"use client";

import Link from "next/link";
import { memo, useMemo, useState } from "react";
import { createJelNamer } from "@/lib/jel";
import { plural } from "@/lib/format";
import { authorSlug, institutionSlug, jelSlug } from "@/lib/slug";
import { authorPath, institutionPath } from "@/lib/urls";
import type { PaperSearchRow } from "@/lib/types";
import { PAPERS_PAGE_SIZE } from "@/lib/paperScope";

// Stable default so callers that omit `slugs` do not pass a fresh object on
// every render (which would defeat PaperRow's memoization).
const EMPTY_SLUGS: SlugMaps = { institutions: {}, authors: {} };

export type ProgrammeSession = {
  session_id: string;
  name: string;
  starts_at: string | null;
  room: string | null;
  papers: number;
};

/** Rows per page in the paginated (unfiltered) programme view. */
const PAGE_SIZE = PAPERS_PAGE_SIZE;

/** Serialised slug lookups so client rows link with canonical, collision-aware URLs. */
export type SlugMaps = {
  institutions: Record<string, string>;
  authors: Record<string, string>;
};

function authorHref(slugs: SlugMaps, name: string): string {
  return authorPath(slugs.authors[name] ?? authorSlug(name));
}

function institutionHref(slugs: SlugMaps, institution: { id: string; name: string }): string {
  // Prefer the persisted canonical slug; fall back to the deterministic
  // name-based slug (identical to the backfilled one except the rare
  // collision-suffixed case) so a link is never a bare id that 308-redirects.
  return institutionPath(slugs.institutions[institution.id] ?? institutionSlug(institution.name));
}

function ScholarIcon({ title, authors }: { title: string; authors: string | null }) {
  const first = authors?.split(";")[0]?.trim() ?? "";
  const url = `https://scholar.google.com/scholar?q=${encodeURIComponent(`"${title}" ${first}`)}`;
  return (
    <a
      href={url}
      target="_blank"
      rel="noreferrer"
      title="Search for the full text on Google Scholar"
      className="shrink-0 font-mono text-[10px] uppercase tracking-[0.1em] text-muted hover:text-navy"
    >
      PDF ↗
    </a>
  );
}

function AuthorLine({ paper, slugs }: { paper: PaperSearchRow; slugs: SlugMaps }) {
  const authors = paper.authors?.split("; ").filter(Boolean) ?? [];
  if (paper.authors_detail?.length) {
    return (
      <p className="text-xs leading-relaxed text-muted">
        {paper.authors_detail.map((author, index) => (
          <span key={`${author.name}-${index}`}>
            {index > 0 ? <span className="mx-1 text-stone-400">·</span> : null}
            <Link prefetch={false} href={authorHref(slugs, author.name)} className="text-navy hover:underline">
              {author.name}
            </Link>
            {Array.isArray(author.institutions) && author.institutions.length ? (
              <span className="text-muted">
                {" ("}
                {author.institutions.map((institution, i) => (
                  <span key={`${institution.id}-${i}`}>
                    {i > 0 ? ", " : ""}
                    <Link prefetch={false}
                      href={institutionHref(slugs, institution)}
                      className="hover:text-navy hover:underline"
                      title={institution.name}
                    >
                      {institution.name}
                    </Link>
                  </span>
                ))}
                {")"}
              </span>
            ) : null}
          </span>
        ))}
      </p>
    );
  }
  return (
    <p className="text-xs leading-relaxed text-muted">
      {authors.map((author, index) => (
        <span key={`${author}-${index}`}>
          {index > 0 ? <span className="mx-1 text-stone-400">·</span> : null}
          <Link prefetch={false} href={authorHref(slugs, author)} className="text-navy hover:underline">
            {author}
          </Link>
        </span>
      ))}
      {typeof paper.institutions === "string" && paper.institutions ? (
        <span> · {paper.institutions}</span>
      ) : null}
    </p>
  );
}

/** Where a paper was presented, as a clickable link to its conference edition. */
function ConferenceLabel({ paper }: { paper: PaperSearchRow }) {
  if (!paper.series_name && !paper.edition_id) return null;
  return (
    <Link prefetch={false}
      href={paper.series_id && paper.year ? `/conferences/${paper.series_id}/${paper.year}/` : `/conference/${paper.edition_id}/`}
      className="font-mono text-[10px] uppercase tracking-[0.1em] text-terracotta hover:text-navy hover:underline"
      title="View the conference programme"
    >
      {[paper.series_name, paper.year].filter(Boolean).join(" ")}
    </Link>
  );
}

const PaperRow = memo(function PaperRow({
  paper,
  nameFor,
  showConference,
  slugs,
}: {
  paper: PaperSearchRow;
  nameFor: (code: string) => string | null;
  showConference: boolean;
  slugs: SlugMaps;
}) {
  // Session is paper-specific context. The conference name is only shown when
  // the list mixes editions (author/JEL/institution pages); on a conference
  // page it would be redundant.
  const context = paper.session_name ?? null;
  const hasConference = showConference && Boolean(paper.series_name ?? paper.edition_id);

  return (
    <li className="cv-auto px-4 py-3 sm:px-5">
      <div className="flex items-baseline justify-between gap-4">
        <div className="min-w-0 flex-1">
          <h3 className="font-serif text-[1rem] leading-snug text-ink" title={paper.title}>
            {paper.title}
          </h3>
          <div className="mt-1">
            <AuthorLine paper={paper} slugs={slugs} />
          </div>
          {hasConference ? (
            <p className="mt-1 min-w-0 overflow-hidden">
              <ConferenceLabel paper={paper} />
              {context ? (
                <span className="ml-1.5 hidden font-mono text-[10px] uppercase tracking-[0.1em] text-muted sm:inline">
                  · {context}
                </span>
              ) : null}
            </p>
          ) : context ? (
            <p className="mt-1 truncate font-mono text-[10px] uppercase tracking-[0.1em] text-muted">
              {context}
            </p>
          ) : null}
        </div>
        <div className="flex shrink-0 flex-col items-end gap-1">
          {paper.jel_codes?.length ? (
            <div className="flex flex-wrap justify-end gap-1">
              {paper.jel_codes.slice(0, 3).map((code) => (
                <Link prefetch={false}
                  key={code}
                  href={`/jel/${jelSlug(code, nameFor(code))}/`}
                  className="rounded-sm border border-stone-line px-1 py-0.5 font-mono text-[10px] text-navy hover:border-navy"
                  title={`${code}${nameFor(code) ? ` · ${nameFor(code)}` : ""}`}
                >
                  {code}
                </Link>
              ))}
            </div>
          ) : null}
          <ScholarIcon title={paper.title} authors={paper.authors} />
        </div>
      </div>
    </li>
  );
});

function Pagination({
  page,
  pageCount,
  from,
  to,
  total,
  onChange,
}: {
  page: number;
  pageCount: number;
  from: number;
  to: number;
  total: number;
  onChange: (page: number) => void;
}) {
  if (pageCount <= 1) return null;
  const btn =
    "rounded-sm border border-stone-line bg-paper px-3 py-1.5 font-mono text-[10px] uppercase tracking-[0.12em] text-navy hover:border-navy disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:border-stone-line";
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 border-t border-stone-line px-4 py-3 sm:px-5">
      <span className="font-mono text-[10px] uppercase tracking-[0.14em] text-muted">
        Showing {from.toLocaleString()}–{to.toLocaleString()} of {total.toLocaleString()}
      </span>
      <div className="flex items-center gap-1.5">
        <button type="button" className={btn} onClick={() => onChange(1)} disabled={page <= 1} aria-label="First page">
          « First
        </button>
        <button
          type="button"
          className={btn}
          onClick={() => onChange(page - 1)}
          disabled={page <= 1}
          aria-label="Previous page"
        >
          ‹ Prev
        </button>
        <span className="px-1 font-mono text-[10px] uppercase tracking-[0.12em] text-ink tabular-nums">
          Page {page.toLocaleString()} / {pageCount.toLocaleString()}
        </span>
        <button
          type="button"
          className={btn}
          onClick={() => onChange(page + 1)}
          disabled={page >= pageCount}
          aria-label="Next page"
        >
          Next ›
        </button>
        <button
          type="button"
          className={btn}
          onClick={() => onChange(pageCount)}
          disabled={page >= pageCount}
          aria-label="Last page"
        >
          Last »
        </button>
      </div>
    </div>
  );
}

/**
 * The Programme Sheet: one unified ledger of papers (or grouped by session),
 * separated by hairlines rather than rendered as independent cards. Used by the
 * conference, institution and JEL papers sections so paper tables look
 * identical everywhere.
 *
 * Long lists are paginated {@link PAGE_SIZE} rows at a time (First / Prev /
 * Next / Last), filtered or not — matching only swaps the list, never drops the
 * pagination. `resetKey` collapses back to the first page when the list context
 * (filters/search) changes.
 */
export function ProgrammeSheet({
  papers,
  sessions,
  view,
  filter,
  onClear,
  total,
  descriptions,
  emptyMessage,
  bare = false,
  resetKey,
  title = "Papers",
  meta,
  showConference = false,
  pending = false,
  onClearAction,
  slugs = EMPTY_SLUGS,
  page: controlledPage,
  pageCount: controlledPageCount,
  onPageChange,
  serverPaged = false,
}: {
  descriptions: { code: string; description: string }[];
  papers: PaperSearchRow[];
  sessions: ProgrammeSession[];
  view: "papers" | "sessions";
  filter: string | null;
  onClear: string;
  /** Optional client handler run when "Clear filter" is activated (in addition
   *  to following {@link onClear}); lets the owning explorer reset its state. */
  onClearAction?: () => void;
  total: number;
  emptyMessage?: string;
  bare?: boolean;
  /** Changing this value collapses the list back to the first page. */
  resetKey?: string;
  /** Serif heading shown in the sheet's header bar. */
  title?: string;
  /** Right-aligned mono meta shown in the header's second row. */
  meta?: string;
  /** Show each paper's conference as a link; disable on a conference page. */
  showConference?: boolean;
  /** Dim the rows while a new filter result is loading. */
  pending?: boolean;
  /** Canonical slug lookups for author/institution links in the rows. */
  slugs?: SlugMaps;
  /** Controlled page (1-based) when the owner paginates on the server. */
  page?: number;
  /** Total page count when the owner paginates on the server. */
  pageCount?: number;
  /** Page navigation callback when the owner paginates on the server. */
  onPageChange?: (page: number) => void;
  /** When true, `papers` is exactly the current page; do not slice locally. */
  serverPaged?: boolean;
}) {
  const pageCount = serverPaged
    ? Math.max(1, controlledPageCount ?? 1)
    : Math.max(1, Math.ceil(papers.length / PAGE_SIZE));
  const [pageState, setPageState] = useState<{ key: string | undefined; page: number }>({
    key: resetKey,
    page: 1,
  });
  const currentPage = serverPaged
    ? Math.max(1, Math.min(controlledPage ?? 1, pageCount))
    : pageState.key === resetKey
      ? Math.min(pageState.page, pageCount)
      : 1;
  const setPage = (next: number) => {
    const clamped = Math.max(1, Math.min(next, pageCount));
    if (serverPaged) onPageChange?.(clamped);
    else setPageState({ key: resetKey, page: clamped });
  };
  const nameFor = useMemo(() => createJelNamer(descriptions), [descriptions]);

  // Group papers by session once (O(papers)) so the session view does not
  // re-scan the whole list for every session on each render.
  const papersBySession = useMemo(() => {
    const map = new Map<string, PaperSearchRow[]>();
    for (const paper of papers) {
      const key = paper.session_name || "";
      const list = map.get(key);
      if (list) list.push(paper);
      else map.set(key, [paper]);
    }
    return map;
  }, [papers]);

  const showFlat = view === "papers" || sessions.length === 0;
  const paginated = serverPaged || (showFlat && papers.length > PAGE_SIZE);
  const pageStart = serverPaged ? (currentPage - 1) * PAGE_SIZE : paginated ? (currentPage - 1) * PAGE_SIZE : 0;
  const flatVisible = serverPaged ? papers : paginated ? papers.slice(pageStart, pageStart + PAGE_SIZE) : papers;
  const from = serverPaged ? pageStart + (papers.length ? 1 : 0) : papers.length ? pageStart + 1 : 0;
  const to = serverPaged
    ? pageStart + flatVisible.length
    : paginated
      ? Math.min(pageStart + PAGE_SIZE, papers.length)
      : papers.length;

  return (
    <div className={bare ? "" : "rounded-lg border border-stone-line bg-paper"}>
      {/* Uniform 2-row header keeps the ledger aligned across page sections. */}
      <div className="border-b border-stone-line px-4 py-2.5 sm:px-5">
        <div className="flex min-h-[1.75rem] items-center justify-between gap-3">
          <h2 className="font-serif text-lg leading-[1.5] text-ink">{title}</h2>
          {filter ? (
            <Link prefetch={false}
              href={onClear}
              onClick={onClearAction}
              className="shrink-0 text-xs text-navy hover:underline"
            >
              Clear filter
            </Link>
          ) : null}
        </div>
        <div className="mt-0.5 flex items-baseline justify-between gap-3">
          <span className="font-mono text-[10px] uppercase tracking-[0.14em] text-muted">
            {filter
              ? `Filtered: ${filter}`
              : view === "sessions"
                ? "Grouped by session"
                : "All papers, most recent first"}
          </span>
          <span className="shrink-0 font-mono text-[10px] uppercase tracking-[0.14em] text-muted">
            {meta ?? `${papers.length.toLocaleString()} of ${plural(total, "paper")}`}
          </span>
        </div>
        {/* Research bar: proportion of the on-record papers visible on this page. */}
        <div
          className={`mt-2 h-[3px] w-full rounded-[1px] bg-track transition-opacity ${pending ? "animate-pulse" : ""}`}
          role="img"
          aria-label={`${flatVisible.length.toLocaleString()} of ${total.toLocaleString()} papers shown`}
        >
          <div
            className="h-full rounded-[1px] bg-navy"
            style={{ width: `${total > 0 ? Math.min(100, (flatVisible.length / total) * 100) : 0}%` }}
          />
        </div>
      </div>

      {papers.length === 0 ? (
        <p className="px-5 py-10 text-center text-sm text-muted">
          {serverPaged && pending
            ? "Loading…"
            : (emptyMessage ?? (filter ? "No papers match this filter." : "No papers recorded for this edition."))}
        </p>
      ) : showFlat ? (
        <div className={`transition-opacity ${pending ? "pointer-events-none opacity-50" : ""}`}>
          <ol className="divide-y divide-stone-100">
            {flatVisible.map((paper) => (
              <PaperRow key={paper.paper_id} paper={paper} nameFor={nameFor} showConference={showConference} slugs={slugs} />
            ))}
          </ol>
          <Pagination
            page={currentPage}
            pageCount={pageCount}
            from={from}
            to={to}
            total={total}
            onChange={(next) => {
              setPage(next);
              if (typeof document !== "undefined") {
                const reduce =
                  typeof window !== "undefined" &&
                  window.matchMedia("(prefers-reduced-motion: reduce)").matches;
                document
                  .getElementById("programme")
                  ?.scrollIntoView({ behavior: reduce ? "auto" : "smooth", block: "start" });
              }
            }}
          />
        </div>
      ) : (
        <div className={`divide-y divide-stone-line transition-opacity ${pending ? "pointer-events-none opacity-50" : ""}`}>
          {sessions.map((session) => {
            const rows = papersBySession.get(session.name) ?? [];
            return (
              <section key={session.session_id}>
                <header className="flex flex-wrap items-baseline justify-between gap-2 bg-shelf px-4 py-2 sm:px-5">
                  <h3 className="text-sm font-medium text-ink">{session.name || "Untitled session"}</h3>
                  <span className="font-mono text-[10px] uppercase tracking-[0.1em] text-muted">
                    {[session.starts_at, session.room].filter(Boolean).join(" · ") || "Time TBA"} ·{" "}
                    {rows.length} paper{rows.length === 1 ? "" : "s"}
                  </span>
                </header>
                {rows.length ? (
                  <ol className="divide-y divide-stone-100">
                    {rows.map((paper) => (
                      <PaperRow key={paper.paper_id} paper={paper} nameFor={nameFor} showConference={showConference} slugs={slugs} />
                    ))}
                  </ol>
                ) : (
                  <p className="px-5 py-3 text-xs text-muted">No papers match this filter in this session.</p>
                )}
              </section>
            );
          })}
        </div>
      )}
    </div>
  );
}
