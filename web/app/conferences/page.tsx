import Link from "next/link";
import type { Metadata } from "next";
import { repository } from "@/lib/repository";
import { getJelLevel2Options, getJelOptionNames, getSeriesJelCodes } from "@/lib/data";
import { getSeriesSlugIndex } from "@/lib/slugs";
import { isJelCode, normalizeJel } from "@/lib/jel";
import type { ConferenceSummary } from "@/lib/types";
import { PageHeader, Sheet } from "@/components/ui";
import { ConferenceTable } from "@/components/ConferenceTable";
import { initialSortFromParams, todayUtc, type ConferenceTableRow } from "@/lib/conference-sort";
import { canonicalUrl } from "@/lib/urls";
import { DEFAULT_OG_IMAGES } from "@/lib/metadata";
import { breadcrumbList, itemList, trimWords } from "@/lib/seo";
import { JsonLd, graph } from "@/components/JsonLd";
import { InlineNewsletterBox } from "@/components/InlineNewsletterBox";
import { ALERTS_ENABLED } from "@/lib/features";

const CONFERENCES_TITLE = "Economics conferences and call for papers";
const CONFERENCES_H1 = "Economics Conferences & Calls for Papers";

/**
 * Corpus-wide series counts for the listing's metadata. Reads the cached slug
 * index (one row per series) and never `searchParams`, so every filter and sort
 * permutation shares the canonical `<head>` and `alternates.canonical` keeps
 * pointing at the clean `/conferences` page.
 */
async function conferenceIndexCounts() {
  const series = await getSeriesSlugIndex();
  return { series: series.length };
}

export async function generateMetadata(): Promise<Metadata> {
  const { series } = await conferenceIndexCounts();
  const description = trimWords(
    `${series.toLocaleString()} economics conference series with published programmes and open calls for papers. Track CFP deadlines, next meeting dates and papers per series.`,
  );
  return {
    title: CONFERENCES_TITLE,
    description,
    alternates: { canonical: canonicalUrl("/conferences") },
    openGraph: {
      type: "website",
      title: CONFERENCES_TITLE,
      description,
      url: canonicalUrl("/conferences"),
      images: DEFAULT_OG_IMAGES,
    },
    twitter: {
      card: "summary_large_image",
      title: CONFERENCES_TITLE,
      description,
      images: [DEFAULT_OG_IMAGES[0].url],
    },
  };
}

export const revalidate = 300;

type EditionRow = {
  edition_id: string;
  series_id: string;
  year: number;
  city: string | null;
  country: string | null;
  start_date: string | null;
  end_date: string | null;
  cfp_deadline: string | null;
  cfp_status: string | null;
  cfp_verified_at: string | null;
  series: { name: string; short_name: string } | null;
};

/**
 * One row per conference *series*, not per edition. Each row links to the
 * latest edition with a published programme (falling back to the most recent
 * edition when none has one yet), so cards never show "0 papers".
 */
type SeriesGroup = {
  series_id: string;
  name: string;
  short_name: string;
  program: EditionRow | null;
  latest: EditionRow;
  /** The next announced edition: earliest future start date, else earliest
   *  future CFP deadline (ties broken by year). Null when none is upcoming. */
  next: EditionRow | null;
  papers: number;
  institutions: number;
};

function editionEpoch(value: string | null): number | null {
  if (!value) return null;
  const ms = new Date(`${value.slice(0, 10)}T00:00:00Z`).getTime();
  return Number.isNaN(ms) ? null : ms;
}

/**
 * Pick the series' next edition. An edition is "next" when the conference
 * itself is still upcoming (future start date) or its CFP is still open
 * (future deadline). Of those, the soonest event wins; otherwise the soonest
 * ahead CFP. Past-only series resolve to null so the table shows TBA rather
 * than a stale date.
 */
function isNextEdition(edition: EditionRow, candidate: EditionRow | null, reference: number): boolean {
  const start = editionEpoch(edition.start_date);
  const cfp = editionEpoch(edition.cfp_deadline);
  const upcomingStart = start !== null && start >= reference;
  const openCfp = cfp !== null && cfp >= reference;
  if (!upcomingStart && !openCfp) return false;
  if (!candidate) return true;
  const aStart = start !== null && start >= reference ? start : Infinity;
  const bStart = editionEpoch(candidate.start_date);
  const candStart = bStart !== null && bStart >= reference ? bStart : Infinity;
  if (aStart !== candStart) return aStart < candStart;
  const aCfp = cfp ?? Infinity;
  const bCfp = editionEpoch(candidate.cfp_deadline) ?? Infinity;
  if (aCfp !== bCfp) return aCfp < bCfp;
  return edition.year < candidate.year;
}

