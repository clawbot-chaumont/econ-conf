import Link from "next/link";
import { notFound } from "next/navigation";
import type { Metadata } from "next";
import { resolveSeriesSlug, getSeriesSlugIndex } from "@/lib/slugs";
import {
  getSeriesHub,
  getJelDescriptions,
  getSeriesAggregates,
  getConferencePapers,
  getEditionPaperFacets,
  getEditionPapersCounts,
} from "@/lib/data";
import { createJelNamer, trimJelDescriptions } from "@/lib/jel";
import { canonicalUrl, conferenceEditionPath } from "@/lib/urls";
import { DEFAULT_OG_IMAGES } from "@/lib/metadata";
import { ogImage } from "@/lib/og";
import { breadcrumbList, dataset, itemList } from "@/lib/seo";
import { JsonLd, graph } from "@/components/JsonLd";
import { LifecycleChip } from "@/components/LifecycleChip";
import { countdown, fmtDate, fmtDateRange, plural } from "@/lib/format";
import { PageFooter, SectionHead } from "@/components/ui";
import { SeriesMetricStrip } from "@/components/SeriesMetricStrip";
import { AnalyticalBreakdown } from "@/components/AnalyticalBreakdown";
import { ProgrammeExplorer } from "@/components/ProgrammeExplorer";
import { EditionSelector } from "@/components/EditionSelector";
import { InlineNewsletterBox } from "@/components/InlineNewsletterBox";
import { ALERTS_ENABLED } from "@/lib/features";
import { buildProgrammeSlugs } from "@/lib/entitySlugs";
import { EMPTY_PAPER_FACETS } from "@/lib/paperScope";
import type { PaperSearchRow } from "@/lib/types";

// Series hubs change only when the pipeline publishes; freshness comes from
// `POST /api/revalidate` (tag `series-pages`). A day-long ISR window avoids
// re-running the (network-bound) hub render every 10 minutes per series.
export const revalidate = 86400;

/**
 * Prebuild every series hub (`/conferences/<slug>`) as static HTML so the CDN
 * serves them without an origin render. `dynamicParams` stays true for new
 * series. This hub no longer reads `searchParams` (the edition selector
 * navigates to the canonical edition page), so it can be fully cached.
 */
export async function generateStaticParams() {
  const rows = await getSeriesSlugIndex();
  // An empty index at build time means the DB was unreachable; fail loudly
  // instead of silently exporting an empty footer of series pages.
  if (!rows.length) throw new Error("series slug index is empty — Supabase unreachable at build time");
  return rows.map((row) => ({ series: row.slug }));
}

const YEAR_NOW = new Date().getUTCFullYear();
const upcomingYear = YEAR_NOW + 1;

const seriesTitleLabel = (name: string) => name.replace(/\s+\d{4}$/, "").trim();

/** "Feb 1" (no year) for compact title dates. */
const shortDate = (iso: string) =>
  new Date(`${iso.slice(0, 10)}T00:00:00Z`).toLocaleDateString("en-GB", {
    day: "numeric",
    month: "short",
    timeZone: "UTC",
  });

