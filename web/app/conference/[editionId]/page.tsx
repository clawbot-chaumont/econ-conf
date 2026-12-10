import Link from "next/link";
import { notFound } from "next/navigation";
import type { Metadata } from "next";
import { supabase } from "@/lib/supabase";
import { fmtDate, fmtDateRange } from "@/lib/format";
import { createJelNamer, isJelCode, normalizeJel } from "@/lib/jel";
import {
  getConferencePage,
  getConferencePapers,
  getEditionPapersCounts,
  getJelDescriptions,
  getSeriesEditions,
  getSimilarConferences,
} from "@/lib/data";
import type {
  ConferenceOpenness,
  ConferencePageData,
  JelProfileRow,
  PaperSearchRow,
  SimilarConferenceRow,
  TopInstitution,
} from "@/lib/types";
import { EditionSwitcher } from "@/components/EditionSwitcher";
import { CfpNotice } from "@/components/CfpNotice";
import { MetricStrip } from "@/components/MetricStrip";
import { AnalyticalBreakdown } from "@/components/AnalyticalBreakdown";
import { ProgrammeExplorer } from "@/components/ProgrammeExplorer";
import { StatusBadge } from "@/components/StatusBadge";
import { CfpTimeline } from "@/components/CfpTimeline";
import { ogImage } from "@/lib/og";
import { ALERTS_ENABLED } from "@/lib/features";
import { canonicalUrl } from "@/lib/urls";
import { JsonLd, graph } from "@/components/JsonLd";
import { breadcrumbList, conferenceEvent, itemList } from "@/lib/seo";

export const revalidate = 600;

type SearchParams = { jel?: string };

const EDITION_SELECT =
  "edition_id, series_id, year, city, country, start_date, end_date, host_institution, website_url, program_url";

type EditionStats = {
  edition: ConferencePageData["edition"];
  papers: number;
  institutions: number;
  openness: ConferenceOpenness | null;
  top_institutions: TopInstitution[];
  jel_profile: JelProfileRow[];
};

async function editionStats(editionId: string | null): Promise<EditionStats | null> {
  if (!editionId) return null;
  const sb = supabase();
  const [{ data: editionRow }, { data: summary }, { data: openness }, { data: insts }, { data: jel }] =
    await Promise.all([
      sb.from("edition").select(EDITION_SELECT).eq("edition_id", editionId).maybeSingle(),
      sb.from("mv_conference_summary").select("papers, institutions").eq("edition_id", editionId).maybeSingle(),
      sb.from("mv_conference_openness").select("*").eq("edition_id", editionId).maybeSingle(),
      sb
        .from("mv_conference_top_institutions")
        .select("institution_id, canonical_name, papers, share")
        .eq("edition_id", editionId)
        .order("papers", { ascending: false })
        .limit(12),
      sb.from("mv_conference_jel_profile").select("jel_letter, jel_level2, papers").eq("edition_id", editionId),
    ]);
  if (!editionRow) return null;
  return {
    edition: editionRow as unknown as ConferencePageData["edition"],
    papers: Number(summary?.papers ?? 0),
    institutions: Number(summary?.institutions ?? 0),
    openness: (openness as ConferenceOpenness | null) ?? null,
    top_institutions: (insts ?? []) as TopInstitution[],
    jel_profile: (jel ?? []) as JelProfileRow[],
  };
}

