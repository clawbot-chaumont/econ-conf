import Link from "next/link";
import { PageFooter, PageHeader, SectionHead } from "@/components/ui";

/**
 * Content blocks for the French legal pages. Text is kept verbatim in the page
 * files; this component only handles layout.
 */
export type LegalBlock =
  | { kind: "p"; lead?: string; body: React.ReactNode }
  | { kind: "ul"; items: string[] }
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
    <div lang="fr" className="mx-auto max-w-2xl space-y-10">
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

      <p className="text-sm text-muted">Dernière mise à jour : {updated}</p>

      <PageFooter back={{ href: "/", label: "← Accueil" }} />
    </div>
  );
}

function LegalBlocks({ blocks }: { blocks: LegalBlock[] }) {
  return (
    <>
      {blocks.map((block, index) =>
        block.kind === "node" ? (
          <div key={index}>{block.node}</div>
        ) : block.kind === "ul" ? (
          <ul key={index} className="list-disc space-y-1.5 pl-5 text-sm leading-relaxed text-muted">
            {block.items.map((item) => (
              <li key={item}>{item}</li>
            ))}
          </ul>
        ) : (
          <p key={index} className="text-sm leading-relaxed text-muted">
            {block.lead ? <strong className="font-medium text-ink">{block.lead} </strong> : null}
            {block.body}
          </p>
        ),
      )}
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
