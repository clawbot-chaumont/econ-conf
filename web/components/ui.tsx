import Link from "next/link";

/**
 * Editorial UI primitives — the single source of the EconWIP visual language.
 * Every page composes from these so the broadsheet identity stays uniform.
 * See DESIGN.md at the repository root for the full specification.
 */

/* ----------------------------------------------------------------------------
 * Typography
 * ------------------------------------------------------------------------- */

/** Small uppercase tracked kicker used above a page or section title. */
export function Kicker({ children, tone = "terracotta" }: { children: React.ReactNode; tone?: "terracotta" | "muted" }) {
  return (
    <p
      className={`font-mono text-[11px] uppercase tracking-[0.18em] ${
        tone === "terracotta" ? "text-terracotta" : "text-muted"
      }`}
    >
      {children}
    </p>
  );
}

/** Serif page title. */
export function PageHeader({
  kicker,
  title,
  description,
  aside,
  children,
}: {
  kicker?: React.ReactNode;
  title: React.ReactNode;
  description?: React.ReactNode;
  aside?: React.ReactNode;
  children?: React.ReactNode;
}) {
  return (
    <header className="space-y-3">
      {kicker ? <Kicker>{kicker}</Kicker> : null}
      <div className="flex flex-wrap items-end justify-between gap-x-6 gap-y-2">
        <h1 className="font-serif text-4xl leading-tight text-ink sm:text-5xl">{title}</h1>
        {aside}
      </div>
      {description ? (
        <p className="max-w-2xl text-sm leading-relaxed text-muted">{description}</p>
      ) : null}
      {children}
    </header>
  );
}

/** Hairline-separated section head: serif title left, mono meta right. */
export function SectionHead({
  title,
  meta,
  description,
  id,
}: {
  title: React.ReactNode;
  meta?: React.ReactNode;
  description?: React.ReactNode;
  id?: string;
}) {
  return (
    <div className="mb-4">
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <h2 id={id} className="font-serif text-xl text-ink">
          {title}
        </h2>
        {meta ? (
          <span className="font-mono text-[10px] uppercase tracking-[0.14em] text-muted">{meta}</span>
        ) : null}
      </div>
      {description ? <p className="mt-1 max-w-prose text-sm text-muted">{description}</p> : null}
    </div>
  );
}

/** Monospace metadata line (dates, counts, codes). */
export function Meta({ children, className = "" }: { children: React.ReactNode; className?: string }) {
  return <span className={`font-mono text-xs text-muted tabular-nums ${className}`}>{children}</span>;
}

/** Breadcrumb: Home / Section / Current. */
export function Breadcrumb({ items }: { items: { label: string; href?: string }[] }) {
  return (
    <nav aria-label="Breadcrumb" className="font-mono text-[11px] uppercase tracking-[0.12em] text-muted">
      {items.map((item, index) => (
        <span key={`${item.label}-${index}`}>
          {index > 0 ? <span aria-hidden className="px-1.5 text-stone-400">/</span> : null}
          {item.href ? (
            <Link prefetch={false} href={item.href} className="hover:text-navy">
              {item.label}
            </Link>
          ) : (
            <span className="text-ink">{item.label}</span>
          )}
        </span>
      ))}
    </nav>
  );
}

/* ----------------------------------------------------------------------------
 * Surfaces & controls
 * ------------------------------------------------------------------------- */

/** Wraps a table or ledger in a crisp white sheet with a single hairline border. */
export function Sheet({ children, className = "" }: { children: React.ReactNode; className?: string }) {
  return <div className={`overflow-hidden rounded-lg border border-stone-line bg-paper ${className}`}>{children}</div>;
}

/** Neutral card on paper, hairline border — no shadows, no heavy rounding. */
export function Card({ children, className = "" }: { children: React.ReactNode; className?: string }) {
  return <div className={`rounded-lg border border-stone-line bg-paper p-5 ${className}`}>{children}</div>;
}

/** Accent strip for priority notices (CFP open = emerald, alerts = amber). */
export function Notice({
  children,
  tone = "emerald",
  className = "",
}: {
  children: React.ReactNode;
  tone?: "emerald" | "amber";
  className?: string;
}) {
  const border = tone === "emerald" ? "border-emerald-flag" : "border-terracotta";
  const bg = tone === "emerald" ? "bg-emerald-flag-soft/60" : "bg-terracotta-soft/50";
  return <section className={`border-l-[3px] ${border} ${bg} px-4 py-3.5 sm:px-5 ${className}`}>{children}</section>;
}

const BUTTON = {
  primary: "bg-navy text-white hover:bg-accent-strong",
  ghost: "border border-stone-line bg-paper text-ink hover:border-navy hover:text-navy",
  quiet: "text-navy hover:underline",
} as const;

export function Button({
  href,
  children,
  variant = "primary",
  className = "",
  type = "button",
  ...rest
}: {
  href?: string;
  children: React.ReactNode;
  variant?: keyof typeof BUTTON;
  className?: string;
  title?: string;
  /** Native button type when rendered without `href` (default "button"). */
  type?: "button" | "submit" | "reset";
}) {
  const cls =
    variant === "quiet"
      ? `text-sm ${BUTTON.quiet} ${className}`
      : `inline-flex items-center justify-center rounded-md px-3.5 py-2 text-sm font-medium transition ${
          variant === "primary" ? BUTTON.primary : `border ${BUTTON.ghost}`
        } ${className}`;
  if (href) {
    const external = href.startsWith("http");
    return (
      <Link prefetch={false}
        href={href}
        className={cls}
        title={rest.title}
        {...(external ? { target: "_blank", rel: "noreferrer" } : {})}
      >
        {children}
      </Link>
    );
  }
  return (
    <button type={type} className={cls} title={rest.title}>
      {children}
    </button>
  );
}

