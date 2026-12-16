import Link from "next/link";
import { Suspense } from "react";
import { notFound } from "next/navigation";
import { unstable_cache } from "@/lib/unstableCache";
import { repository } from "@/lib/repository";
import { fmtDate, fmtDateRange, plural } from "@/lib/format";
import { editionLifecycle } from "@/lib/edition-status";
import { createJelNamer, trimJelDescriptions } from "@/lib/jel";
import {
  getConferenceEdition,
  getConferencePapers,
  getEditionCommonPresenters,
  getEditionCountryBreakdown,
  getEditionPaperFacets,
  getJelDescriptions,
} from "@/lib/data";
import type {
  ConferenceOpenness,
  CommonPresenterConferenceRow,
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
import { EMPTY_PAPER_FACETS, type PapersFacets } from "@/lib/paperScope";
import { LifecycleChip } from "@/components/LifecycleChip";
import { CfpTimeline } from "@/components/CfpTimeline";
import { ShareKit } from "@/components/ShareKit";
import { ALERTS_ENABLED } from "@/lib/features";
import { canonicalUrl } from "@/lib/urls";
import { wrappedCardUrl } from "@/lib/og";
import { JsonLd, graph } from "@/components/JsonLd";
import { breadcrumbList, conferenceEvent, isConferenceIndexable, itemList, stripTrailingYear, trimWords } from "@/lib/seo";
import { institutionShortLabel } from "@/lib/institution";
import { buildProgrammeSlugs } from "@/lib/entitySlugs";
import { InlineNewsletterBox } from "@/components/InlineNewsletterBox";

/**
 * Shared renderer for a conference edition. Both the evergreen series sub-page
 * (`/conferences/[series]/[year]`) and the legacy `/conference/[editionId]`
 * (now a 308 redirect) render the same edition; `hrefForEdition` is injected so
 * every internal conference link points at the canonical series/year URL.
 */
export type EditionHref = (editionId: string) => string;

const EDITION_SELECT =
  "edition_id, series_id, year, city, country, start_date, end_date, host_institution, website_url, program_url";

type EditionStats = {
  edition: ConferencePageData["edition"];
  papers: number;
  institutions: number;
  openness: ConferenceOpenness | null;
  top_institutions: TopInstitution[];
  country_breakdown: { country: string; papers: number }[];
  jel_profile: JelProfileRow[];
};

// Six Supabase reads for an edition that has no published programme yet. Cached
// and tagged with `conference-pages` so it refreshes on revalidate — this path
// is low-frequency but otherwise paid on every cold render of such an edition.
const editionStatsData = unstable_cache(
  async (editionId: string): Promise<EditionStats | null> => {
    const repo = repository();
    // No published programme yet: fetch the edition row, summary, openness,
    // top institutions and JEL profile in parallel through the repository.
    const [editionRow, summaries, opennessRows, insts, jel] = await Promise.all([
      repo.getEditionForStats(editionId),
      repo.getConferenceSummaries([editionId]),
      repo.getConferenceOpenness([editionId]),
      repo.getConferenceTopInstitutions([editionId], 12),
      repo.getConferenceJelProfile([editionId]),
    ]);
    if (!editionRow) return null;
    const edition = editionRow as unknown as ConferencePageData["edition"];
    const summary = summaries[0] ?? null;
    const openness = opennessRows[0] ?? null;
    const countries = insts.length
      ? await repo.getInstitutionCountriesFromSummary(insts.map((row) => row.institution_id))
      : [];
    const countryById = new Map(countries.map((row) => [row.institution_id, row.country]));
    return {
      edition,
      papers: Number(summary?.papers ?? 0),
      institutions: Number(summary?.institutions ?? 0),
      openness: (openness as ConferenceOpenness | null) ?? null,
      top_institutions: insts.map((row) => ({
        institution_id: row.institution_id,
        canonical_name: row.canonical_name,
        papers: row.papers,
        share: row.share,
        country: countryById.get(row.institution_id) ?? null,
      })),
      country_breakdown: (opennessRows[0]?.country_breakdown ?? []).map((row) => ({
        country: row.country,
        papers: Number(row.papers),
      })),
      jel_profile: jel as JelProfileRow[],
    };
  },
  ["edition-stats"],
  { revalidate: 600, tags: ["conference-pages"] },
);

async function editionStats(editionId: string | null): Promise<EditionStats | null> {
  if (!editionId) return null;
  return editionStatsData(editionId);
}

export const editionRevalidate = 600;

/**
 * Programme section, split into its own Suspense boundary so the page header,
 * metrics and analysis (which need only the bundle) stream before the first
 * screenful of papers resolves. It fetches only FIRST_SCREEN_ROWS server-side;
 * the full edition is then loaded client-side from the CDN-cached /api/papers.
 */
async function EditionProgramme({
  editionId,
  descriptions,
  total,
  facets,
  initialParams,
  basePath,
}: {
  editionId: string;
  descriptions: { code: string; description: string }[];
  total: number;
  facets: PapersFacets;
  initialParams: { jel?: string };
  basePath: string;
}) {
  const papers = (await getConferencePapers(editionId)) as PaperSearchRow[];
  const visibleDescriptions = trimJelDescriptions(
    descriptions,
    papers.flatMap((p) => p.jel_codes ?? []),
  );
  return (
    <ProgrammeExplorer
      scope={{ kind: "conference", editionId }}
      initialPapers={papers}
      initialFacets={facets}
      initialParams={initialParams}
      descriptions={visibleDescriptions}
      total={total}
      basePath={basePath}
      showConference={false}
      slugs={await buildProgrammeSlugs(papers)}
    />
  );
}

/** Cheap placeholder shown while the first screenful of papers loads. */
function ProgrammeSkeleton() {
  return (
    <div aria-hidden className="rounded-lg border border-stone-line bg-paper">
      <div className="border-b border-stone-line px-4 py-3 sm:px-5">
        <div className="h-5 w-32 rounded bg-stone-line/60" />
      </div>
      <ul className="divide-y divide-stone-100">
        {Array.from({ length: 6 }).map((_, i) => (
          <li key={i} className="px-4 py-3 sm:px-5">
            <div className="h-4 w-3/4 rounded bg-stone-line/50" />
            <div className="mt-2 h-3 w-1/2 rounded bg-stone-line/40" />
          </li>
        ))}
      </ul>
    </div>
  );
}


export async function renderConferenceEdition({
  editionId,
  jelFilter,
  hrefForEdition,
}: {
  editionId: string;
  jelFilter: string | null;
  hrefForEdition: EditionHref;
}) {
  const [bundle, descriptions, facetData, commonPresentersRaw, editionCountries] = await Promise.all([
    getConferenceEdition(editionId),
    getJelDescriptions(),
    // Facets are optional analytics: fetch them in parallel with the page
    // bundle and degrade to empty on error instead of failing the export.
    getEditionPaperFacets(editionId).catch((err) => {
      console.error("edition page: facets failed", err);
      return EMPTY_PAPER_FACETS;
    }),
    getEditionCommonPresenters(editionId),
    getEditionCountryBreakdown(editionId).catch((err) => {
      console.error("edition page: country breakdown failed", err);
      return [] as { country: string; papers: number }[];
    }),
  ]);

  if (!bundle) notFound();
  const { page } = bundle;

  const counts = bundle.editionCounts;
  const similarResult = bundle.similar;

  const paperCounts = new Map<string, number>(
    (counts as { edition_id: string; papers: number }[]).map((row) => [row.edition_id, Number(row.papers)]),
  );

  const { edition, series, summary } = page;
  const nameFor = createJelNamer(descriptions);

  // Reuse the series editions already returned by the consolidated RPC instead
  // of a second getSeriesEditions query. get_conference_page includes
  // `has_program` and `status = 'gone'` rows are already excluded.
  const seriesEditions = page.series_editions;

  const wrapped = bundle.wrapped;
  const cardUrl = wrappedCardUrl(edition.series_id, edition.year, edition.last_updated);

  const totalPapers = summary?.papers ?? 0;
  const similar = (similarResult ?? []) as SimilarConferenceRow[];
  const commonPresenters = (commonPresentersRaw ?? []) as CommonPresenterConferenceRow[];

  const topics = page.jel_profile.filter((row) => row.jel_level2);
  const classified = topics.reduce((sum, row) => sum + row.papers, 0);
  const hasProgram = totalPapers > 0;
  const todayIso = new Date().toISOString().slice(0, 10);
  const cfpClosed = Boolean(edition.cfp_deadline && edition.cfp_deadline.slice(0, 10) < todayIso);
  const focalNewsletter = !hasProgram || cfpClosed;
  const newsletterProgrammeYear = hasProgram ? edition.year + 1 : edition.year;
  // When a published programme already exists for the following edition, skip
  // past it so the CTA targets the next call for papers rather than a
  // programme that is already available.
  const latestKnownEditionYear = Math.max(
    edition.year,
    ...page.series_editions.map((row) => row.year),
  );
  const newsletterNextCfpYear = latestKnownEditionYear + 1;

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

  const selfHref = hrefForEdition(edition.edition_id);
  // Series hub = the edition path minus the trailing "/<year>" segment, so the
  // breadcrumb's series crumb links back to /conferences/<slug>.
  const seriesHref = `${(selfHref.replace(/\/\d{4}\/?$/, "") || "/conferences").replace(/\/$/, "")}/`;

  const initialParams = jelFilter ? { jel: jelFilter } : {};

  const canonical = canonicalUrl(selfHref);
  const topInstit = page.top_institutions.slice(0, 5);
  const topJel = [...topics].sort((a, b) => b.papers - a.papers).slice(0, 5);
  // Some series names already embed the edition year ("… Cavalcade North
  // America 2026"); strip it so appending `${edition.year}` never yields "2026
  // 2026" in the heading, the summary or the Structured Data name.
  const seriesName = stripTrailingYear(series.name);
  const shortName = stripTrailingYear(series.short_name || series.name);
  const shortInstitution = page.top_institutions[0]
    ? institutionShortLabel(page.top_institutions[0].canonical_name)
    : null;
  const leadInstitution = topInstit[0]?.canonical_name ?? null;
  const leadTopic = topJel[0];
  const leadTopicLabel = leadTopic
    ? (() => {
        const name = nameFor(leadTopic.jel_level2 as string);
        return name ? `${name} (${leadTopic.jel_level2})` : `JEL ${leadTopic.jel_level2}`;
      })()
    : null;

  // The index-page snippet, mirrored here verbatim so the meta description and the
  // visible body text agree (Google rewrites snippets from body text). Only the
  // capabilities this page actually has are claimed: a free-text paper search plus
  // institution and JEL filters — not an "author" filter.
  const browseSentence = hasProgram
    ? [
        `Browse all ${totalPapers.toLocaleString()} papers from ${(summary?.institutions ?? 0).toLocaleString()} institutions at ${shortName} ${edition.year}${edition.city ? ` in ${edition.city}` : ""}.`,
        `Filter by paper, topic and top institutions${shortInstitution ? ` (${shortInstitution} #1)` : ""}.`,
      ].join(" ")
    : null;

  const atAGlance = [
    `The ${seriesName} ${edition.year} conference`,
    edition.start_date ? ` takes place ${dates}` : ` runs ${dates}`,
    location ? ` in ${location}` : "",
    edition.host_institution ? `, hosted by ${edition.host_institution}` : "",
    hasProgram
      ? `. Its programme lists ${totalPapers.toLocaleString()} papers from ${(summary?.institutions ?? 0).toLocaleString()} institutions.`
      : `. The programme has not been published yet${page.next_open_cfp?.cfp_deadline ? `; the call for papers closes ${fmtDate(page.next_open_cfp.cfp_deadline)}` : ""}.`,
    // Follow-up sentence (kept short) so the leaders sit in visible prose even
    // when the opener is truncated in a snippet.
    hasProgram && leadInstitution
      ? ` Top presenters include ${leadInstitution}${leadTopicLabel ? `; the leading field is ${leadTopicLabel}` : ""}.`
      : "",
  ].join("");

  const jsonLd = graph([
    conferenceEvent({
      name: `${seriesName} ${edition.year}`,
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
      { name: series.name, path: seriesHref },
      { name: `${seriesName} ${edition.year}`, path: selfHref },
    ]),
    ...(hasProgram
      ? [
          itemList({
            name: `${seriesName} ${edition.year} programme sessions`,
            items: page.sessions.slice(0, 100).map((row) => ({
              name: row.name || "Untitled session",
              count: row.papers,
            })),
          }),
        ]
      : []),
  ]);

  return (
    <div className="flex flex-col">
      <JsonLd data={jsonLd} />
      <header className="space-y-4 pb-8">
        <nav aria-label="Breadcrumb" className="font-mono text-[11px] uppercase tracking-[0.12em] text-muted">
          <Link prefetch={false} href="/" className="hover:text-navy">
            Home
          </Link>
          <span className="px-1.5 text-stone-400">/</span>
          <Link prefetch={false} href="/conferences" className="hover:text-navy">
            Conferences
          </Link>
          <span className="px-1.5 text-stone-400">/</span>
          <Link prefetch={false} href={seriesHref} className="hover:text-navy">
            {seriesName}
          </Link>
        </nav>

        <div className="flex flex-col gap-3">
          <p className="font-mono text-[11px] uppercase tracking-[0.18em] text-terracotta">
            {edition.year} edition
          </p>
          <div className="flex flex-col gap-3">
            <h1 className="font-serif text-4xl leading-tight text-ink sm:text-5xl">{seriesName}</h1>
            <div className="flex flex-wrap items-center gap-2">
              {wrapped ? <ShareKit data={wrapped} cardUrl={cardUrl} /> : null}
              <EditionSwitcher editions={seriesEditions} currentId={edition.edition_id} paperCounts={paperCounts} hrefForEdition={hrefForEdition} />
            </div>
          </div>
          <p className="flex flex-wrap items-baseline gap-x-2 gap-y-1 text-sm text-muted">
            <span className="metric text-ink">{metadataParts.join(" · ")}</span>
            {edition.website_url ? (
              <>
                <span className="text-stone-400">·</span>
                <a href={edition.website_url} target="_blank" rel="noreferrer" className="text-navy hover:underline">
                  Official website ↗
                </a>
              </>
            ) : null}
            {edition.program_url && hasProgram ? (
              <>
                <span className="text-stone-400">·</span>
                <a href={edition.program_url} target="_blank" rel="noreferrer" className="text-navy hover:underline">
                  Programme ↗
                </a>
              </>
            ) : null}
            <span className="text-stone-400">·</span>
            <LifecycleChip edition={edition} />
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

      {ALERTS_ENABLED ? (
        <div className="pb-8">
          <InlineNewsletterBox
            eyebrow="Newsletter"
            title={
              focalNewsletter
                ? hasProgram
                  ? `Notify me when the ${newsletterNextCfpYear} ${seriesName} CFP is published`
                  : `Notify me when the ${newsletterProgrammeYear} programme is published`
                : `Track ${seriesName} and be notified of future CFPs and programs`
            }
            subtitle={
              focalNewsletter
                ? hasProgram
                  ? `Get an email when ${seriesName} publishes its ${newsletterNextCfpYear} call for papers.`
                  : `Get an email when ${seriesName} publishes its next programme${page.next_open_cfp?.cfp_deadline ? `, plus the CFP deadline` : ""}.`
                : `Get an email when ${seriesName} opens its next call for papers or publishes a new programme.`
            }
            buttonLabel={focalNewsletter ? "Notify me" : "Track conference"}
            contextLabel={`${seriesName} ${edition.year}`}
            context={{ conference_slugs: [edition.series_id] }}
            sourcePage={selfHref}
          />
        </div>
      ) : null}

      {/* Every block below renders a single top rule, so adjacent sections never
          stack two lines. The rule is suppressed when the previous visible block
          already draws its own (the openness strip is bordered y). */}
      <CfpNotice edition={edition} nextOpen={page.next_open_cfp} previous={page.previous_edition} nextOpenHref={page.next_open_cfp ? hrefForEdition(page.next_open_cfp.edition_id) : null} />

      {/* Server-rendered factual summary. Visible to visitors and to non-JS / AI
          crawlers, which otherwise only see the streamed client programme. */}
      <section aria-labelledby="at-a-glance" className="border-b border-stone-line py-5">
        <h2 id="at-a-glance" className="font-mono text-[10px] uppercase tracking-[0.16em] text-muted">
          At a glance
        </h2>
        <p className="mt-2 max-w-prose text-sm leading-relaxed text-ink">{atAGlance}</p>
        {browseSentence ? (
          <p className="mt-2 max-w-prose text-sm leading-relaxed text-muted">{browseSentence}</p>
        ) : null}
        {hasProgram && (topInstit.length || topJel.length) ? (
          <dl className="mt-3 grid grid-cols-1 gap-x-8 gap-y-2 text-sm sm:grid-cols-2">
            {topInstit.length ? (
              <div>
                <dt className="font-mono text-[10px] uppercase tracking-[0.14em] text-muted">
                  Most represented institutions
                </dt>
                <dd className="mt-0.5 text-muted">{topInstit.map((row) => row.canonical_name).join(", ")}</dd>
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

      {hasProgram && page.openness ? <MetricStrip openness={page.openness} /> : null}

      {hasProgram ? (
        <>
          <div className="pt-8">
            <AnalyticalBreakdown
              institutions={page.top_institutions}
              countries={editionCountries}
              jelProfile={page.jel_profile}
              jelNameFor={nameFor}
              classified={classified}
              totalPapers={totalPapers}
            />
          </div>

          <div className="border-t border-stone-line pt-8">
            <Suspense fallback={<ProgrammeSkeleton />}>
              <EditionProgramme
                editionId={edition.edition_id}
                descriptions={descriptions}
                total={totalPapers}
                facets={facetData}
                initialParams={initialParams}
                basePath={selfHref}
              />
            </Suspense>
          </div>
        </>
      ) : (
        <>
          <div className="border-t border-stone-line">
            <EditionStatus page={page} reference={reference} nextOpen={page.next_open_cfp} />
          </div>
          {reference ? (
            <div className="border-t border-stone-line pt-8">
              <ReferenceProfile
                reference={reference}
                jelNameFor={nameFor}
                currentYear={edition.year}
                hrefForEdition={hrefForEdition}
              />
            </div>
          ) : null}
        </>
      )}

      <div className="grid grid-cols-1 gap-8 border-t border-stone-line pt-8 pb-8 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.2fr)] lg:divide-x lg:divide-stone-line">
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
                  <Link prefetch={false} href={hrefForEdition(row.edition_id)} className="group flex items-baseline justify-between gap-3 py-2">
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

      {commonPresenters.length ? (
        <section className="border-t border-stone-line pt-8">
          <LinkRowHead
            title="Other conferences with common presenters"
            subtitle="Other conference series whose programmes share the most presenters with this edition"
          />
          <ul className="grid grid-cols-1 divide-y divide-stone-line sm:grid-cols-2 sm:gap-x-8 sm:divide-y-0">
            {commonPresenters.map((row) => (
              <li key={row.edition_id} className="sm:border-b sm:border-stone-line">
                <Link prefetch={false}
                  href={hrefForEdition(row.edition_id)}
                  className="group flex items-baseline justify-between gap-3 py-2.5"
                >
                  <div className="min-w-0">
                    <span className="block truncate text-sm text-ink group-hover:text-navy" title={row.name}>
                      {row.name} {row.year}
                    </span>
                    <span className="text-xs text-muted">
                      {[row.city, row.country].filter(Boolean).join(", ") || "Location TBA"}
                    </span>
                  </div>
                  <span className="shrink-0 font-mono text-[11px] text-terracotta tabular-nums">
                    {plural(row.common_presenters, "common presenter")}
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      <div className="flex flex-wrap items-center justify-between gap-3 border-t border-stone-line py-3 text-sm">
        <Link prefetch={false} href="/conferences" className="text-navy hover:underline">
          ← All conferences
        </Link>
        {hasProgram ? (
          <a href="#programme" className="text-muted hover:text-navy">
            Back to programme ↑
          </a>
        ) : null}
      </div>

    </div>
  );
}

/** Metadata for an edition; `href` is the canonical series/year path. */
export async function conferenceEditionMetadata(editionId: string, href: string) {
  const bundle = await getConferenceEdition(editionId);
  const page = bundle?.page ?? null;
  if (!page) return { title: "Conference not found", robots: { index: false } as const };
  const { edition, series, summary } = page;
  const papers = summary?.papers ?? 0;
  const institutions = summary?.institutions ?? 0;
  const hasProgram = papers > 0;
  const location = [edition.city, edition.country].filter(Boolean).join(", ");
  const url = canonicalUrl(href);
  // The series name may already carry the year; keep it out of "… 2026 2026".
  const seriesName = stripTrailingYear(series.name);
  const shortName = stripTrailingYear(series.short_name || series.name);

  // High-CTR pattern: "<series> <year>: CFP deadline (Feb 1), dates & past papers".
  const shortDateLabel = (iso: string) =>
    new Date(`${iso.slice(0, 10)}T00:00:00Z`).toLocaleDateString("en-GB", {
      day: "numeric",
      month: "short",
      timeZone: "UTC",
    });
  const cfpDate = page.next_open_cfp?.cfp_deadline ?? edition.cfp_deadline ?? null;
  const title = hasProgram
    ? `${seriesName} ${edition.year}: past papers, dates${cfpDate ? ` & CFP deadline (${shortDateLabel(cfpDate)})` : ""}`
    : cfpDate
      ? `${seriesName} ${edition.year}: CFP deadline (${shortDateLabel(cfpDate)}), dates & location`
      : `${seriesName} ${edition.year}: dates, location & CFP`;

  // Mirrors the visible "At a glance" browse sentence so body text and meta agree:
  // "Browse all {papers} papers from {institutions} institutions at {short_name}
  // {year} in {city}. Filter by paper, topic and top institutions ({top} #1)."
  let description: string;
  if (hasProgram) {
    const shortInstitution = page.top_institutions[0]
      ? institutionShortLabel(page.top_institutions[0].canonical_name)
      : null;
    description = trimWords(
      [
        `Browse all ${papers.toLocaleString()} papers from ${institutions.toLocaleString()} institutions at ${shortName} ${edition.year}${edition.city ? ` in ${edition.city}` : ""}.`,
        `Filter by paper, topic and top institutions${shortInstitution ? ` (${shortInstitution} #1)` : ""}.`,
      ].join(" "),
    );
  } else {
    const parts: string[] = [
      `Dates, location, host and call-for-papers details for the ${seriesName} ${edition.year} conference.`,
    ];
    if (location) parts.push(`Held in ${location}.`);
    if (edition.start_date) parts.push(`Runs ${fmtDate(edition.start_date)}.`);
    if (edition.host_institution) parts.push(`Hosted by ${edition.host_institution}.`);
    if (page.next_open_cfp?.cfp_deadline) {
      parts.push(`Call closes ${fmtDate(page.next_open_cfp.cfp_deadline)}.`);
    }
    description = trimWords(parts.join(" "));
  }

  const { wrappedCardUrl } = await import("@/lib/og");
  // On-brand 900x600 "Conference Wrapped" card as the link-preview image.
  // `last_updated` busts the CDN cache so a fresh programme index shows at once.
  const previewImage = wrappedCardUrl(edition.series_id, edition.year, edition.last_updated);
  return {
    title,
    description,
    alternates: { canonical: url },
    // Thin-content guard: a programme edition with <5 papers stays crawlable but
    // out of the index; upcoming editions (no programme yet) remain indexable.
    robots: isConferenceIndexable(papers, hasProgram)
      ? { index: true, follow: true }
      : { index: false, follow: true },
    openGraph: {
      type: "article" as const,
      title,
      description,
      url,
      images: [{ url: previewImage, width: 1800, height: 1200 }],
    },
    twitter: {
      card: "summary_large_image" as const,
      title,
      description,
      images: [previewImage],
    },
  };
}

function LinkRowHead({ title, subtitle }: { title: string; subtitle: string }) {
  return (
    <div className="mb-3">
      <div className="flex min-h-[1.75rem] items-center">
        <h2 className="font-serif text-lg leading-[1.5] text-ink">{title}</h2>
      </div>
      <p className="mt-0.5 font-mono text-[10px] uppercase leading-snug tracking-[0.14em] text-muted">{subtitle}</p>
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
  const lifecycle = editionLifecycle(edition);
  const past = lifecycle.kind === "past";
  const facts: { label: string; value: string }[] = [
    { label: "Dates", value: edition.start_date ? `${fmtDate(edition.start_date)}` : "TBA" },
    { label: "Location", value: [edition.city, edition.country].filter(Boolean).join(", ") || "TBA" },
    { label: "Host", value: edition.host_institution ?? "Not announced" },
  ];
  return (
    <section aria-labelledby="edition-status" className="py-6">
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
        {past ? (
          <>
            This edition is in the past
            {edition.start_date ? ` (${fmtDate(edition.start_date)})` : ""}. No programme was archived for it on
            EconWIP.
          </>
        ) : (
          <>
            Programme not yet published — check back after the submission cycle.
            {nextOpen && nextOpen.cfp_deadline ? (
              <>
                {" "}
                The call closes <span className="metric text-ink">{fmtDate(nextOpen.cfp_deadline)}</span>.
              </>
            ) : null}
            {!reference ? " No prior edition on record yet." : null}
          </>
        )}
      </p>
      {edition.website_url ? (
        <a href={edition.website_url} target="_blank" rel="noreferrer" className="mt-3 inline-block text-sm text-navy hover:underline">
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
  hrefForEdition,
}: {
  reference: EditionStats;
  jelNameFor: (code: string) => string | null;
  currentYear: number;
  hrefForEdition: EditionHref;
}) {
  const topics = reference.jel_profile.filter((row) => row.jel_level2);
  const classified = topics.reduce((sum, row) => sum + row.papers, 0);
  return (
    <section className="space-y-6">
      <div className="flex flex-wrap items-baseline justify-between gap-3">
        <div className="flex flex-wrap items-baseline gap-3">
          <h2 className="font-serif text-2xl text-ink">Last edition profile ({reference.edition.year})</h2>
          <span className="rounded-full border border-stone-line bg-shelf px-2 py-0.5 font-mono text-[10px] uppercase tracking-[0.12em] text-muted">
            Reference from previous cycle
          </span>
        </div>
        <Link prefetch={false} href={hrefForEdition(reference.edition.edition_id)} className="text-sm text-navy hover:underline">
          View full {reference.edition.year} edition →
        </Link>
      </div>
      <p className="max-w-prose text-sm text-muted">
        A {currentYear} submission joins this field. Below is how the {reference.edition.year} edition was composed — who presented, and on what.
      </p>
      {reference.openness ? <MetricStrip openness={reference.openness} /> : null}
      <AnalyticalBreakdown
        institutions={reference.top_institutions}
        countries={reference.country_breakdown}
        jelProfile={reference.jel_profile}
        jelNameFor={jelNameFor}
        classified={classified}
        totalPapers={reference.papers}
      />
    </section>
  );
}
