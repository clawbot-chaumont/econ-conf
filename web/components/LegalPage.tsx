import Link from "next/link";
import { PageFooter, PageHeader, SectionHead } from "@/components/ui";

/**
 * Content blocks for the legal pages. Text is kept in the page files; this
 * component only handles layout.
 */
export type LegalBlock =
  | { kind: "p"; lead?: string; body: React.ReactNode }
  | { kind: "ul"; items: string[] }
  | { kind: "sub"; title: string }
  | { kind: "node"; node: React.ReactNode };

export type LegalSection = { title: string; blocks: LegalBlock[] };

export function LegalPage({
  title,
  intro,
  sections,
  updated,
}: {
  title: string;
  intro: LegalBlock[];
  sections: LegalSection[];
  updated: string;
}) {
  return (
    <div className="mx-auto max-w-2xl space-y-10">
      <PageHeader title={title} />

      <div className="space-y-4">
        <LegalBlocks blocks={intro} />
      </div>

      {sections.map((section) => (
        <section key={section.title} className="space-y-3">
          <SectionHead title={section.title} />
          <div className="space-y-3">
            <LegalBlocks blocks={section.blocks} />
          </div>
        </section>
      ))}

      <p className="text-sm text-muted">Last updated: {updated}</p>

      <PageFooter back={{ href: "/", label: "← Home" }} />
    </div>
  );
}

function LegalBlocks({ blocks }: { blocks: LegalBlock[] }) {
  return (
    <>
      {blocks.map((block, index) => {
        if (block.kind === "node") {
          return <div key={index}>{block.node}</div>;
        }
        if (block.kind === "sub") {
          return (
            <h3 key={index} className="pt-2 font-serif text-base text-ink">
              {linkPartners(block.title)}
            </h3>
          );
        }
        if (block.kind === "ul") {
          return (
            <ul key={index} className="list-disc space-y-1.5 pl-5 text-sm leading-relaxed text-muted">
              {block.items.map((item) => (
                <li key={item}>{linkPartners(item)}</li>
              ))}
            </ul>
          );
        }
        return (
          <p key={index} className="text-sm leading-relaxed text-muted">
            {block.lead ? <strong className="font-medium text-ink">{block.lead} </strong> : null}
            {typeof block.body === "string" ? linkPartners(block.body) : block.body}
          </p>
        );
      })}
    </>
  );
}

/**
 * Partners and authorities named in the legal copy. Each one links to its own
 * website. Longer names come first so that "Cloudflare Turnstile" wins over
 * "Cloudflare".
 */
const PARTNER_LINKS: [string, string][] = [
  ["Cloudflare Web Analytics", "https://www.cloudflare.com/web-analytics/"],
  ["Cloudflare Turnstile", "https://www.cloudflare.com/products/turnstile/"],
  ["https://www.cloudflare.com/", "https://www.cloudflare.com/"],
  ["Cloudflare", "https://www.cloudflare.com/"],
  ["PostHog", "https://posthog.com/"],
  ["Google Search Console", "https://search.google.com/search-console/about"],
  ["Google's Privacy Policy", "https://policies.google.com/privacy"],
  ["Resend", "https://resend.com/"],
  ["Supabase", "https://supabase.com/"],
  ["ConfTool", "https://conftool.com/"],
  ["Research Organization Registry (ROR)", "https://ror.org/"],
  ["GeoNames", "https://www.geonames.org/"],
  ["cnil.fr", "https://www.cnil.fr/"],
  ["CNIL", "https://www.cnil.fr/"],
];

const PARTNER_PATTERN = new RegExp(
  PARTNER_LINKS.slice()
    .sort((a, b) => b[0].length - a[0].length)
    .map(([name]) => name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
    .join("|"),
  "g",
);
const PARTNER_URL = new Map(PARTNER_LINKS);

/** Wrap every known partner name in a legal text with a link to its website. */
function linkPartners(text: string): React.ReactNode[] {
  const nodes: React.ReactNode[] = [];
  let last = 0;
  for (const match of text.matchAll(PARTNER_PATTERN)) {
    const name = match[0];
    const start = match.index ?? 0;
    if (start > last) nodes.push(text.slice(last, start));
    nodes.push(
      <a
        key={`${start}-${name}`}
        href={PARTNER_URL.get(name)}
        target="_blank"
        rel="noopener noreferrer"
        className="text-navy underline decoration-navy/40 underline-offset-2 hover:decoration-navy"
      >
        {name}
      </a>,
    );
    last = start + name.length;
  }
  if (last < text.length) nodes.push(text.slice(last));
  return nodes;
}

/** Internal link used inside legal copy. */
export function LegalLink({ href, children }: { href: string; children: React.ReactNode }) {
  return (
    <Link prefetch={false} href={href} className="text-navy underline decoration-navy/40 underline-offset-2 hover:decoration-navy">
      {children}
    </Link>
  );
}
