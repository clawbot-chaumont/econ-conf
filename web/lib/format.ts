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

export function countdown(days: number | null | undefined): string {
  if (days === null || days === undefined) return "";
  if (days < 0) return `${Math.abs(days)} days ago`;
  if (days === 0) return "today";
  if (days === 1) return "tomorrow";
  return `in ${days} days`;
}

export function compact(number: number | null | undefined): string {
  return new Intl.NumberFormat("en", { notation: "compact" }).format(number ?? 0);
}
