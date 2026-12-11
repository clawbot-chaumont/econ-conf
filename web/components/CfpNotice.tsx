import Link from "next/link";
import { fmtDate, fmtDateRange } from "@/lib/format";
import { editionLifecycle, relativeDays } from "@/lib/edition-status";
import type { Edition, NextOpenCfp, PreviousEdition } from "@/lib/types";

/**
 * Call-for-Papers strip, shown on every edition.
 *
 * - A past edition (the conference already happened) shows a quiet "Past
 *   edition" note with its dates — never a CFP countdown.
 * - An open call (a future deadline in the series, or one that closed within
 *   the last three days) becomes a prominent editorial notice with an emerald
 *   left rule, the target edition, the deadline and a relative countdown.
 * - A CFP that closed but an event still ahead reports "Conference in …".
 * - Otherwise a single quiet line reports the unknown call.
 */
export function CfpNotice({
  edition,
  nextOpen,
  previous,
}: {
  edition: Edition;
  nextOpen: NextOpenCfp | null;
  previous: PreviousEdition | null;
}) {
  const viewingPast = nextOpen ? nextOpen.edition_id !== edition.edition_id : false;
  const lifecycle = editionLifecycle(edition);

  // Past editions: state plainly that it already happened; no CFP framing.
  if (lifecycle.kind === "past") {
    const when = edition.start_date
      ? fmtDateRange(edition.start_date, edition.end_date)
      : "a previous cycle";
    return (
      <p className="border-l-[3px] border-stone-line py-1 pl-3 text-sm text-muted">
        <span className="font-mono text-[11px] uppercase tracking-[0.14em] text-ink">
          Past edition{" "}
        </span>
        <span className="metric text-ink">
          {`This edition took place ${when}${
            [edition.city, edition.country].filter(Boolean).length
              ? ` in ${[edition.city, edition.country].filter(Boolean).join(", ")}`
              : ""
          }.`}
        </span>
        {edition.host_institution ? <span className="text-muted">{" "}Hosted by {edition.host_institution.trim()}.</span> : null}
      </p>
    );
  }

  if (nextOpen && nextOpen.cfp_deadline) {
    const days = nextOpen.days_left ?? 0;
    const closingSoon = days <= 3;
    const label =
      closingSoon && days <= 0
        ? "CALL FOR PAPERS · CLOSING"
        : closingSoon
          ? `CALL FOR PAPERS · ${days} DAY${days === 1 ? "" : "S"} LEFT`
          : "CALL FOR PAPERS OPEN";
    const cta = `View ${nextOpen.year} programme & details`;
    return (
      <section
        aria-label="Open call for papers"
        className="border-l-[3px] border-emerald-flag bg-emerald-flag-soft/60 px-4 py-3.5 sm:px-5"
      >
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div className="min-w-0">
            <p className="font-mono text-[11px] uppercase tracking-[0.16em] text-emerald-flag">{label}</p>
            <p className="mt-1 text-sm text-ink">
              <span className="font-medium">
                {nextOpen.year} edition{viewingPast ? ` (you are viewing ${edition.year})` : ""}
              </span>
              <span className="text-muted"> · deadline </span>
              <span className="metric">{fmtDate(nextOpen.cfp_deadline)}</span>
              <span className="text-muted"> · {countdownWords(days)}</span>
            </p>
          </div>
          <Link
            href={`/conference/${nextOpen.edition_id}`}
            className="shrink-0 rounded-md bg-navy px-3.5 py-2 text-sm font-medium text-white hover:bg-accent-strong"
          >
            {cta} ↗
          </Link>
        </div>
      </section>
    );
  }

  // CFP closed (or absent) but the conference is still ahead.
  if (lifecycle.kind === "conference-upcoming") {
    const when = edition.start_date
      ? fmtDateRange(edition.start_date, edition.end_date)
      : null;
    return (
      <p className="text-sm text-muted">
        <span className="font-mono text-[11px] uppercase tracking-[0.14em] text-terracotta">
          Call for papers{" "}
        </span>
        <span className="metric text-ink">
          Submissions closed
          {when ? ` — the conference takes place ${when}` : ""}
          {edition.start_date ? ` (in ${relativeDays(lifecycle.days)})` : ""}.
        </span>
      </p>
    );
  }

  // No dates on record: a neutral line, never the "historically announced…" text.
  return (
    <p className="text-sm text-muted">
      <span className="font-mono text-[11px] uppercase tracking-[0.14em] text-terracotta">
        Call for papers{" "}
      </span>
      <span className="metric text-ink">
        Dates to be announced.
        {previous?.cfp_deadline
          ? ` The ${previous.year} call closed ${fmtDate(previous.cfp_deadline)}.`
          : ""}
      </span>
    </p>
  );
}


function countdownWords(days: number): string {
  if (days < 0) return `closed ${Math.abs(days)} day${Math.abs(days) === 1 ? "" : "s"} ago`;
  if (days === 0) return "closes today";
  if (days === 1) return "1 day left";
  if (days < 14) return `${days} days left`;
  if (days < 60) return `${Math.round(days / 7)} weeks left`;
  return `${Math.round(days / 30)} months left`;
}
