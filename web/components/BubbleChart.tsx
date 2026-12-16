import Link from "next/link";
import type { ReactNode } from "react";
import { CountryFlag } from "@/components/CountryFlag";
import { InfoTip } from "@/components/InfoTip";

export type BubbleChartItem = {
  id: string;
  label: string;
  country?: string | null;
  /** Numeric magnitude driving bubble diameter. */
  value: number;
  /** Short text rendered inside the bubble (e.g. "24%" or "72"). */
  bubbleLabel: string;
  href?: string;
  tooltip?: string;
};

/**
 * Shared bubble chart used by both "Top presenting countries" and
 * "Top co-authoring institutions". Bubble diameter grows strongly with each
 * row's relative value so large and small entries read as clearly different
 * volumes, while the header/title geometry matches the ranked-list panels.
 */
export function BubbleChart({
  title,
  subtitle,
  metricLabel,
  items,
  maxItems = 10,
  empty = "No data.",
  info,
}: {
  title: string;
  subtitle: string;
  metricLabel?: string;
  items: BubbleChartItem[];
  maxItems?: number;
  empty?: string;
  /** Optional methodology popover content shown as an "i" beside the title. */
  info?: ReactNode;
}) {
  const visible = [...items]
    .filter((item) => item.value > 0)
    .sort((a, b) => b.value - a.value || a.label.localeCompare(b.label))
    .slice(0, maxItems);
  const maxValue = Math.max(1e-9, ...visible.map((item) => item.value));

  return (
    <div className="flex h-full flex-col">
      <div className="flex min-h-[2.25rem] items-start justify-between gap-3">
        <span className="relative inline-flex items-start gap-1.5">
          <h3 className="font-serif text-lg leading-[1.25] text-ink">{title}</h3>
          {info ? <InfoTip label={`About ${title}`}>{info}</InfoTip> : null}
        </span>
      </div>
      <div className="mt-1.5 flex items-baseline justify-between gap-3 border-b border-stone-line pb-2.5">
        <span className="font-mono text-[10px] uppercase tracking-[0.14em] text-muted">{subtitle}</span>
        {metricLabel ? (
          <span className="shrink-0 font-mono text-[10px] uppercase tracking-[0.14em] text-muted">
            {metricLabel}
          </span>
        ) : null}
      </div>

      {visible.length ? (
        <ol className="flex flex-wrap items-center justify-center gap-x-5 gap-y-5 px-1 py-6">
          {visible.map((item, index) => {
            const ratio = item.value / maxValue;
            // Wide 36px → 160px range with a sub-linear exponent so the
            // biggest entries dominate and smaller ones stay distinguishable.
            const diameter = Math.round(64 + 140 * Math.pow(ratio, 0.85));
            const compact = diameter < 90;
            const top = index === 0;

            const content = (
              <span
                className={`flex shrink-0 items-center justify-center rounded-full border text-center transition-colors ${
                  top
                    ? "border-navy bg-navy text-white group-hover:bg-accent-strong"
                    : "border-navy/20 bg-accent-soft text-navy group-hover:border-navy"
                }`}
                style={{ width: diameter, height: diameter }}
              >
                <span className="flex min-w-0 flex-col items-center justify-center gap-1 px-1.5">
                  <span
                    className={`metric font-medium leading-none ${
                      compact ? "text-xs" : diameter >= 140 ? "text-lg sm:text-xl" : "text-sm sm:text-base"
                    }`}
                  >
                    {item.bubbleLabel}
                  </span>
                  <span
                    className={`flex min-w-0 items-center justify-center gap-1 font-medium leading-tight ${
                      compact ? "text-[8px] sm:text-[9px]" : "text-[10px] sm:text-[11px]"
                    }`}
                  >
                    <CountryFlag country={item.country} width={12} />
                    <span className="line-clamp-3 min-w-0">{item.label}</span>
                  </span>
                </span>
              </span>
            );

            return (
              <li
                key={item.id}
                className="flex items-center"
                title={item.tooltip ?? item.label}
              >
                {item.href ? (
                  <Link prefetch={false} href={item.href} className="group flex items-center">
                    {content}
                  </Link>
                ) : (
                  <div className="group flex items-center">{content}</div>
                )}
              </li>
            );
          })}
        </ol>
      ) : (
        <p className="py-6 text-sm text-muted">{empty}</p>
      )}
    </div>
  );
}
