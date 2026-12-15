"use client";

import { useRouter } from "next/navigation";
import { plural } from "@/lib/format";

/**
 * Edition picker for the series hub programme. Selecting a year navigates to
 * that edition's canonical page (`/conferences/<slug>/<year>`), which renders
 * the edition programme through the same shared UI. Using a real, cacheable URL
 * (instead of `?year=`) keeps the hub itself static/ISR — reading `?year=` on the
 * server would force the whole hub to render dynamically and defeat the CDN
 * cache. The URL stays shareable and the control works without JS.
 */
export function EditionSelector({
  options,
  current,
  basePath,
}: {
  options: { year: number; papers: number }[];
  current: number;
  /** Series hub path (e.g. `/conferences/pdfm`); the year is appended. */
  basePath: string;
}) {
  const router = useRouter();

  return (
    <label className="inline-flex h-10 box-border items-center gap-2 font-mono text-[10px] uppercase tracking-[0.12em] text-muted">
      Edition
      <select
        value={String(current)}
        onChange={(event) => {
          const base = basePath.endsWith("/") ? basePath : `${basePath}/`;
          router.push(`${base}${event.target.value}/`, { scroll: false });
        }}
        aria-label="View papers by edition"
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
