import type { Metadata } from "next";
import { repository } from "@/lib/repository";
import { getInstitutionOptions, getJelLevel2Options } from "@/lib/data";
import type { DeadlineRow, TopInstitution } from "@/lib/types";
import { conferenceEditionPath, canonicalUrl } from "@/lib/urls";
import { getSeriesSlugById } from "@/lib/slugs";
import { getInstitutionSlugIndexOf } from "@/lib/entitySlugs";
import { DEFAULT_OG_IMAGES } from "@/lib/metadata";
import { SearchBar } from "@/components/SearchBar";
import { DeadlineBoard } from "@/components/DeadlineBoard";
import { LatestFromCorpus, type CorpusCard } from "@/components/LatestFromCorpus";
import { ExploreRow } from "@/components/ExploreRow";
import { InlineNewsletterBox } from "@/components/InlineNewsletterBox";

export const revalidate = 300;

const HOME_TITLE = "Economics conference papers, institutions & conferences";
const HOME_DESCRIPTION =
  "Explore international economics conference papers, the institutions behind them and every conference series, with JEL topics and submission deadlines, years before publication.";

export const metadata: Metadata = {
  title: { absolute: "Econ WIP · Economics conference papers, institutions & conferences" },
  description: HOME_DESCRIPTION,
  alternates: { canonical: canonicalUrl("/") },
  openGraph: {
    type: "website",
    title: HOME_TITLE,
    description: HOME_DESCRIPTION,
    url: canonicalUrl("/"),
    images: DEFAULT_OG_IMAGES,
  },
  twitter: {
    card: "summary_large_image",
    title: HOME_TITLE,
    description: HOME_DESCRIPTION,
    images: [DEFAULT_OG_IMAGES[0].url],
  },
};

type EditionRow = {
  edition_id: string;
  series_id: string;
  year: number;
  city: string | null;
  country: string | null;
  start_date: string | null;
  created_at?: string | null;
  series: { name: string; short_name: string } | null;
};

/** One place decides how every headline number is formatted. */
const num = (value: number | null | undefined) => (value ?? 0).toLocaleString("en");

async function counts() {
  return repository().getHomeCounts();
}

/** PostgREST caps URL size; resolve institution countries in batches. */
const COUNTRY_LOOKUP_BATCH = 50;

/**
 * Country per institution from `mv_institution_summary`, the summary view the
 * home cards can always read (unlike the aggregate's optional `country` after
 * migration 0046). Missing institutions simply have no entry.
 */
async function countryLookup(ids: string[]): Promise<Map<string, string | null>> {
  const unique = [...new Set(ids)];
  const country = new Map<string, string | null>();
  if (!unique.length) return country;
  const repo = repository();
  for (let start = 0; start < unique.length; start += COUNTRY_LOOKUP_BATCH) {
    const rows = await repo.getInstitutionCountriesFromSummary(
      unique.slice(start, start + COUNTRY_LOOKUP_BATCH),
    );
    for (const row of rows) country.set(row.institution_id, row.country);
  }
  return country;
}

type CorpusCardRpcRow = {
  edition_id: string;
  series_id: string;
  name: string;
  short_name: string;
  year: number;
  city: string | null;
  country: string | null;
  start_date: string | null;
  added_at: string | null;
  papers: number;
  institutions: number;
  top_institutions: TopInstitution[];
};

/**
 * The most recent editions that actually carried papers, with their top
 * institutions, so the home page can show what economists *presented*, not
 * only what's due.
 *
 * Selection (`papers >= 5`, most recent `start_date`, `limit`) and the
 * top-institution/country join happen in the `get_home_corpus_cards` RPC
 * (migration 0072), so the page no longer over-fetches 60 editions and filters
 * them in JS. Falls back to the row-by-row path if that RPC is not deployed yet.
 */
async function corpusCards(limit = 3): Promise<CorpusCard[]> {
  const { data, error } = await repository().rpc<CorpusCardRpcRow[]>("get_home_corpus_cards", { p_limit: limit });
  if (error) {
    // Fall back only when the RPC is not deployed yet (pre-migration 0072).
    // Any other error (timeout, pool exhaustion, 5xx) is rethrown so the ISR
    // refresh fails fast and retries, instead of stampeding the DB with the
    // heavier legacy path under the very condition that broke the RPC.
    if (error.code === "PGRST202" || /could not find the function/i.test(error.message)) {
      console.error("home: get_home_corpus_cards unavailable, using fallback", error.message);
      return corpusCardsFallback(limit);
    }
    throw new Error(`get_home_corpus_cards failed (${error.code ?? "no code"}): ${error.message}`);
  }
  return (data ?? []).map((row) => ({
    edition_id: row.edition_id,
    series_id: row.series_id,
    name: row.name || row.edition_id,
    short_name: row.short_name || row.name || row.edition_id,
    year: row.year,
    city: row.city,
    country: row.country,
    start_date: row.start_date,
    added_at: row.added_at ?? null,
    papers: Number(row.papers),
    institutions: Number(row.institutions),
    top_institutions: row.top_institutions ?? [],
  }));
}

