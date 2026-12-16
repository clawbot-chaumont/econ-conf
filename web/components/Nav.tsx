import Link from "next/link";

/** Primary sections. Shared with `BottomNav` so labels never drift apart. */
export const PRIMARY_LINKS = [
  { href: "/jel/", label: "Topics" },
  { href: "/institutions/", label: "Institutions" },
  { href: "/conferences/", label: "Conferences" },
  { href: "/newsletter/", label: "Newsletter" },
  { href: "/", label: "Search" },
] as const;

/** Desktop top-nav order: Search leads, then the section links. */
const TOP_LINKS = [
  PRIMARY_LINKS[4],
  PRIMARY_LINKS[0],
  PRIMARY_LINKS[1],
  PRIMARY_LINKS[2],
  PRIMARY_LINKS[3],
];

/**
 * Top bar with the primary sections. On phones the section links move to the
 * fixed `BottomNav` (thumb reach, platform convention) and the wordmark — with
 * its subtitle on the same line — stays here. The subtitle ellipsizes on the
 * narrowest screens so the header never wraps or overflows.
 */
export function Nav() {
  return (
    <header className="sticky top-0 z-20 border-b border-stone-line bg-canvas/90 pt-safe backdrop-blur">
      <div className="mx-auto flex w-full max-w-6xl items-baseline justify-between gap-y-2 px-4 py-3 sm:px-5 md:flex-wrap md:py-4">
        <Link prefetch={false} href="/" className="flex min-w-0 items-baseline gap-2">
          <span className="font-serif text-xl font-semibold tracking-tight text-ink">EconWIP</span>
          <span className="truncate font-mono text-[10px] uppercase tracking-[0.14em] text-muted">
            Economics Work in Progress
          </span>
        </Link>
        <nav aria-label="Primary" className="hidden items-center gap-x-5 text-sm text-muted md:flex">
          {TOP_LINKS.map((link) => (
            <Link prefetch={false} key={link.href} href={link.href} className="whitespace-nowrap hover:text-navy">
              {link.label}
            </Link>
          ))}
        </nav>
      </div>
    </header>
  );
}