export default async function ConferencesPage({
  searchParams,
}: {
  searchParams: Promise<{ q?: string; jel?: string; sort?: string; dir?: string; region?: string; open?: string }>;
}) {
  const { q, jel, sort: sortParam, dir: dirParam, region, open } = await searchParams;
  const initialSort = initialSortFromParams(sortParam, dirParam);
  const initialQ = q?.trim() ?? "";
  const initialJel = jel && isJelCode(jel) ? normalizeJel(jel) : "";
  const initialRegion = region?.trim() ?? "";
  const initialOpen = open === "1";
  const repo = repository();

  const [editions, summaryRows, seriesSlugs, jelOptions, seriesJel] = await Promise.all([
    repo.getConferencesEditions() as Promise<unknown> as Promise<EditionRow[]>,
    repo.getConferenceSummaries() as Promise<Pick<ConferenceSummary, "edition_id" | "papers" | "institutions">[]>,
    getSeriesSlugIndex(),
    getJelLevel2Options(),
    getSeriesJelCodes(),
  ]);

  const slugById = new Map(seriesSlugs.map((row) => [row.series_id, row.slug]));
  const seriesHref = (seriesId: string) => `/conferences/${slugById.get(seriesId) ?? seriesId}/`;
  const codesById = new Map(seriesJel.map((row) => [row.series_id, row.codes]));
  const jelNames = await getJelOptionNames();
  const jelPickerOptions = [
    ...new Set(jelOptions.map((option) => option.level1Code)),
  ]
    .sort()
    .map((code) => ({ code, label: `${code} · ${jelNames[code] ?? code} (all sub-codes)`, section: true }))
    .concat(
      jelOptions.map((option) => ({
        code: option.code,
        label: `${option.code} · ${option.name}`,
        section: false,
      })),
    );
  const initialJelLabel = initialJel
    ? jelPickerOptions.find((option) => option.code === initialJel)?.label ??
      `${initialJel} · ${jelNames[initialJel] ?? "JEL code"}`
    : null;

  const summaries = new Map<string, Pick<ConferenceSummary, "papers" | "institutions">>();
  for (const summary of summaryRows) {
    summaries.set(summary.edition_id, summary);
  }

  const groups = new Map<string, SeriesGroup>();
  for (const edition of editions as unknown as EditionRow[]) {
    const series = edition.series ?? null;
    const group =
      groups.get(edition.series_id) ??
      ({
        series_id: edition.series_id,
        name: series?.name ?? edition.edition_id,
        short_name: series?.short_name ?? edition.series_id,
        program: null,
        latest: edition,
        next: null,
        papers: 0,
        institutions: 0,
      } satisfies SeriesGroup);
    // Rows are ordered by year descending: the first seen is the latest.
    if (edition.year > group.latest.year) group.latest = edition;
    const summary = summaries.get(edition.edition_id);
    if ((summary?.papers ?? 0) > 0 && (!group.program || edition.year > group.program.year)) {
      group.program = edition;
      group.papers = summary?.papers ?? 0;
      group.institutions = summary?.institutions ?? 0;
    }
    groups.set(edition.series_id, group);
  }

  const reference = todayUtc();
  for (const edition of editions as unknown as EditionRow[]) {
    const group = groups.get(edition.series_id);
    if (group && isNextEdition(edition, group.next, reference)) group.next = edition;
  }

  const rows = [...groups.values()];

  // Map to the flat rows the sortable client table renders. CFP deadline and
  // conference date both come from the *next* edition, so they describe the
  // same event. The table does its own filtering and ordering in the browser.
  const tableRows: ConferenceTableRow[] = rows.map((row) => {
    const target = row.program ?? row.latest;
    const next = row.next;
    return {
      series_id: row.series_id,
      name: row.name,
      href: seriesHref(row.series_id),
      location: [target.city, target.country].filter(Boolean).join(", "),
      cfpDeadline: next?.cfp_deadline ?? null,
      cfpStatus: next?.cfp_status ?? null,
      cfpVerifiedAt: next?.cfp_verified_at ?? null,
      conferenceDate: next?.start_date ?? null,
      papers: row.papers,
      hasProgram: Boolean(row.program),
      jelCodes: codesById.get(row.series_id) ?? [],
    };
  });

  return (
    <div className="space-y-8">
      <JsonLd
        data={graph([
          breadcrumbList([
            { name: "Home", path: "/" },
            { name: "Conferences", path: "/conferences" },
          ]),
          itemList({
            name: CONFERENCES_H1,
            items: tableRows.slice(0, 100).map((row) => ({ name: row.name, url: row.href })),
          }),
        ])}
      />
      <PageHeader
        kicker="Conferences"
        title={CONFERENCES_H1}
        description={`${rows.length} economics conference series with open calls for papers or published programmes. Compare CFP deadlines, meeting dates and paper counts, and filter by JEL field, region and date.`}
      />

      <Sheet className="overflow-x-auto">
        <ConferenceTable
          rows={tableRows}
          initialQ={initialQ}
          initialSort={initialSort}
          initialJel={initialJel}
          initialJelLabel={initialJelLabel}
          initialRegion={initialRegion}
          initialOpen={initialOpen}
          jelOptions={jelPickerOptions}
          reference={reference}
          empty={
            <>
              No conferences match your filter.{" "}
              <Link prefetch={false} href="/conferences" className="text-navy hover:underline">
                Show all.
              </Link>
            </>
          }
        />
      </Sheet>

      {ALERTS_ENABLED ? (
        <InlineNewsletterBox
          eyebrow="Newsletter"
          title="Track conferences and be notified of future CFPs and programs"
          subtitle="Follow any conference series, field or institution in a personalised EconWIP newsletter."
          buttonLabel="Get conference updates"
          contextLabel="EconWIP conference updates"
          sourcePage="/conferences"
        />
      ) : null}

      <p className="text-xs text-muted">
        Deadlines are taken from the official call when available, otherwise projected from the start date and
        last year&rsquo;s timing.
      </p>
    </div>
  );
}
