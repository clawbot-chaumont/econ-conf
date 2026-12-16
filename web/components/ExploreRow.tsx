import Link from "next/link";

type Chip = { label: string; href: string };

type ExploreItem = {
  href: string;
  eyebrow: string;
  title: string;
  description: string;
  chips: Chip[];
};

const items: ExploreItem[] = [
  {
    href: "/jel/",
    eyebrow: "Topics",
    title: "Map the field",
    description: "Browse 20 JEL categories and their sub-fields to see where the papers cluster.",
    chips: [
      { label: "E5 · Monetary", href: "/jel/e5-monetary-policy/" },
      { label: "J2 · Labor", href: "/jel/j2-demand-and-supply-of-labor/" },
      { label: "G2 · Finance", href: "/jel/g2-financial-institutions-and-services/" },
      { label: "H2 · Tax", href: "/jel/h2-taxation/" },
    ],
  },
  {
    href: "/institutions/",
    eyebrow: "Institutions",
    title: "Who is doing the work",
    description: "Compare universities, central banks and think tanks by output and topic mix.",
    chips: [
      {
        label: "London School of Economics and Political Science",
        href: "/institution/london-school-of-economics-and-political-science/",
      },
      {
        label: "Massachusetts Institute of Technology",
        href: "/institution/massachusetts-institute-of-technology/",
      },
      { label: "European Central Bank", href: "/institution/european-central-bank/" },
      {
        label: "National Bureau of Economic Research",
        href: "/institution/national-bureau-of-economic-research/",
      },
    ],
  },
  {
    href: "/conferences/",
    eyebrow: "Conferences",
    title: "Every edition",
    description: "All conference series in the corpus with dates, deadlines and programme sizes.",
    chips: [
      { label: "European Economic Association Congress", href: "/conferences/eea/" },
      { label: "American Economic Association Annual Meeting", href: "/conferences/aea/" },
      { label: "NBER Summer Institute", href: "/conferences/sic/" },
    ],
  },
];

/** End-of-page signposts so the home page has a destination beyond the board. */
export function ExploreRow() {
  return (
    <section aria-labelledby="explore-heading" className="space-y-4">
      <div>
        <p className="font-mono text-[0.72rem] uppercase tracking-[0.2em] text-terracotta-strong">Explore</p>
        <h2 id="explore-heading" className="mt-1.5 text-2xl text-ink">
          Go deeper
        </h2>
      </div>
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
        {items.map((item) => (
          <div
            key={item.href}
            className="group flex h-full flex-col rounded-lg border border-stone-line bg-paper p-4 transition hover:border-navy hover:shadow-sm"
          >
            <span className="font-mono text-[0.68rem] uppercase tracking-[0.18em] text-slate-600">
              {item.eyebrow}
            </span>
            <Link prefetch={false}
              href={item.href}
              className="mt-1.5 font-serif text-lg text-ink group-hover:text-navy"
            >
              {item.title}
            </Link>
            <p className="mt-1 flex-1 text-sm leading-relaxed text-muted">{item.description}</p>
            <div className="mt-3 flex flex-wrap gap-1.5">
              {item.chips.map((chip) => (
                <Link prefetch={false}
                  key={chip.label}
                  href={chip.href}
                  className="rounded-full border border-stone-line bg-canvas px-2.5 py-1 text-[11px] text-muted hover:border-navy hover:text-navy"
                >
                  {chip.label}
                </Link>
              ))}
            </div>
            <Link prefetch={false} href={item.href} className="mt-3 text-xs text-navy hover:underline">
              Open →
            </Link>
          </div>
        ))}
      </div>
    </section>
  );
}
