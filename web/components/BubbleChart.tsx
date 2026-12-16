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
  compact = false,
}: {
  title: string;
  subtitle: string;
  metricLabel?: string;
  items: BubbleChartItem[];
  maxItems?: number;
  empty?: string;
  /** Optional methodology popover content shown as an "i" beside the title. */
  info?: ReactNode;
  /** Smaller bubbles on a no-wrap single row (for narrow side-by-side panels). */
  compact?: boolean;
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
        <ol
          className={
            compact
              ? "grid grid-cols-3 items-center justify-items-center gap-x-2 gap-y-4 px-0.5 py-5"
              : "flex flex-wrap items-center justify-center gap-x-5 gap-y-5 px-1 py-6"
          }
        >
          {visible.map((item, index) => {
            const ratio = item.value / maxValue;
            // Full size: 64px → 204px. Compact: each row has three equal cells
            // capped at 152px, and the bubble fills 78–100% of its cell with a
            // 1:1 aspect ratio — big enough to hold the institution name and
            // still guaranteed to stay on one line down to narrow screens.
            const diameter = Math.round(64 + 140 * Math.pow(ratio, 0.85));
            const compactPct = Math.round(78 + 22 * Math.pow(ratio, 0.5));
            const small = diameter < 90;
            const top = index === 0;

            const content = (
              <span
                className={`flex shrink-0 items-center justify-center rounded-full border text-center transition-colors ${
                  top
                    ? "border-navy bg-navy text-white group-hover:bg-accent-strong"
                    : "border-navy/20 bg-accent-soft text-navy group-hover:border-navy"
                }`}
                style={
                  compact
                    ? { width: `${compactPct}%`, aspectRatio: "1 / 1" }
                    : { width: diameter, height: diameter }
                }
              >
                <span className="flex min-w-0 flex-col items-center justify-center gap-1 px-1.5">
                  <span
                    className={`metric font-medium leading-none ${
                      compact
                        ? "text-sm sm:text-base"
                        : small
                          ? "text-xs"
                          : diameter >= 140
                            ? "text-lg sm:text-xl"
                            : "text-sm sm:text-base"
                    }`}
                  >
                    {item.bubbleLabel}
                  </span>
                  <span
                    className={`flex min-w-0 items-center justify-center gap-1 font-medium ${
                      compact
                        ? "text-[9px] leading-[1.15] sm:text-[10px]"
                        : small
                          ? "text-[8px] leading-[1.1]"
                          : "text-[10px] leading-tight sm:text-[11px]"
                    }`}
                  >
                    <CountryFlag country={item.country} width={compact ? 10 : 12} />
                    <span
                      className={`${compact ? "line-clamp-4" : "line-clamp-3"} min-w-0 break-words`}
                    >
                      {item.label}
                    </span>
                  </span>
                </span>
              </span>
            );

            return (
              <li
                key={item.id}
                className={
                  compact
                    ? "flex w-full max-w-[152px] items-center justify-center"
                    : "flex items-center"
                }
                title={item.tooltip ?? item.label}
              >
                {item.href ? (
                  <Link
                    prefetch={false}
                    href={item.href}
                    className={`group flex items-center ${compact ? "w-full justify-center" : ""}`}
                  >
                    {content}
                  </Link>
                ) : (
                  <div className={`group flex items-center ${compact ? "w-full justify-center" : ""}`}>
                    {content}
                  </div>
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
