import { fmtDate } from "@/lib/format";
import type { Edition, PreviousEdition } from "@/lib/types";

type Milestone = {
  key: string;
  label: string;
  date: string | null;
  /** true when the date was inferred from the prior edition rather than sourced. */
  estimated: boolean;
  kind: "cfp" | "acceptance" | "registration" | "event";
};

const DAY = 86_400_000;

function parse(value: string | null | undefined): number | null {
  if (!value) return null;
  const t = new Date(`${value}T00:00:00Z`).getTime();
  return Number.isNaN(t) ? null : t;
}

function shiftDays(value: string | null | undefined, days: number): string | null {
  const base = parse(value);
  if (base === null) return null;
  return new Date(base + days * DAY).toISOString().slice(0, 10);
}

function offsetDays(target: string | null | undefined, anchor: string | null | undefined): number | null {
  const t = parse(target);
  const a = parse(anchor);
  if (t === null || a === null) return null;
  return Math.round((t - a) / DAY);
}

/**
 * Build the lifecycle milestones. Two regimes:
 *  - "announced": this edition's CFP is known → show this edition's dates,
 *    filling acceptance/registration from the previous edition's offsets.
 *  - "pending": the next CFP isn't announced → show the previous edition's
 *    four dates as the reference cycle.
 */
export function buildTimeline(
  edition: Edition,
  previous: PreviousEdition | null,
): { milestones: Milestone[]; regime: "announced" | "pending"; referenceYear: number } {
  // Only a *confirmed* CFP counts as "announced for this edition". An
  // estimated date means we projected it from the previous cycle, so it
  // belongs to the "next edition not announced yet" regime.
  const announcementKnown = edition.cfp_status === "confirmed";

  if (announcementKnown) {
    const acceptance =
      edition.acceptance_date ??
      shiftDays(edition.cfp_deadline, offsetDays(previous?.acceptance_date, previous?.cfp_deadline) ?? 0) ??
      null;
    const registration =
      edition.registration_deadline ??
      shiftDays(edition.cfp_deadline, offsetDays(previous?.registration_deadline, previous?.cfp_deadline) ?? 0) ??
      null;
    const milestones: Milestone[] = [
      { key: "cfp", label: "CFP deadline", date: edition.cfp_deadline, estimated: edition.cfp_status === "estimated", kind: "cfp" },
      { key: "acceptance", label: "Acceptance", date: acceptance, estimated: !edition.acceptance_date && !!acceptance, kind: "acceptance" },
      { key: "registration", label: "Registration", date: registration, estimated: !edition.registration_deadline && !!registration, kind: "registration" },
      { key: "event", label: "Conference", date: edition.start_date, estimated: false, kind: "event" },
    ];
    return { milestones, regime: "announced", referenceYear: edition.year };
  }

  // No announced CFP for this edition: fall back to the previous edition for
  // the CFP/event anchors, but keep any *researched* dates for this edition.
  if (previous) {
    const milestones: Milestone[] = [
      {
        key: "cfp",
        label: "CFP deadline",
        date: previous.cfp_deadline,
        estimated: previous.cfp_status === "estimated",
        kind: "cfp",
      },
      {
        key: "acceptance",
        label: "Acceptance",
        // This edition's own date wins; otherwise the previous cycle's.
        date: edition.acceptance_date ?? previous.acceptance_date,
        estimated: !edition.acceptance_date && !!previous.acceptance_date,
        kind: "acceptance",
      },
      {
        key: "registration",
        label: "Registration",
        date: edition.registration_deadline ?? previous.registration_deadline,
        estimated: !edition.registration_deadline && !!previous.registration_deadline,
        kind: "registration",
      },
      {
        key: "event",
        label: "Conference",
        // This edition's own event date is always known and preferred.
        date: edition.start_date ?? previous.start_date,
        estimated: false,
        kind: "event",
      },
    ];
    return { milestones, regime: "pending", referenceYear: previous.year };
  }

  // Neither announced nor a prior edition on file.
  const milestones: Milestone[] = [
    { key: "cfp", label: "CFP deadline", date: edition.cfp_deadline, estimated: edition.cfp_status === "estimated", kind: "cfp" },
    { key: "acceptance", label: "Acceptance", date: edition.acceptance_date, estimated: false, kind: "acceptance" },
    { key: "registration", label: "Registration", date: edition.registration_deadline, estimated: false, kind: "registration" },
    { key: "event", label: "Conference", date: edition.start_date, estimated: false, kind: "event" },
  ];
  return { milestones, regime: "pending", referenceYear: edition.year };
}

/**
 * Keep only milestones that fall on or before the conference itself. A prior
 * cycle's CFP or a stray later date would otherwise stretch the track past the
 * event; anything after the event start is dropped from the event window.
 */
function withinWindow(milestones: Milestone[]): Milestone[] {
  const eventStart = milestones.find((m) => m.kind === "event")?.date;
  const cutoff = parse(eventStart);
  if (cutoff === null) return milestones;
  return milestones.filter((m) => {
    const t = parse(m.date);
    return t === null || t <= cutoff;
  });
}

/** Local wall-clock midnight so "past" means past for the reader, not UTC. */
function today(): number {
  const now = new Date();
  return Date.UTC(now.getFullYear(), now.getMonth(), now.getDate());
}

