import Link from "next/link";
import type { Metadata } from "next";
import { supabase } from "@/lib/supabase";
import { rowsOrThrow, rpcRowsOrThrow } from "@/lib/db";
import { getAllInstitutions } from "@/lib/data";
import type { InstitutionSummary, SearchEntity } from "@/lib/types";
import { institutionKind, kindLabel } from "@/lib/institution";
import { getInstitutionSlugIndexOf } from "@/lib/entitySlugs";
import { institutionSlug } from "@/lib/slug";
import { CountryFlag } from "@/components/CountryFlag";
import {
  Button,
  HairlineBar,
  PageHeader,
  Sheet,
  inputClass,
} from "@/components/ui";
import { canonicalUrl, institutionPath } from "@/lib/urls";
import { DEFAULT_OG_IMAGES } from "@/lib/metadata";
import { breadcrumbList, spaced, trimWords } from "@/lib/seo";
import { JsonLd, graph } from "@/components/JsonLd";

const INSTITUTIONS_TITLE = "Economics institutions presenting at conferences";
const INSTITUTIONS_H1 = "Economics Institutions Doing the Research";

/**
 * Corpus-wide totals for the index page's metadata and summary. Reads only the
 * cached {@link getAllInstitutions} view (never `searchParams`), so filtered and
 * paginated variants share one `<head>` and the canonical listing is the one
 * Google summarises. Top presenters lead the description so the snippet carries
 * concrete names rather than a generic pitch.
 */
async function institutionTotals() {
  const all = await getAllInstitutions();
  const papers = all.reduce((sum, row) => sum + Number(row.papers), 0);
  const top = [...all]
    .sort((a, b) => Number(b.papers) - Number(a.papers))
    .slice(0, 3)
    .map((row) => row.canonical_name);
  return { institutions: all.length, papers, top };
}

export async function generateMetadata(): Promise<Metadata> {
  const { institutions, papers, top } = await institutionTotals();
  const description = trimWords(
    spaced(
      `${institutions.toLocaleString()} economics institutions ranked by ${papers.toLocaleString()} conference papers.`,
      top.length ? `Top presenters: ${top.join(", ")}.` : "",
      "Universities, central banks and think tanks by country and JEL topic.",
    ),
  );
  return {
    title: INSTITUTIONS_TITLE,
    description,
    alternates: { canonical: canonicalUrl("/institutions") },
    openGraph: {
      type: "website",
      title: INSTITUTIONS_TITLE,
      description,
      url: canonicalUrl("/institutions"),
      images: DEFAULT_OG_IMAGES,
    },
    twitter: {
      card: "summary_large_image",
      title: INSTITUTIONS_TITLE,
      description,
      images: [DEFAULT_OG_IMAGES[0].url],
    },
  };
}

export const revalidate = 300;

const COLUMNS =
  "institution_id, canonical_name, ror_id, country, papers, appearances, conferences, editions";

/** Rows shown per page when a country filter is active (its full population). */
const COUNTRY_PAGE_SIZE = 100;

type CountryOption = { country: string; institutions: number; papers: number };

