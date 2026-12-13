"use client";

import Link from "next/link";
import type { ReactNode } from "react";
import { StatusBadge } from "@/components/StatusBadge";
import { HairlineBar } from "@/components/ui";
import { fmtDate } from "@/lib/format";
import type { ConferenceTableRow, SortDirection, SortKey, SortState } from "@/lib/conference-sort";

const COLUMNS: { key: SortKey; label: string; className: string }[] = [
  { key: "cfp", label: "Next CFP deadline", className: "px-4 py-3" },
  { key: "date", label: "Next Conference date", className: "hidden px-4 py-3 sm:table-cell" },
  { key: "papers", label: "Papers", className: "px-4 py-3" },
];

function SortHeader({
  sortKey,
  sort,
  label,
  className,
  href,
}: {
  sortKey: SortKey;
  sort: SortState;
  label: string;
  className: string;
  href: string;
}) {
  const active = sort.key === sortKey;
  const arrow = active ? (sort.dir === "asc" ? "↑" : "↓") : "↕";
  return (
    <th
      scope="col"
      className={`${className} font-normal`}
      aria-sort={active ? (sort.dir === "asc" ? "ascending" : "descending") : "none"}
    >
      <Link
        href={href}
        scroll={false}
        className={`inline-flex items-center gap-1 whitespace-nowrap uppercase transition-colors hover:text-navy ${
          active ? "text-navy" : "text-muted"
        }`}
        title={`Sort by ${label.toLowerCase()}${active ? (sort.dir === "asc" ? " (descending)" : " (ascending)") : ""}`}
      >
        {label}
        <span aria-hidden className={active ? "text-terracotta" : "text-stone-400"}>
          {arrow}
        </span>
      </Link>
    </th>
  );
}

export function ConferenceTable({
  rows,
  sort,
  sortHrefs,
  maxPapers,
  empty,
}: {
  rows: ConferenceTableRow[];
  sort: SortState;
  sortHrefs: Record<SortKey, string>;
  maxPapers: number;
  empty: ReactNode;
}) {
  return (
    <table className="w-full min-w-[40rem] text-left text-sm">
      <thead className="border-b border-stone-line bg-shelf">
        <tr className="font-mono text-[10px] uppercase tracking-[0.14em] text-muted">
          <th scope="col" className="px-4 py-3 font-normal">
            Conference
          </th>
          {COLUMNS.map((column) => (
            <SortHeader
              key={column.key}
              sortKey={column.key}
              sort={sort}
              label={column.label}
              className={column.className}
              href={sortHrefs[column.key]}
            />
          ))}
        </tr>
      </thead>
      <tbody className="divide-y divide-stone-line">
        {rows.map((row) => (
          <tr key={row.series_id} className="cv-auto group align-top transition-colors hover:bg-row-hover">
            <td className="px-4 py-3">
              <Link
                href={row.href}
                className="font-serif text-[1.02rem] text-ink transition-colors hover:text-navy hover:underline"
              >
                {row.name.trim()}
                <span aria-hidden className="whitespace-nowrap text-xs text-stone-400 group-hover:text-navy">{"\u00a0→"}</span>
              </Link>
              <div className="mt-0.5 text-xs text-muted">{row.location || "Location TBA"}</div>
            </td>
            <td className="px-4 py-3">
              <div className="metric text-sm text-ink">
                {row.cfpDeadline ? fmtDate(row.cfpDeadline) : <span className="text-muted">TBA</span>}
              </div>
              <div className="mt-1">
                <StatusBadge
                  status={row.cfpStatus as "confirmed" | "estimated" | "tba" | null}
                  verifiedAt={row.cfpVerifiedAt}
                />
              </div>
            </td>
            <td className="hidden px-4 py-3 sm:table-cell">
              <div className="metric text-sm text-ink">
                {row.conferenceDate ? fmtDate(row.conferenceDate) : <span className="text-muted">TBA</span>}
              </div>
            </td>
            <td className="px-4 py-3">
              <span className="metric text-sm text-ink tabular-nums">{row.papers.toLocaleString()}</span>
              <div className="mt-1 w-20">
                <HairlineBar value={row.papers} max={maxPapers} />
              </div>
            </td>
          </tr>
        ))}
        {rows.length === 0 ? (
          <tr>
            <td colSpan={4} className="px-4 py-12 text-center text-sm text-muted">
              {empty}
            </td>
          </tr>
        ) : null}
      </tbody>
    </table>
  );
}
