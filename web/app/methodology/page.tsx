import Link from "next/link";
import type { Metadata } from "next";
import { Breadcrumb, Button, Card, PageFooter, PageHeader, SectionHead } from "@/components/ui";

export const metadata: Metadata = {
  title: "Methodology",
  description:
    "How EconWIP is built, at a high level: programme sources are collected and parsed, authors are matched to institutions against ROR, and every paper is assigned a JEL code by a language model.",
};

/** One pipeline step, high level. */
type Step = {
  index: number;
  title: string;
  meta: string;
  body: React.ReactNode;
};

const STEPS: Step[] = [
  {
    index: 1,
    title: "Conferences",
    meta: "List",
    body: "We work from a fixed, hand-maintained list of conference series and editions. Each entry points to the official website where the programme is published; nothing is discovered automatically, so every tracked conference is a deliberate choice.",
  },
  {
    index: 2,
    title: "Data retrieval",
    meta: "From the website",
    body: "For each edition we read its page on the conference website and record the surrounding details, dates, location, host and the link to the programme, so every paper is tied to the right edition, place and year.",
  },
  {
    index: 3,
    title: "Scraping & parsing",
    meta: "Programme → papers",
    body: "We capture the published programme exactly as it appears online (a web page, a PDF or a rendered page) and parse it into sessions, paper titles, authors and the affiliations printed next to each name. Each paper keeps a link back to the exact file it came from, so any result can be traced to its source.",
  },
  {
    index: 4,
    title: "Entity matching",
    meta: "ROR + fuzzy matching",
    body: (
      <>
        The raw affiliation strings on a programme are messy: abbreviations, language variants,
        departments and multiple institutions on one line. We resolve each one to a single canonical
        institution using the{" "}
        <a href="https://ror.org/" target="_blank" rel="noreferrer" className="text-navy underline">
          Research Organization Registry (ROR) ↗
        </a>{" "}
        as the reference, with a deterministic cascade of exact, alias and fuzzy matching.
      </>
    ),
  },
  {
    index: 5,
    title: "JEL classification",
    meta: "Language model",
    body: (
      <>
        Each paper receives exactly one JEL code (the standard AEA subject classification) from a
        language-model classifier (
        <a
          href="https://typesafe.ai/blog/introducing-system-one-models-and-jev"
          target="_blank"
          rel="noreferrer"
          className="text-navy underline"
        >
          Jev 1.14 ↗
        </a>
        ), which reads the title and session and narrows its choice through the taxonomy rather than
        relying on keyword rules.
      </>
    ),
  },
];

/** Example raw affiliation strings that collapse to the European Central Bank. */
const ECB_MERGES = [
  "European Central Bank",
  "ECB",
  "European Central Bank (ECB)",
  "Executive Board; ECB",
  "Director General Research, European Central Bank",
  "ECB Eurosystem",
  "European Central Bank (DGMF)",
];

/** Three real papers and the JEL code a language model gave them. */
const JEL_EXAMPLES = [
  {
    title: "The Economics of Sanctions: From Theory into Practice",
    session: "Geopolitics and the Global Economy",
    code: "F51",
    name: "International Economics · International Conflicts, Negotiations and Sanctions",
  },
  {
    title: "Artificial Intelligence and Mergers and Acquisitions",
    session: "Value Creation by Mergers and Acquisitions",
    code: "G34",
    name: "Financial Economics · Mergers, Acquisitions, Restructuring and Corporate Governance",
  },
  {
    title: "The Time-varying Impact of Risky Bond Supply on Zero-coupon Yields",
    session: "MON2-07: Bonds I",
    code: "G12",
    name: "Financial Economics · Asset Pricing, Trading Volume and Bond Interest Rates",
  },
];

