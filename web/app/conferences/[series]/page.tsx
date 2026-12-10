import Link from "next/link";
import { notFound } from "next/navigation";
import type { Metadata } from "next";
import { resolveSeriesSlug } from "@/lib/slugs";
import {
  getSeriesHub,
  getJelDescriptions,
  getSeriesAggregates,
  getConferencePapersFiltered,
  getEditionPapersCounts,
} from "@/lib/data";
import { createJelNamer } from "@/lib/jel";
import { canonicalUrl } from "@/lib/urls";
import { DEFAULT_OG_IMAGES, DEFAULT_OG_IMAGE_URL } from "@/lib/metadata";
import { breadcrumbList, dataset, itemList } from "@/lib/seo";
import { JsonLd, graph } from "@/components/JsonLd";
import { StatusBadge } from "@/components/StatusBadge";
import { countdown, fmtDate, fmtDateRange } from "@/lib/format";
import { PageFooter, SectionHead } from "@/components/ui";
import { SeriesMetricStrip } from "@/components/SeriesMetricStrip";
import { AnalyticalBreakdown } from "@/components/AnalyticalBreakdown";
import { ProgrammeExplorer } from "@/components/ProgrammeExplorer";
import { EditionSelector } from "@/components/EditionSelector";

export const revalidate = 600;

const YEAR_NOW = new Date().getUTCFullYear();
const upcomingYear = YEAR_NOW + 1;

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

  const title = `${row.name} ${upcomingYear} call for papers, programme & topics`;
  const description = [
    active
      ? `${row.name} ${active.year} ${active.cfp_deadline ? `submission deadline ${fmtDate(active.cfp_deadline)}` : "call for papers"}.`
      : `Call for papers, programme and research topics for ${row.name}.`,
    latest ? `Latest published programme: ${latest.papers.toLocaleString()} papers.` : "",
    editionsSpan ? `Editions on record ${editionsSpan}.` : "",
  ]
    .filter(Boolean)
    .join(" ");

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

