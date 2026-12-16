import Link from "next/link";
import type { SeriesEdition } from "@/lib/types";
import { plural } from "@/lib/format";

/**
 * Inline edition switcher. Each entry reads as an editorial ledger line:
 * "2025 · 78 papers" for populated editions, "2027 · Upcoming" for editions
 * whose programme is not published yet.
 */
export function EditionSwitcher({
  editions,
  currentId,
  paperCounts,
  hrefForEdition,
}: {
  editions: SeriesEdition[];
  currentId: string;
  paperCounts: Map<string, number>;
  hrefForEdition?: (editionId: string) => string;
}) {
  if (editions.length < 2) return null;
  return (
    <nav aria-label="Conference editions" className="flex flex-wrap items-center gap-x-1 gap-y-1.5">
      {editions.map((edition, index) => {
        const papers = paperCounts.get(edition.edition_id) ?? 0;
        const current = edition.edition_id === currentId;
        const upcoming = papers === 0;
        const status = papers > 0 ? plural(papers, "paper") : "Upcoming";
        return (
          <span key={edition.edition_id} className="inline-flex items-center">
            {index > 0 ? <span aria-hidden className="px-1.5 text-stone-300">/</span> : null}
            <Link prefetch={false}
              href={hrefForEdition ? hrefForEdition(edition.edition_id) : `/conference/${edition.edition_id}/`}
              aria-current={current ? "page" : undefined}
              className={`inline-flex items-baseline gap-1.5 rounded-sm px-1.5 py-0.5 text-sm transition ${
                current
                  ? "bg-navy text-white"
                  : upcoming
                    ? "text-muted hover:text-navy"
                    : "text-ink hover:text-navy"
              }`}
            >
              <span className="metric font-medium">{edition.year}</span>
              {" "}
              <span className={`text-[11px] ${current ? "text-white/75" : upcoming ? "text-muted/80" : "text-muted"}`}>
                {status}
              </span>
            </Link>
          </span>
        );
      })}
    </nav>
  );
}
