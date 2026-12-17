"use client";

import Link from "next/link";
import { useMemo, useState } from "react";
import type { DeadlineRow, InstitutionOption, JelOption } from "@/lib/types";
import { fmtDate, countdown, plural } from "@/lib/format";
import { StatusBadge } from "@/components/StatusBadge";
import { jelSlug, seriesSlug } from "@/lib/slug";
import { conferenceEditionPath } from "@/lib/urls";

function location(row: DeadlineRow): string {
  return [row.city, row.country].filter(Boolean).join(", ") || "Location TBA";
}

function dateRange(row: DeadlineRow): string | null {
  if (!row.start_date) return null;
  if (row.end_date && row.end_date !== row.start_date) {
    return `${fmtDate(row.start_date)} – ${fmtDate(row.end_date)}`;
  }
  return fmtDate(row.start_date);
}

export function DeadlineBoard({
  rows,
  jelOptions = [],
  institutionOptions = [],
  totalCount,
  limit = 6,
}: {
  rows: DeadlineRow[];
  jelOptions?: JelOption[];
  institutionOptions?: InstitutionOption[];
  /** Total matching deadlines (may exceed `rows.length`), for the "View all" link. */
  totalCount?: number;
  /** Max rows to render before the "View all" link. */
  limit?: number;
}) {
  const jelByCode = useMemo(
    () => new Map(jelOptions.map((option) => [option.code, option])),
    [jelOptions],
  );
  const filterCodes = useMemo(
    () => [...new Set(rows.flatMap((row) => row.top_jels ?? []))].sort(),
    [rows],
  );
  const [jel, setJel] = useState("all");

  const filtered = useMemo(
    () => rows.filter((row) => jel === "all" || (row.top_jels ?? []).includes(jel)),
    [rows, jel],
  );
  const visible = filtered.slice(0, limit);
  // `totalCount` is the unfiltered open-deadline count. Once a JEL field is
  // selected, the "View all N" figure must describe the filtered set, otherwise
  // it advertises a number the filter does not match.
  const total = jel === "all" ? (totalCount ?? rows.length) : filtered.length;
  const remaining = total - visible.length;
  const viewAllHref = jel === "all" ? "/conferences/" : `/conferences/?jel=${encodeURIComponent(jel)}`;

  const editionHref = (row: DeadlineRow, editionId: string | null, year: number | null) => {
    if (!editionId || !year) return "/conferences/";
    return conferenceEditionPath(seriesSlug(row.short_name, row.name, row.series_id), year);
  };

  const openCount = useMemo(
    () => rows.filter((row) => row.days_until_cfp !== null && row.days_until_cfp >= 0).length,
    [rows],
  );

  return (
    <section id="deadlines" className="scroll-mt-28">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="max-w-xl">
          <p className="font-mono text-[0.72rem] uppercase tracking-[0.2em] text-terracotta-strong">
            Calls for papers
          </p>
          <h2 className="mt-1.5 text-2xl text-ink">Upcoming submission deadlines</h2>
          <p className="mt-1 text-sm text-muted">
            {openCount > 0
              ? `${openCount} ${openCount === 1 ? "call is" : "calls are"} open right now. `
              : "The current cycle has closed — showing the most recent calls, newest first. "}
            Each row pairs a call with the programme its series ran last cycle, so you can size the
            opportunity before you submit.
          </p>
        </div>
        <label className="flex items-center gap-2 text-sm text-muted">
          <span className="whitespace-nowrap">JEL field</span>
          <select
            value={jel}
            onChange={(event) => setJel(event.target.value)}
            className="max-w-[60vw] rounded-lg border border-stone-line bg-paper px-2.5 py-1.5 text-sm text-ink outline-none focus:border-accent sm:max-w-xs"
          >
            <option value="all">All fields</option>
            {filterCodes.map((code) => {
              const option = jelByCode.get(code);
              return (
                <option key={code} value={code}>
                  {code}
                  {option?.name ? ` — ${option.name}` : ""}
                </option>
              );
            })}
          </select>
        </label>
      </div>

      {/* Desktop table */}
      <div className="mt-4 hidden overflow-hidden rounded-lg border border-stone-line bg-paper lg:block">
        <table className="w-full table-fixed text-left text-sm">
          <colgroup>
            <col className="w-[49%]" />
            <col className="w-[21%]" />
            <col className="w-[30%]" />
          </colgroup>
          <thead className="border-b border-stone-line bg-shelf text-xs uppercase tracking-wider text-muted">
            <tr>
              <th className="px-4 py-2.5">Conference</th>
              <th className="px-4 py-2.5">CFP deadline</th>
              <th className="px-4 py-2.5">Latest programme</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-line">
            {visible.map((row) => {
              const when = dateRange(row);
              return (
                <tr key={row.edition_id} className="group align-top transition-colors hover:bg-row-hover">
                  <td className="px-4 py-2.5">
                    <Link prefetch={false}
                      href={editionHref(row, row.edition_id, row.year)}
                      title={`${row.name} ${row.year}`}
                      className="line-clamp-1 font-serif text-[1.02rem] text-ink hover:text-navy hover:underline"
                    >
                      {row.name} {row.year}
                    </Link>
                    <Link prefetch={false}
                      href={editionHref(row, row.edition_id, row.year)}
                      aria-label={`Open ${row.name} ${row.year}`}
                      className="float-right -mt-5 text-stone-400 transition-colors group-hover:text-navy"
                    >
                      →
                    </Link>
                    <div className="mt-0.5 truncate text-xs text-muted" title={[location(row), when].filter(Boolean).join(" · ")}>
                      {location(row)}
                      {when ? ` · ${when}` : ""}
                    </div>
                  </td>
                  <td className="px-4 py-2.5">
                    <div className="metric whitespace-nowrap text-sm text-ink">{fmtDate(row.cfp_deadline)}</div>
                    <div className="mt-1 flex items-center gap-1.5">
                      <StatusBadge status={row.cfp_status} verifiedAt={row.cfp_verified_at} />
                      {row.days_until_cfp !== null && row.days_until_cfp >= 0 ? (
                        <span className="whitespace-nowrap text-xs text-muted">· {countdown(row.days_until_cfp)}</span>
                      ) : (
                        <span className="whitespace-nowrap text-xs text-muted">· closed</span>
                      )}
                    </div>
                  </td>
                  <td className="px-4 py-2.5">
                    <div className="metric whitespace-nowrap text-sm text-ink">
                      {plural(row.papers, "paper")}
                      {row.last_year ? (
                        <Link prefetch={false}
                          href={editionHref(row, row.last_edition_id, row.last_year)}
                          className="ml-1.5 font-mono text-[10px] font-normal uppercase tracking-[0.1em] text-muted hover:text-navy"
                          title={`Open the ${row.last_year} edition`}
                        >
                          {row.last_year} ↗
                        </Link>
                      ) : null}
                    </div>
                    {row.top_jels.length ? (
                      <div className="mt-1 flex flex-wrap gap-1">
                        {row.top_jels.map((code) => {
                          const option = jelByCode.get(code);
                          const label = option?.name ?? code;
                          return (
                            <Link prefetch={false}
                              key={code}
                              href={`/jel/${jelSlug(code, option?.name)}/`}
                              title={option?.name ? `${code} · ${option.name}` : code}
                              className="max-w-full truncate rounded-full border border-stone-line px-2 py-0.5 text-[11px] text-muted hover:border-navy hover:text-navy"
                            >
                              <span className="font-mono">{code}</span>
                              {option?.name ? <span> · {option.name}</span> : null}
                            </Link>
                          );
                        })}
                      </div>
                    ) : null}
                  </td>
                </tr>
              );
            })}
            {visible.length === 0 ? (
              <tr>
                <td colSpan={3} className="px-4 py-10 text-center text-muted">
                  {jel === "all" ? (
                    "No submission deadlines are listed yet."
                  ) : (
                    <>
                      No deadlines for this field yet.{" "}
                      <button
                        type="button"
                        onClick={() => setJel("all")}
                        className="text-navy hover:underline"
                      >
                        Show all fields
                      </button>
                      .
                    </>
                  )}
                </td>
              </tr>
            ) : null}
          </tbody>
        </table>
      </div>

      {remaining > 0 ? (
        <div className="mt-2 hidden text-right text-sm lg:block">
          <Link prefetch={false} href={viewAllHref} className="text-navy hover:underline">
            View all {total} deadlines →
          </Link>
        </div>
      ) : null}

      {/* Mobile cards */}
      <div className="mt-4 space-y-3 lg:hidden">
        {visible.map((row) => {
          const when = dateRange(row);
          return (
            <div key={row.edition_id} className="rounded-lg border border-stone-line bg-paper p-4">
              <div className="flex items-baseline justify-between gap-3">
                <Link prefetch={false}
                  href={editionHref(row, row.edition_id, row.year)}
                  title={`${row.name} ${row.year}`}
                  className="font-serif text-[1.02rem] text-ink"
                >
                  {row.name} {row.year}
                </Link>
                <span className="metric shrink-0 whitespace-nowrap text-sm">{fmtDate(row.cfp_deadline)}</span>
              </div>
              <div className="mt-1 text-xs text-muted">
                {location(row)}
                {when ? ` · ${when}` : ""}
              </div>
              <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                <StatusBadge status={row.cfp_status} verifiedAt={row.cfp_verified_at} />
                {row.days_until_cfp !== null && row.days_until_cfp >= 0 ? (
                  <span className="text-xs text-muted">· {countdown(row.days_until_cfp)}</span>
                ) : null}
              </div>
              <div className="mt-2 text-xs text-muted">
                {row.last_year ? `${row.last_year}: ` : ""}
                {plural(row.papers, "paper")} · {plural(row.institutions, "institution")}
                {row.top_jels.length ? ` · Top: ${row.top_jels.join(", ")}` : ""}
              </div>
            </div>
          );
        })}
        {visible.length === 0 ? (
          <p className="rounded-lg border border-dashed border-stone-line bg-paper px-4 py-8 text-center text-sm text-muted">
            {jel === "all" ? (
              "No submission deadlines are listed yet."
            ) : (
              <>
                No deadlines for this field yet.{" "}
                <button type="button" onClick={() => setJel("all")} className="text-navy hover:underline">
                  Show all fields
                </button>
                .
              </>
            )}
          </p>
        ) : null}
        {remaining > 0 ? (
          <Link prefetch={false} href={viewAllHref} className="block text-right text-sm text-navy hover:underline">
            View all {total} deadlines →
          </Link>
        ) : null}
      </div>

    </section>
  );
}