/** Legacy selection path, used only before migration 0072 is deployed. */
async function corpusCardsFallback(limit = 3): Promise<CorpusCard[]> {
  const repo = repository();
  const editions = (await repo.getCorpusFallbackEditions()) as unknown as EditionRow[];
  if (!editions.length) return [];

  const editionIds = editions.map((row) => row.edition_id);
  const [summaries, instRows] = await Promise.all([
    repo.getConferenceSummaries(editionIds),
    repo.getConferenceTopInstitutions(editionIds),
  ]);
  const summaryByEdition = new Map(summaries.map((row) => [row.edition_id, row]));

  const institutionCountries = await countryLookup(
    instRows.map((row) => row.institution_id),
  );

  const topInstitutions = new Map<string, TopInstitution[]>();
  for (const row of instRows) {
    const list = topInstitutions.get(row.edition_id) ?? [];
    list.push({
      institution_id: row.institution_id,
      canonical_name: row.canonical_name,
      country: institutionCountries.get(row.institution_id) ?? null,
      papers: row.papers,
      share: row.share,
    });
    topInstitutions.set(row.edition_id, list);
  }

  const cards: CorpusCard[] = [];
  for (const edition of editions) {
    const summary = summaryByEdition.get(edition.edition_id);
    if (!summary || summary.papers < 5) continue; // skip editions whose programme isn't in the corpus
    cards.push({
      edition_id: edition.edition_id,
      series_id: edition.series_id,
      name: edition.series?.name ?? edition.edition_id,
      short_name: edition.series?.name ?? edition.edition_id,
      year: edition.year,
      city: edition.city,
      country: edition.country,
      start_date: edition.start_date,
      added_at: edition.created_at ?? null,
      papers: summary.papers,
      institutions: summary.institutions,
      top_institutions: topInstitutions.get(edition.edition_id) ?? [],
    });
    if (cards.length >= limit) break;
  }
  return cards;
}

/** Attach a human-readable display label (used by the alerts form) to each row. */
function annotateDeadlines(rows: DeadlineRow[]): DeadlineRow[] {
  return rows.map((row) => ({
    ...row,
    alert_label: `${row.name || row.short_name} ${row.year}`,
  }));
}

export default async function HomePage() {
  const [stats, deadlinesResult, jelOptions, institutionOptions, cards, seriesSlugById, institutionSlugOf] =
    await Promise.all([
      counts(),
      repository().rpc<DeadlineRow[]>("get_home_deadlines", { p_limit: 6 }),
      getJelLevel2Options(),
      getInstitutionOptions(),
      corpusCards(3),
      getSeriesSlugById(),
      getInstitutionSlugIndexOf(),
    ]);

  // Card links must go straight to the canonical `/conferences/<slug>/<year>`.
  // Fall back to the legacy id only if a series has no slug row.
  const editionHref = (card: CorpusCard) => {
    const slug = seriesSlugById.get(card.series_id);
    return slug ? conferenceEditionPath(slug, card.year) : `/conference/${card.edition_id}/`;
  };

  const deadlines = annotateDeadlines((deadlinesResult.data ?? []) as DeadlineRow[]);
  const upcomingTotal = Number(deadlines[0]?.total_count ?? deadlines.length);

  // Derive the corpus year range from the data instead of hard-coding "last year".
  const years = deadlines.map((row) => row.year).filter((year) => Number.isFinite(year));
  const yearRange = years.length
    ? Math.min(...years) === Math.max(...years)
      ? String(Math.max(...years))
      : `${Math.min(...years)}–${Math.max(...years)}`
    : String(new Date().getFullYear() - 1);

  return (
    <div className="space-y-12">
      <section className="mx-auto max-w-3xl pt-2 text-center sm:pt-6">
        <h1 className="mt-4 text-balance font-serif text-4xl leading-[1.08] text-ink sm:text-[3.1rem]">
          See what economists are working on right now, years before publication.
        </h1>
        <h2 className="mx-auto mt-4 max-w-xl text-[1.02rem] font-normal leading-relaxed text-muted">
          Track frontier research from economics conference programs, see which institutions are driving each topic, and stay ahead of upcoming submission deadlines.
        </h2>
        <div className="mx-auto mt-8 max-w-2xl">
          <SearchBar />
        </div>
        <dl
          className="mx-auto mt-9 grid max-w-2xl grid-cols-2 border-y border-stone-line sm:grid-cols-4 sm:divide-x sm:divide-stone-line"
          aria-label="Corpus at a glance"
        >
          {[
            { label: "Papers", value: stats.papers },
            { label: "Institutions", value: stats.institutions },
            { label: "Conference editions", value: stats.editions },
            { label: "Research fields", value: stats.jelFields },
          ].map((cell) => (
            <div key={cell.label} className="px-2 py-3 text-center">
              <dd className="metric text-2xl leading-none text-ink tabular-nums">{num(cell.value)}</dd>
              <dt className="mt-1 font-mono text-[10px] uppercase tracking-[0.08em] text-slate-600 sm:tracking-[0.14em]">
                {cell.label}
              </dt>
            </div>
          ))}
        </dl>
      </section>

      <div>
        <LatestFromCorpus cards={cards} editionHref={editionHref} institutionSlugFor={institutionSlugOf} />
      </div>

      <div>
        <DeadlineBoard
          rows={deadlines}
          jelOptions={jelOptions}
          institutionOptions={institutionOptions}
          totalCount={upcomingTotal}
          limit={6}
        />
      </div>

      <div>
        <InlineNewsletterBox
          eyebrow="Newsletter"
          title="EconWIP Frontier Digest"
          subtitle="Newly indexed conference papers, open calls for papers and programme drops straight to your inbox."
          contextLabel="the EconWIP Frontier Digest"
          sourcePage="/"
          buttonLabel="Get the digest"
          personalizeOnSuccess
        />
      </div>

      <div>
        <ExploreRow />
      </div>
    </div>
  );
}
