"use client";

import { useRouter } from "next/navigation";
import { plural } from "@/lib/format";

/**
 * Edition picker for the series hub programme. Selecting a year updates
 * `?year=<y>` so the server renders that edition's papers; the URL stays
 * shareable and the control works with JS disabled (native select fallback).
 */
export function EditionSelector({
  options,
  current,
}: {
  options: { year: number; papers: number }[];
  current: number;
}) {
  const router = useRouter();

  return (
    <label className="inline-flex h-10 box-border items-center gap-2 font-mono text-[10px] uppercase tracking-[0.12em] text-muted">
      Edition
      <select
        value={String(current)}
        onChange={(event) => router.replace(`?year=${event.target.value}`, { scroll: false })}
        aria-label="Filter papers by edition"
        className="box-border h-10 rounded-md border border-stone-line bg-paper px-2.5 text-xs normal-case tracking-normal text-ink outline-none focus:border-navy"
      >
        {options.map((row) => (
          <option key={row.year} value={row.year}>
            {row.year}
            {row.papers > 0 ? ` · ${plural(row.papers, "paper")}` : ""}
          </option>
        ))}
      </select>
    </label>
  );
}
