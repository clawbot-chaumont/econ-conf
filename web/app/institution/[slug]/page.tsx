import Link from "next/link";
import { notFound, permanentRedirect } from "next/navigation";
import type { Metadata } from "next";
import { repository } from "@/lib/repository";
import { pct, plural } from "@/lib/format";
import { CountryFlag } from "@/components/CountryFlag";
import { createJelNamer, trimJelDescriptions, jelFilterCode } from "@/lib/jel";
import {
  getInstitutionPage,
  getInstitutionPageBundle,
  getInstitutionPaperFacets,
  getInstitutionPapers,
  getInstitutionRelations,
  getInstitutionSeriesCounts,
  getJelDescriptions,
  getSeriesIndex,
} from "@/lib/data";
import { getSeriesSlugIndex } from "@/lib/slugs";
import { PAPERS_PAGE_SIZE } from "@/lib/paperScope";
import { institutionKind, kindLabel } from "@/lib/institution";
import { institutionSlug } from "@/lib/slug";
import { resolveInstitutionSlug, buildProgrammeSlugs } from "@/lib/entitySlugs";
import type { JelProfileRow } from "@/lib/types";
import type { RankedBarItem } from "@/components/RankedBarList";
import { FocusGrid, RankedBarList } from "@/components/RankedBarList";
import { BubbleChart, type BubbleChartItem } from "@/components/BubbleChart";
import { ProgrammeExplorer } from "@/components/ProgrammeExplorer";
import { Breadcrumb, Button, Kicker, PageFooter, StatRibbon, selectClass } from "@/components/ui";
import { ogImage } from "@/lib/og";
import { ALERTS_ENABLED } from "@/lib/features";
import { InlineNewsletterBox } from "@/components/InlineNewsletterBox";
import { canonicalUrl, conferenceEditionPath, institutionPath, siteUrl } from "@/lib/urls";
import { JsonLd, graph } from "@/components/JsonLd";
import { breadcrumbList, entityRobots, institutionOrganization, isInstitutionIndexable, itemList, trimWords } from "@/lib/seo";

export const revalidate = 600;

type SearchParams = { jel?: string; series?: string; compare?: string; q?: string };


type LetterShare = { letter: string; papers: number; share: number };

/**
 * Research-field split. Shares are of the institution's *whole* paper count
 * (`papersTotal`), so a field holding 12 of 400 papers reads 3% rather than
 * 3/(classified papers). Falls back to the classified count when the total is
 * not known yet.
 */
function letterShares(profile: JelProfileRow[], papersTotal: number, classified: number): LetterShare[] {
  const byLetter = new Map<string, number>();
  for (const row of profile) {
    if (!row.jel_letter) continue;
    byLetter.set(row.jel_letter, (byLetter.get(row.jel_letter) ?? 0) + row.papers);
  }
  const total = papersTotal > 0 ? papersTotal : classified;
  return [...byLetter.entries()]
    .map(([letter, papers]) => ({ letter, papers, share: total ? papers / total : 0 }))
    .sort((a, b) => b.papers - a.papers);
}

export async function generateMetadata({
  params,
  searchParams,
}: {
  params: Promise<{ slug: string }>;
  searchParams: Promise<SearchParams>;
}): Promise<Metadata> {
  const { slug } = await params;
  const sp = await searchParams;
  const entry = await resolveInstitutionSlug(slug);
  if (!entry) return { title: "Institution not found", robots: { index: false } };
  const page = await getInstitutionPage(entry.id);
  if (!page?.institution) return { title: "Institution not found", robots: { index: false } };
  const inst = page.institution;
  const name = inst.canonical_name;

  // The canonical path is the resolved slug — one URL is indexed per institution.
  const url = canonicalUrl(institutionPath(entry.slug));

  const description = trimWords(
    [
      `Explore ${inst.papers.toLocaleString()} conference papers from ${name}${inst.country ? ` (${inst.country})` : ""} across ${inst.conferences.toLocaleString()} conference series.`,
      "Find top papers, JEL fields and venues.",
    ].join(" "),
  );

  // Title stays under ~60 chars where possible so it is not truncated in a SERP.
  const title = `${name}: ${inst.papers.toLocaleString()} conference papers & topics`;

  return {
    title,
    description,
    alternates: { canonical: url },
    // Thin-content guard: sparse institutions (<3 papers and <2 editions) stay
    // crawlable but are kept out of the index (consultant §2). Filter variants
    // (`?jel=`, `?q=` …) are always noindex (ADR-040).
    robots: entityRobots(isInstitutionIndexable(inst.papers, inst.editions), sp),
    openGraph: {
      type: "profile",
      title,
      description,
      url,
      images: [{ url: ogImage("inst", inst.institution_id), width: 1200, height: 630 }],
    },
    twitter: {
      card: "summary_large_image",
      title,
      description,
      images: [ogImage("inst", inst.institution_id)],
    },
  };
}

