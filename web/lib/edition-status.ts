/**
 * Edition lifecycle helper.
 *
 * Single source of truth for "where are we in this edition's cycle?" so the
 * series hub rows, the edition-page CFP block and the edition header all agree.
 *
 * Precedence, one label per edition:
 *   Past → CFP in… → Conference in… → Dates TBA
 *
 * "Past" means the conference already happened (end date, falling back to the
 * start date, is strictly before today). Day math runs at local wall-clock
 * midnight, mirroring CfpTimeline, so "Past" flips on the reader's calendar day
 * rather than at UTC midnight.
 */

const DAY = 86_400_000;

type DateInput = string | null | undefined;

export type EditionLifecycle =
  | { kind: "past"; endedOn: string | null }
  | { kind: "cfp-open"; days: number }
  | { kind: "conference-upcoming"; days: number }
  | { kind: "unknown" };

/** Local wall-clock midnight for "today", as a UTC-ms number. */
function todayMs(): number {
  const now = new Date();
  return Date.UTC(now.getFullYear(), now.getMonth(), now.getDate());
}

function dayMs(value: DateInput): number | null {
  if (!value) return null;
  const day = value.slice(0, 10);
  const t = new Date(`${day}T00:00:00Z`).getTime();
  return Number.isNaN(t) ? null : t;
}

/** Whole days from today to `value` (negative when in the past). */
function daysFromToday(value: DateInput, today: number): number | null {
  const t = dayMs(value);
  if (t === null) return null;
  return Math.round((t - today) / DAY);
}

/**
 * Classify an edition's lifecycle from its dates. `start_date`/`end_date` are
 * the event window; `cfp_deadline` is the submission close. Missing dates are
 * tolerated at every step.
 */
export function editionLifecycle(input: {
  start_date: DateInput;
  end_date: DateInput;
  cfp_deadline: DateInput;
}): EditionLifecycle {
  const today = todayMs();
  const eventEnd = dayMs(input.end_date) ?? dayMs(input.start_date);
  const start = dayMs(input.start_date);
  const cfp = dayMs(input.cfp_deadline);

  // 1. The conference is in the past (strictly before today; an event running
  //    today is not yet "past").
  if (eventEnd !== null && eventEnd < today) {
    return { kind: "past", endedOn: input.end_date ?? input.start_date ?? null };
  }

  // 2. A call whose deadline is today or later is the most useful fact.
  if (cfp !== null && cfp >= today) {
    return { kind: "cfp-open", days: Math.round((cfp - today) / DAY) };
  }

  // 3. CFP closed (or absent) but the event is still ahead.
  if (start !== null && start >= today) {
    return { kind: "conference-upcoming", days: Math.round((start - today) / DAY) };
  }

  // 4. No usable dates.
  return { kind: "unknown" };
}

/**
 * Compact relative wording shared by the hub chips and the CFP notice:
 * days up to two weeks, then weeks, then months.
 */
export function relativeDays(days: number): string {
  if (days <= 0) return "today";
  if (days === 1) return "tomorrow";
  if (days < 14) return `${days} days`;
  if (days < 60) return `${Math.round(days / 7)} weeks`;
  return `${Math.round(days / 30)} months`;
}

/** "in 15 days" / "today" / "tomorrow" — relative clause with its preposition. */
function inClause(days: number): string {
  if (days <= 0) return "today";
  if (days === 1) return "tomorrow";
  return `in ${relativeDays(days)}`;
}

export type LifecycleTone = "past" | "active" | "upcoming" | "muted";

export type EditionStatusLabel = {
  label: string;
  tone: LifecycleTone;
};

/** Human label + visual tone for a lifecycle, ready for a status chip. */
export function lifecycleLabel(lifecycle: EditionLifecycle): EditionStatusLabel {
  switch (lifecycle.kind) {
    case "past":
      return { label: "Past", tone: "past" };
    case "cfp-open":
      return { label: `CFP ${inClause(lifecycle.days)}`, tone: "active" };
    case "conference-upcoming":
      return { label: `Conference ${inClause(lifecycle.days)}`, tone: "upcoming" };
    default:
      return { label: "Dates TBA", tone: "muted" };
  }
}

/** True when the edition already took place. */
export function isPast(lifecycle: EditionLifecycle): lifecycle is { kind: "past"; endedOn: string | null } {
  return lifecycle.kind === "past";
}
