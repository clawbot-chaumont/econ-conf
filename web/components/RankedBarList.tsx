import Link from "next/link";
import type { ReactNode } from "react";
import { CountryFlag } from "@/components/CountryFlag";

export type RankedBarItem = {
  id: string;
  label: string;
  /** Short mono badge shown before the label (e.g. a JEL code `G`). */
  code?: string;
  /** Country name for a leading flag image (e.g. "France"); omitted when none. */
  country?: string | null;
  /** Numeric magnitude that drives the bar length. */
  value: number;
  /** Pre-formatted value shown on the right, e.g. "8 (15.1%)". */
  formattedValue: string;
  /** Full text for the native tooltip; falls back to the label. */
  tooltip?: string;
  /** Optional link target; renders the row as a clickable block. */
  href?: string;
  /** Optional peer-institution value drawn as a second terracotta bar. */
  compare?: { value: number; formattedValue: string };
};

export type RankedBarListScale = "max" | "percent";

/**
 * One editorial ranked-list panel: serif title, mono micro-label row, then a
 * ledger of rows (label + full-width bar + right-aligned value).
 *
 * The two-row header uses a fixed line-height and `min-h` so that a wrapping
 * title never pushes Item 1 out of sync with a sibling panel laid out beside
 * it. Row geometry (padding, label line-height, bar height, gap) is fixed for
 * the same reason — both panels share identical rows regardless of content.
 */
export function RankedBarList({
  title,
  subtitle,
  metricLabel,
  items,
  scaleMode = "max",
  maxItems = 10,
  empty = "No data.",
  headerAction,
  compareLabel,
  primaryLabel,
}: {
  title: string;
  subtitle: string;
  metricLabel?: string;
  items: RankedBarItem[];
  scaleMode?: RankedBarListScale;
  maxItems?: number;
  empty?: string;
  /** Optional control placed in the title row (e.g. a filter chip). */
  headerAction?: ReactNode;
  /** Name of the peer institution; enables the compare legend + second bars. */
  compareLabel?: string;
  /** Name of this institution, shown beside the navy swatch in the legend. */
  primaryLabel?: string;
}) {
  const visible = items.slice(0, maxItems);
  const hasCompare = Boolean(compareLabel) && visible.some((item) => item.compare);
  const maxValue = Math.max(
    1,
    ...visible.map((item) => Math.max(Math.abs(item.value), Math.abs(item.compare?.value ?? 0))),
  );

  const width = (value: number): string => {
    const magnitude = Math.abs(value);
    if (magnitude <= 0) return "0%";
    const raw = scaleMode === "percent" ? magnitude : (magnitude / maxValue) * 100;
    // Keep a visible sliver for tiny non-zero values so 1.9% still reads.
    return `${Math.max(1.5, Math.min(100, raw))}%`;
  };

  return (
    <div className="flex h-full flex-col">
      {/* Row 1 — serif title (fixed line-height + min-h keeps panels in sync). */}
      <div className="flex min-h-[2.25rem] items-start justify-between gap-3">
        <h3 className="font-serif text-lg leading-[1.25] text-ink">{title}</h3>
        {headerAction ? <div className="shrink-0 leading-[1.25]">{headerAction}</div> : null}
      </div>

      {/* Row 2 — mono micro-labels, then a uniform hairline + spacing. */}
      <div className="mt-1.5 flex items-baseline justify-between gap-3 border-b border-stone-line pb-2.5">
        <span className="font-mono text-[10px] uppercase tracking-[0.14em] text-muted">
          {subtitle}
        </span>
        {metricLabel ? (
          <span className="shrink-0 font-mono text-[10px] uppercase tracking-[0.14em] text-muted">
            {metricLabel}
          </span>
        ) : null}
      </div>

      {/* Row 3 — compare legend (only when a peer institution is supplied). */}
      {hasCompare ? (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 pt-2 font-mono text-[10px] uppercase tracking-[0.14em] text-muted">
          <span className="inline-flex items-center gap-1.5">
            <span className="inline-block h-2 w-3 rounded-sm bg-navy" aria-hidden />
            <span className="truncate">{primaryLabel ?? "This institution"}</span>
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="inline-block h-2 w-3 rounded-sm bg-terracotta" aria-hidden />
            <span className="truncate">{compareLabel}</span>
          </span>
        </div>
      ) : null}

      {visible.length ? (
        <ol className="pt-1">
          {visible.map((item) => {
            const numeric = (
              <span className="metric shrink-0 text-right text-xs text-muted">
                {item.formattedValue}
                {hasCompare ? (
                  <span className="mt-0.5 block text-[10px] text-terracotta">
                    {item.compare?.formattedValue ?? "0"}
                  </span>
                ) : null}
              </span>
            );
            const content = (
              <>
                <div className="grid grid-cols-[minmax(0,1fr)_auto] items-baseline gap-x-3">
                  <div className="flex min-w-0 items-center gap-2">
                    {item.country ? (
                      <CountryFlag country={item.country} width={16} className="self-center" />
                    ) : null}
                    {item.code ? (
                      <>
                        {/* Literal space after the mono code so crawlers and
                            screen readers read "G2 Financial Markets", not
                            "G2Financial Markets" (a CSS gap is not text). */}
                        <span className="shrink-0 font-mono text-[10px] text-muted">{item.code}</span>{" "}
                        <span className="min-w-0 truncate text-sm leading-5 text-ink group-hover:text-navy">
                          {item.label}
                        </span>
                      </>
                    ) : (
                      <span className="min-w-0 truncate text-sm leading-5 text-ink group-hover:text-navy">
                        {item.label}
                      </span>
                    )}
                  </div>
                  {numeric}
                </div>
                <div
                  className="mt-1.5 h-[4px] w-full overflow-hidden rounded-[1px] bg-track"
                  aria-hidden
                >
                  <div
                    className="h-full bg-navy transition-colors group-hover:bg-accent-strong"
                    style={{ width: width(item.value) }}
                  />
                </div>
                {hasCompare ? (
                  <div
                    className="mt-[3px] h-[4px] w-full overflow-hidden rounded-[1px] bg-track"
                    aria-hidden
                  >
                    <div
                      className="h-full bg-terracotta transition-colors group-hover:bg-terracotta-strong"
                      style={{ width: width(item.compare?.value ?? 0) }}
                    />
                  </div>
                ) : null}
              </>
            );
            const tooltip = item.tooltip ?? item.label;

            return (
              <li key={item.id} className="py-2">
                {item.href ? (
                  <Link prefetch={false}
                    rel={item.href.includes("?") ? "nofollow" : undefined}
                    href={item.href}
                    title={tooltip}
                    className="group block rounded-sm"
                  >
                    {content}
                  </Link>
                ) : (
                  <div className="group" title={tooltip}>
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

/**
 * Two-column editorial layout that hosts two side-by-side ranked lists. On
 * desktop the columns sit in a `1fr 1fr` grid separated by a vertical hairline;
 * on narrow screens they stack with a horizontal rule between them.
 */
export function FocusGrid({
  left,
  right,
  className = "",
}: {
  left: ReactNode;
  right: ReactNode;
  className?: string;
}) {
  return (
    <section
      className={`grid grid-cols-1 gap-x-10 gap-y-8 border-t border-stone-line pt-8 lg:grid-cols-2 lg:gap-y-0 lg:divide-x lg:divide-stone-line ${className}`}
    >
      <div className="lg:pr-8">{left}</div>
      <div className="border-t border-stone-line pt-8 lg:border-t-0 lg:pl-8 lg:pt-0">{right}</div>
    </section>
  );
}