function relative(days: number): string {
  if (days === 0) return "Today";
  if (days === 1) return "Tomorrow";
  return `In ${days} days`;
}

/** Earliest known milestone still ahead of `now`; null when all have passed. */
function nextKey(known: (Milestone & { t: number })[], now: number): string | null {
  return known.find((m) => m.t >= now)?.key ?? null;
}

type State = "past" | "next" | "future";

export function CfpTimeline({ edition, previous }: { edition: Edition; previous: PreviousEdition | null }) {
  const built = buildTimeline(edition, previous);
  const { regime, referenceYear } = built;
  const milestones = withinWindow(built.milestones);
  const known = milestones
    .map((m) => ({ ...m, t: parse(m.date) }))
    .filter((m): m is Milestone & { t: number } => m.t !== null)
    .sort((a, b) => a.t - b.t);
  const hasAny = known.length > 0;

  const isPending = regime === "pending";
  const now = today();
  const upcoming = nextKey(known, now);

  /** How far along the track the "today" marker sits, by calendar distance. */
  const progress =
    known.length > 1
      ? Math.min(1, Math.max(0, (now - known[0].t) / (known[known.length - 1].t - known[0].t)))
      : 0;

  const stateOf = (key: string, t: number): State =>
    t < now ? "past" : key === upcoming ? "next" : "future";

  return (
    <section aria-labelledby="timeline-heading">
      {/* Two-row header mirrors the "Similar conferences" column so the first
          milestone and first conference sit on the same baseline. */}
      <div>
        <div className="flex min-h-[1.75rem] items-center">
          <h2 id="timeline-heading" className="font-serif text-lg leading-[1.5] text-ink">
            Event timeline
          </h2>
        </div>
        <p className="mt-0.5 font-mono text-[10px] uppercase leading-snug tracking-[0.14em] text-muted">
          {isPending
            ? `Next CFP not announced — showing the ${referenceYear} cycle`
            : `${referenceYear} cycle · submission to conference`}
        </p>
      </div>

      {!hasAny ? (
        <p className="mt-4 text-sm text-muted">
          No dates on record yet.{" "}
          <a href={edition.website_url ?? edition.program_url ?? "#"} className="text-navy hover:underline">
            Check the conference site
          </a>
          .
        </p>
      ) : (
        /* Constrained to reading width so each label and its date stay paired
           instead of drifting to opposite ends of a wide column. Each row is a
           two-column grid: a fixed rail gutter (dot + connector) and the content
           column, so the track can never overlap the label text. */
        <div className="mt-5 max-w-xl rounded-lg border border-stone-line bg-paper">
          <ol className="py-1">
            {known.map((m, i) => {
              const state = stateOf(m.key, m.t);
              const isFirst = i === 0;
              const isLast = i === known.length - 1;

              return (
                <li
                  key={m.key}
                  aria-current={state === "next" ? "step" : undefined}
                  className="relative grid grid-cols-[2.5rem_minmax(0,1fr)] items-stretch"
                >
                  {/* Rail gutter: a real grid cell (column 1) so the content cell
                      is placed in column 2 and can never overlap the track. The
                      row gap lives in the content cell's own padding (not the
                      <li>'s), so the rail cell spans the full pitch and the line
                      runs cleanly from this dot to the next. */}
                  <div aria-hidden className="relative">
                    {!isLast ? (
                      <span className="absolute left-1/2 top-[1.1875rem] -bottom-[1.25rem] w-px -translate-x-1/2 bg-stone-line" />
                    ) : null}
                    <span
                      className={`absolute left-1/2 top-[0.9375rem] z-10 flex h-2.5 w-2.5 -translate-x-1/2 items-center justify-center rounded-full ${
                        state === "past"
                          ? "bg-stone-line"
                          : state === "next"
                            ? "bg-terracotta ring-4 ring-terracotta-soft"
                            : "border-2 border-muted/60 bg-paper"
                      }`}
                    />
                  </div>

                  <div
                    className={`flex items-baseline justify-between gap-4 py-2.5 pr-4 ${
                      isLast ? "" : "pb-6"
                    } ${isFirst ? "" : "border-t border-stone-line"} ${
                      state === "past" ? "opacity-60" : ""
                    }`}
                  >
                    <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
                      <span className="text-sm font-medium text-ink">{m.label}</span>
                      {m.estimated ? (
                        <span className="rounded-full bg-terracotta-soft px-1.5 py-0.5 text-[10px] text-terracotta">
                          est.
                        </span>
                      ) : null}
                      {state === "next" ? (
                        <span className="rounded-full bg-terracotta-soft px-1.5 py-0.5 font-mono text-[10px] uppercase leading-none tracking-[0.08em] text-terracotta-strong">
                          {relative(Math.round((m.t - now) / DAY))}
                        </span>
                      ) : null}
                    </div>
                    <span className="metric shrink-0 whitespace-nowrap text-sm text-ink">{fmtDate(m.date)}</span>
                  </div>
                </li>
              );
            })}
          </ol>

          {known.length > 1 ? (
            <div className="flex items-center gap-1.5 border-t border-stone-line px-4 py-2">
              <span aria-hidden className="h-2 w-px bg-terracotta" />
              <span className="font-mono text-[10px] uppercase tracking-[0.14em] text-muted">
                Today · {Math.round(progress * 100)}% through the cycle
              </span>
            </div>
          ) : null}
        </div>
      )}
    </section>
  );
}