export async function generateMetadata({
  params,
}: {
  params: Promise<{ editionId: string }>;
}): Promise<Metadata> {
  const { editionId } = await params;
  const page = await getConferencePage(editionId);
  if (!page) return { title: "Conference not found", robots: { index: false } };
  const { edition, series, summary } = page;
  const papers = summary?.papers ?? 0;
  const institutions = summary?.institutions ?? 0;
  const hasProgram = papers > 0;
  const location = [edition.city, edition.country].filter(Boolean).join(", ");
  const url = canonicalUrl(`/conference/${editionId}`);

  const title = hasProgram
    ? `${series.name} ${edition.year} programme`
    : `${series.name} ${edition.year} dates, location and CFP`;

  const descriptionParts: string[] = [];
  if (hasProgram) {
    descriptionParts.push(
      `${papers.toLocaleString()} papers from ${institutions.toLocaleString()} institutions at the ${series.name} ${edition.year} conference programme.`,
    );
  } else {
    descriptionParts.push(
      `Dates, location, host and call-for-papers details for the ${series.name} ${edition.year} conference.`,
    );
  }
  if (location) descriptionParts.push(`Held in ${location}.`);
  if (edition.start_date) descriptionParts.push(`Runs ${fmtDate(edition.start_date)}.`);
  if (edition.host_institution) descriptionParts.push(`Hosted by ${edition.host_institution}.`);
  if (!hasProgram && page.next_open_cfp?.cfp_deadline) {
    descriptionParts.push(`Call closes ${fmtDate(page.next_open_cfp.cfp_deadline)}.`);
  }

  return {
    title,
    description: descriptionParts.join(" "),
    alternates: { canonical: url },
    robots: { index: true, follow: true },
    openGraph: {
      type: "article",
      title,
      description: descriptionParts.join(" "),
      url,
      images: [{ url: ogImage("conf", editionId), width: 1200, height: 630 }],
    },
    twitter: { card: "summary_large_image", title, description: descriptionParts.join(" ") },
  };
}

