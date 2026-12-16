import Link from "next/link";
import type { Metadata } from "next";
import { Breadcrumb, Button, Card, PageFooter, PageHeader, SectionHead } from "@/components/ui";
import { canonicalUrl } from "@/lib/urls";
import { JsonLd, graph } from "@/components/JsonLd";
import { breadcrumbList, dataset } from "@/lib/seo";
import { DEFAULT_OG_IMAGES, DEFAULT_OG_IMAGE_URL } from "@/lib/metadata";

const METHOD_TITLE = "Methodology: conference papers and institution matching";
const METHOD_DESCRIPTION =
  "How EconWIP is built, at a high level: programme sources are collected and parsed, authors are matched to institutions against ROR, and every paper is assigned a JEL code by a language model.";

export const metadata: Metadata = {
  title: METHOD_TITLE,
  description: METHOD_DESCRIPTION,
  alternates: { canonical: canonicalUrl("/methodology") },
  openGraph: {
    type: "article",
    title: METHOD_TITLE,
    description: METHOD_DESCRIPTION,
    url: canonicalUrl("/methodology"),
    images: DEFAULT_OG_IMAGES,
  },
  twitter: {
    card: "summary_large_image",
    title: METHOD_TITLE,
    description: METHOD_DESCRIPTION,
    images: [DEFAULT_OG_IMAGE_URL],
  },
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
        as the reference. A RapidFuzz similarity score sends strong matches through automatically,
        borderline ones to an AI decision model, and weak or disputed ones to manual review.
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

/** Three real papers and the JEL code a language model gave them, with the
 * full AEA hierarchy (section, group, code). */
const JEL_EXAMPLES = [
  {
    title: "The Economics of Sanctions: From Theory into Practice",
    session: "Geopolitics and the Global Economy",
    section: { code: "F", name: "International Economics" },
    group: { code: "F5", name: "International Relations, National Security, and International Political Economy" },
    code: { code: "F51", name: "International Conflicts • Negotiations • Sanctions" },
  },
  {
    title: "Artificial Intelligence and Mergers and Acquisitions",
    session: "Value Creation by Mergers and Acquisitions",
    section: { code: "G", name: "Financial Economics" },
    group: { code: "G3", name: "Corporate Finance and Governance" },
    code: { code: "G34", name: "Mergers • Acquisitions • Restructuring • Corporate Governance" },
  },
  {
    title: "The Time-varying Impact of Risky Bond Supply on Zero-coupon Yields",
    session: "MON2-07: Bonds I",
    section: { code: "G", name: "Financial Economics" },
    group: { code: "G1", name: "General Financial Markets" },
    code: { code: "G12", name: "Asset Pricing • Trading Volume • Bond Interest Rates" },
  },
];

/** Small labelled chip used for "Input" / "Output" column headers. */
function ColumnLabel({ children, tone = "muted" }: { children: React.ReactNode; tone?: "muted" | "navy" }) {
  const cls =
    tone === "navy"
      ? "bg-navy text-white"
      : "border border-stone-line bg-canvas text-muted";
  return (
    <span className={`inline-block rounded px-2 py-0.5 font-mono text-[10px] uppercase tracking-[0.14em] ${cls}`}>
      {children}
    </span>
  );
}

export default function MethodologyPage() {
  return (
    <div className="mx-auto max-w-3xl space-y-10">
      <JsonLd
        data={graph([
          dataset({
            name: "Economics Work in Progress — conference paper corpus",
            description:
              "A structured corpus of economics conference programmes: papers, authors, institutions (ROR-matched) and JEL classifications, assembled from public conference programmes.",
            url: canonicalUrl("/methodology"),
            keywords: ["economics conferences", "conference papers", "JEL", "ROR", "dataset"],
          }),
          breadcrumbList([
            { name: "Home", path: "/" },
            { name: "Methodology", path: "/methodology" },
          ]),
        ])}
      />
      <Breadcrumb items={[{ label: "Home", href: "/" }, { label: "Methodology" }]} />

      <PageHeader
        kicker="Methodology"
        title="How EconWIP is built"
        description="EconWIP makes visible which institutions are presenting economics research, where, and with whom, assembled from public conference programmes. This page gives a high-level view of the pipeline behind the data."
      />

      <section className="space-y-4">
        <SectionHead title="The pipeline" meta="Five steps" />
        <ol className="relative space-y-4 border-l border-stone-line pl-6 sm:pl-8">
          {STEPS.map((step) => (
            <li key={step.index} className="relative">
              <span
                aria-hidden
                className="absolute -left-[calc(1.5rem+5px)] top-1.5 grid h-3 w-3 place-items-center rounded-full border-2 border-terracotta bg-canvas sm:-left-[calc(2rem+5px)]"
              />
              <Card className="space-y-2">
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
          description="The same institution is printed in many different ways on programmes. Matching maps each raw string to one canonical entity in ROR."
        />
        <div className="grid gap-3 md:grid-cols-[1fr_auto_1fr] md:items-center">
          <Card className="space-y-2">
            <ColumnLabel>Input — raw affiliations</ColumnLabel>
            <ul className="space-y-1.5">
              {ECB_MERGES.map((raw) => (
                <li key={raw} className="font-mono text-[13px] text-ink">
                  {raw}
                </li>
              ))}
            </ul>
          </Card>

          <div aria-hidden className="text-center font-mono text-lg text-terracotta md:px-1">
            →
          </div>

          <Card className="space-y-2 border-navy/30 bg-canvas">
            <ColumnLabel tone="navy">Output — entity in ROR</ColumnLabel>
            <p className="font-serif text-lg text-ink">European Central Bank</p>
            <a
              href="https://ror.org/00ajckn66"
              target="_blank"
              rel="noreferrer"
              className="font-mono text-xs text-navy underline"
            >
              ROR: 00ajckn66 ↗
            </a>
          </Card>
        </div>
        <p className="text-sm leading-relaxed text-muted">
          To score each raw string against the ROR database we use the Python{" "}
          <a
            href="https://pypi.org/project/RapidFuzz/"
            target="_blank"
            rel="noreferrer"
            className="text-navy underline"
          >
            RapidFuzz ↗
          </a>{" "}
          package, which gives a similarity score between the affiliation and each candidate ROR
          institution. That score decides how the match is handled:
        </p>
        <ol className="grid gap-3 sm:grid-cols-3">
          <li>
            <Card className="h-full space-y-1.5">
              <div className="flex items-baseline justify-between gap-2">
                <span className="font-mono text-sm font-semibold text-emerald-flag">≥ 90%</span>
                <span className="font-mono text-[10px] uppercase tracking-[0.14em] text-muted">
                  Automatic
                </span>
              </div>
              <p className="text-sm leading-relaxed text-muted">
                The match is accepted directly using the RapidFuzz similarity score alone.
              </p>
            </Card>
          </li>
          <li>
            <Card className="h-full space-y-1.5">
              <div className="flex items-baseline justify-between gap-2">
                <span className="font-mono text-sm font-semibold text-terracotta">60% – 90%</span>
                <span className="font-mono text-[10px] uppercase tracking-[0.14em] text-muted">
                  AI model
                </span>
              </div>
              <p className="text-sm leading-relaxed text-muted">
                An AI decision model picks the best match from a shortlist of credible candidate
                institutions.
              </p>
            </Card>
          </li>
          <li>
            <Card className="h-full space-y-1.5">
              <div className="flex items-baseline justify-between gap-2">
                <span className="font-mono text-sm font-semibold text-navy">&lt; 60%</span>
                <span className="font-mono text-[10px] uppercase tracking-[0.14em] text-muted">
                  Manual
                </span>
              </div>
              <p className="text-sm leading-relaxed text-muted">
                Too weak to trust; the match is reviewed by hand.
              </p>
            </Card>
          </li>
        </ol>
        <p className="text-sm leading-relaxed text-muted">
          The same manual review applies whenever the AI model disagrees with the fuzzy match. A name
          that cannot be resolved confidently is kept as a flagged local institution rather than
          guessed, and compound lines naming several institutions are split carefully so a single name
          is never broken in two.
        </p>
      </section>

      <section className="space-y-3">
        <SectionHead
          title="Assigning a JEL code"
          meta="Example"
          description="A language model reads each paper's title and session (the input) and returns one JEL code given with its full AEA hierarchy (the output). Three examples from the database:"
        />
        <div className="hidden gap-3 px-1 lg:grid lg:grid-cols-[1fr_auto_1.15fr]">
          <ColumnLabel>Input — title & session</ColumnLabel>
          <span />
          <ColumnLabel tone="navy">Output — JEL code & hierarchy</ColumnLabel>
        </div>
        <ul className="space-y-3">
          {JEL_EXAMPLES.map((paper) => (
            <li
              key={paper.code.code}
              className="grid items-center gap-3 md:grid-cols-[1fr_auto_1.15fr]"
            >
              <Card className="space-y-0.5">
                <p className="text-sm font-medium text-ink">{paper.title}</p>
                <p className="text-xs text-muted">Session: {paper.session}</p>
              </Card>

              <div aria-hidden className="text-center font-mono text-lg text-terracotta">
                →
              </div>

              <Card className="space-y-1 border-navy/30 bg-canvas">
                <span className="whitespace-nowrap rounded bg-navy px-2 py-0.5 font-mono text-xs text-white">
                  {paper.code.code}
                </span>
                <p className="text-xs leading-relaxed text-ink">
                  <span className="font-mono text-terracotta">{paper.section.code}.</span>{" "}
                  {paper.section.name} <span className="text-stone-400">·</span>{" "}
                  <span className="font-mono text-terracotta">{paper.group.code}.</span>{" "}
                  {paper.group.name} <span className="text-stone-400">·</span>{" "}
                  <span className="font-mono text-terracotta">{paper.code.code}.</span>{" "}
                  {paper.code.name}
                </p>
              </Card>
            </li>
          ))}
        </ul>
        <p className="text-xs leading-relaxed text-muted">
          The hierarchy reads down from section (letter) to group (two digits) to the three-character
          code. A JEL code is a best guess from the title and session, so treat topics as a guide to the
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
          <Link prefetch={false} href="/conferences" className="text-navy hover:underline">
            Browse conferences →
          </Link>
        }
      />
    </div>
  );
}