export async function generateMetadata({ params }: { params: Promise<{ series: string }> }): Promise<Metadata> {
  const { series: slug } = await params;
  const row = await resolveSeriesSlug(slug);
  if (!row) return { title: "Conference not found", robots: { index: false } };
  const hub = await getSeriesHub(row.series_id);
  if (!hub?.series) return { title: "Conference not found", robots: { index: false } };

  const url = canonicalUrl(`/conferences/${row.slug}`);
  const active = hub.editions.find((e) => e.cfp_deadline && new Date(e.cfp_deadline) >= new Date());
  const latest = hub.editions.find((e) => e.papers > 0);
  const editionsSpan = hub.editions.length
    ? `${Math.min(...hub.editions.map((e) => e.year))}–${Math.max(...hub.editions.map((e) => e.year))}`
    : "";

  // High-CTR pattern: "<series> <year>: CFP deadline (Feb 1), dates & past papers".
  const yearLabel = active?.year ?? latest?.year ?? upcomingYear;
  const label = seriesTitleLabel(row.name);
  const title = active?.cfp_deadline
    ? `${label} ${yearLabel}: CFP deadline (${shortDate(active.cfp_deadline)}), dates & past papers`
    : `${label} ${yearLabel}: dates, location, CFP & past papers`;
  const description = [
    active
      ? `${row.name} ${active.year} ${active.cfp_deadline ? `submission deadline ${fmtDate(active.cfp_deadline)}` : "call for papers"}.`
      : `Call for papers, programme and research topics for ${row.name}.`,
    latest ? `Latest published programme: ${plural(latest.papers, "paper")}.` : "",
    editionsSpan ? `Editions on record ${editionsSpan}.` : "",
  ]
    .filter(Boolean)
    .join(" ");

  const cardEdition = active?.edition_id ?? latest?.edition_id ?? null;
  const ogImages = cardEdition
    ? [{ url: ogImage("conf", cardEdition), width: 1200, height: 630 }]
    : DEFAULT_OG_IMAGES;

  return {
    title,
    description,
    alternates: { canonical: url },
    robots: { index: true, follow: true },
    openGraph: { type: "website", title, description, url, images: ogImages },
    twitter: {
      card: "summary_large_image",
      title,
      description,
      images: [ogImages[0].url],
    },
  };
}

