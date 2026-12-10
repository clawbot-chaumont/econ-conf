import Link from "next/link";
import { pct } from "@/lib/format";
import { createJelNamer } from "@/lib/jel";
import { getJelBaseline, getJelDescriptions } from "@/lib/data";
import { getJelSlugIndex } from "@/lib/slugs";
import { HairlineBar, PageHeader, SectionHead } from "@/components/ui";
import { canonicalUrl } from "@/lib/urls";
import { DEFAULT_OG_IMAGES } from "@/lib/metadata";

export const revalidate = 600;

const TOPICS_TITLE = "Economics research topics (JEL) in conference papers";
const TOPICS_DESCRIPTION =
  "Explore economics research topics by JEL classification: the papers, institutions and international conferences behind each field.";

export const metadata = {
  title: TOPICS_TITLE,
  description: TOPICS_DESCRIPTION,
  alternates: { canonical: canonicalUrl("/jel") },
  openGraph: {
    type: "website",
    title: TOPICS_TITLE,
    description: TOPICS_DESCRIPTION,
    url: canonicalUrl("/jel"),
    images: DEFAULT_OG_IMAGES,
  },
  twitter: {
    card: "summary_large_image",
    title: TOPICS_TITLE,
    description: TOPICS_DESCRIPTION,
    images: [DEFAULT_OG_IMAGES[0].url],
  },
};

export default async function JelIndexPage() {
  const [baseline, descriptions, jelSlugs] = await Promise.all([
    getJelBaseline(),
    getJelDescriptions(),
    getJelSlugIndex(),
  ]);
  const slugByCode = new Map(jelSlugs.map((row) => [row.code, row.slug]));

  const rows = baseline
    .filter((row) => row.level === "level1")
    .sort((a, b) => a.code.localeCompare(b.code));
  const nameFor = createJelNamer(descriptions);
  const total = rows.reduce((sum, row) => sum + row.papers, 0);
  const maxPapers = Math.max(1, ...rows.map((row) => row.papers));

  return (
    <div className="space-y-8">
      <PageHeader
        kicker="Topics"
        title="Economics research topics"
        description={`${total.toLocaleString()} classified papers across ${rows.length} top-level JEL categories. Open a topic to see its conferences, sub-codes and papers.`}
      />

      <section>
        <SectionHead title="Research fields (JEL categories)" meta="papers · share of classified" />
        <ol className="divide-y divide-stone-line border-y border-stone-line">
          {rows.map((row) => (
            <li key={row.code}>
              <Link
                href={`/jel/${slugByCode.get(row.code) ?? row.code}`}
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
