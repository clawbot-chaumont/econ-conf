import Link from "next/link";
import type { Metadata } from "next";
import { supabase } from "@/lib/supabase";
import { rowsOrThrow } from "@/lib/db";
import { getConferencesByJel, getJelDescriptions } from "@/lib/data";
import { getSeriesSlugIndex, getJelSlugIndex } from "@/lib/slugs";
import { createJelNamer, isJelCode, normalizeJel } from "@/lib/jel";
import { fmtDate } from "@/lib/format";
import type { ConferenceSummary } from "@/lib/types";
import { StatusBadge } from "@/components/StatusBadge";
import { Button, PageHeader, Sheet, Segmented, inputClass } from "@/components/ui";
import { ConferenceTable } from "@/components/ConferenceTable";
import {
  compareConferenceRows,
  nextSortDir,
  parseSort,
  type ConferenceTableRow,
  type SortKey,
} from "@/lib/conference-sort";
import { canonicalUrl } from "@/lib/urls";
import { DEFAULT_OG_IMAGES } from "@/lib/metadata";
import { trimWords } from "@/lib/seo";

const CONFERENCES_TITLE = "Economics conferences and call for papers";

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

function startOfTodayUtc(): number {
  const now = new Date();
  return Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
}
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
  searchParams: Promise<{ q?: string; jel?: string; sort?: string; dir?: string }>;
}) {
  const { q, jel, sort: sortParam, dir: dirParam } = await searchParams;
  const sort = parseSort(sortParam, dirParam);
  const term = q?.trim().toLowerCase() ?? "";
  const jelCode = jel && isJelCode(jel) ? normalizeJel(jel) : null;
  const sb = supabase();

  const [editions, summaryRows, seriesSlugs, descriptions, jelSlugs, jelSeries] = await Promise.all([
    rowsOrThrow<EditionRow>(
      "edition",
      sb
        .from("edition")
        .select(
          "edition_id, series_id, year, city, country, start_date, end_date, cfp_deadline, cfp_status, cfp_verified_at, series(name, short_name)",
        )
        .neq("status", "gone")
        .order("year", { ascending: false }),
    ),
    rowsOrThrow<Pick<ConferenceSummary, "edition_id" | "papers" | "institutions">>(
      "mv_conference_summary",
      sb.from("mv_conference_summary").select("edition_id, papers, institutions"),
    ),
    getSeriesSlugIndex(),
    getJelDescriptions(),
    getJelSlugIndex(),
    jelCode ? getConferencesByJel(jelCode) : Promise.resolve([]),
  ]);

  const slugById = new Map(seriesSlugs.map((row) => [row.series_id, row.slug]));
  const seriesHref = (seriesId: string) => `/conferences/${slugById.get(seriesId) ?? seriesId}`;
  const nameFor = createJelNamer(descriptions);
  const jelRow = jelCode ? jelSlugs.find((row) => row.code === jelCode) ?? null : null;
  const jelName = jelCode ? nameFor(jelCode) ?? jelRow?.name ?? jelCode : null;
  const jelSeriesIds = new Set(jelSeries.map((row) => row.series_id));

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

  const reference = startOfTodayUtc();
  for (const edition of editions as unknown as EditionRow[]) {
    const group = groups.get(edition.series_id);
    if (group && isNextEdition(edition, group.next, reference)) group.next = edition;
  }

  let rows = [...groups.values()];
  if (jelCode) {
    // Only series whose top JEL codes include this field (consultant §1 Tier 1).
    rows = rows.filter((row) => jelSeriesIds.has(row.series_id));
  }
  if (term) {
    rows = rows.filter((row) => {
      const haystack = [row.name, row.short_name, row.series_id, row.latest.city, row.latest.country]
        .filter(Boolean)
        .join(" ")
        .toLowerCase();
      return haystack.includes(term);
    });
  }
  const maxPapers = Math.max(1, ...rows.map((row) => row.papers));

  // Map to the flat rows the sortable client table renders, then order them
  // by the requested column. CFP deadline and conference date both come from
  // the *next* edition, so they describe the same event; ties fall back to
  // series-with-programme first, then alphabetical, so the table is stable.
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
    };
  });
  tableRows.sort((a, b) => {
    const primary = compareConferenceRows(a, b, sort, reference);
    if (primary !== 0) return primary;
    if (a.hasProgram !== b.hasProgram) return a.hasProgram ? -1 : 1;
    return a.name.localeCompare(b.name);
  });

  const sortHrefFor = (key: SortKey) => {
    const params = new URLSearchParams();
    if (q?.trim()) params.set("q", q.trim());
    if (jelCode) params.set("jel", jelCode);
    params.set("sort", key);
    params.set("dir", nextSortDir(sort, key));
    return `/conferences?${params.toString()}`;
  };

  const upcoming = rows.filter((row) => {
    const cfp = editionEpoch(row.next?.cfp_deadline ?? null);
    return cfp !== null && cfp >= reference;
  }).length;

  return (
    <div className="space-y-8">
      <PageHeader
        kicker="Conferences"
        title={jelCode ? `${jelName} (${jelCode}) conferences` : "Conferences"}
        description={
          jelCode
            ? `${rows.length} conference series whose programmes are led by ${jelName} (${jelCode}). Ranked by series with a published programme.`
            : `${rows.length} conference series, ${upcoming} with an open call for papers. Each row links to the series hub with its papers, institutions and deadlines.`
        }
      >
        <form
          action="/conferences"
          className="flex w-full max-w-2xl flex-col gap-2.5 sm:flex-row sm:items-center"
        >
          <input
            name="q"
            defaultValue={q ?? ""}
            aria-label="Filter conferences"
            placeholder="Filter by name, acronym, city, or country"
            className={`${inputClass} box-border h-10 min-w-0 flex-1 sm:min-w-[220px] sm:max-w-md`}
          />
          {jelCode ? <input type="hidden" name="jel" value={jelCode} /> : null}
          <select
            name="jel"
            defaultValue={jelCode ?? ""}
            aria-label="Filter conferences by JEL field"
            className={`${inputClass} box-border h-10 w-full sm:w-52`}
          >
            <option value="">All JEL fields</option>
            {jelSlugs
              .filter((row) => row.code.length === 2)
              .sort((a, b) => a.code.localeCompare(b.code))
              .map((row) => (
                <option key={row.code} value={row.code}>
                  {row.code} · {nameFor(row.code) ?? row.name ?? ""}
                </option>
              ))}
          </select>
          <Button type="submit" className="box-border h-10 shrink-0">Filter</Button>
          {term || jelCode ? (
            <Link
              href="/conferences"
              className="inline-flex h-10 box-border shrink-0 items-center rounded-md border border-stone-line px-3.5 text-sm text-muted hover:border-navy hover:text-navy"
            >
              Clear
            </Link>
          ) : null}
        </form>
      </PageHeader>

      {jelCode ? (
        <p className="text-xs text-muted">
          Showing series whose top-3 JEL codes include{" "}
          <Link href={`/deadlines/${jelRow?.slug ?? jelCode}`} className="text-navy hover:underline">
            {jelCode} · {jelName}
          </Link>{" "}
          ·{" "}
          <Link href={`/jel/${jelRow?.slug ?? jelCode}`} className="text-navy hover:underline">
            open the {jelCode} research hub →
          </Link>
        </p>
      ) : null}

      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="font-mono text-[10px] uppercase tracking-[0.14em] text-muted">
          Sort by
        </p>
        <Segmented
          options={[
            { value: "cfp", label: "Next CFP deadline", title: "Sort by next call-for-papers deadline" },
            { value: "date", label: "Next Conference date", title: "Sort by next conference start date" },
            { value: "papers", label: "Papers", title: "Sort by number of papers" },
          ]}
          value={sort.key}
          renderHref={(key) => sortHrefFor(key as SortKey)}
        />
      </div>

      <Sheet className="overflow-x-auto">
        <ConferenceTable
          rows={tableRows}
          sort={sort}
          sortHrefs={{
            cfp: sortHrefFor("cfp"),
            date: sortHrefFor("date"),
            papers: sortHrefFor("papers"),
          }}
          maxPapers={maxPapers}
          empty={
            <>
              No conferences match “{q}”.{" "}
              <Link href="/conferences" className="text-navy hover:underline">
                Show all.
              </Link>
            </>
          }
        />
      </Sheet>

      <p className="text-xs text-muted">
        <StatusBadge status="confirmed" /> deadline taken from the official call;{" "}
        <StatusBadge status="estimated" /> projected from the start date and last year&rsquo;s timing.
      </p>
    </div>
  );
}
