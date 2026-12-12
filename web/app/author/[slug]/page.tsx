import Link from "next/link";
import { notFound, permanentRedirect } from "next/navigation";
import { unstable_cache } from "next/cache";
import type { Metadata } from "next";
import { supabase } from "@/lib/supabase";
import { getJelDescriptions } from "@/lib/data";
import type { AuthorAppearance, PaperSearchRow } from "@/lib/types";
import { PaperList } from "@/components/PaperList";
import { Breadcrumb, Kicker, PageFooter, SectionHead, StatRibbon } from "@/components/ui";
import { authorSlug } from "@/lib/slug";
import { resolveAuthorSlug } from "@/lib/entitySlugs";
import { authorPath, canonicalUrl } from "@/lib/urls";
import { trimWords } from "@/lib/seo";
import { institutionShortLabel } from "@/lib/institution";
import { ogImage } from "@/lib/og";
import { JsonLd, graph } from "@/components/JsonLd";
import { breadcrumbList, isAuthorIndexable } from "@/lib/seo";

export const revalidate = 600;

// Author appearances are occurrence-level and effectively immutable between
// ingestion runs; cache them so repeat loads (and bots) don't re-hit the RPC.
const loadAppearancesCached = unstable_cache(
  async (name: string): Promise<AuthorAppearance[]> => {
    const { data } = await supabase().rpc("get_author_appearances", { p_name: name, p_limit: 200 });
    return (data ?? []) as AuthorAppearance[];
  },
  ["author-appearances"],
  { revalidate: 86400, tags: ["conference-pages"] },
);

async function loadAppearances(name: string): Promise<AuthorAppearance[]> {
  return loadAppearancesCached(name);
}

/**
 * Resolve a URL segment to one raw author name via the collision-aware slug
 * index (built from `mv_author_summary`). This is a pure lookup — no RPC — so a
 * slug maps to exactly the author whose canonical URL it is. A raw spaced name
 * (old `%20` links) falls back to the appearances RPC.
 */
async function resolveAuthor(segment: string): Promise<{ name: string; slug: string; rows: AuthorAppearance[] } | null> {
  const decoded = decodeURIComponent(segment);
  const entry = await resolveAuthorSlug(decoded);
  if (entry) {
    const rows = await loadAppearances(entry.raw);
    if (rows.length) return { name: entry.raw, slug: entry.slug, rows };
  }
  // Fallback for a raw name not in the index: find the raw name via the RPC.
  const candidate = decoded.replace(/-/g, " ");
  for (const name of new Set([decoded, candidate])) {
    const rows = await loadAppearances(name);
    if (rows.length) {
      const raw = rows[0].author_name_raw ?? name;
      const resolved = await resolveAuthorSlug(authorSlug(raw));
      return { name: raw, slug: resolved?.slug ?? authorSlug(raw), rows };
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
  // (ADR-024). Index only those with enough depth (>= 3 appearances); thinner
  // stubs stay crawlable (`follow`) but out of the index. Canonical is the
  // single readable slug URL.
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
    robots: isAuthorIndexable(rows.length)
      ? { index: true, follow: true }
      : { index: false, follow: true },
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
  const affiliation = topAffiliation(rows);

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

  // Person JSON-LD only when indexable, so it never contradicts a noindex page.
  const indexable = isAuthorIndexable(rows.length);
  const canonicalUrlStr = canonicalUrl(authorPath(canonicalSlug));
  const jsonLd = indexable
    ? graph([
        {
          "@type": "Person",
          "@id": `${canonicalUrlStr}#person`,
          name: canonical,
          url: canonicalUrlStr,
          ...(affiliation
            ? { affiliation: { "@type": "Organization", name: affiliation } }
            : {}),
        },
        breadcrumbList([
          { name: "Home", path: "/" },
          { name: "Search", path: "/search" },
          { name: canonical },
        ]),
      ])
    : null;

  return (
    <div className="space-y-10">
      {jsonLd ? <JsonLd data={jsonLd} /> : null}
      <header className="space-y-4">
        <Breadcrumb
          items={[
            { label: "Home", href: "/" },
            { label: "Search", href: "/search" },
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

        <Link
          href={`/search?q=${encodeURIComponent(canonical)}`}
          className="inline-block text-sm text-navy hover:underline"
        >
          Search all papers mentioning this name →
        </Link>
      </header>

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

      <PageFooter back={{ href: "/search", label: "← Back to search" }} />
    </div>
  );
}
