import Link from "next/link";
import { fmtDate } from "@/lib/format";
import type { Edition, NextOpenCfp, PreviousEdition } from "@/lib/types";

/**
 * Call-for-Papers strip, shown on every edition.
 *
 * - An open call (a future deadline in the series, or one that closed within
 *   the last three days) becomes a prominent editorial notice with an emerald
 *   left rule, the target edition, the deadline and a relative countdown.
 * - Otherwise a single quiet metadata line reports the closed or unknown CFP.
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

  // No open CFP: a single quiet line, never a large empty box.
  const closed = edition.cfp_deadline && edition.cfp_status !== "tba" ? edition.cfp_deadline : null;
  const text = closed
    ? `${edition.year} CFP closed ${fmtDate(closed)}`
    : previous?.cfp_deadline
      ? `Next CFP: TBA — the ${previous.year} call closed ${fmtDate(previous.cfp_deadline)}`
      : "Next CFP: TBA — historically announced in the months before the event";

  return (
    <p className="text-sm text-muted">
      <span className="font-mono text-[11px] uppercase tracking-[0.14em] text-terracotta">
        Call for papers{" "}
      </span>
      <span className="metric text-ink">{text}</span>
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
