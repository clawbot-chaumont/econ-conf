import Link from "next/link";
import { addedLabel, fmtDate, pct, plural } from "@/lib/format";
import type { TopInstitution } from "@/lib/types";
import { institutionSlug } from "@/lib/slug";
import { conferenceEditionPath, institutionPath } from "@/lib/urls";
import type { RankedBarRow } from "@/components/RankedBars";
import { RankedList } from "@/components/RankedList";

export type CorpusCard = {
  edition_id: string;
  series_id: string;
  name: string;
  short_name: string;
  year: number;
  city: string | null;
  country: string | null;
  start_date: string | null;
  /** When the edition was first added to the corpus (ISO timestamp). */
  added_at?: string | null;
  papers: number;
  institutions: number;
  top_institutions: TopInstitution[];
};

/**
 * "Latest from the corpus" — the section that delivers the hero's promise:
 * a look at what economists actually presented, not only what's due.
 * Uses the shared RankedList ledger from the conference pages so the visual
 * language is consistent, showing each edition's top institutions.
 *
 * `editionHref` maps an edition to its canonical `/conferences/<slug>/<year>`
 * path so card links never hit the legacy `/conference/<id>` 308 redirect;
 * `institutionSlugFor` resolves institution ids to canonical slugs without
 * materialising the whole slug index.
 */
export async function LatestFromCorpus({
  cards,
  editionHref,
  institutionSlugFor,
}: {
  cards: CorpusCard[];
  editionHref: (card: CorpusCard) => string;
  institutionSlugFor: (id: string) => string | undefined;
}) {
  if (!cards.length) {
    return (
      <section className="rounded-lg border border-dashed border-stone-line bg-paper px-5 py-8 text-sm text-muted">
        No published programmes yet.{" "}
        <Link prefetch={false} href="/conferences" className="text-navy hover:underline">
          Browse every conference edition
        </Link>{" "}
        to see calls for papers and upcoming dates.
      </section>
    );
  }

  return (
    <section aria-labelledby="corpus-heading" className="space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <p className="font-mono text-[0.72rem] uppercase tracking-[0.2em] text-terracotta-strong">
            From the field
          </p>
          <h2 id="corpus-heading" className="mt-1.5 text-2xl text-ink">
            Latest from the corpus
          </h2>
        </div>
        <Link prefetch={false}
          href="/conferences"
          className="text-sm text-navy hover:underline"
        >
          All conference editions →
        </Link>
      </div>

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-3">
        {cards.map((card) => {
          // Always show the full conference series name (short_name is the full
          // name here, not an acronym); fall back to the id only if both are empty.
          const fullName = card.name || card.short_name || card.edition_id;
          const href = editionHref(card);
          const barRows: RankedBarRow[] = card.top_institutions.slice(0, 4).map((row) => ({
            key: row.institution_id,
            label: row.canonical_name,
            country: row.country,
            href: institutionPath(
              institutionSlugFor(row.institution_id) ?? institutionSlug(row.canonical_name),
            ),
            barValue: row.papers,
            rightLabel: `${row.papers.toLocaleString()} (${pct(row.share, 0)})`,
          }));

          return (
            <article
              key={card.edition_id}
              className="flex h-full flex-col border-t-2 border-navy bg-paper/40 pt-4 transition hover:bg-paper"
            >
              <div className="min-h-[4.25rem]">
                <div className="flex items-baseline justify-between gap-2">
                  <Link prefetch={false}
                    href={href}
                    title={`${fullName} ${card.year}`}
                    className="line-clamp-2 font-serif text-[1.05rem] text-ink hover:text-navy hover:underline"
                  >
                    {fullName} {card.year}
                  </Link>
                  <span className="metric shrink-0 text-xs text-muted">
                    {plural(card.papers, "paper")}
                  </span>
                </div>
                <div className="mt-0.5 text-xs text-muted">
                  {[card.city, card.country].filter(Boolean).join(", ") || "Location TBA"}
                  {card.start_date ? ` · ${fmtDate(card.start_date)}` : ""}
                  {card.institutions ? ` · ${card.institutions.toLocaleString()} inst.` : ""}
                </div>
                {addedLabel(card.added_at) ? (
                  <div className="mt-0.5 text-[11px] text-slate-600">{addedLabel(card.added_at)}</div>
                ) : null}
              </div>
              <div className="mt-3 flex-1">
                <p className="mb-1 font-mono text-[10px] uppercase tracking-[0.14em] text-slate-600">
                  Top presenting institutions
                </p>
                <RankedList rows={barRows} />
              </div>
              <Link prefetch={false} href={href} className="mt-3 text-xs text-navy hover:underline">
                Open the programme →
              </Link>
            </article>
          );
        })}
      </div>
    </section>
  );
}
