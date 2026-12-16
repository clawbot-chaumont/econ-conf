import Link from "next/link";
import type { Metadata } from "next";
import { getDeadlines, getJelBaseline, getJelDescriptions } from "@/lib/data";
import { getSeriesSlugIndex, getJelSlugIndex } from "@/lib/slugs";
import { createJelNamer } from "@/lib/jel";
import { canonicalUrl } from "@/lib/urls";
import { DEFAULT_OG_IMAGES, DEFAULT_OG_IMAGE_URL } from "@/lib/metadata";
import { breadcrumbList, webSite, siteOrganization } from "@/lib/seo";
import { JsonLd, graph } from "@/components/JsonLd";
import { DeadlineTable } from "@/components/DeadlineTable";
import { PageHeader, PageFooter, SectionHead } from "@/components/ui";
import { DeadlinesNewsletterBox } from "@/components/DeadlinesNewsletterBox";
import { ALERTS_ENABLED } from "@/lib/features";

export const revalidate = 600;

export async function generateMetadata(): Promise<Metadata> {
  const YEAR = new Date().getUTCFullYear() + 1;
  const open = await getDeadlines(null, false, 500);
  const total = open.length;
  const url = canonicalUrl("/deadlines");
  const title = `Economics Conference Deadlines ${YEAR} — Open Calls for Papers`;
  const description = `Track ${total} open and upcoming economics calls for papers for the ${YEAR} cycle, by research field. See submission deadlines, verification status and last programme size for every conference.`;
  return {
    title,
    description,
    alternates: { canonical: url },
    robots: { index: true, follow: true },
    openGraph: { type: "website", title, description, url, images: DEFAULT_OG_IMAGES },
    twitter: {
      card: "summary_large_image",
      title,
      description,
      images: [DEFAULT_OG_IMAGE_URL],
    },
  };
}

export default async function DeadlinesPage({
  searchParams,
}: {
  searchParams?: Promise<{ jel?: string }>;
}) {
  const sp = searchParams ? await searchParams : {};
  const YEAR = new Date().getUTCFullYear() + 1;
  const [open, closed, baseline, descriptions, seriesSlug, jelSlug] = await Promise.all([
    getDeadlines(null, false, 500),
    getDeadlines(null, true, 500),
    getJelBaseline(),
    getJelDescriptions(),
    getSeriesSlugIndex(),
    getJelSlugIndex(),
  ]);

  const nameFor = createJelNamer(descriptions);
  const seriesSlugById = new Map(seriesSlug.map((row) => [row.series_id, row.slug]));
  const jelSlugByCode = new Map(jelSlug.map((row) => [row.code, row.slug]));
  const seriesHref = (id: string) => `/conferences/${seriesSlugById.get(id) ?? id}/`;
  const jelHref = (code: string) => {
    const l2 = code.slice(0, code.length >= 2 ? 2 : 1);
    const slug = jelSlugByCode.get(code) ?? jelSlugByCode.get(l2);
    return slug ? `/deadlines/${slug}` : null;
  };
  const jelLabelFor = (code: string) => nameFor(code);

  // Group open deadlines by their leading (level-1) field.
  const level1 = baseline
    .filter((row) => row.level === "level1")
    .sort((a, b) => a.code.localeCompare(b.code));
  const openByField = new Map<string, number>();
  for (const row of open) {
    const code = row.top_jels?.[0];
    if (!code) continue;
    const l1 = code.slice(0, 1);
    openByField.set(l1, (openByField.get(l1) ?? 0) + 1);
  }
  const closedOnly = closed.filter((row) => row.days_until_cfp !== null && row.days_until_cfp < 0);

  // Build slug map for level-1 → its /deadlines slug.
  const l1Slug = (code: string) => {
    const slug = jelSlug.find((row) => row.code === code)?.slug;
    return slug ? `/deadlines/${slug}` : null;
  };

  const tldr = `EconWIP tracks ${open.length} open calls for papers for the ${YEAR} cycle across ${level1.length} research fields, drawing on ${level1.reduce((n, row) => n + (openByField.get(row.code) ?? 0), 0)} field-tagged opportunities. Pick a field to see its deadlines, the largest historical programmes and the institutions that lead it.`;

  const url = canonicalUrl("/deadlines");
  const jsonLd = graph([
    webSite(canonicalUrl("/")),
    siteOrganization(canonicalUrl("/")),
    breadcrumbList([
      { name: "Home", path: "/" },
      { name: "Deadlines", path: "/deadlines" },
    ]),
    {
      "@type": "ItemList",
      name: `Open economics conference calls for papers ${YEAR}`,
      numberOfItems: open.length,
      itemListElement: open.slice(0, 100).map((row, i) => ({
        "@type": "ListItem",
        position: i + 1,
        name: `${row.name} ${row.year}`,
        url: canonicalUrl(seriesHref(row.series_id)),
      })),
    },
  ]);

  return (
    <div className="space-y-10">
      <JsonLd data={jsonLd} />
      <PageHeader
        kicker="Deadlines"
        title={`Conference deadlines ${YEAR}`}
        description={tldr}
      />

      {ALERTS_ENABLED ? (
        <DeadlinesNewsletterBox
          jelOptions={level1.map((row) => ({ code: row.code, name: nameFor(row.code) ?? row.code }))}
          initialJel={sp.jel?.trim() ?? ""}
        />
      ) : null}

      <section>
        <SectionHead title="Open calls by field" meta={`${open.length} open · ${YEAR} cycle`} />
        <div className="grid grid-cols-1 gap-x-8 gap-y-1 sm:grid-cols-2 lg:grid-cols-3">
          {level1.map((row) => {
            const href = l1Slug(row.code);
            const count = openByField.get(row.code) ?? 0;
            const name = nameFor(row.code) ?? row.code;
            return (
              <div key={row.code} className="flex items-baseline justify-between gap-3 border-b border-stone-100 py-2">
                {href ? (
                  <Link prefetch={false} href={href} className="font-serif text-[1rem] text-ink hover:text-navy hover:underline">
                    <span className="mr-1.5 rounded-sm border border-stone-line px-1 py-0.5 font-mono text-xs text-navy">
                      {row.code}
                    </span>
                    {name}
                  </Link>
                ) : (
                  <span className="text-ink">{name}</span>
                )}
                <span className="shrink-0 font-mono text-[11px] text-muted tabular-nums">
                  {count ? `${count} open` : "—"}
                </span>
              </div>
            );
          })}
        </div>
      </section>

      <section id="all-open">
        <SectionHead
          title={`Open & upcoming deadlines`}
          meta={`${open.length} calls`}
          description="Every live call for papers on EconWIP, soonest first."
        />
        <DeadlineTable
          rows={open}
          seriesHref={seriesHref}
          jelHref={jelHref}
          jelLabel={jelLabelFor}
          upcomingYear={YEAR}
        />
      </section>

      {closedOnly.length ? (
        <section id="recently-closed">
          <SectionHead
            title="Recently closed"
            meta={`${closedOnly.length} past calls`}
            description="Closed calls, most recent first — useful for timing the next cycle's submission window."
          />
          <DeadlineTable
            rows={closedOnly.slice(0, 20)}
            seriesHref={seriesHref}
            jelHref={jelHref}
            jelLabel={jelLabelFor}
            showClosed
            upcomingYear={YEAR}
          />
        </section>
      ) : null}

      <PageFooter
        back={{ href: "/conferences", label: "Browse all conferences" }}
        trailing={
          <Link prefetch={false} href="/methodology" className="text-muted hover:text-navy">
            How deadlines are verified →
          </Link>
        }
      />
    </div>
  );
}