export const inputClass =
  "w-full rounded-md border border-stone-line bg-paper px-3 py-2 text-sm text-ink outline-none placeholder:text-slate-400 focus:border-navy";

export const selectClass =
  "rounded-md border border-stone-line bg-paper px-2.5 py-1.5 text-xs text-ink outline-none focus:border-navy";

/** Segmented control: framed mono tabs; the active tab is navy. */
export function Segmented<T extends string>({
  options,
  value,
  onChange,
  renderHref,
}: {
  options: { value: T; label: string; title?: string }[];
  value: T;
  onChange?: (next: T) => void;
  renderHref?: (next: T) => string;
}) {
  return (
    <div
      className="flex rounded-md border border-stone-line bg-paper p-0.5 text-xs"
      role={renderHref ? "group" : "tablist"}
    >
      {options.map((option) => {
        const active = option.value === value;
        const cls = `rounded px-2.5 py-1 transition ${
          active ? "bg-navy text-white" : "text-muted hover:text-navy"
        }`;
        return renderHref ? (
          <Link prefetch={false}
            key={option.value}
            href={renderHref(option.value)}
            scroll={false}
            aria-current={active ? "page" : undefined}
            className={cls}
            title={option.title}
          >
            {option.label}
          </Link>
        ) : (
          <button
            key={option.value}
            type="button"
            role="tab"
            aria-selected={active}
            onClick={() => onChange?.(option.value)}
            className={cls}
            title={option.title}
          >
            {option.label}
          </button>
        );
      })}
    </div>
  );
}

/** Inline "chip" link used for drill-down codes and tags. */
export function Chip({
  href,
  children,
  active = false,
  title,
  scroll = false,
}: {
  href?: string;
  children: React.ReactNode;
  active?: boolean;
  title?: string;
  scroll?: boolean;
}) {
  const cls = `inline-flex items-center gap-1.5 rounded-sm border px-2 py-1 text-xs transition ${
    active
      ? "border-navy bg-navy text-white"
      : "border-stone-line bg-paper text-ink hover:border-navy hover:text-navy"
  }`;
  if (href) {
    return (
      <Link prefetch={false} href={href} className={cls} title={title} aria-current={active ? "page" : undefined} scroll={scroll}>
        {children}
      </Link>
    );
  }
  return <span className={cls} title={title}>{children}</span>;
}

/* ----------------------------------------------------------------------------
 * Data display
 * ------------------------------------------------------------------------- */

/** Thin calibrated bar: 3px track (no rounding) with a navy fill. */
export function HairlineBar({
  value,
  max,
  tone = "navy",
  className = "",
}: {
  value: number;
  max: number;
  tone?: "navy" | "terracotta" | "emerald" | "muted";
  className?: string;
}) {
  const width = max > 0 ? Math.max(value > 0 ? 2 : 0, (value / max) * 100) : 0;
  const fill =
    tone === "terracotta"
      ? "bg-terracotta"
      : tone === "emerald"
        ? "bg-emerald-flag"
        : tone === "muted"
          ? "bg-muted"
          : "bg-navy";
  return (
    <div className={`h-[3px] w-full bg-stone-line ${className}`} aria-hidden>
      <div className={`h-full ${fill}`} style={{ width: `${width}%` }} />
    </div>
  );
}

export type StatItem = { label: string; value: string; hint?: string; href?: string };

/** Compact inline stat ribbon (kicker + big tabular numeral), centered like the JEL metric strip. */
export function StatRibbon({ items }: { items: StatItem[] }) {
  const columns = Math.min(items.length, 4);
  const columnClass =
    columns === 2 ? "grid-cols-2" : columns === 3 ? "sm:grid-cols-3" : "sm:grid-cols-4";
  return (
    <dl
      className={`grid grid-cols-2 border-y border-stone-line ${columnClass} sm:divide-x sm:divide-stone-line`}
    >
      {items.map((item) => {
        const body = (
          <>
            <dt className="font-mono text-[10px] uppercase leading-tight tracking-[0.1em] text-muted sm:tracking-[0.16em]">{item.label}</dt>
            <dd className="metric mt-1 text-3xl leading-none text-ink tabular-nums">
              {item.value}
              {item.hint ? (
                <span className="ml-1.5 align-baseline text-xs font-normal text-muted">{item.hint}</span>
              ) : null}
            </dd>
          </>
        );
        return (
          <div key={item.label} className="px-2 py-4 text-center">
            {item.href ? (
              <Link prefetch={false} href={item.href} className="block hover:text-navy">
                {body}
              </Link>
            ) : (
              body
            )}
          </div>
        );
      })}
    </dl>
  );
}

/** Page footer: back link (left) and optional trailing link (right). */
export function PageFooter({ back, trailing }: { back?: { href: string; label: string }; trailing?: React.ReactNode }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 border-t border-stone-line pt-5 text-sm">
      {back ? (
        <Link prefetch={false} href={back.href} className="text-navy hover:underline">
          {back.label}
        </Link>
      ) : (
        <span />
      )}
      {trailing}
    </div>
  );
}
