import Link from "next/link";
import { notFound } from "next/navigation";
import type { Metadata } from "next";
import { supabase } from "@/lib/supabase";
import { getJelDescriptions } from "@/lib/data";
import type { AuthorAppearance, PaperSearchRow } from "@/lib/types";
import { PaperList } from "@/components/PaperList";
import { Breadcrumb, Kicker, PageFooter, SectionHead, StatRibbon } from "@/components/ui";

export const revalidate = 600;

export async function generateMetadata({
  params,
}: {
  params: Promise<{ name: string }>;
}): Promise<Metadata> {
  const { name } = await params;
  const decoded = decodeURIComponent(name);
  // Author pages are occurrence-level raw-name strings, not merged identities
  // (ADR-024): thin and prone to duplicates. Keep them out of the index and out
  // of every sitemap, but crawlable so linked pages still get discovered.
  return {
    title: decoded,
    description: `Conference appearances and papers by ${decoded}.`,
    robots: { index: false, follow: true },
  };
}

export default async function AuthorPage({ params }: { params: Promise<{ name: string }> }) {
  const { name } = await params;
  const decoded = decodeURIComponent(name);
  const sb = supabase();
  const [{ data }, descriptions] = await Promise.all([
    sb.rpc("get_author_appearances", { p_name: decoded, p_limit: 200 }),
    getJelDescriptions(),
  ]);
  const rows = (data ?? []) as AuthorAppearance[];
  if (rows.length === 0) notFound();

  const canonical = rows[0].author_name_raw;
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

  return (
    <div className="space-y-10">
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
