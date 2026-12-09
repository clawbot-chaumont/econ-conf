"use client";

import Link from "next/link";
import { useMemo, useState } from "react";
import { createJelNamer } from "@/lib/jel";
import type { PaperSearchRow } from "@/lib/types";

export type ProgrammeSession = {
  session_id: string;
  name: string;
  starts_at: string | null;
  room: string | null;
  papers: number;
};

/** Papers shown before the "show all" toggle appears. */
const DEFAULT_VISIBLE = 10;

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

function AuthorLine({ paper }: { paper: PaperSearchRow }) {
  const authors = paper.authors?.split("; ").filter(Boolean) ?? [];
  if (paper.authors_detail?.length) {
    return (
      <p className="text-xs leading-relaxed text-muted">
        {paper.authors_detail.map((author, index) => (
          <span key={`${author.name}-${index}`}>
            {index > 0 ? <span className="mx-1 text-stone-400">·</span> : null}
            <Link href={`/author/${encodeURIComponent(author.name)}`} className="text-navy hover:underline">
              {author.name}
            </Link>
            {Array.isArray(author.institutions) && author.institutions.length ? (
              <span className="text-muted">
                {" ("}
                {author.institutions.map((institution, i) => (
                  <span key={`${institution.id}-${i}`}>
                    {i > 0 ? ", " : ""}
                    <Link
                      href={`/institution/${institution.id}`}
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
          <Link href={`/author/${encodeURIComponent(author)}`} className="text-navy hover:underline">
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
    <Link
      href={`/conference/${paper.edition_id}`}
      className="font-mono text-[10px] uppercase tracking-[0.1em] text-terracotta hover:text-navy hover:underline"
      title="View the conference programme"
    >
      {[paper.series_name, paper.year].filter(Boolean).join(" ")}
    </Link>
  );
}

function PaperRow({
  paper,
  nameFor,
  showConference,
}: {
  paper: PaperSearchRow;
  nameFor: (code: string) => string | null;
  showConference: boolean;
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
            <AuthorLine paper={paper} />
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
                <Link
                  key={code}
                  href={`/jel/${code}`}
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
}

function ShowToggle({
  shown,
  total,
  expanded,
  onToggle,
}: {
  shown: number;
  total: number;
  expanded: boolean;
  onToggle: () => void;
}) {
  if (total <= DEFAULT_VISIBLE) return null;
  return (
    <div className="flex items-center justify-between gap-3 border-t border-stone-line px-4 py-3 sm:px-5">
      <span className="font-mono text-[10px] uppercase tracking-[0.14em] text-muted">
        Showing {shown.toLocaleString()} of {total.toLocaleString()}
      </span>
      <button
        type="button"
        onClick={onToggle}
        className="rounded-sm border border-stone-line bg-paper px-3 py-1.5 font-mono text-[10px] uppercase tracking-[0.12em] text-navy hover:border-navy"
      >
        {expanded ? "Show fewer" : `Show all ${total.toLocaleString()} papers`}
      </button>
    </div>
  );
}

/**
 * The Programme Sheet: one unified ledger of papers (or grouped by session),
 * separated by hairlines rather than rendered as independent cards. Used by the
 * conference programme, institution, JEL and author pages so paper tables look
 * identical everywhere.
 *
 * Long lists collapse to the first {@link DEFAULT_VISIBLE} rows with a clean
 * "Show all" toggle; expanding also disables the row-level `content-visibility`
 * on the first screenful stays cheap while the rest paints on demand.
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
}: {
  descriptions: { code: string; description: string }[];
  papers: PaperSearchRow[];
  sessions: ProgrammeSession[];
  view: "papers" | "sessions";
  filter: string | null;
  onClear: string;
  total: number;
  emptyMessage?: string;
  bare?: boolean;
  /** Changing this value collapses the list back to the first screenful. */
  resetKey?: string;
  /** Serif heading shown in the sheet's header bar. */
  title?: string;
  /** Right-aligned mono meta shown in the header's second row. */
  meta?: string;
  /** Show each paper's conference as a link; disable on a conference page. */
  showConference?: boolean;
  /** Dim the rows while a new filter result is loading. */
  pending?: boolean;
}) {
  const [expandState, setExpandState] = useState<{ key: string | undefined; expanded: boolean }>({
    key: resetKey,
    expanded: false,
  });
  // A changed filter/view key implicitly collapses the list without an effect.
  const expanded = expandState.key === resetKey ? expandState.expanded : false;
  const toggleExpanded = () =>
    setExpandState((prev) => ({
      key: resetKey,
      expanded: prev.key === resetKey ? !prev.expanded : true,
    }));
  const nameFor = useMemo(() => createJelNamer(descriptions), [descriptions]);

  const showFlat = view === "papers" || sessions.length === 0;
  const flatVisible = expanded ? papers : papers.slice(0, DEFAULT_VISIBLE);

  return (
    <div className={bare ? "" : "rounded-lg border border-stone-line bg-paper"}>
      {/* Uniform 2-row header keeps the ledger aligned across page sections. */}
      <div className="border-b border-stone-line px-4 py-2.5 sm:px-5">
        <div className="flex min-h-[1.75rem] items-center justify-between gap-3">
          <h2 className="font-serif text-lg leading-[1.5] text-ink">{title}</h2>
          {filter ? (
            <Link href={onClear} className="shrink-0 text-xs text-navy hover:underline">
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
            {meta ?? `${papers.length.toLocaleString()} of ${total.toLocaleString()} papers`}
          </span>
        </div>
        {/* Research bar: proportion of the on-record papers visible in this list. */}
        <div
          className={`mt-2 h-[3px] w-full rounded-[1px] bg-track transition-opacity ${pending ? "animate-pulse" : ""}`}
          role="img"
          aria-label={`${papers.length.toLocaleString()} of ${total.toLocaleString()} papers shown`}
        >
          <div
            className="h-full rounded-[1px] bg-navy"
            style={{ width: `${total > 0 ? Math.min(100, (papers.length / total) * 100) : 0}%` }}
          />
        </div>
      </div>

      {papers.length === 0 ? (
        <p className="px-5 py-10 text-center text-sm text-muted">
          {emptyMessage ?? (filter ? "No papers match this filter." : "No papers recorded for this edition.")}
        </p>
      ) : showFlat ? (
        <div className={`transition-opacity ${pending ? "pointer-events-none opacity-50" : ""}`}>
          <ol className="divide-y divide-stone-100">
            {flatVisible.map((paper) => (
              <PaperRow key={paper.paper_id} paper={paper} nameFor={nameFor} showConference={showConference} />
            ))}
          </ol>
          <ShowToggle
            shown={flatVisible.length}
            total={papers.length}
            expanded={expanded}
            onToggle={toggleExpanded}
          />
        </div>
      ) : (
        <div className={`divide-y divide-stone-line transition-opacity ${pending ? "pointer-events-none opacity-50" : ""}`}>
          {sessions.map((session) => {
            const rows = papers.filter((paper) => (paper.session_name || "") === session.name);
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
                      <PaperRow key={paper.paper_id} paper={paper} nameFor={nameFor} showConference={showConference} />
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
