import Link from "next/link";

const links = [
  { href: "/jel", label: "Research fields" },
  { href: "/institutions", label: "Institutions" },
  { href: "/conferences", label: "Conferences" },
  { href: "/#deadlines", label: "Deadlines" },
  { href: "/submit", label: "Submit a conference" },
];

export function Nav() {
  return (
    <header className="sticky top-0 z-20 border-b border-stone-line bg-canvas/90 backdrop-blur">
      <div className="mx-auto flex w-full max-w-6xl flex-wrap items-baseline justify-between gap-y-2 px-5 py-4">
        <Link href="/" className="flex items-baseline gap-2">
          <span className="font-serif text-xl font-semibold tracking-tight text-ink">EconWIP</span>
          <span className="hidden font-mono text-[10px] uppercase tracking-[0.14em] text-muted sm:inline">
            Economics Work in Progress
          </span>
        </Link>
        <nav className="flex flex-wrap items-center gap-x-5 gap-y-2 text-sm text-muted">
          {links.map((link) => (
            <Link key={link.href} href={link.href} className="hover:text-navy">
              {link.label}
            </Link>
          ))}
        </nav>
      </div>
    </header>
  );
}