export default async function InstitutionsPage({
  searchParams,
}: {
  searchParams: Promise<{ q?: string; country?: string; page?: string }>;
}) {
  const sp = await searchParams;
  const term = sp.q?.trim() ?? "";
  const country = sp.country?.trim() ?? "";
  const page = Math.max(1, Number.parseInt(sp.page ?? "1", 10) || 1);
  const sb = supabase();

  // Every country with at least one institution (all ~100), with counts, so the
  // dropdown is complete regardless of which institutions the list shows.
  const [countries, totals] = await Promise.all([
    rpcRowsOrThrow<CountryOption>(
      "get_institution_countries",
      sb.rpc("get_institution_countries"),
    ),
    institutionTotals(),
  ]);

  let institutions: InstitutionSummary[] = [];
  let total = 0;

  if (country && !term) {
    // A country shows ALL of its institutions (paginated), not a top-N slice.
    total = countries.find((row) => row.country === country)?.institutions ?? 0;
    if (total > 0) {
      const pageClamped = Math.min(page, Math.max(1, Math.ceil(total / COUNTRY_PAGE_SIZE)));
      const from = (pageClamped - 1) * COUNTRY_PAGE_SIZE;
      institutions = await rowsOrThrow<InstitutionSummary>(
        "mv_institution_summary",
        sb
          .from("mv_institution_summary")
          .select(COLUMNS)
          .eq("country", country)
          .order("papers", { ascending: false })
          .order("canonical_name")
          .range(from, from + COUNTRY_PAGE_SIZE - 1),
      );
    }
  } else if (term) {
    const entities = await rpcRowsOrThrow<SearchEntity>(
      "search_entities",
      sb.rpc("search_entities", { p_q: term, p_limit: 60 }),
    );
    const ids = entities
      .filter((entity) => entity.entity_type === "institution")
      .map((entity) => entity.entity_id);
    if (ids.length) {
      let query = sb
        .from("mv_institution_summary")
        .select(COLUMNS)
        .in("institution_id", ids);
      if (country) query = query.eq("country", country);
      institutions = await rowsOrThrow<InstitutionSummary>(
        "mv_institution_summary",
        query.order("papers", { ascending: false }),
      );
    }
    total = institutions.length;
  } else {
    institutions = await rowsOrThrow<InstitutionSummary>(
      "mv_institution_summary",
      sb
        .from("mv_institution_summary")
        .select(COLUMNS)
        .order("papers", { ascending: false })
        .limit(100),
    );
    total = institutions.length;
  }

  const maxPapers = Math.max(1, ...institutions.map((row) => row.papers));
  const maxEditions = Math.max(1, ...institutions.map((row) => row.editions));
  const slugById = await getInstitutionSlugIndexOf();
  let policyCount = 0;
  for (const row of institutions) {
    if (institutionKind(row.canonical_name) === "policy") policyCount += 1;
  }

  const pages = country && !term ? Math.max(1, Math.ceil(total / COUNTRY_PAGE_SIZE)) : 1;
  const pageClamped = Math.min(page, pages);

  const href = (next: { q?: string | null; country?: string | null; page?: number | null }) => {
    const params = new URLSearchParams();
    const qNext = next.q === undefined ? term : next.q;
    const countryNext = next.country === undefined ? country : next.country;
    const pageNext = next.page === undefined ? pageClamped : next.page;
    if (qNext) params.set("q", qNext);
    if (countryNext) params.set("country", countryNext);
    if (pageNext && pageNext > 1) params.set("page", String(pageNext));
    const qs = params.toString();
    return `/institutions${qs ? `?${qs}` : ""}`;
  };

  const selectedCountry = country ? countries.find((row) => row.country === country) : undefined;
  const headerCount = country
    ? `${(selectedCountry?.institutions ?? 0).toLocaleString()} institutions in ${country}`
    : `${institutions.length} international institutions`;

  // Server-rendered, factual summary shown before the filter form so the first
  // readable body text is prose (not a form/table), and Google has a concrete
  // sentence — names and counts — to quote instead of stray UI labels.
  const summary =
    term || country
      ? null
      : `Econ WIP tracks ${totals.papers.toLocaleString()} conference papers from ${totals.institutions.toLocaleString()} institutions.${
          totals.top.length
            ? ` The most-represented are ${totals.top.join(", ")}.`
            : ""
        } Browse universities, central banks and think tanks by country and JEL topic.`;

  return (
    <div className="space-y-8">
      <JsonLd
        data={graph([
          breadcrumbList([
            { name: "Home", path: "/" },
            { name: "Institutions", path: "/institutions" },
          ]),
        ])}
      />
      <PageHeader
        kicker="Institutions"
        title={INSTITUTIONS_H1}
        description={summary ?? `Conference papers and affiliations across ${headerCount}`}
      >
        <form
          action="/institutions"
          className="flex w-full max-w-2xl flex-col gap-2.5 sm:flex-row sm:items-center"
        >
          <input
            name="q"
            defaultValue={term}
            aria-label="Search institutions"
            placeholder="e.g. London School of Economics, Federal Reserve, IMF"
            className={`${inputClass} box-border h-10 min-w-0 flex-1 sm:min-w-[220px] sm:max-w-md`}
          />
          <select
            name="country"
            defaultValue={country}
            aria-label="Filter by country"
            className={`${inputClass} box-border h-10 w-full shrink-0 cursor-pointer sm:w-auto sm:min-w-[11rem] sm:max-w-[16rem]`}
          >
            <option value="">All countries</option>
            {countries.map((row) => (
              <option key={row.country} value={row.country}>
                {row.country} ({row.institutions.toLocaleString()})
              </option>
            ))}
          </select>
          <Button type="submit" className="box-border h-10 shrink-0">Search</Button>
          {term || country ? (
            <Link
              href="/institutions"
              className="inline-flex h-10 box-border shrink-0 items-center rounded-md border border-stone-line px-3.5 text-sm text-muted hover:border-navy hover:text-navy"
            >
              Clear
            </Link>
          ) : null}
        </form>
      </PageHeader>

      <Sheet>
        <table className="w-full text-left text-sm">
          <thead className="border-b border-stone-line bg-shelf">
            <tr className="font-mono text-[10px] uppercase tracking-[0.14em] text-muted">
              <th className="px-4 py-3 font-normal">Institution</th>
              <th className="hidden px-4 py-3 font-normal sm:table-cell">Type</th>
              <th className="hidden px-4 py-3 font-normal md:table-cell">Country</th>
              <th className="px-4 py-3 text-right font-normal">Papers presented</th>
              <th className="hidden px-4 py-3 text-right font-normal sm:table-cell">Editions attended</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-stone-line">
            {institutions.map((row) => {
              const kind = institutionKind(row.canonical_name);
              return (
                <tr key={row.institution_id} className="hover:bg-row-hover">
                  <td className="px-4 py-3">
                    <Link
                      href={institutionPath(slugById(row.institution_id) ?? institutionSlug(row.canonical_name))}
                      prefetch={false}
                      title={row.canonical_name}
                      className="font-serif text-[1.02rem] text-ink hover:text-navy"
                    >
                      {row.canonical_name}
                    </Link>
                    <div className="mt-1 w-40 sm:hidden">
                      <HairlineBar value={row.papers} max={maxPapers} />
                    </div>
                  </td>
                  <td className="hidden px-4 py-3 text-xs text-muted sm:table-cell">
                    {kindLabel(kind)}
                  </td>
                  <td className="hidden px-4 py-3 text-muted md:table-cell">
                    {row.country ? (
                      <span className="inline-flex items-center gap-1.5">
                        <CountryFlag country={row.country} width={18} />
                        {row.country}
                      </span>
                    ) : (
                      "–"
                    )}
                  </td>
                  <td className="px-4 py-3 text-right">
                    <div className="metric text-sm text-ink tabular-nums">{row.papers.toLocaleString()}</div>
                    <div className="mt-1 ml-auto hidden w-24 sm:block">
                      <HairlineBar value={row.papers} max={maxPapers} />
                    </div>
                  </td>
                  <td className="hidden px-4 py-3 text-right sm:table-cell">
                    <div className="metric text-sm text-ink tabular-nums">{row.editions.toLocaleString()}</div>
                    <div className="mt-1 ml-auto w-24">
                      <HairlineBar value={row.editions} max={maxEditions} tone="muted" />
                    </div>
                  </td>
                </tr>
              );
            })}
            {institutions.length === 0 ? (
              <tr>
                <td colSpan={5} className="px-4 py-12 text-center text-sm text-muted">
                  {term
                    ? `No institutions match “${term}”${country ? ` in ${country}` : ""}.`
                    : country
                      ? `No institutions found in ${country}.`
                      : "No institutions found."}{" "}
                  <Link href="/institutions" className="text-navy hover:underline">
                    Show all institutions.
                  </Link>
                </td>
              </tr>
            ) : null}
          </tbody>
        </table>
      </Sheet>

      {country && !term && pages > 1 ? (
        <nav className="flex items-center justify-between text-sm" aria-label="Institution pages">
          {pageClamped > 1 ? (
            <Link href={href({ page: pageClamped - 1 })} className="text-navy hover:underline">
              ← Previous
            </Link>
          ) : (
            <span />
          )}
          <span className="font-mono text-[10px] uppercase tracking-[0.1em] text-muted">
            Page {pageClamped.toLocaleString()} of {pages.toLocaleString()}
          </span>
          {pageClamped < pages ? (
            <Link href={href({ page: pageClamped + 1 })} className="text-navy hover:underline">
              Next →
            </Link>
          ) : (
            <span />
          )}
        </nav>
      ) : null}

      {country ? (
        <p className="text-xs text-muted">
          {term
            ? `Search results in ${country}, ranked by papers.`
            : `Showing all ${total.toLocaleString()} institutions in ${country}, ranked by papers.`}
        </p>
      ) : !term ? (
        <p className="text-xs text-muted">
          Showing the 100 institutions with the most papers. Filter by country to see every
          institution in it, or use search to reach the long tail.
        </p>
      ) : null}
    </div>
  );
}