export default async function SeriesHubPage({
  params,
}: {
  params: Promise<{ series: string }>;
}) {
  const { series: slug } = await params;
  const row = await resolveSeriesSlug(slug);
  if (!row) notFound();
  const [hub, descriptions] = await Promise.all([
    getSeriesHub(row.series_id),
    getJelDescriptions(),
  ]);
  if (!hub?.series) notFound();

  const nameFor = createJelNamer(descriptions);
  const active = hub.editions
    .filter((e) => e.cfp_deadline && new Date(e.cfp_deadline) >= new Date())
    .sort((a, b) => (a.cfp_deadline ?? "").localeCompare(b.cfp_deadline ?? ""))[0];
  const latestEdition = [...hub.editions].sort((a, b) => b.year - a.year)[0] ?? null;

  const editionHref = (year: number) => conferenceEditionPath(row.slug, year);
  const selfUrl = canonicalUrl(`/conferences/${row.slug}`);
  const editionsSpan = hub.editions.length
    ? `${Math.min(...hub.editions.map((e) => e.year))}–${Math.max(...hub.editions.map((e) => e.year))}`
    : null;

  // Papers: default to the latest edition with a published programme (falls
  // back to the newest edition on record). The selector navigates to that
  // edition's canonical page, so this hub stays static/cacheable.
  const editionsWithProgram = hub.editions
    .filter((e) => e.papers > 0)
    .sort((a, b) => b.year - a.year);
  // Selectable editions: those with a programme, plus the newest edition on
  // record (often an upcoming edition whose call is not open yet).
  const selectorOptions = hub.editions
    .filter((e) => e.papers > 0 || e.year === latestEdition?.year)
    .sort((a, b) => b.year - a.year)
    .map((e) => ({ year: e.year, papers: e.papers }));
  const selected = editionsWithProgram[0] ?? latestEdition;

  // Fire every remaining read at once. Aggregates and facets are optional
  // analytics: if the DB hiccups on them we render the hub without them rather
  // than failing the whole export (a transient outage during `next build` used
  // to abort the build on this route). The hub payload itself still throws.
  const [papers, counts, facetData, aggregates] = await Promise.all([
    selected
      ? getConferencePapers(selected.edition_id).catch((err) => {
          console.error("series hub: first-screen papers failed", err);
          return [] as PaperSearchRow[];
        })
      : Promise.resolve([] as PaperSearchRow[]),
    getEditionPapersCounts(hub.editions.map((e) => e.edition_id)).catch((err) => {
      console.error("series hub: edition paper counts failed", err);
      return [] as { edition_id: string; papers: number }[];
    }),
    selected
      ? getEditionPaperFacets(selected.edition_id).catch((err) => {
          console.error("series hub: edition facets failed", err);
          return EMPTY_PAPER_FACETS;
        })
      : Promise.resolve(null),
    getSeriesAggregates(row.series_id).catch((err) => {
      console.error("series hub: aggregates failed", err);
      return null;
    }),
  ]);
  const paperCounts = new Map<string, number>(
    (counts as { edition_id: string; papers: number }[]).map((r) => [r.edition_id, Number(r.papers)]),
  );

  const stats = aggregates ?? {
    editionCount: 0,
    papersAvg: 0,
    papersTotal: 0,
    institutionTotal: 0,
    countryTotal: 0,
    jelTotal: 0,
    topInstitutions: [],
    countryBreakdown: [],
    jelProfile: [],
    classified: 0,
    openness: null,
  };

  const selectedPapersTotal = selected ? paperCounts.get(selected.edition_id) ?? selected.papers : 0;
  const programmeSlugs = buildProgrammeSlugs(papers);

  const nameForCode = (code: string) => nameFor(code) ?? code;

  const tldr = `${row.name}${editionsSpan ? ` has ${hub.editions.length} edition${hub.editions.length === 1 ? "" : "s"} on EconWIP (${editionsSpan})` : ""}.${
    active ? ` The next call${active.cfp_deadline ? ` closes ${fmtDate(active.cfp_deadline)}` : ""} for the ${active.year} edition.` : ""
  }${stats.editionCount ? ` Across its programmes, editions average ${stats.papersAvg.toLocaleString()} papers, drawing on ${stats.institutionTotal.toLocaleString()} institutions in ${stats.countryTotal.toLocaleString()} countries.` : ""}`;

  const jsonLd = graph([
    breadcrumbList([
      { name: "Home", path: "/" },
      { name: "Conferences", path: "/conferences" },
      { name: row.name, path: `/conferences/${row.slug}` },
    ]),
    dataset({
      name: `${row.name} conference programme archive`,
      description: tldr,
      url: selfUrl,
      temporalCoverage: editionsSpan ?? null,
      keywords: [row.name, row.short_name, "conference", "call for papers", "programme"],
    }),
    itemList({
      name: `${row.name} editions`,
      items: hub.editions.map((e) => ({
        name: `${row.name} ${e.year}`,
        url: canonicalUrl(editionHref(e.year)),
        count: e.papers || undefined,
      })),
    }),
  ]);

  return (
    <div className="space-y-10">
      <JsonLd data={jsonLd} />

      <header className="space-y-3">
        <nav aria-label="Breadcrumb" className="font-mono text-[11px] uppercase tracking-[0.12em] text-muted">
          <Link prefetch={false} href="/" className="hover:text-navy">Home</Link>
          <span className="px-1.5 text-stone-400">/</span>
          <Link prefetch={false} href="/conferences" className="hover:text-navy">Conferences</Link>
          <span className="px-1.5 text-stone-400">/</span>
          <span className="text-ink">{row.name}</span>
        </nav>
        <h1 className="font-serif text-4xl leading-tight text-ink sm:text-5xl">{row.name}</h1>
        <p className="max-w-2xl text-sm leading-relaxed text-muted">{tldr}</p>
      </header>

      <section>
        <SectionHead title="Editions" meta={`${hub.editions.length} on record`} />
        <ul className="divide-y divide-stone-line border-y border-stone-line">
          {hub.editions.map((e) => (
            <li key={e.edition_id}>
              <Link prefetch={false} href={editionHref(e.year)} className="group flex flex-wrap items-baseline justify-between gap-2 py-3">
                <span className="flex items-baseline gap-2">
                  <span className="metric text-lg text-ink group-hover:text-navy">{e.year}</span>
                  <span className="text-sm text-muted">
                    {[e.city, e.country].filter(Boolean).join(", ") || "Location TBA"}
                    {e.start_date ? ` · ${fmtDateRange(e.start_date, e.end_date)}` : ""}
                  </span>
                </span>
                <span className="flex items-center gap-2">
                  <LifecycleChip edition={e} showOnly="upcoming" />
                  <span className="font-mono text-[11px] text-muted tabular-nums">
                    {e.papers > 0 ? plural(e.papers, "paper") : "no programme yet"}
                  </span>
                </span>
              </Link>
            </li>
          ))}
        </ul>
      </section>

      {active ? (
        <section className="border-l-[3px] border-emerald-flag bg-emerald-flag-soft/60 px-4 py-3.5 sm:px-5">
          <p className="font-mono text-[10px] uppercase tracking-[0.16em] text-emerald-flag">Open call</p>
          <p className="mt-1 text-sm text-ink">
            {row.name} {active.year} call for papers
            {active.cfp_deadline ? (
              <>
                {" "}
                closes <span className="metric text-ink">{fmtDate(active.cfp_deadline)}</span>
                {active.days_until_cfp !== null ? ` (${countdown(active.days_until_cfp)})` : ""}
              </>
            ) : (
              " — deadline TBA"
            )}
            {" · "}
            <Link prefetch={false} href={editionHref(active.year)} className="text-navy hover:underline">
              View {active.year} edition →
            </Link>
          </p>
        </section>
      ) : null}

      {stats.editionCount ? <SeriesMetricStrip aggregates={stats} /> : null}

      {stats.editionCount && (stats.topInstitutions.length || stats.jelProfile.length) ? (
        <AnalyticalBreakdown
          institutions={stats.topInstitutions}
          countries={stats.countryBreakdown}
          jelProfile={stats.jelProfile}
          jelNameFor={nameFor}
          classified={stats.classified}
          totalPapers={stats.papersTotal}
          titleInstitutions="Top presenting institutions"
          subtitleInstitutions="Summed across all editions"
          titleJel="Main research topics (JEL level 2)"
          subtitleJel="Summed across all editions"
          subtitleCountries="Summed across all editions"
        />
      ) : null}

      {ALERTS_ENABLED ? (
        <InlineNewsletterBox
          eyebrow="Newsletter"
          title={`Track ${row.name} and be notified of future CFPs and programs`}
          subtitle={`Get an email when ${row.name} opens its next call for papers or publishes a new programme.`}
          buttonLabel="Track conference"
          contextLabel={row.name}
          context={{ conference_slugs: [row.series_id] }}
          sourcePage={`/conferences/${row.slug}`}
        />
      ) : null}

      {selected && facetData ? (
        <section className="scroll-mt-24">
          <div className="mb-3 flex flex-wrap items-end justify-between gap-3">
            <div>
              <p className="font-mono text-[0.72rem] uppercase tracking-[0.2em] text-terracotta-strong">
                Papers
              </p>
              <h2 className="mt-1.5 text-2xl text-ink">Papers, all editions</h2>
            </div>
          </div>
          <ProgrammeExplorer
            scope={{ kind: "conference", editionId: selected.edition_id }}
            initialPapers={papers}
            initialFacets={facetData}
            descriptions={trimJelDescriptions(
              descriptions,
              papers.flatMap((p) => p.jel_codes ?? []),
            )}
            total={selectedPapersTotal}
            basePath={`/conferences/${row.slug}/`}
            showConference={false}
            editionSwitcher={
              <EditionSelector options={selectorOptions} current={selected.year} basePath={`/conferences/${row.slug}/`} />
            }
            title="Papers"
            slugs={programmeSlugs}
          />
        </section>
      ) : null}

      <PageFooter back={{ href: "/conferences", label: "All conferences" }} />
    </div>
  );
}
