import Link from "next/link";
import type { DeadlineRow } from "@/lib/types";
import { fmtDate, countdown } from "@/lib/format";
import { StatusBadge } from "@/components/StatusBadge";

/**
 * Semantic CFP table for the /deadlines hubs. Renders server-side with explicit
 * `<thead>/<th scope>` headers (consultant §4 GEO): crawlers and LLMs can read
 * the columns without executing JavaScript. Closed rows are shown in the
 * "recently closed" block with a muted style.
 */
export function DeadlineTable({
  rows,
  jelHref,
  jelLabel,
  seriesHref,
  showClosed = false,
  upcomingYear,
}: {
  rows: DeadlineRow[];
  /** Map a JEL code to its /deadlines/[slug] (and label to name). */
  jelHref?: (code: string) => string | null;
  jelLabel?: (code: string) => string | null;
  /** Map a series to its /conferences/[slug] hub. */
  seriesHref: (seriesId: string) => string;
  showClosed?: boolean;
  upcomingYear: number;
}) {
  if (!rows.length) {
    return (
      <p className="px-4 py-10 text-center text-sm text-muted">
        No calls for papers recorded{showClosed ? "" : " yet"} for this field. Check back, or{" "}
        <Link prefetch={false} href="/conferences" className="text-navy hover:underline">
          browse all conferences
        </Link>
        .
      </p>
    );
  }

  return (
    <div className="overflow-x-auto rounded-lg border border-stone-line bg-paper">
      <table className="w-full min-w-[46rem] border-collapse text-left text-sm">
        <caption className="sr-only">
          {showClosed
            ? "Recently closed calls for papers"
            : `Open and upcoming calls for papers for the ${upcomingYear} cycle`}
        </caption>
        <thead className="border-b border-stone-line bg-shelf">
          <tr className="font-mono text-[10px] uppercase tracking-[0.12em] text-muted">
            <th scope="col" className="px-4 py-3 font-normal">
              Conference
            </th>
            <th scope="col" className="px-4 py-3 font-normal">
              Field (JEL)
            </th>
            <th scope="col" className="px-4 py-3 font-normal">
              Submission deadline
            </th>
            <th scope="col" className="px-4 py-3 font-normal">
              Verification
            </th>
            <th scope="col" className="px-4 py-3 text-right font-normal">
              Last cycle size
            </th>
          </tr>
        </thead>
        <tbody className="divide-y divide-stone-line">
          {rows.map((row) => {
            const past = row.days_until_cfp !== null && row.days_until_cfp < 0;
            return (
              <tr key={row.edition_id} className={past ? "text-muted" : "hover:bg-row-hover"}>
                <td className="px-4 py-3 align-top">
                  <Link prefetch={false}
                    href={seriesHref(row.series_id)}
                    className="font-serif text-[1.02rem] text-ink hover:text-navy hover:underline"
                  >
                    {row.name} {row.year}
                  </Link>
                  <div className="mt-0.5 text-xs text-muted">
                    {[row.city, row.country].filter(Boolean).join(", ") || "Location TBA"}
                    {row.start_date ? ` · ${fmtDate(row.start_date)}` : ""}
                  </div>
                </td>
                <td className="px-4 py-3 align-top">
                  <div className="flex flex-wrap gap-1">
                    {(row.top_jels ?? []).slice(0, 3).map((code) => {
                      const href = jelHref?.(code) ?? null;
                      const label = jelLabel?.(code);
                      return href ? (
                        <Link prefetch={false}
                          key={code}
                          href={href}
                          title={label ? `${code} · ${label}` : code}
                          className="rounded-sm border border-stone-line px-1 py-0.5 font-mono text-[10px] text-navy hover:border-navy"
                        >
                          {code}
                        </Link>
                      ) : (
                        <span key={code} className="font-mono text-[10px] text-muted">
                          {code}
                        </span>
                      );
                    })}
                  </div>
                </td>
                <td className="px-4 py-3 align-top">
                  <div className="metric text-sm text-ink">{row.cfp_deadline ? fmtDate(row.cfp_deadline) : "TBA"}</div>
                  {row.days_until_cfp !== null ? (
                    <div className="mt-0.5 font-mono text-[10px] uppercase tracking-[0.1em] text-muted">
                      {countdown(row.days_until_cfp)}
                    </div>
                  ) : null}
                </td>
                <td className="px-4 py-3 align-top">
                  <StatusBadge status={row.cfp_status as "confirmed" | "estimated" | "tba" | null} verifiedAt={row.cfp_verified_at} />
                  {row.cfp_verified_at ? (
                    <div className="mt-1 text-[10px] text-muted">Verified {fmtDate(row.cfp_verified_at)}</div>
                  ) : null}
                </td>
                <td className="px-4 py-3 text-right align-top">
                  <span className="metric text-sm text-ink tabular-nums">
                    {row.papers > 0 ? row.papers.toLocaleString() : "–"}
                  </span>
                  {row.papers > 0 ? <div className="text-[10px] text-muted">{row.papers === 1 ? "paper" : "papers"}</div> : null}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
