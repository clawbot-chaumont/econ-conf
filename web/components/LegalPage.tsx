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
              {block.title}
            </h3>
          );
        }
        if (block.kind === "ul") {
          return (
            <ul key={index} className="list-disc space-y-1.5 pl-5 text-sm leading-relaxed text-muted">
              {block.items.map((item) => (
                <li key={item}>{item}</li>
              ))}
            </ul>
          );
        }
        return (
          <p key={index} className="text-sm leading-relaxed text-muted">
            {block.lead ? <strong className="font-medium text-ink">{block.lead} </strong> : null}
            {block.body}
          </p>
        );
      })}
    </>
  );
}

/** Internal link used inside legal copy. */
export function LegalLink({ href, children }: { href: string; children: React.ReactNode }) {
  return (
    <Link prefetch={false} href={href} className="text-navy underline decoration-navy/40 underline-offset-2 hover:decoration-navy">
      {children}
    </Link>
  );
}