export default function MethodologyPage() {
  return (
    <div className="mx-auto max-w-3xl space-y-10">
      <Breadcrumb items={[{ label: "Home", href: "/" }, { label: "Methodology" }]} />

      <PageHeader
        kicker="Methodology"
        title="How EconWIP is built"
        description="EconWIP makes visible which institutions are presenting economics research, where, and with whom, assembled from public conference programmes. This page gives a high-level view of the pipeline behind the data."
      />

      <section className="space-y-4">
        <SectionHead title="The pipeline" meta="Five steps" />
        <ol className="grid gap-3 sm:grid-cols-2">
          {STEPS.map((step) => (
            <li key={step.index} className={step.index === STEPS.length ? "sm:col-span-2" : undefined}>
              <Card className="h-full space-y-2">
                <div className="flex items-baseline justify-between gap-3">
                  <h3 className="flex items-baseline gap-2 font-serif text-lg text-ink">
                    <span className="font-mono text-xs text-terracotta">
                      {String(step.index).padStart(2, "0")}
                    </span>
                    {step.title}
                  </h3>
                  <span className="font-mono text-[10px] uppercase tracking-[0.14em] text-muted">
                    {step.meta}
                  </span>
                </div>
                <p className="text-sm leading-relaxed text-muted">{step.body}</p>
              </Card>
            </li>
          ))}
        </ol>
      </section>

      <section className="space-y-3">
        <SectionHead
          title="Matching names to institutions"
          meta="Example"
          description="The same institution is printed in many different ways. Matching collapses these variants to one canonical entry, taken from ROR."
        />
        <Card className="space-y-3">
          <ul className="space-y-1.5 text-sm text-ink">
            {ECB_MERGES.map((raw) => (
              <li key={raw} className="flex gap-2.5">
                <span aria-hidden className="mt-0.5 font-mono text-terracotta">→</span>
                <span className="font-mono text-[13px]">{raw}</span>
              </li>
            ))}
          </ul>
          <p className="border-t border-stone-line pt-3 text-sm text-muted">
            …are all matched to <span className="text-ink">European Central Bank</span>. A name that
            cannot be resolved confidently is kept as a flagged local institution rather than guessed,
            and compound lines naming several institutions are split carefully so a single name is
            never broken in two.
          </p>
        </Card>
      </section>

      <section className="space-y-3">
        <SectionHead
          title="Assigning a JEL code"
          meta="Example"
          description="A language model reads each paper's title and session and assigns one JEL code from the AEA classification. Three examples from the database:"
        />
        <div className="overflow-hidden rounded-lg border border-stone-line bg-paper">
          <ul className="divide-y divide-stone-line">
            {JEL_EXAMPLES.map((paper) => (
              <li key={paper.title} className="space-y-1 px-4 py-3.5 sm:px-5">
                <div className="flex items-start justify-between gap-3">
                  <p className="text-sm font-medium text-ink">{paper.title}</p>
                  <span className="whitespace-nowrap rounded bg-navy px-2 py-0.5 font-mono text-xs text-white">
                    {paper.code}
                  </span>
                </div>
                <p className="text-xs text-muted">Session: {paper.session}</p>
                <p className="text-xs text-muted">{paper.name}</p>
              </li>
            ))}
          </ul>
        </div>
        <p className="text-xs leading-relaxed text-muted">
          A JEL code is a best guess from the title and session, so treat topics as a guide to the
          field rather than a verdict on a specific paper.
        </p>
      </section>

      <section className="space-y-2">
        <SectionHead title="What this means for you" meta="Reading the data" />
        <ul className="space-y-2 text-sm leading-relaxed text-muted">
          <li>
            <span className="text-ink">Coverage is a sample.</span> Only tracked editions with a
            retrievable programme appear; absence is not evidence that a paper did not exist.
          </li>
          <li>
            <span className="text-ink">Affiliation means “presented as”.</span> It is the institution
            on the programme, not a person's full or current employment.
          </li>
          <li>
            <span className="text-ink">Totals count papers, not people.</span> They describe a
            conference footprint, not research quality.
          </li>
        </ul>
      </section>

      <section className="space-y-3">
        <SectionHead title="Corrections" meta="Right of reply" />
        <p className="text-sm leading-relaxed text-muted">
          If an institution, affiliation or JEL code looks wrong, that is useful to us. Corrections
          are made in the source registry and flow through to every page on the next rebuild.
        </p>
        <Button href="/submit" variant="ghost">
          Get in touch about a conference
        </Button>
      </section>

      <PageFooter
        back={{ href: "/", label: "← Home" }}
        trailing={
          <Link href="/conferences" className="text-navy hover:underline">
            Browse conferences →
          </Link>
        }
      />
    </div>
  );
}
