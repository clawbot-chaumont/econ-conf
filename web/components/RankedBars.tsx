import Link from "next/link";
import { CountryFlag } from "@/components/CountryFlag";

export type RankedBarRow = {
  key: string;
  label: string;
  /** Country name for a leading flag image (e.g. "France"); omitted when none. */
  country?: string | null;
  /** Secondary text shown after the label (e.g. the JEL field name). */
  sublabel?: string;
  /** Render the label as the prominent name and the sublabel in parentheses. */
  labelFirst?: boolean;
  href?: string;
  barValue: number;
  rightLabel: string;
  /** Optional second bar for institution comparison. */
  barValueB?: number;
  rightLabelB?: string;
};

export function RankedBars({
  rows,
  empty,
  labelA,
  labelB,
  unit = "papers",
}: {
  rows: RankedBarRow[];
  empty?: string;
  labelA?: string;
  labelB?: string;
  unit?: string;
}) {
  if (!rows.length) {
    return <p className="py-6 text-sm text-muted">{empty ?? "No data."}</p>;
  }
  const hasB = Boolean(labelB) && rows.some((row) => row.barValueB !== undefined);
  const max = Math.max(1, ...rows.map((row) => Math.max(row.barValue, row.barValueB ?? 0)));
  const width = (value: number) => `${Math.max(value > 0 ? 2 : 0, (value / max) * 100)}%`;

  return (
    <div>
      {hasB ? (
        <div className="mb-3 flex flex-wrap items-center gap-4 text-xs text-muted">
          <span className="inline-flex items-center gap-1.5">
            <span className="inline-block h-2 w-4 rounded-sm bg-navy" /> {labelA ?? "A"}
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="inline-block h-2 w-4 rounded-sm bg-terracotta" /> {labelB}
          </span>
          <span className="text-[11px]">bar length = {unit}</span>
        </div>
      ) : null}
      <ol className="space-y-2.5">
        {rows.map((row) => {
          const body = (
            <div className="group grid grid-cols-[minmax(0,1fr)_auto] items-center gap-3">
              <div className="min-w-0">
                <div
                  className="flex min-w-0 items-center gap-1.5"
                  title={row.sublabel ? `${row.label} · ${row.sublabel}` : row.label}
                >
                  {row.country ? <CountryFlag country={row.country} width={14} className="self-center" /> : null}
                  {row.labelFirst ? (
                    <>
                      <span className="min-w-0 flex-1 truncate text-sm text-ink">{row.label}</span>
                      {row.sublabel ? (
                        <span className="shrink-0 font-mono text-[11px] text-muted">({row.sublabel})</span>
                      ) : null}
                    </>
                  ) : (
                    <>
                      <span className="min-w-0 flex-1 truncate text-sm text-ink">{row.label}</span>
                      {row.sublabel ? (
                        <span className="min-w-0 truncate text-[11px] text-muted">{row.sublabel}</span>
                      ) : null}
                    </>
                  )}
                </div>
                <div className={`mt-1 ${hasB ? "space-y-1" : ""}`}>
                  <div className="h-2 overflow-hidden rounded-sm bg-track">
                    <div
                      className="h-full rounded-sm bg-navy transition group-hover:bg-accent-strong"
                      style={{ width: width(row.barValue) }}
                    />
                  </div>
                  {hasB ? (
                    <div className="h-2 overflow-hidden rounded-sm bg-track">
                      <div
                        className="h-full rounded-sm bg-terracotta transition group-hover:bg-terracotta-strong"
                        style={{ width: width(row.barValueB ?? 0) }}
                      />
                    </div>
                  ) : null}
                </div>
              </div>
              <div className="metric shrink-0 text-right text-xs text-muted">
                <div>{row.rightLabel}</div>
                {hasB ? <div className="text-terracotta">{row.rightLabelB ?? "0"}</div> : null}
              </div>
            </div>
          );
          return (
            <li key={row.key}>
              {row.href ? (
                <Link prefetch={false} href={row.href} scroll={false} className="block rounded px-1 py-0.5 hover:bg-row-hover">
                  {body}
                </Link>
              ) : (
                body
              )}
            </li>
          );
        })}
      </ol>
    </div>
  );
}
