import Link from "next/link";
import { notFound, permanentRedirect } from "next/navigation";
import type { Metadata } from "next";
import { repository } from "@/lib/repository";
import { getJelDescriptions } from "@/lib/data";
import type { AuthorAppearance, PaperSearchRow } from "@/lib/types";
import { PaperList } from "@/components/PaperList";
import { Breadcrumb, Kicker, PageFooter, SectionHead, StatRibbon } from "@/components/ui";
import { authorSlug } from "@/lib/slug";
import { getAuthorPayloadBySlug } from "@/lib/payloads";
import { authorPath, canonicalUrl } from "@/lib/urls";
import { trimWords } from "@/lib/seo";
import { institutionShortLabel } from "@/lib/institution";
import { ogImage } from "@/lib/og";
import { InlineNewsletterBox } from "@/components/InlineNewsletterBox";
import { ALERTS_ENABLED } from "@/lib/features";

export const revalidate = 600;

/** Load one author from the static hash-bucketed payload (0 D1 reads). */
async function resolveAuthor(segment: string): Promise<{ name: string; slug: string; rows: AuthorAppearance[] } | null> {
  const decoded = decodeURIComponent(segment);
  const tries = [...new Set([decoded, decoded.toLowerCase(), authorSlug(decoded), authorSlug(decoded.replace(/-/g, " "))])];
  for (const key of tries) {
    const entry = await getAuthorPayloadBySlug(key);
    if (entry && entry.appearances.length) {
      return {
        name: entry.raw,
        slug: entry.slug,
        rows: entry.appearances as unknown as AuthorAppearance[],
      };
    }
  }
  return null;
}

/** First non-empty raw affiliation across the appearances. */
function topAffiliation(rows: AuthorAppearance[]): string | null {
  for (const row of rows) {
    const raw = row.affiliation_raw?.trim() || row.institutions?.split("; ").filter(Boolean)[0]?.trim();
    if (raw) return raw;
  }
  return null;
}

export async function generateMetadata({
  params,
}: {
  params: Promise<{ slug: string }>;
}): Promise<Metadata> {
  const { slug } = await params;
  const resolved = await resolveAuthor(slug);
  if (!resolved) return { title: "Author not found", robots: { index: false } };
  const { name, slug: canonicalSlug, rows } = resolved;

  // Author pages are occurrence-level raw-name strings, not merged identities
  // (ADR-024) and are disallowed in robots.ts, so they are never indexed. Keep
  // `follow` so in-app links from them remain useful to any crawler that does
  // land here. Canonical is the single readable slug URL.
  const editions = new Set(rows.map((row) => row.edition_id)).size;
  const affiliation = topAffiliation(rows);
  const shortAffiliation = affiliation ? institutionShortLabel(affiliation) : null;
  const path = authorPath(canonicalSlug);
  const url = canonicalUrl(path);

  const description = trimWords(
    [
      `View ${name}'s conference papers${affiliation ? ` (${affiliation})` : ""} across major finance & econ meetings.`,
      `${rows.length.toLocaleString()} appearances across ${editions.toLocaleString()} editions.`,
    ].join(" "),
  );

  return {
    title: shortAffiliation
      ? `${name} (${shortAffiliation}) — conference papers and topics`
      : `${name} — conference papers and topics`,
    description,
    alternates: { canonical: url },
    robots: { index: false, follow: true },
    openGraph: {
      type: "profile",
      title: `${name} — conference papers`,
      description,
      url,
      images: [{ url: ogImage("author", name), width: 1200, height: 630 }],
    },
    twitter: {
      card: "summary_large_image",
      title: `${name} — conference papers`,
      description,
      images: [ogImage("author", name)],
    },
  };
}

export default async function AuthorPage({
  params,
}: {
  params: Promise<{ slug: string }>;
}) {
  const { slug } = await params;

  // A raw spaced name in the segment (old `%20` links) 308s to the canonical slug.
  if (decodeURIComponent(slug).includes(" ")) {
    const resolved = await resolveAuthor(slug);
    if (resolved) permanentRedirect(authorPath(resolved.slug));
    notFound();
  }

  const resolved = await resolveAuthor(slug);
  if (!resolved) notFound();
  const { name: canonical, slug: canonicalSlug, rows } = resolved;

  // Drifted/case-variant slug 308s to the canonical slug so one URL is indexed.
  if (decodeURIComponent(slug).toLowerCase() !== canonicalSlug) {
    permanentRedirect(authorPath(canonicalSlug));
  }

  const descriptions = await getJelDescriptions();
  const editions = new Set(rows.map((row) => row.edition_id)).size;
  const institutions = new Set(
    rows.flatMap((row) => (row.institutions ?? "").split("; ").filter(Boolean)),
  );

  const papers: PaperSearchRow[] = rows.map((row) => ({
    paper_id: row.paper_id,
    title: row.title,
    edition_id: row.edition_id,
    series_id: row.series_id,
    series_name: row.series_name,
    year: row.year,
    session_name: row.session_name,
    authors: row.author_name_raw,
    institutions: row.institutions,
    institution_ids: null,
    jel_codes: null,
    total: rows.length,
  }));

  // Author pages are always noindex (robots.ts / this route's metadata), so no
  // Person JSON-LD is emitted — it would contradict the noindex directive.

  return (
    <div className="space-y-10">
      <header className="space-y-4">
        <Breadcrumb
          items={[
            { label: "Home", href: "/" },
            { label: "Search", href: "/search/" },
            { label: canonical },
          ]}
        />

        <div>
          <Kicker>Author</Kicker>
          <h1 className="mt-1 font-serif text-4xl leading-tight text-ink sm:text-5xl">{canonical}</h1>
        </div>

        <StatRibbon
          items={[
            { label: "Appearances", value: rows.length.toLocaleString(), hint: "conference papers" },
            { label: "Editions", value: editions.toLocaleString(), hint: "represented" },
            {
              label: "Affiliations",
              value: institutions.size.toLocaleString(),
              hint: "distinct institutions",
            },
          ]}
        />

        <Link prefetch={false}
          href={`/search/?q=${encodeURIComponent(canonical)}`}
          className="inline-block text-sm text-navy hover:underline"
        >
          Search all papers mentioning this name →
        </Link>
      </header>

      {ALERTS_ENABLED ? (
        <InlineNewsletterBox
          eyebrow="Newsletter"
          title={`Track ${canonical}`}
          subtitle={`Get notified when new conference papers by ${canonical} appear on EconWIP.`}
          buttonLabel="Track author"
          contextLabel={canonical}
          context={{ author_queries: [canonical] }}
          sourcePage={`/author/${canonicalSlug}`}
        />
      ) : null}

      <section>
        <SectionHead title="Conference papers" />
        <PaperList
          papers={papers}
          descriptions={descriptions}
          showJel={false}
          showConference
          emptyMessage="No appearances recorded."
        />
      </section>

      <PageFooter back={{ href: "/search/", label: "← Back to search" }} />
    </div>
  );
}
