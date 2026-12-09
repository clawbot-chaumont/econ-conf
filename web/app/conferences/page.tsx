import Link from "next/link";
import type { Metadata } from "next";
import { supabase } from "@/lib/supabase";
import { rowsOrThrow } from "@/lib/db";
import { fmtDate } from "@/lib/format";
import type { ConferenceSummary } from "@/lib/types";
import { StatusBadge } from "@/components/StatusBadge";
import { Button, HairlineBar, PageHeader, Sheet, inputClass } from "@/components/ui";

export const metadata: Metadata = {
  title: "Conferences",
  description: "Browse every economics conference series and its latest published programme.",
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
  series: { name: string; short_name: string }[] | null;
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
  searchParams: Promise<{ q?: string }>;
}) {
  const { q } = await searchParams;
  const term = q?.trim().toLowerCase() ?? "";
  const sb = supabase();

  const [editions, summaryRows] = await Promise.all([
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
  ]);

  const summaries = new Map<string, Pick<ConferenceSummary, "papers" | "institutions">>();
  for (const summary of summaryRows) {
    summaries.set(summary.edition_id, summary);
  }

  const groups = new Map<string, SeriesGroup>();
  for (const edition of editions as unknown as EditionRow[]) {
    const series = edition.series?.[0] ?? null;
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
        title="Conferences"
        description={`${rows.length} conference series, ${upcoming} with an open call. Each row links to the latest edition with a published programme.`}
      >
        <form action="/conferences" className="flex max-w-xl flex-wrap gap-2">
          <input
            name="q"
            defaultValue={q ?? ""}
            aria-label="Filter conferences"
            placeholder="Filter by name, acronym, city, or country"
            className={`${inputClass} min-w-0 flex-1 basis-full sm:basis-auto`}
          />
          <Button>Filter</Button>
          {term ? (
            <Link
              href="/conferences"
              className="rounded-md border border-stone-line px-3.5 py-2 text-sm text-muted hover:border-navy hover:text-navy"
            >
              Clear
            </Link>
          ) : null}
        </form>
      </PageHeader>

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
                      href={`/conference/${target.edition_id}`}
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
                        href={`/conference/${row.program.edition_id}`}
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
                        href={`/conference/${cfp.edition_id}`}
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
