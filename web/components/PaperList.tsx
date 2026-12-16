import Link from "next/link";
import type { PaperSearchRow } from "@/lib/types";
import { ProgrammeSheet } from "@/components/ProgrammeSheet";

export type ActiveFilter = { label: string; href: string };

/**
 * Paper ledger shared by the conference programme, institution, JEL and author
 * pages. Renders the exact same `ProgrammeSheet` (header bar, serif titles, JEL
 * tags, inline author/institution links, show-all toggle) so paper tables look
 * identical across the site. Pass `descriptions` when the caller has already
 * loaded the JEL taxonomy to avoid a redundant fetch.
 */
export function PaperList({
  papers,
  descriptions,
  activeFilters = [],
  emptyMessage = "No papers match these filters.",
  total,
  title = "Papers",
  meta,
  showConference = false,
}: {
  papers: PaperSearchRow[];
  descriptions: { code: string; description: string }[];
  activeFilters?: ActiveFilter[];
  emptyMessage?: string;
  showJel?: boolean;
  /** Total papers on record (used for the header; defaults to `papers.length`). */
  total?: number;
  /** Serif heading shown in the sheet header. */
  title?: string;
  /** Right-aligned mono meta shown in the sheet header. */
  meta?: string;
  /** Label each paper with its conference link (off on a conference page). */
  showConference?: boolean;
}) {
  return (
    <div className="space-y-3">
      {activeFilters.length ? (
        <div className="flex flex-wrap gap-2">
          {activeFilters.map((filter) => (
            <Link prefetch={false}
              key={filter.label}
              href={filter.href}
              className="inline-flex items-center gap-1 rounded-full border border-stone-line bg-paper px-2.5 py-1 text-xs text-ink hover:border-navy hover:text-navy"
            >
              {filter.label} <span aria-hidden>×</span>
            </Link>
          ))}
        </div>
      ) : null}

      <ProgrammeSheet
        papers={papers}
        sessions={[]}
        view="papers"
        filter={null}
        onClear={activeFilters[0]?.href ?? "#"}
        total={total ?? papers.length}
        descriptions={descriptions}
        title={title}
        meta={meta}
        emptyMessage={emptyMessage}
        showConference={showConference}
      />
    </div>
  );
}