export default async function ConferencePage({
  params,
  searchParams,
}: {
  params: Promise<{ editionId: string }>;
  searchParams: Promise<SearchParams>;
}) {
  const { editionId } = await params;
  const sp = await searchParams;

  const jelFilter = sp.jel && isJelCode(sp.jel) ? normalizeJel(sp.jel) : null;

  const [page, descriptions] = await Promise.all([
    getConferencePage(editionId),
    getJelDescriptions(),
  ]);

  // The edition switcher lists every live edition of the series with its paper
  // count; both lookups are persisted caches so client navigation is instant.
  const seriesEditions = page ? await getSeriesEditions(page.series.series_id) : [];

  const [similarResult, paperResult, counts] = page
    ? await Promise.all([
        getSimilarConferences(editionId),
        getConferencePapers(editionId),
        getEditionPapersCounts(seriesEditions.map((row) => row.edition_id)),
      ])
    : [[], [], []];

  if (!page) notFound();

  const paperCounts = new Map<string, number>(
    (counts as { edition_id: string; papers: number }[]).map((row) => [
      row.edition_id,
      Number(row.papers),
    ]),
  );

  const { edition, series, summary } = page;
  const nameFor = createJelNamer(descriptions);

  const totalPapers = summary?.papers ?? 0;
  const papers = (paperResult ?? []) as PaperSearchRow[];
  const similar = (similarResult ?? []) as SimilarConferenceRow[];

  const topics = page.jel_profile.filter((row) => row.jel_level2);
  const classified = topics.reduce((sum, row) => sum + row.papers, 0);
  const hasProgram = totalPapers > 0;

  // Pre-fetch the prior edition profile when this edition has no programme, so
  // visitors of an upcoming edition still get institutional intelligence.
  let reference: EditionStats | null = null;
  if (!hasProgram) {
    const priorId =
      page.previous_edition?.edition_id ??
      (page.previous_edition?.year
        ? seriesEditions.find((row) => row.year === page.previous_edition?.year)?.edition_id ?? null
        : null);
    if (priorId) {
      const stats = await editionStats(priorId);
      if (stats && stats.papers > 0) reference = stats;
    }
  }

  const location = [edition.city, edition.country].filter(Boolean).join(", ");
  const dates = edition.start_date ? fmtDateRange(edition.start_date, edition.end_date) : "Dates TBA";

  const metadataParts: string[] = [location || "Location TBA", dates];
  if (edition.host_institution) metadataParts.push(`hosted by ${edition.host_institution}`);

  const clearHref = `/conference/${edition.edition_id}`;

  const institutionOptions = page.top_institutions.slice(0, 30).map((row) => ({
    id: row.institution_id,
    name: row.canonical_name,
  }));
  const jelOptions = [...topics]
    .sort((a, b) => b.papers - a.papers)
    .slice(0, 40)
    .map((row) => ({ code: row.jel_level2 as string, name: nameFor(row.jel_level2 as string) ?? "" }));

  const initialFilter = jelFilter
    ? ({ kind: "jel", value: jelFilter } as const)
    : null;

  const canonical = canonicalUrl(`/conference/${edition.edition_id}`);
  const topInstit = page.top_institutions.slice(0, 5);
  const topJel = [...topics].sort((a, b) => b.papers - a.papers).slice(0, 5);
  const atAGlance = [
    `The ${series.name} ${edition.year} conference`,
    edition.start_date ? ` takes place ${dates}` : ` runs ${dates}`,
    location ? ` in ${location}` : "",
    edition.host_institution ? `, hosted by ${edition.host_institution}` : "",
    hasProgram
      ? `. Its programme lists ${totalPapers.toLocaleString()} papers from ${(summary?.institutions ?? 0).toLocaleString()} institutions.`
      : `. The programme has not been published yet${page.next_open_cfp?.cfp_deadline ? `; the call for papers closes ${fmtDate(page.next_open_cfp.cfp_deadline)}` : ""}.`,
  ].join("");

  const jsonLd = graph([
    conferenceEvent({
      name: `${series.name} ${edition.year}`,
      description: atAGlance,
      startDate: edition.start_date,
      endDate: edition.end_date ?? edition.start_date,
      url: canonical,
      city: edition.city,
      country: edition.country,
      host: edition.host_institution,
      cancelled: edition.status === "gone",
    }),
    breadcrumbList([
      { name: "Home", path: "/" },
      { name: "Conferences", path: "/conferences" },
      { name: series.name, path: `/conference/${edition.edition_id}` },
    ]),
    ...(hasProgram
      ? [
          itemList({
            name: `${series.name} ${edition.year} programme sessions`,
            items: page.sessions.slice(0, 100).map((row) => ({
              name: row.name || "Untitled session",
              count: row.papers,
            })),
          }),
        ]
      : []),
  ]);

  return (
    <div className="space-y-8">
      <JsonLd data={jsonLd} />
      <header className="space-y-4">
        <nav aria-label="Breadcrumb" className="font-mono text-[11px] uppercase tracking-[0.12em] text-muted">
          <Link href="/" className="hover:text-navy">
            Home
          </Link>
          <span className="px-1.5 text-stone-400">/</span>
          <Link href="/conferences" className="hover:text-navy">
            Conferences
          </Link>
          <span className="px-1.5 text-stone-400">/</span>
          <span className="text-ink">{series.name}</span>
        </nav>

        <div className="flex flex-col gap-3">
          <p className="font-mono text-[11px] uppercase tracking-[0.18em] text-terracotta">
            {edition.year} edition
          </p>
          <div className="flex flex-wrap items-end justify-between gap-x-6 gap-y-2">
            <h1 className="font-serif text-4xl leading-tight text-ink sm:text-5xl">{series.name}</h1>
            <EditionSwitcher
              editions={seriesEditions}
              currentId={edition.edition_id}
              paperCounts={paperCounts}
            />
          </div>
          <p className="flex flex-wrap items-baseline gap-x-2 gap-y-1 text-sm text-muted">
            <span className="metric text-ink">{metadataParts.join(" · ")}</span>
            {edition.website_url ? (
              <>
                <span className="text-stone-400">·</span>
                <a
                  href={edition.website_url}
                  target="_blank"
                  rel="noreferrer"
                  className="text-navy hover:underline"
                >
                  Official website ↗
                </a>
              </>
            ) : null}
            {edition.program_url && hasProgram ? (
              <>
                <span className="text-stone-400">·</span>
                <a
                  href={edition.program_url}
                  target="_blank"
                  rel="noreferrer"
                  className="text-navy hover:underline"
                >
                  Programme ↗
                </a>
              </>
            ) : null}
            {edition.cfp_status ? (
              <>
                <span className="text-stone-400">·</span>
                <StatusBadge status={edition.cfp_status} verifiedAt={edition.cfp_verified_at} />
              </>
            ) : null}
            {hasProgram ? (
              <>
                <span className="text-stone-400">·</span>
                <a href="#programme" className="font-mono text-[11px] uppercase tracking-[0.1em] text-navy hover:underline">
                  Jump to programme ↓
                </a>
              </>
            ) : null}
            {edition.last_updated ? (
              <>
                <span className="text-stone-400">·</span>
                <span className="font-mono text-[11px] uppercase tracking-[0.1em] text-muted">
                  Data last updated {fmtDate(edition.last_updated)}
                </span>
              </>
            ) : null}
          </p>
        </div>
      </header>

      <CfpNotice edition={edition} nextOpen={page.next_open_cfp} previous={page.previous_edition} />

      {/* Server-rendered factual summary. Visible to visitors and to non-JS / AI
          crawlers, which otherwise only see the streamed client programme. */}
      <section aria-labelledby="at-a-glance" className="border-y border-stone-line py-5">
        <h2 id="at-a-glance" className="font-mono text-[10px] uppercase tracking-[0.16em] text-muted">
          At a glance
        </h2>
        <p className="mt-2 max-w-prose text-sm leading-relaxed text-ink">{atAGlance}</p>
        {hasProgram && (topInstit.length || topJel.length) ? (
          <dl className="mt-3 grid grid-cols-1 gap-x-8 gap-y-2 text-sm sm:grid-cols-2">
            {topInstit.length ? (
              <div>
                <dt className="font-mono text-[10px] uppercase tracking-[0.14em] text-muted">
                  Most represented institutions
                </dt>
                <dd className="mt-0.5 text-muted">
                  {topInstit.map((row) => row.canonical_name).join(", ")}
                </dd>
              </div>
            ) : null}
            {topJel.length ? (
              <div>
                <dt className="font-mono text-[10px] uppercase tracking-[0.14em] text-muted">
                  Leading research topics (JEL)
                </dt>
                <dd className="mt-0.5 text-muted">
                  {topJel
                    .map((row) => {
                      const code = row.jel_level2 as string;
                      const name = nameFor(code);
                      return name ? `${name} (${code})` : code;
                    })
                    .join(", ")}
                </dd>
              </div>
            ) : null}
          </dl>
        ) : null}
      </section>

      {hasProgram && page.openness ? (
        <MetricStrip openness={page.openness} />
      ) : null}

      {hasProgram ? (
        <>
          <AnalyticalBreakdown
            institutions={page.top_institutions}
            jelProfile={page.jel_profile}
            jelNameFor={nameFor}
            classified={classified}
          />

          <ProgrammeExplorer
            editionId={edition.edition_id}
            papers={papers}
            sessions={page.sessions}
            descriptions={descriptions}
            total={totalPapers}
            institutions={institutionOptions}
            jelOptions={jelOptions}
            initialFilter={initialFilter}
            clearHref={clearHref}
          />
        </>
      ) : (
        <>
          <EditionStatus page={page} reference={reference} nextOpen={page.next_open_cfp} />

          {reference ? (
            <ReferenceProfile
              reference={reference}
              jelNameFor={nameFor}
              currentYear={edition.year}
            />
          ) : null}
        </>
      )}

      <div className="grid grid-cols-1 gap-8 border-t border-stone-line pt-8 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.2fr)] lg:divide-x lg:divide-stone-line">
        <div className="lg:pr-8">
          <CfpTimeline edition={edition} previous={page.previous_edition} />
        </div>

        {similar.length ? (
          <section className="lg:pl-8">
            <LinkRowHead
              title="Similar conferences"
              subtitle="Closest topic profiles elsewhere in the corpus, by JEL overlap"
            />
            <ul className="divide-y divide-stone-line">
              {similar.map((row) => (
                <li key={row.edition_id}>
                  <Link
                    href={`/conference/${row.edition_id}`}
                    className="group flex items-baseline justify-between gap-3 py-2"
                  >
                    <div className="min-w-0">
                      <span className="block truncate text-sm text-ink group-hover:text-navy" title={row.name}>
                        {row.name} {row.year}
                      </span>
                      <span className="text-xs text-muted">{[row.city, row.country].filter(Boolean).join(", ")}</span>
                    </div>
                    <span className="shrink-0 font-mono text-[11px] text-terracotta tabular-nums">
                      {(row.similarity * 100).toFixed(0)}%
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          </section>
        ) : (
          <div className="hidden lg:block" />
        )}
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3 border-t border-stone-line py-3 text-sm">
        <Link href="/conferences" className="text-navy hover:underline">
          ← All conferences
        </Link>
        {hasProgram ? (
          <a href="#programme" className="text-muted hover:text-navy">
            Back to programme ↑
          </a>
        ) : null}
      </div>

      {ALERTS_ENABLED ? (
        <section className="border-l-[3px] border-terracotta bg-terracotta-soft/50 px-5 py-4">
          <h2 className="text-base text-ink">Follow {series.name}</h2>
          <p className="mt-1 text-sm text-muted">
            Get a 14-day reminder before each CFP deadline for this series.
          </p>
          <Link
            href={`/alerts?series=${encodeURIComponent(edition.series_id)}`}
            className="mt-2 inline-block text-sm text-navy hover:underline"
          >
            Set up alerts →
          </Link>
        </section>
      ) : null}
    </div>
  );
}

function LinkRowHead({ title, subtitle }: { title: string; subtitle: string }) {
  // Matches the CfpTimeline 2-row header so both columns' first items align.
  return (
    <div className="mb-3">
      <div className="flex min-h-[1.75rem] items-center">
        <h2 className="font-serif text-lg leading-[1.5] text-ink">{title}</h2>
      </div>
      <p className="mt-0.5 font-mono text-[10px] uppercase leading-snug tracking-[0.14em] text-muted">
        {subtitle}
      </p>
    </div>
  );
}

function EditionStatus({
  page,
  reference,
  nextOpen,
}: {
  page: ConferencePageData;
  reference: EditionStats | null;
  nextOpen: ConferencePageData["next_open_cfp"];
}) {
  const { edition } = page;
  const facts: { label: string; value: string }[] = [
    { label: "Dates", value: edition.start_date ? `${fmtDate(edition.start_date)}` : "TBA" },
    { label: "Location", value: [edition.city, edition.country].filter(Boolean).join(", ") || "TBA" },
    { label: "Host", value: edition.host_institution ?? "Not announced" },
  ];
  return (
    <section
      aria-labelledby="edition-status"
      className="border-y border-stone-line py-6"
    >
      <h2 id="edition-status" className="font-serif text-2xl text-ink">
        Edition status
      </h2>
      <div className="mt-3 grid grid-cols-1 gap-x-8 gap-y-2 text-sm sm:grid-cols-3">
        {facts.map((fact) => (
          <div key={fact.label}>
            <p className="font-mono text-[10px] uppercase tracking-[0.14em] text-muted">{fact.label}</p>
            <p className="mt-0.5 text-ink">{fact.value}</p>
          </div>
        ))}
      </div>
      <p className="mt-4 max-w-prose text-sm leading-relaxed text-muted">
        Programme not yet published — check back after the submission cycle.
        {nextOpen && nextOpen.cfp_deadline ? (
          <>
            {" "}
            The call closes <span className="metric text-ink">{fmtDate(nextOpen.cfp_deadline)}</span>.
          </>
        ) : null}
        {!reference ? " No prior edition on record yet." : null}
      </p>
      {edition.website_url ? (
        <a
          href={edition.website_url}
          target="_blank"
          rel="noreferrer"
          className="mt-3 inline-block text-sm text-navy hover:underline"
        >
          Official conference website ↗
        </a>
      ) : null}
    </section>
  );
}

function ReferenceProfile({
  reference,
  jelNameFor,
  currentYear,
}: {
  reference: EditionStats;
  jelNameFor: (code: string) => string | null;
  currentYear: number;
}) {
  const topics = reference.jel_profile.filter((row) => row.jel_level2);
  const classified = topics.reduce((sum, row) => sum + row.papers, 0);
  return (
    <section className="space-y-6">
      <div className="flex flex-wrap items-baseline justify-between gap-3 border-t border-stone-line pt-6">
        <div className="flex flex-wrap items-baseline gap-3">
          <h2 className="font-serif text-2xl text-ink">
            Last edition profile ({reference.edition.year})
          </h2>
          <span className="rounded-full border border-stone-line bg-shelf px-2 py-0.5 font-mono text-[10px] uppercase tracking-[0.12em] text-muted">
            Reference from previous cycle
          </span>
        </div>
        <Link
          href={`/conference/${reference.edition.edition_id}`}
          className="text-sm text-navy hover:underline"
        >
          View full {reference.edition.year} edition →
        </Link>
      </div>
      <p className="max-w-prose text-sm text-muted">
        A {currentYear} submission joins this field. Below is how the {reference.edition.year} edition
        was composed — who presented, and on what.
      </p>
      {reference.openness ? (
        <MetricStrip openness={reference.openness} />
      ) : null}
      <AnalyticalBreakdown
        institutions={reference.top_institutions}
        jelProfile={reference.jel_profile}
        jelNameFor={jelNameFor}
        classified={classified}
      />
    </section>
  );
}