export default async function SeriesHubPage({
  params,
  searchParams,
}: {
  params: Promise<{ series: string }>;
  searchParams: Promise<{ year?: string }>;
}) {
  const [{ series: slug }, sp] = await Promise.all([params, searchParams]);
  const row = await resolveSeriesSlug(slug);
  if (!row) notFound();
  const [hub, descriptions, aggregates] = await Promise.all([
    getSeriesHub(row.series_id),
    getJelDescriptions(),
    getSeriesAggregates(row.series_id),
  ]);
  if (!hub?.series) notFound();

  const nameFor = createJelNamer(descriptions);
  const active = hub.editions
    .filter((e) => e.cfp_deadline && new Date(e.cfp_deadline) >= new Date())
    .sort((a, b) => (a.cfp_deadline ?? "").localeCompare(b.cfp_deadline ?? ""))[0];
  const latestEdition = [...hub.editions].sort((a, b) => b.year - a.year)[0] ?? null;
  const stats = aggregates ?? {
    editionCount: 0,
    papersAvg: 0,
    papersTotal: 0,
    institutionTotal: 0,
    countryTotal: 0,
    jelTotal: 0,
    topInstitutions: [],
    jelProfile: [],
    classified: 0,
    openness: null,
  };

  const editionHref = (year: number) => `/conferences/${row.slug}/${year}`;
  const selfUrl = canonicalUrl(`/conferences/${row.slug}`);
  const editionsSpan = hub.editions.length
    ? `${Math.min(...hub.editions.map((e) => e.year))}–${Math.max(...hub.editions.map((e) => e.year))}`
    : null;

  // Papers: all editions are selectable; default to the latest one with a
  // published programme (falls back to the newest edition on record).
  const editionsWithProgram = hub.editions
    .filter((e) => e.papers > 0)
    .sort((a, b) => b.year - a.year);
  // Selectable editions: those with a programme, plus the newest edition on
  // record (often an upcoming edition whose call is not open yet).
  const selectorOptions = hub.editions
    .filter((e) => e.papers > 0 || e.year === latestEdition?.year)
    .sort((a, b) => b.year - a.year)
    .map((e) => ({ year: e.year, papers: e.papers }));
  const requestedYear = Number(sp.year);
  const selected =
    editionsWithProgram.find((e) => e.year === requestedYear) ??
    editionsWithProgram[0] ??
    latestEdition;

  const [papers, counts] = selected
    ? await Promise.all([
        getConferencePapersFiltered(selected.edition_id, null, null, null),
        getEditionPapersCounts(hub.editions.map((e) => e.edition_id)),
      ])
    : [[], []];
  const paperCounts = new Map<string, number>(
    (counts as { edition_id: string; papers: number }[]).map((r) => [r.edition_id, Number(r.papers)]),
  );

  const selectedPapersTotal = selected ? paperCounts.get(selected.edition_id) ?? selected.papers : 0;

  const nameForCode = (code: string) => nameFor(code) ?? code;
  const institutionOptions = stats.topInstitutions
    .slice(0, 30)
    .map((r) => ({ id: r.institution_id, name: r.canonical_name }));
  const jelOptions = [...stats.jelProfile]
    .sort((a, b) => b.papers - a.papers)
    .slice(0, 40)
    .map((r) => ({ code: r.jel_level2 as string, name: nameForCode(r.jel_level2 as string) }));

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
          <Link href="/" className="hover:text-navy">Home</Link>
          <span className="px-1.5 text-stone-400">/</span>
          <Link href="/conferences" className="hover:text-navy">Conferences</Link>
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
              <Link href={editionHref(e.year)} className="group flex flex-wrap items-baseline justify-between gap-2 py-3">
                <span className="flex items-baseline gap-2">
                  <span className="metric text-lg text-ink group-hover:text-navy">{e.year}</span>
                  <span className="text-sm text-muted">
                    {[e.city, e.country].filter(Boolean).join(", ") || "Location TBA"}
                    {e.start_date ? ` · ${fmtDateRange(e.start_date, e.end_date)}` : ""}
                  </span>
                </span>
                <span className="flex items-center gap-2">
                  {e.cfp_status ? <StatusBadge status={e.cfp_status as "confirmed" | "estimated" | "tba"} verifiedAt={e.cfp_verified_at} /> : null}
                  <span className="font-mono text-[11px] text-muted tabular-nums">
                    {e.papers > 0 ? `${e.papers.toLocaleString()} papers` : "no programme yet"}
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
            <Link href={editionHref(active.year)} className="text-navy hover:underline">
              View {active.year} edition →
            </Link>
          </p>
        </section>
      ) : null}

      {stats.editionCount ? <SeriesMetricStrip aggregates={stats} /> : null}

      {stats.editionCount && (stats.topInstitutions.length || stats.jelProfile.length) ? (
        <AnalyticalBreakdown
          institutions={stats.topInstitutions}
          jelProfile={stats.jelProfile}
          jelNameFor={nameFor}
          classified={stats.classified}
          titleInstitutions="Top presenting institutions"
          subtitleInstitutions="Summed across all editions"
          titleJel="Main research topics (JEL level 2)"
          subtitleJel="Summed across all editions"
        />
      ) : null}

      {selected ? (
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
            editionId={selected.edition_id}
            papers={papers}
            sessions={[]}
            descriptions={descriptions}
            total={selectedPapersTotal}
            institutions={institutionOptions}
            jelOptions={jelOptions}
            initialFilter={null}
            clearHref={`/conferences/${row.slug}`}
            editionSwitcher={<EditionSelector options={selectorOptions} current={selected.year} />}
            showSessions={false}
            title="Papers"
          />
        </section>
      ) : null}

      <PageFooter back={{ href: "/conferences", label: "All conferences" }} />
    </div>
  );
}
