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

const DOT: Record<Milestone["kind"], string> = {
  cfp: "bg-terracotta",
  acceptance: "bg-navy",
  registration: "bg-teal",
  event: "bg-ink",
};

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

  return (
    <section aria-labelledby="timeline-heading" className="space-y-4">
      {/* Two-row header mirrors the "Similar conferences" column so the first
          milestone and first conference sit on the same baseline. */}
      <div className="mb-0">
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
        <p className="text-sm text-muted">
          No dates on record yet.{" "}
          <a href={edition.website_url ?? edition.program_url ?? "#"} className="text-navy hover:underline">
            Check the conference site
          </a>
          .
        </p>
      ) : (
        <ol className="relative flex flex-col gap-0 border-l border-stone-line pl-0">
          {known.map((m) => (
            <li key={m.key} className="relative flex gap-4 pb-5 last:pb-0">
              <span className="absolute -left-[5px] top-1.5 flex h-2.5 w-2.5 items-center justify-center">
                <span
                  className={`h-2.5 w-2.5 rounded-full ring-4 ring-paper ${DOT[m.kind]} ${m.estimated ? "opacity-60" : ""}`}
                />
              </span>
              <div className="flex w-full flex-wrap items-baseline justify-between gap-x-4 gap-y-0.5 pl-3">
                <div className="flex items-center gap-2">
                  <span className="text-sm font-medium text-ink">{m.label}</span>
                  {m.estimated ? (
                    <span className="rounded-full bg-terracotta-soft px-1.5 py-0.5 text-[10px] text-terracotta">
                      estimated
                    </span>
                  ) : null}
                </div>
                <span className="metric text-sm text-ink">{fmtDate(m.date)}</span>
              </div>
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}
