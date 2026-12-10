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
import { Button, HairlineBar, PageHeader, Sheet, inputClass } from "@/components/ui";
import { canonicalUrl } from "@/lib/urls";
import { DEFAULT_OG_IMAGES } from "@/lib/metadata";

const CONFERENCES_TITLE = "Economics conferences and call for papers";
const CONFERENCES_DESCRIPTION =
  "Browse every international economics conference series, its papers and institutions, and the latest published programme or call for papers.";

export const metadata: Metadata = {
  title: CONFERENCES_TITLE,
  description: CONFERENCES_DESCRIPTION,
  alternates: { canonical: canonicalUrl("/conferences") },
  openGraph: {
    type: "website",
    title: CONFERENCES_TITLE,
    description: CONFERENCES_DESCRIPTION,
    url: canonicalUrl("/conferences"),
    images: DEFAULT_OG_IMAGES,
  },
  twitter: {
    card: "summary_large_image",
    title: CONFERENCES_TITLE,
    description: CONFERENCES_DESCRIPTION,
    images: [DEFAULT_OG_IMAGES[0].url],
  },
};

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
  papers: number;
  institutions: number;
};

export default async function ConferencesPage({
  searchParams,
}: {
  searchParams: Promise<{ q?: string; jel?: string }>;
}) {
  const { q, jel } = await searchParams;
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
  // Series with a published programme first, then alphabetical.
  rows.sort((a, b) => {
    if (Boolean(a.program) !== Boolean(b.program)) return a.program ? -1 : 1;
    return a.name.localeCompare(b.name);
  });

  const maxPapers = Math.max(1, ...rows.map((row) => row.papers));
  const maxInstitutions = Math.max(1, ...rows.map((row) => row.institutions));

  const upcoming = rows.filter(
    (row) =>
      row.latest.cfp_deadline &&
      new Date(`${row.latest.cfp_deadline}T00:00:00Z`).getTime() >= Date.now(),
  ).length;

  return (
    <div className="space-y-8">
      <PageHeader
        kicker="Conferences"
        title={jelCode ? `${jelName} (${jelCode}) conferences` : "Conferences"}
        description={
          jelCode
            ? `${rows.length} conference series whose programmes are led by ${jelName} (${jelCode}). Ranked by series with a published programme.`
            : `${rows.length} conference series, ${upcoming} with an open call. Each row links to the evergreen series hub.`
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
          <Button className="box-border h-10 shrink-0">Filter</Button>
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

      <Sheet>
        <table className="w-full text-left text-sm">
          <thead className="border-b border-stone-line bg-shelf">
            <tr className="font-mono text-[10px] uppercase tracking-[0.14em] text-muted">
              <th className="px-4 py-3 font-normal">Conference</th>
              <th className="hidden px-4 py-3 font-normal sm:table-cell">Programme edition</th>
              <th className="px-4 py-3 font-normal">Next CFP</th>
              <th className="hidden px-4 py-3 text-right font-normal sm:table-cell">Papers</th>
              <th className="hidden px-4 py-3 text-right font-normal md:table-cell">Institutions</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-stone-line">
            {rows.map((row) => {
              const target = row.program ?? row.latest;
              const cfp = row.latest;
              return (
                <tr key={row.series_id} className="group align-top transition-colors hover:bg-row-hover">
                  <td className="px-4 py-3">
                    <a
                      href={seriesHref(row.series_id)}
                      className="inline-flex items-baseline gap-1 font-serif text-[1.02rem] text-ink transition-colors hover:text-navy hover:underline"
                    >
                      {row.name}
                      <span aria-hidden className="text-xs text-stone-400 group-hover:text-navy">→</span>
                    </a>
                    <div className="mt-0.5 text-xs text-muted">
                      {[target.city, target.country].filter(Boolean).join(", ") || "Location TBA"}
                    </div>
                  </td>
                  <td className="hidden px-4 py-3 sm:table-cell">
                    {row.program ? (
                      <a
                        href={seriesHref(row.series_id)}
                        className="metric text-sm text-ink hover:text-navy"
                      >
                        {row.program.year}
                      </a>
                    ) : (
                      <span className="font-mono text-[10px] uppercase tracking-[0.1em] text-terracotta">
                        {row.latest.year} · no programme yet
                      </span>
                    )}
                    {row.program?.start_date ? (
                      <div className="mt-0.5 text-xs text-muted">
                        {fmtDate(row.program.start_date)}
                        {row.program.end_date && row.program.end_date !== row.program.start_date
                          ? ` – ${fmtDate(row.program.end_date)}`
                          : ""}
                      </div>
                    ) : null}
                  </td>
                  <td className="px-4 py-3">
                    <div className="metric text-sm text-ink">
                      {cfp.cfp_deadline ? fmtDate(cfp.cfp_deadline) : "TBA"}
                    </div>
                    <div className="mt-1 flex flex-wrap items-center gap-1.5">
                      <StatusBadge status={cfp.cfp_status as "confirmed" | "estimated" | "tba" | null} verifiedAt={cfp.cfp_verified_at} />
                      <a
                        href={seriesHref(row.series_id)}
                        className="font-mono text-[10px] uppercase tracking-[0.1em] text-muted hover:text-navy"
                      >
                        {cfp.year} ↗
                      </a>
                    </div>
                  </td>
                  <td className="hidden px-4 py-3 text-right sm:table-cell">
                    <span className="metric text-sm text-ink tabular-nums">
                      {row.papers.toLocaleString()}
                    </span>
                    <div className="mt-1 ml-auto w-20">
                      <HairlineBar value={row.papers} max={maxPapers} />
                    </div>
                  </td>
                  <td className="hidden px-4 py-3 text-right md:table-cell">
                    <span className="metric text-sm text-ink tabular-nums">
                      {row.institutions.toLocaleString()}
                    </span>
                    <div className="mt-1 ml-auto w-20">
                      <HairlineBar value={row.institutions} max={maxInstitutions} tone="muted" />
                    </div>
                  </td>
                </tr>
              );
            })}
            {rows.length === 0 ? (
              <tr>
                <td colSpan={5} className="px-4 py-12 text-center text-sm text-muted">
                  No conferences match “{q}”.{" "}
                  <Link href="/conferences" className="text-navy hover:underline">
                    Show all.
                  </Link>
                </td>
              </tr>
            ) : null}
          </tbody>
        </table>
      </Sheet>

      <p className="text-xs text-muted">
        <StatusBadge status="confirmed" /> deadline taken from the official call;{" "}
        <StatusBadge status="estimated" /> projected from the start date and last year&rsquo;s timing.
      </p>
    </div>
  );
}