export default async function InstitutionPage({
  params,
  searchParams,
}: {
  params: Promise<{ slug: string }>;
  searchParams: Promise<SearchParams>;
}) {
  const { slug } = await params;
  const sp = await searchParams;
  const repo = repository();

  const entry = await resolveInstitutionSlug(slug);
  if (!entry) notFound();
  const id = entry.id;
  const canonicalPath = institutionPath(entry.slug);

  // Legacy bare ROR id, or a drifted/uppercase slug, 308s to the canonical
  // single-segment slug, preserving any filter query.
  if (decodeURIComponent(slug) !== entry.slug) {
    const query = new URLSearchParams();
    for (const [key, value] of Object.entries(sp)) {
      if (value) query.set(key, value);
    }
    const qs = query.toString();
    permanentRedirect(`${canonicalPath}${qs ? `?${qs}` : ""}`);
  }

  const jelFilter = jelFilterCode(sp.jel);
  const seriesFilter = sp.series?.trim() || null;
  const compareId = sp.compare?.trim() || null;
  const paperQuery = sp.q?.trim() || null;

  const [bundle, comparePage, seriesRows, descriptions, pickerResult, seriesSlugs, facetData, relations] =
    await Promise.all([
      // Only the profile page is needed here; papers are loaded in full below so
      // the shared Papers component can paginate the whole set (not a 20-row
      // server page, which would hide the pagination bar on first paint).
      getInstitutionPageBundle(id, jelFilter, seriesFilter, paperQuery, 0, 1),
      compareId && compareId !== id ? getInstitutionPage(compareId) : Promise.resolve(null),
      getSeriesIndex(),
      getJelDescriptions(),
      repo.getInstitutionOptions(25),
      getSeriesSlugIndex(),
      getInstitutionPaperFacets(id),
      getInstitutionRelations(id),
    ]);

  // Load only the first page (20 rows) plus the full match count, exactly like
  // the conference page: the client fetches further pages on demand, so payload
  // and render cost are O(page), independent of how many papers the institution
  // has (NBER ≈ 623). Slugs for later pages fall back to the computed form.
  const firstPage = await getInstitutionPapers(id, jelFilter, seriesFilter, paperQuery, 0, PAPERS_PAGE_SIZE);
  const papersTotal = firstPage.length ? Number(firstPage[0].total) : 0;
  const papers = firstPage;

  const page = bundle?.page ?? null;
  const paperTotal = papers.length ? Number(papers[0].total) : 0;

  if (!page?.institution) notFound();

  const inst = page.institution;
  const compareInst = comparePage?.institution ?? null;

  const primarySeriesIds = page.top_conferences.map((row) => row.series_id);
  // One bar per conference = its latest edition (the editions the chart shows),
  // so the compare institution is counted over the same editions, not series sums.
  const primaryEditionIds = page.top_conferences.map((row) => row.edition_id);

  // Each series resolves to its latest edition with a published programme so
  // links land on a programme; the bar itself uses top_conferences' edition_id.
  const seriesSlugById = new Map(seriesSlugs.map((row) => [row.series_id, row.slug]));

  const compareCountRowsPromise =
    compareInst && primarySeriesIds.length
      ? getInstitutionSeriesCounts(
          [compareInst.institution_id],
          primarySeriesIds,
          primaryEditionIds,
        )
      : null;

  const seriesFullNames = new Map<string, string>();
  for (const row of seriesRows) {
    seriesFullNames.set(row.series_id, row.name || row.short_name);
  }
  const seriesName = (seriesId: string) => seriesFullNames.get(seriesId) ?? seriesId.toUpperCase();

  const nameFor = createJelNamer(descriptions);

  const totalClassified = page.jel_profile.reduce((sum, row) => sum + row.papers, 0);
  const letters = letterShares(page.jel_profile, inst.papers, totalClassified);

  const compareClassified = comparePage?.jel_profile.reduce((sum, row) => sum + row.papers, 0) ?? 0;
  const compareLetters = comparePage
    ? new Map(
        letterShares(comparePage.jel_profile, comparePage.institution.papers, compareClassified).map((row) => [
          row.letter,
          row,
        ]),
      )
    : null;

  const compareCountRows = compareCountRowsPromise ? await compareCountRowsPromise : [];
  const compareCounts = new Map(
    compareCountRows.map((row) => [`${row.institution_id}:${row.series_id}`, row.papers]),
  );
  const compareTotalPapers = compareInst?.papers ?? 0;

  const topConference = page.top_conferences[0] ?? null;

  function pageHref(next: Partial<SearchParams>): string {
    const values: SearchParams = {
      jel: jelFilter ?? undefined,
      series: seriesFilter ?? undefined,
      compare: compareInst ? compareId ?? undefined : undefined,
      q: paperQuery ?? undefined,
      ...next,
    };
    const query = new URLSearchParams();
    for (const [key, value] of Object.entries(values)) {
      if (value) query.set(key, value);
    }
    const qs = query.toString();
    return `${canonicalPath}${qs ? `?${qs}` : ""}`;
  }

  // Filters the (client-owned) papers section starts with, from the URL.
  const papersBasePath = canonicalPath;
  const papersInitialParams = {
    q: paperQuery ?? undefined,
    series: seriesFilter ?? undefined,
    jel: jelFilter ?? undefined,
  };

  const venues: RankedBarItem[] = page.top_conferences.map((row) => {
    const comparePapers = compareCounts.get(`${compareInst?.institution_id}:${row.series_id}`) ?? 0;
    const fullName = seriesName(row.series_id);
    // Bar = papers in the conference's latest edition; % is of the institution's
    // total papers across all editions (matches the "Papers presented" KPI).
    const share = inst.papers ? row.papers / inst.papers : 0;
    const compareShare = compareTotalPapers ? comparePapers / compareTotalPapers : 0;
    const valueLabel = `${row.papers.toLocaleString()} (${pct(share)})`;
    const compareValueLabel = `${comparePapers.toLocaleString()} (${pct(compareShare)})`;
    const compareLabel = compareInst
      ? `vs ${compareInst.canonical_name}: ${compareValueLabel}`
      : undefined;
    return {
      id: row.series_id,
      label: `${fullName} ${row.year}`,
      value: row.papers,
      formattedValue: valueLabel,
      href: row.edition_id && seriesSlugById.get(row.series_id)
        ? conferenceEditionPath(seriesSlugById.get(row.series_id)!, row.year)
        : `/conferences/${seriesSlugById.get(row.series_id) ?? row.series_id}/`,
      tooltip: `${fullName} ${row.year} (latest edition) · ${row.papers.toLocaleString()} of ${inst.papers.toLocaleString()} papers (${pct(share)})${
        compareLabel ? ` · ${compareLabel}` : ""
      }`,
      compare: compareInst ? { value: comparePapers, formattedValue: compareValueLabel } : undefined,
    };
  });

  const fields: RankedBarItem[] = letters.map((row) => {
    const compareShare = compareLetters?.get(row.letter)?.share;
    const letterName = nameFor(row.letter);
    const valueLabel = pct(row.share);
    const compareValueLabel = pct(compareShare ?? 0);
    const compareLabel = compareInst ? `vs ${compareInst.canonical_name}: ${compareValueLabel}` : undefined;
    return {
      id: row.letter,
      code: row.letter,
      label: letterName ?? `JEL ${row.letter}`,
      value: row.share,
      formattedValue: valueLabel,
      href: pageHref({ jel: row.letter === jelFilter ? undefined : row.letter }),
      tooltip: `${letterName ?? `JEL ${row.letter}`} · ${valueLabel}${compareLabel ? ` · ${compareLabel}` : ""}`,
      compare: compareInst ? { value: compareShare ?? 0, formattedValue: compareValueLabel } : undefined,
    };
  });

  const kind = institutionKind(inst.canonical_name);
  // Supplement the static top-25 picker with co-affiliated and co-authoring
  // institutions, so related departments are one click away.
  const compareMap = new Map<string, { institution_id: string; canonical_name: string }>();
  for (const row of pickerResult) compareMap.set(row.institution_id, row);
  for (const row of [...relations.coaffiliation, ...relations.coauthoring]) {
    if (!compareMap.has(row.institution_id)) {
      compareMap.set(row.institution_id, { institution_id: row.institution_id, canonical_name: row.canonical_name });
    }
  }
  compareMap.delete(inst.institution_id);
  const compareOptions = [...compareMap.values()];

  const coaffiliationItems: BubbleChartItem[] = relations.coaffiliation
    .filter((row) => row.institution_id !== inst.institution_id)
    .map((row) => ({
      id: row.institution_id,
      label: row.canonical_name,
      country: row.country,
      value: row.shared_papers,
      bubbleLabel: String(row.shared_papers),
      href: institutionPath(row.slug ?? institutionSlug(row.canonical_name)),
      tooltip: `${row.canonical_name} · ${plural(row.shared_papers, "paper")} with an ${inst.canonical_name} author also affiliated with ${row.canonical_name} · ${row.papers.toLocaleString()} papers on record`,
    }));

  // Co-authorship includes the institution itself (row.institution_id ===
  // inst.institution_id): two different researchers from the same institution.
  const coauthorItems: BubbleChartItem[] = relations.coauthoring.map((row) => {
    const self = row.institution_id === inst.institution_id;
    return {
      id: row.institution_id,
      label: row.canonical_name,
      country: row.country,
      value: row.shared_papers,
      bubbleLabel: String(row.shared_papers),
      href: self ? undefined : institutionPath(row.slug ?? institutionSlug(row.canonical_name)),
      tooltip: self
        ? `${row.canonical_name} · ${plural(row.shared_papers, "paper")} co-authored by two different ${row.canonical_name} researchers`
        : `${row.canonical_name} · ${plural(row.shared_papers, "paper")} co-authored with ${inst.canonical_name} researchers · ${row.papers.toLocaleString()} papers on record`,
    };
  });

  const canonical = canonicalUrl(canonicalPath);
  const knowsAbout = [...new Set(
    page.jel_profile
      .filter((row) => row.jel_level2)
      .sort((a, b) => b.papers - a.papers)
      .slice(0, 6)
      .map((row) => nameFor(row.jel_level2 as string))
      .filter((name): name is string => Boolean(name)),
  )];
  const summarySentence = [
    `${inst.canonical_name} has presented ${plural(inst.papers, "paper")} across ${plural(inst.editions, "conference edition")} in ${plural(inst.conferences, "series", "series")} recorded on Econ WIP.`,
    topConference ? `Its strongest venue is ${seriesName(topConference.series_id)} (latest edition).` : "",
    knowsAbout.length ? `Main research topics: ${knowsAbout.slice(0, 3).join(", ")}.` : "",
  ].join(" ");

  const jsonLd = graph([
    institutionOrganization({
      name: inst.canonical_name,
      url: canonical,
      rorId: inst.ror_id,
      country: inst.country,
      knowsAbout,
    }),
    breadcrumbList([
      { name: "Home", path: "/" },
      { name: "Institutions", path: "/institutions" },
      { name: inst.canonical_name },
    ]),
    ...(page.top_conferences.length
      ? [
          itemList({
            name: `${inst.canonical_name} — top conference series`,
            items: page.top_conferences.slice(0, 10).map((row) => {
              const slug = seriesSlugById.get(row.series_id);
              return {
                name: `${seriesName(row.series_id)} ${row.year}`,
                url: row.edition_id && slug
                  ? canonicalUrl(conferenceEditionPath(slug, row.year))
                  : slug
                    ? canonicalUrl(`/conferences/${slug}`)
                    : undefined,
                count: row.papers,
              };
            }),
          }),
        ]
      : []),
  ]);

  return (
    <div className="space-y-8">
      <JsonLd data={jsonLd} />
      <header className="space-y-4">
        <Breadcrumb
          items={[
            { label: "Home", href: "/" },
            { label: "Institutions", href: "/institutions" },
            { label: inst.canonical_name },
          ]}
        />

        <div>
          <Kicker>{kindLabel(kind)}</Kicker>
          <h1 className="mt-1 text-balance font-serif text-4xl leading-tight text-ink sm:text-5xl">
            {inst.canonical_name}
          </h1>
          <p className="mt-1 flex items-center gap-1.5 text-sm text-muted">
            <CountryFlag country={inst.country} width={20} />
            {inst.country ?? "Country unknown"}
          </p>
        </div>

        <StatRibbon
          items={[
            {
              label: "Papers presented",
              value: inst.papers.toLocaleString(),
              hint: "papers",
            },
            {
              label: "Conference editions attended",
              value: inst.editions.toLocaleString(),
              hint: inst.editions === 1 ? "edition" : "editions",
            },
          ]}
        />

        <div className="flex flex-wrap items-center gap-x-3 gap-y-2 text-sm">
          {inst.ror_id ? (
            <Button
              href={inst.ror_id.startsWith("http") ? inst.ror_id : `https://ror.org/${inst.ror_id}`}
              variant="ghost"
            >
              ROR profile ↗
            </Button>
          ) : null}
        </div>

        <div className="flex flex-wrap items-center gap-2 text-sm">
          {compareInst ? (
            <Link prefetch={false}
              href={pageHref({ compare: undefined })}
              className="inline-flex items-center gap-1.5 rounded-sm bg-terracotta-soft px-2.5 py-1 text-xs text-terracotta hover:bg-terracotta hover:text-white"
            >
              vs {compareInst.canonical_name} <span aria-hidden>×</span>
            </Link>
          ) : null}
          <form method="get" action={canonicalPath} className="flex max-w-full flex-wrap items-center gap-1.5">
            {jelFilter ? <input type="hidden" name="jel" value={jelFilter} /> : null}
            {seriesFilter ? <input type="hidden" name="series" value={seriesFilter} /> : null}
            <select
              name="compare"
              aria-label="Compare with another institution"
              defaultValue={compareId ?? ""}
              className={`${selectClass} min-w-0 max-w-full flex-1 sm:flex-none`}
            >
              <option value="">Compare with another institution…</option>
              {compareOptions.map((row) => (
                <option key={row.institution_id} value={row.institution_id}>
                  {row.canonical_name}
                </option>
              ))}
            </select>
            <button className={`${selectClass} text-muted hover:border-navy hover:text-navy`}>Compare</button>
          </form>
        </div>
      </header>

      {/* Crawlable prose summary for non-JS / AI extraction; mirrors JSON-LD. */}
      <p className="max-w-prose text-sm leading-relaxed text-muted">{summarySentence}</p>

      <FocusGrid
        left={
          <RankedBarList
            title={`Where ${inst.canonical_name} economists present most`}
            subtitle={`Latest edition · share of all ${inst.papers.toLocaleString()} papers`}
            metricLabel="papers · share"
            items={venues}
            scaleMode="max"
            maxItems={10}
            empty="No conference appearances recorded."
            compareLabel={compareInst?.canonical_name}
            primaryLabel={inst.canonical_name}
          />
        }
        right={
          <div>
            <RankedBarList
              title="Top research topics (JEL code)"
              subtitle={`Share of all ${inst.papers.toLocaleString()} papers`}
              metricLabel="share"
              items={fields}
              scaleMode="max"
              maxItems={10}
              empty="No classified papers yet."
              compareLabel={compareInst?.canonical_name}
              primaryLabel={inst.canonical_name}
            />
            {inst.papers < 15 ? (
              <p className="mt-3 font-mono text-[10px] uppercase tracking-[0.12em] text-muted">
                Fewer than 15 papers — a field profile is indicative only.{" "}
                <Link prefetch={false} href={pageHref({ jel: undefined })} className="text-navy hover:underline">
                  See all papers
                </Link>
              </p>
            ) : null}
          </div>
        }
      />

      <FocusGrid
        left={
          <BubbleChart
            title="Top co-affiliated institutions"
            subtitle={`Institutions sharing an author with ${inst.canonical_name}`}
            metricLabel="papers"
            items={coaffiliationItems}
            maxItems={3}
            compact
            empty="No co-affiliated institutions recorded yet."
            info={
              <>
                <p className="font-mono text-[10px] uppercase tracking-[0.12em] text-muted">Co-affiliation</p>
                <p className="mt-1 text-xs leading-relaxed text-ink">
                  Institutions that share an author with {inst.canonical_name}: the same researcher is
                  affiliated with both.
                </p>
                <p className="mt-1 text-[11px] leading-relaxed text-muted">
                  Each bubble is the number of papers where an author is affiliated with both
                  institutions. A paper with several dual-affiliated authors counts once.
                </p>
              </>
            }
          />
        }
        right={
          <BubbleChart
            title="Top co-authoring institutions"
            subtitle={`Institutions writing with ${inst.canonical_name} researchers`}
            metricLabel="papers"
            items={coauthorItems}
            maxItems={3}
            compact
            empty="No co-authoring institutions recorded yet."
            info={
              <>
                <p className="font-mono text-[10px] uppercase tracking-[0.12em] text-muted">Co-authorship</p>
                <p className="mt-1 text-xs leading-relaxed text-ink">
                  Institutions whose researchers co-author a paper with a researcher from{" "}
                  {inst.canonical_name}: two different authors on the same paper.
                </p>
                <p className="mt-1 text-[11px] leading-relaxed text-muted">
                  {inst.canonical_name} itself can appear: two different researchers from the same
                  institution writing together. Each bubble counts papers, not author pairs.
                </p>
              </>
            }
          />
        }
      />

      {ALERTS_ENABLED ? (
        <InlineNewsletterBox
          eyebrow="Newsletter"
          title={`Follow ${inst.canonical_name} Research`}
          subtitle={`Get notified of new papers presented by ${inst.canonical_name}.`}
          buttonLabel="Follow research"
          contextLabel={inst.canonical_name}
          context={{ institution_slugs: [entry.slug] }}
          sourcePage={`/institution/${slug}`}
        />
      ) : null}

      <ProgrammeExplorer
        scope={{ kind: "institution", id: inst.institution_id }}
        initialPapers={papers}
        initialFacets={facetData}
        initialParams={papersInitialParams}
        descriptions={trimJelDescriptions(
          descriptions,
          papers.flatMap((p) => p.jel_codes ?? []),
        )}
        total={paperTotal}
        basePath={papersBasePath}
        showConference
        slugs={await buildProgrammeSlugs(papers)}
        title="Papers"
        emptyMessage="No papers match these filters."
      />

      <PageFooter
        back={{ href: "/institutions", label: "← All institutions" }}
        trailing={
          <Link prefetch={false}
            href={`/search/?q=${encodeURIComponent(inst.canonical_name)}`}
            className="text-navy hover:underline"
          >
            Search the web for this institution →
          </Link>
        }
      />
    </div>
  );
}
