import Link from "next/link";
import type { Metadata } from "next";
import { pct } from "@/lib/format";
import { createJelNamer } from "@/lib/jel";
import { getJelBaseline, getJelDescriptions } from "@/lib/data";
import type { JelBaselineRow } from "@/lib/types";
import { getJelSlugIndex } from "@/lib/slugs";
import { HairlineBar, PageHeader, SectionHead } from "@/components/ui";
import { canonicalUrl } from "@/lib/urls";
import { DEFAULT_OG_IMAGES } from "@/lib/metadata";
import { breadcrumbList, spaced, trimWords } from "@/lib/seo";
import { JsonLd, graph } from "@/components/JsonLd";

export const revalidate = 600;

const TOPICS_TITLE = "Economics research topics (JEL) in conference papers";
const TOPICS_H1 = "Economics Research Topics by JEL Field";

type JelIndex = {
  rows: JelBaselineRow[];
  total: number;
  leading: { code: string; name: string | null; papers: number; share: number }[];
};

/** Level-1 JEL categories with their paper totals, largest first. */
async function jelIndexData(): Promise<JelIndex> {
  const [baseline, descriptions] = await Promise.all([getJelBaseline(), getJelDescriptions()]);
  const rows = baseline
    .filter((row) => row.level === "level1")
    .sort((a, b) => a.code.localeCompare(b.code));
  const nameFor = createJelNamer(descriptions);
  const total = rows.reduce((sum, row) => sum + row.papers, 0);
  const leading = [...rows]
    .sort((a, b) => b.papers - a.papers)
    .slice(0, 3)
    .map((row) => ({
      code: row.code,
      name: nameFor(row.code),
      papers: row.papers,
      share: row.share,
    }));
  return { rows, total, leading };
}

export async function generateMetadata(): Promise<Metadata> {
  const { total, rows, leading } = await jelIndexData();
  const leaders = leading
    .map((row) => (row.name ? `${row.name} (${row.code})` : `JEL ${row.code}`))
    .join(", ");
  const description = trimWords(
    spaced(
      `${total.toLocaleString()} classified economics conference papers across ${rows.length} JEL research fields.`,
      leaders ? `Leading fields: ${leaders}.` : "",
      "See the conferences, institutions and papers behind each topic.",
    ),
  );
  return {
    // The root layout appends "· Econ WIP"; dropping the template here avoids
    // "… · Econ WIP · Econ WIP" while keeping the same brand suffix.
    title: { absolute: `${TOPICS_TITLE} · Econ WIP` },
    description,
    alternates: { canonical: canonicalUrl("/jel") },
    openGraph: {
      type: "website",
      title: TOPICS_TITLE,
      description,
      url: canonicalUrl("/jel"),
      images: DEFAULT_OG_IMAGES,
    },
    twitter: {
      card: "summary_large_image",
      title: TOPICS_TITLE,
      description,
      images: [DEFAULT_OG_IMAGES[0].url],
    },
  };
}

export default async function JelIndexPage() {
  const [{ rows, total, leading }, descriptions, jelSlugs] = await Promise.all([
    jelIndexData(),
    getJelDescriptions(),
    getJelSlugIndex(),
  ]);
  const slugByCode = new Map(jelSlugs.map((row) => [row.code, row.slug]));
  const nameFor = createJelNamer(descriptions);
  const maxPapers = Math.max(1, ...rows.map((row) => row.papers));

  // Server-rendered factual summary: counts plus the three largest fields, so
  // the first prose Google sees names real topics rather than only a count line.
  const leaders = leading
    .map((row) => {
      const label = row.name ? `${row.name} (${row.code})` : `JEL ${row.code}`;
      return `${label} with ${row.papers.toLocaleString()} papers (${pct(row.share, 0)})`;
    })
    .join(", ");
  const summary = `${total.toLocaleString()} classified papers across ${rows.length} JEL fields.${
    leaders ? ` The largest are ${leaders}.` : ""
  } Open a topic to see its conferences, sub-codes and papers.`;

  return (
    <div className="space-y-8">
      <JsonLd
        data={graph([
          breadcrumbList([
            { name: "Home", path: "/" },
            { name: "Topics", path: "/jel" },
          ]),
        ])}
      />
      <PageHeader kicker="Topics" title={TOPICS_H1} description={summary} />

      <section>
        <SectionHead title="Research fields (JEL categories)" meta="papers · share of classified" />
        <ol className="divide-y divide-stone-line border-y border-stone-line">
          {rows.map((row) => (
            <li key={row.code}>
              <Link prefetch={false}
                href={`/jel/${slugByCode.get(row.code) ?? row.code}/`}
                className="group grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-4 py-3"
                title={`${nameFor(row.code) ?? "JEL field"} (${row.code})`}
              >
                <span className="w-8 shrink-0 rounded-sm border border-stone-line px-1 py-0.5 text-center font-mono text-xs text-navy">
                  {row.code}
                </span>
                <div className="min-w-0">
                  <span className="block truncate font-serif text-[1.02rem] text-ink group-hover:text-navy">
                    {nameFor(row.code) ?? "JEL field"}
                  </span>
                  <div className="mt-1.5">
                    <HairlineBar value={row.papers} max={maxPapers} />
                  </div>
                </div>
                <div className="shrink-0 text-right text-xs text-muted tabular-nums">
                  <span className="metric text-sm text-ink">{row.papers.toLocaleString()}</span>
                  <span className="ml-1.5">{pct(row.share, 0)}</span>
                </div>
              </Link>
            </li>
          ))}
        </ol>
      </section>
    </div>
  );
}
