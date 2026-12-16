import Link from "next/link";
import { pct, plural } from "@/lib/format";
import type { JelProfileRow, TopInstitution } from "@/lib/types";
import { getInstitutionSlugIndexOf } from "@/lib/entitySlugs";
import { institutionSlug, jelSlug } from "@/lib/slug";
import { institutionPath } from "@/lib/urls";
import type { RankedBarItem } from "@/components/RankedBarList";
import { FocusGrid, RankedBarList } from "@/components/RankedBarList";
import { BubbleChart, type BubbleChartItem } from "@/components/BubbleChart";
import { TopPresentingCountriesInfo } from "@/components/MetricStrip";

/**
 * Institutions are ranked by papers, but long single-paper tails add noise and
 * inflate the panel. Keep the meaningful head — every row with ≥ 2 papers — then
 * pad up to a tidy minimum with the top 1-paper rows so the list never looks
 * abruptly truncated.
 */
function capInstitutions(rows: TopInstitution[]): { shown: TopInstitution[]; hidden: number } {
  const minRows = 6;
  const multi = rows.filter((row) => row.papers >= 2);
  if (multi.length >= minRows) {
    return { shown: multi, hidden: rows.length - multi.length };
  }
  const keep = Math.max(minRows, multi.length);
  return { shown: rows.slice(0, keep), hidden: Math.max(0, rows.length - keep) };
}

/**
 * Shown in place of the JEL bars when an edition has papers but none of them
 * carry a JEL code yet (e.g. freshly extracted programmes not classified). Keeps
 * the panel in the layout so the topic axis reads as "available, pending"
 * rather than silently disappearing.
 */
function JelPendingNotice({ classified }: { classified: number }) {
  return (
    <div className="flex min-h-[8rem] flex-col justify-center rounded-md border border-dashed border-stone-line bg-shelf px-4 py-5">
      <p className="text-sm leading-relaxed text-muted">
        {classified > 0
          ? "Topic classification is in progress for this edition."
          : "Papers in this edition have not been classified into JEL topics yet. The topic breakdown will appear here once classification runs."}
      </p>
      <Link prefetch={false} href="/methodology" className="mt-2 inline-block text-sm text-navy hover:underline">
        How EconWIP classifies papers →
      </Link>
    </div>
  );
}

/**
 * Two-column analytical breakdown: top presenting institutions on the left,
 * top research topics (JEL level 2) on the right. Both panels share the same
 * `RankedBarList` geometry via `FocusGrid`, so their rows and footers align
 * across the center hairline. A row click opens the institution / field page.
 */
export async function AnalyticalBreakdown({
  institutions,
  jelProfile,
  jelNameFor,
  classified,
  /** Programme size the shares are taken of. Defaults to `classified` for
   *  callers that only carry the classified count. */
  totalPapers,
  countries,
  titleInstitutions = "Top presenting institutions",
  subtitleInstitutions = "By papers presented",
  titleJel = "Main research topics (JEL level 2)",
  subtitleJel = "By classified papers",
  titleCountries = "Top presenting countries",
  subtitleCountries = "By papers presented",
}: {
  institutions: TopInstitution[];
  jelProfile: JelProfileRow[];
  /** Papers per country, shown as a bubble chart below the two panels. */
  countries?: { country: string; papers: number }[];
  jelNameFor?: (code: string) => string | null;
  classified: number;
  totalPapers: number;
  titleInstitutions?: string;
  subtitleInstitutions?: string;
  titleJel?: string;
  subtitleJel?: string;
  titleCountries?: string;
  subtitleCountries?: string;
}) {
  const instShown = capInstitutions(institutions).shown;
  const slugFor = await getInstitutionSlugIndexOf();

  // Shares are taken of the *whole programme*: an institution with 6 papers in
  // a 78-paper programme shows 8%. (The stored `share` is of matched papers,
  // which overstates the denominator when some papers lack an affiliation.)
  const total = totalPapers > 0 ? totalPapers : classified;
  const shareOfTotal = (papers: number) => (total > 0 ? papers / total : 0);

  const instItems: RankedBarItem[] = instShown.map((row) => {
    const valueLabel = pct(shareOfTotal(row.papers), 0);
    return {
      id: row.institution_id,
      label: row.canonical_name,
      country: row.country,
      value: row.papers,
      formattedValue: `${row.papers.toLocaleString()} (${valueLabel})`,
      href: institutionPath(slugFor(row.institution_id) ?? institutionSlug(row.canonical_name)),
      tooltip: `${row.canonical_name} · ${row.papers.toLocaleString()} papers (${valueLabel})`,
    };
  });

  const countryItems: BubbleChartItem[] = (countries ?? [])
    .filter((row) => row.country && row.papers > 0)
    .map((row) => {
      const share = shareOfTotal(row.papers);
      return {
        id: row.country,
        label: row.country,
        country: row.country,
        value: row.papers,
        bubbleLabel: pct(share, 0),
        tooltip: `${row.country} · ${plural(row.papers, "paper")} (${pct(share, 0)})`,
      };
    });

  const jelItems: RankedBarItem[] = jelProfile
    .filter((row) => row.jel_level2)
    .sort((a, b) => b.papers - a.papers)
    .slice(0, 10)
    .map((row) => {
      const code = row.jel_level2 as string;
      const valueLabel = pct(shareOfTotal(row.papers), 0);
      const name = jelNameFor?.(code) ?? null;
      return {
        id: code,
        code,
        label: name ?? `JEL ${code}`,
        value: row.papers,
        formattedValue: `${row.papers.toLocaleString()} (${valueLabel})`,
        href: `/jel/${jelSlug(code, name)}/`,
        tooltip: `${name ?? `JEL ${code}`} · ${row.papers.toLocaleString()} papers (${valueLabel})`,
      };
    });

  return (
    <>
      <FocusGrid
        left={
          <RankedBarList
            title={titleInstitutions}
            subtitle={subtitleInstitutions}
            metricLabel="papers · share"
            items={instItems}
            scaleMode="max"
            maxItems={10}
            empty="No matched institutions recorded."
          />
        }
        right={
          jelItems.length ? (
            <RankedBarList
              title={titleJel}
              subtitle={subtitleJel}
              metricLabel="papers · share"
              items={jelItems}
              scaleMode="max"
              maxItems={10}
              empty="No classified papers recorded."
            />
          ) : (
            <div className="flex h-full flex-col">
              <div className="flex min-h-[2.25rem] items-start justify-between gap-3">
                <h3 className="font-serif text-lg leading-[1.25] text-ink">{titleJel}</h3>
              </div>
              <div className="mt-1.5 flex items-baseline justify-between gap-3 border-b border-stone-line pb-2.5">
                <span className="font-mono text-[10px] uppercase tracking-[0.14em] text-muted">{subtitleJel}</span>
                <span className="shrink-0 font-mono text-[10px] uppercase tracking-[0.14em] text-muted">
                  awaiting classification
                </span>
              </div>
              <div className="mt-4">
                <JelPendingNotice classified={classified} />
              </div>
            </div>
          )
        }
      />
      {countries ? (
        <section className="mt-8 border-t border-stone-line pt-8">
          <BubbleChart
            title={titleCountries}
            subtitle={subtitleCountries}
            metricLabel="papers · share"
            items={countryItems}
            maxItems={5}
            empty="No matched countries recorded."
            info={<TopPresentingCountriesInfo />}
          />
        </section>
      ) : null}
    </>
  );
}
