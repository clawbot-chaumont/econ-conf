export function pct(value: number | null | undefined, digits = 1): string {
  if (value === null || value === undefined) return "–";
  return `${(value * 100).toFixed(digits)}%`;
}

export function fmtDate(value: string | null | undefined): string {
  if (!value) return "TBA";
  // Accept a bare date (YYYY-MM-DD) or a full ISO timestamp; normalise both to
  // UTC midnight so the day shown matches the source date.
  const day = value.slice(0, 10);
  const date = new Date(`${day}T00:00:00Z`);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleDateString("en-GB", {
    day: "2-digit",
    month: "short",
    year: "numeric",
    timeZone: "UTC",
  });
}

/**
 * Human date range for an event. Same month collapses to "20–21 May 2027";
 * same year to "30 Jun – 2 Jul 2027"; otherwise two full dates. Falls back to a
 * single day or "TBA" when an end date is absent.
 */
export function fmtDateRange(
  start: string | null | undefined,
  end: string | null | undefined,
): string {
  if (!start) return "TBA";
  if (!end || end.slice(0, 10) === start.slice(0, 10)) return fmtDate(start);
  const s = new Date(`${start.slice(0, 10)}T00:00:00Z`);
  const e = new Date(`${end.slice(0, 10)}T00:00:00Z`);
  if (Number.isNaN(s.getTime()) || Number.isNaN(e.getTime())) {
    return `${fmtDate(start)}–${fmtDate(end)}`;
  }
  const dayMonth = (d: Date) =>
    d.toLocaleDateString("en-GB", { day: "2-digit", month: "short", timeZone: "UTC" });
  const day = (d: Date) => d.toLocaleDateString("en-GB", { day: "2-digit", timeZone: "UTC" });
  const year = (d: Date) => d.toLocaleDateString("en-GB", { year: "numeric", timeZone: "UTC" });
  if (s.getUTCFullYear() === e.getUTCFullYear() && s.getUTCMonth() === e.getUTCMonth()) {
    return `${day(s)}–${dayMonth(e)} ${year(e)}`;
  }
  if (s.getUTCFullYear() === e.getUTCFullYear()) {
    return `${dayMonth(s)} – ${dayMonth(e)} ${year(e)}`;
  }
  return `${fmtDate(start)} – ${fmtDate(end)}`;
}

/**
 * Relative time in calendar words: "in 2 days", "in 3 weeks", "in 4 months".
 * Days up to a week, then weeks under ~10 weeks, then months — so a far-off
 * deadline reads "in 8 months" instead of "in 253 days".
 */
export function countdown(days: number | null | undefined): string {
  if (days === null || days === undefined) return "";
  const span = durationWords(Math.abs(days));
  return days < 0 ? `${span} ago` : `in ${span}`;
}

/** "1 day", "6 days", "3 weeks", "4 months" (absolute span, no preposition). */
export function durationWords(days: number): string {
  if (days <= 1) return "1 day";
  if (days <= 6) return `${days} days`;
  if (days < 70) {
    const weeks = Math.max(2, Math.round(days / 7));
    return `${weeks} weeks`;
  }
  const months = Math.max(3, Math.round(days / 30.44));
  return `${months} months`;
}

export function compact(number: number | null | undefined): string {
  return new Intl.NumberFormat("en", { notation: "compact" }).format(number ?? 0);
}

/**
 * Locale-formatted count with the right noun form: `plural(1, "paper")` → "1
 * paper", `plural(144, "paper")` → "144 papers". Pass an explicit plural for
 * irregular nouns (`plural(2, "series", "series")`). Keeps crawler-visible text
 * from reading "1 papers".
 */
export function plural(count: number, singular: string, pluralForm?: string): string {
  const word = count === 1 ? singular : pluralForm ?? `${singular}s`;
  return `${count.toLocaleString()} ${word}`;
}
