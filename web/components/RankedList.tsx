import Link from "next/link";
import { CountryFlag } from "@/components/CountryFlag";
import type { RankedBarRow } from "@/components/RankedBars";

function Hairline({ value, max, tone }: { value: number; max: number; tone?: "navy" | "muted" }) {
  const width = max > 0 ? Math.max(value > 0 ? 2 : 0, Math.min(100, (value / max) * 100)) : 0;
  return (
    <div className="mt-1.5 h-[3px] w-full bg-stone-line" aria-hidden>
      <div
        className={tone === "muted" ? "h-full bg-muted" : "h-full bg-navy"}
        style={{ width: `${width}%` }}
      />
    </div>
  );
}

/**
 * Editorial ranked ledger: each row puts the name on the left and its value on
 * the right, with a full-width 3px bar underneath. The value sits above the
 * track so long institution names never crowd the numbers. Optional compare
 * row renders a second, muted bar.
 */
export function RankedList({
  rows,
  empty = "No data.",
}: {
  rows: RankedBarRow[];
  empty?: string;
}) {
  if (!rows.length) {
    return <p className="py-6 text-sm text-muted">{empty}</p>;
  }
  const max = Math.max(1, ...rows.map((row) => Math.max(Math.abs(row.barValue), row.barValueB ?? 0)));

  return (
    <ol className="divide-y divide-stone-line">
      {rows.map((row) => {
        const value = Math.abs(row.barValue);
        const body = (
          <div className="py-2 pr-1">
            <div
              className="flex items-baseline justify-between gap-4"
              title={row.sublabel ? `${row.label} · ${row.sublabel}` : row.label}
            >
              {row.labelFirst ? (
                <span className="flex min-w-0 items-center gap-1.5">
                  {row.country ? <CountryFlag country={row.country} width={14} className="self-center" /> : null}
                  <span className="truncate text-sm text-ink group-hover:text-navy">{row.label}</span>
                  {row.sublabel ? (
                    <span className="shrink-0 font-mono text-[10px] text-muted">({row.sublabel})</span>
                  ) : null}
                </span>
              ) : (
                <span className="flex min-w-0 items-center gap-1.5">
                  {row.country ? <CountryFlag country={row.country} width={14} className="self-center" /> : null}
                  <span className="truncate text-sm text-ink group-hover:text-navy">{row.label}</span>
                  {row.sublabel ? (
                    <span className="shrink-0 text-[11px] text-muted">{row.sublabel}</span>
                  ) : null}
                </span>
              )}
              <span className="shrink-0 pl-3 text-right text-xs text-muted tabular-nums">
                {row.rightLabel}
              </span>
            </div>
            <Hairline value={value} max={max} />
            {row.barValueB !== undefined ? (
              <>
                <Hairline value={row.barValueB} max={max} tone="muted" />
                {row.rightLabelB ? (
                  <p className="mt-0.5 text-right font-mono text-[10px] text-muted tabular-nums">
                    {row.rightLabelB}
                  </p>
                ) : null}
              </>
            ) : null}
          </div>
        );
        return (
          <li key={row.key}>
            {row.href ? (
              <Link prefetch={false} href={row.href} className="group block">
                {body}
              </Link>
            ) : (
              <div className="group">{body}</div>
            )}
          </li>
        );
      })}
    </ol>
  );
}
