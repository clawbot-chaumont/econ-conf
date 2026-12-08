import { fmtDate } from "@/lib/format";

export function StatusBadge({
  status,
  verifiedAt,
}: {
  status: string | null | undefined;
  verifiedAt?: string | null;
}) {
  if (status === "confirmed") {
    return (
      <span
        title={verifiedAt ? `Verified ${fmtDate(verifiedAt)}` : "Verified against the official source"}
        className="inline-flex items-center whitespace-nowrap rounded-full bg-teal-soft px-2 py-0.5 text-xs font-medium text-teal"
      >
        Confirmed
      </span>
    );
  }
  if (status === "estimated") {
    return (
      <span
        title={
          verifiedAt
            ? `Estimated from last year's CFP (start date − 120 days), checked ${fmtDate(verifiedAt)}`
            : "Estimated from last year's CFP (start date − 120 days)"
        }
        className="inline-flex items-center whitespace-nowrap rounded-full bg-terracotta-soft px-2 py-0.5 text-xs font-medium text-terracotta"
      >
        Estimated
      </span>
    );
  }
  return (
    <span className="inline-flex items-center whitespace-nowrap rounded-full border border-stone-line px-2 py-0.5 text-xs text-muted">
      TBA
    </span>
  );
}
