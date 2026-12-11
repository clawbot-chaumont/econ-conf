import { editionLifecycle, lifecycleLabel, type LifecycleTone } from "@/lib/edition-status";

const TONE_CLASSES: Record<LifecycleTone, string> = {
  past: "border border-stone-line bg-shelf text-muted",
  active: "bg-emerald-flag-soft text-emerald-flag",
  upcoming: "bg-terracotta-soft text-terracotta",
  muted: "border border-stone-line text-muted",
};

/**
 * Compact lifecycle status chip for an edition: "Past", "CFP in 15 days",
 * "Conference in 2 months" or "Dates TBA". Single source of truth for the
 * series hub rows and the edition header so both read the same.
 */
export function LifecycleChip({
  edition,
  className = "",
}: {
  edition: { start_date: string | null; end_date: string | null; cfp_deadline: string | null };
  className?: string;
}) {
  const { label, tone } = lifecycleLabel(editionLifecycle(edition));
  return (
    <span
      className={`inline-flex items-center whitespace-nowrap rounded-full px-2 py-0.5 text-xs font-medium ${TONE_CLASSES[tone]} ${className}`}
    >
      {label}
    </span>
  );
}
