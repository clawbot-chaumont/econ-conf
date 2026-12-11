import Link from "next/link";
import type { Metadata } from "next";
import { supabase } from "@/lib/supabase";
import { rowsOrThrow, rpcRowsOrThrow } from "@/lib/db";
import type { InstitutionSummary, SearchEntity } from "@/lib/types";
import { institutionKind, kindLabel } from "@/lib/institution";
import { CountryFlag } from "@/components/CountryFlag";
import {
  Button,
  HairlineBar,
  PageHeader,
  Sheet,
  inputClass,
} from "@/components/ui";
import { canonicalUrl } from "@/lib/urls";
import { DEFAULT_OG_IMAGES } from "@/lib/metadata";

const INSTITUTIONS_TITLE = "Economics institutions presenting at conferences";
const INSTITUTIONS_DESCRIPTION =
  "Compare international economics institutions, universities, central banks and think tanks by conference papers, series and JEL research topics.";

export const metadata: Metadata = {
  title: INSTITUTIONS_TITLE,
  description: INSTITUTIONS_DESCRIPTION,
  alternates: { canonical: canonicalUrl("/institutions") },
  openGraph: {
    type: "website",
    title: INSTITUTIONS_TITLE,
    description: INSTITUTIONS_DESCRIPTION,
    url: canonicalUrl("/institutions"),
    images: DEFAULT_OG_IMAGES,
  },
  twitter: {
    card: "summary_large_image",
    title: INSTITUTIONS_TITLE,
    description: INSTITUTIONS_DESCRIPTION,
    images: [DEFAULT_OG_IMAGES[0].url],
  },
};

export const revalidate = 300;

const COLUMNS =
  "institution_id, canonical_name, ror_id, country, papers, appearances, conferences, editions";

export default async function InstitutionsPage({
  searchParams,
}: {
  searchParams: Promise<{ q?: string }>;
}) {
  const { q } = await searchParams;
  const term = q?.trim() ?? "";
  const sb = supabase();
  let institutions: InstitutionSummary[] = [];

  if (term) {
    const entities = await rpcRowsOrThrow<SearchEntity>(
      "search_entities",
      sb.rpc("search_entities", { p_q: term, p_limit: 60 }),
    );
    const ids = entities
      .filter((entity) => entity.entity_type === "institution")
      .map((entity) => entity.entity_id);
    if (ids.length) {
      institutions = await rowsOrThrow<InstitutionSummary>(
        "mv_institution_summary",
        sb
          .from("mv_institution_summary")
          .select(COLUMNS)
          .in("institution_id", ids)
          .order("papers", { ascending: false }),
      );
    }
  } else {
    institutions = await rowsOrThrow<InstitutionSummary>(
      "mv_institution_summary",
      sb
        .from("mv_institution_summary")
        .select(COLUMNS)
        .order("papers", { ascending: false })
        .limit(100),
    );
  }

  const maxPapers = Math.max(1, ...institutions.map((row) => row.papers));
  const maxEditions = Math.max(1, ...institutions.map((row) => row.editions));
  let policyCount = 0;
  for (const row of institutions) {
    if (institutionKind(row.canonical_name) === "policy") policyCount += 1;
  }

  return (
    <div className="space-y-8">
      <PageHeader
        kicker="Institutions"
        title="Economics institutions doing the research"
        description={`Conference papers and affiliations across ${institutions.length} international institutions`}
      >
        <form
          action="/institutions"
          className="flex w-full max-w-xl flex-col gap-2.5 sm:flex-row sm:items-center"
        >
          <input
            name="q"
            defaultValue={q ?? ""}
            aria-label="Search institutions"
            placeholder="e.g. London School of Economics, Federal Reserve, IMF"
            className={`${inputClass} box-border h-10 min-w-0 flex-1 sm:min-w-[220px] sm:max-w-md`}
          />
          <Button type="submit" className="box-border h-10 shrink-0">Search</Button>
          {term ? (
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
                      href={`/institution/${row.institution_id}`}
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
                  No institutions found for “{term}”.{" "}
                  <Link href="/institutions" className="text-navy hover:underline">
                    Show the top 100.
                  </Link>
                </td>
              </tr>
            ) : null}
          </tbody>
        </table>
      </Sheet>

      {!term ? (
        <p className="text-xs text-muted">
          Showing the 100 institutions with the most papers. Use search to reach the long tail.
        </p>
      ) : null}
    </div>
  );
}
