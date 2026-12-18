import Link from "next/link";
import type { Metadata } from "next";
import { repository } from "@/lib/repository";
import { getAllConferenceEditions, getJelDescriptions } from "@/lib/data";
import { getSeriesSlugIndex } from "@/lib/slugs";
import { createJelNamer, isJelCode } from "@/lib/jel";
import { authorSlug, jelSlug } from "@/lib/slug";
import { getInstitutionSlugIndexOf } from "@/lib/entitySlugs";
import { authorPath, conferenceEditionPath, institutionPath } from "@/lib/urls";
import type { PaperSearchRow, SearchEntity } from "@/lib/types";
import { PaperList, type ActiveFilter } from "@/components/PaperList";
import { PAPERS_PAGE_SIZE } from "@/lib/paperScope";
import { shouldQueryPapers } from "@/lib/searchQuery";
import { Button, Chip, PageFooter, SectionHead, Sheet, inputClass } from "@/components/ui";
import { InlineNewsletterBox } from "@/components/InlineNewsletterBox";
import { ALERTS_ENABLED } from "@/lib/features";

export const metadata: Metadata = {
  title: "Search",
  description: "Search economics conference papers by title, author, JEL, institution and conference.",
};

// Identical search URLs are cached by the route-level ISR window, so repeated
// loads do not re-hit Supabase. We deliberately avoid a per-filter
// `unstable_cache` here: search keys are arbitrary user input (`q=`, `offset=`,
// …) and would accumulate unbounded cache entries on the origin.
export const revalidate = 600;

async function searchPapers(
  q: string | null,
  year: number | null,
  edition: string | null,
  jelCodes: string[] | null,
  institutionId: string | null,
  offset: number,
  limit: number,
): Promise<PaperSearchRow[]> {
  const { data, error } = await repository().rpc<PaperSearchRow[]>("search_papers", {
    p_q: q,
    p_year: year,
    p_jel_codes: jelCodes && jelCodes.length ? jelCodes : null,
    p_institution_id: institutionId,
    p_edition_id: edition,
    p_limit: limit,
    p_offset: offset,
  });
  // A failed query must not render (and be cached) as "no results".
  if (error) throw new Error(`search_papers failed (${error.code ?? "no code"}): ${error.message}`);
  return data ?? [];
}

async function searchEntities(q: string, limit: number): Promise<SearchEntity[]> {
  const { data } = await repository().rpc<SearchEntity[]>("search_entities", { p_q: q, p_limit: limit });
  return data ?? [];
}


const PAGE_SIZE = PAPERS_PAGE_SIZE;

type SearchParams = {
  q?: string;
  year?: string;
  jel?: string;
  institution?: string;
  edition?: string;
  offset?: string;
};

const ENTITY_LABEL: Record<SearchEntity["entity_type"], string> = {
  conference: "Conference",
  institution: "Institution",
  jel: "JEL field",
  author: "Author",
};

function entityHref(
  entity: SearchEntity,
  slugById: (id: string) => string | undefined,
  editionHrefById: Map<string, string>,
  nameFor: (code: string) => string | null,
): string {
  if (entity.entity_type === "conference")
    return editionHrefById.get(entity.entity_id) ?? `/conferences/${entity.entity_id}/`;
  if (entity.entity_type === "institution")
    return institutionPath(slugById(entity.entity_id) ?? entity.entity_id);
  if (entity.entity_type === "jel")
    return `/jel/${jelSlug(entity.entity_id, nameFor(entity.entity_id))}/`;
  return authorPath(authorSlug(entity.label));
}

export default async function SearchPage({
  searchParams,
}: {
  searchParams: Promise<SearchParams>;
}) {
  const params = await searchParams;
  const repo = repository();

  const q = params.q?.trim() || null;
  const year = params.year ? Number(params.year) : null;
  const edition = params.edition || null;
  const offset = Math.max(0, Number(params.offset ?? 0) || 0);
  const jelCodes = params.jel
    ? params.jel
        .split(/[,;\s]+/)
        .map((code) => code.trim().toUpperCase())
        .filter((code) => isJelCode(code))
    : null;

  const yearsPromise = repo.getEditionYears().then((data) => ({ data }));
  const entitiesPromise = q
    ? searchEntities(q, 10)
    : Promise.resolve([] as SearchEntity[]);
  const editionPromise = edition
    ? repo.getEditionWithSeries(edition).then((data) => ({ data }))
    : Promise.resolve({ data: null });

  const requestedInstitution = params.institution?.trim() || null;
  const institutionPromise = (async (): Promise<{
    id: string | null;
    label: string | null;
  }> => {
    if (!requestedInstitution) return { id: null, label: null };
    if (/^(ror_|inst_|institution_)/i.test(requestedInstitution)) {
      const name = await repo.getInstitutionSummaryName(requestedInstitution);
      return {
        id: requestedInstitution,
        label: name ?? requestedInstitution,
      };
    }
    const entities = await searchEntities(requestedInstitution, 20);
    const candidateIds = entities
      .filter((entity) => entity.entity_type === "institution")
      .slice(0, 10)
      .map((entity) => entity.entity_id);
    if (!candidateIds.length) return { id: null, label: requestedInstitution };
    const candidates = await repo.getInstitutionSummaries({ ids: candidateIds, limit: 1 });
    const best = candidates[0];
    return best
      ? { id: best.institution_id, label: best.canonical_name }
      : { id: null, label: requestedInstitution };
  })();

  const papersPromise = institutionPromise.then((resolved) =>
    shouldQueryPapers({ q, year, edition, jelCodes, institutionId: resolved.id, requestedInstitution })
      ? searchPapers(
          q,
          year && Number.isFinite(year) ? year : null,
          edition,
          jelCodes && jelCodes.length ? jelCodes : null,
          resolved.id,
          offset,
          PAGE_SIZE,
        )
      : Promise.resolve([] as PaperSearchRow[]),
  );

  const [papers, yearsResult, entitiesRaw, editionResult, resolvedInstitution, descriptions, editions, seriesSlugs] =
    await Promise.all([
      papersPromise,
      yearsPromise,
      entitiesPromise,
      editionPromise,
      institutionPromise,
      getJelDescriptions(),
      getAllConferenceEditions(),
      getSeriesSlugIndex(),
    ]);

  const institutionLabel = resolvedInstitution.label;

  const total = papers.length ? Number((papers[0] as PaperSearchRow).total) : 0;
  const years = [...new Set(((yearsResult.data ?? []) as { year: number }[]).map((row) => row.year))].sort(
    (a, b) => b - a,
  );
  const entities = entitiesRaw.filter(
    (entity) => entity.entity_type !== "jel" || (isJelCode(entity.entity_id) && entity.entity_id.length <= 2),
  );
  const slugById = await getInstitutionSlugIndexOf();
  const slugBySeries = new Map(seriesSlugs.map((row) => [row.series_id, row.slug]));
  const editionHrefById = new Map(
    editions.map((row) => {
      const slug = slugBySeries.get(row.series_id);
      return [row.edition_id, slug ? conferenceEditionPath(slug, row.year) : `/conferences/${row.series_id}/${row.year}/`];
    }),
  );
  const nameFor = createJelNamer(descriptions);

  const editionRow = editionResult.data as unknown as {
    edition_id: string;
    year: number;
    series: { name: string; short_name: string } | null;
  } | null;
  const editionLabel = editionRow
    ? `${editionRow.series?.name ?? editionRow.edition_id} ${editionRow.year}`
    : null;

  const buildHref = (nextOffset: number) => {
    const query = new URLSearchParams();
    if (q) query.set("q", q);
    if (params.year) query.set("year", params.year);
    if (params.jel) query.set("jel", params.jel);
    if (params.institution) query.set("institution", params.institution);
    if (edition) query.set("edition", edition);
    if (nextOffset > 0) query.set("offset", String(nextOffset));
    const suffix = query.toString();
    return suffix ? `/search/?${suffix}` : "/search/";
  };

  const clearHref = (key: keyof SearchParams): string => {
    const query = new URLSearchParams();
    if (q && key !== "q") query.set("q", q);
    if (params.year && key !== "year") query.set("year", params.year);
    if (params.jel && key !== "jel") query.set("jel", params.jel);
    if (params.institution && key !== "institution") query.set("institution", params.institution);
    if (edition && key !== "edition") query.set("edition", edition);
    const suffix = query.toString();
    return suffix ? `/search/?${suffix}` : "/search/";
  };

  const activeFilters: ActiveFilter[] = [];
  if (q) activeFilters.push({ label: `“${q}”`, href: clearHref("q") });
  if (jelCodes?.length) {
    activeFilters.push({ label: `JEL ${jelCodes.join(", ")}`, href: clearHref("jel") });
  }
  if (params.year) activeFilters.push({ label: `Year ${params.year}`, href: clearHref("year") });
  if (institutionLabel) {
    activeFilters.push({ label: institutionLabel, href: clearHref("institution") });
  }
  if (editionLabel) {
    activeFilters.push({ label: editionLabel, href: clearHref("edition") });
  }

  const hasQuery = Boolean(q || jelCodes?.length || params.year || institutionLabel || editionLabel);

  return (
    <div className="space-y-8">
      <header className="space-y-4">
        <div>
          <p className="font-mono text-[11px] uppercase tracking-[0.18em] text-terracotta">Search</p>
          <h1 className="mt-1 font-serif text-4xl leading-tight text-ink sm:text-5xl">
            {q ? <>Results for “{q}”</> : hasQuery ? "Filtered papers" : "Search the corpus"}
          </h1>
          <p className="mt-2 text-sm text-muted">
            {hasQuery
              ? `${total.toLocaleString()} ${total === 1 ? "paper" : "papers"} match.`
              : "Title and author search with filters for JEL field, year, conference and institution."}
          </p>
        </div>

        <form
          action="/search/"
          className="grid gap-2 border-y border-stone-line py-4 sm:grid-cols-2 lg:grid-cols-[1.6fr_1fr_0.8fr_1.2fr_auto]"
        >
          <input
            name="q"
            defaultValue={q ?? ""}
            aria-label="Title, author or keyword"
            placeholder="Title, author or keyword"
            className={inputClass}
          />
          <input
            name="jel"
            defaultValue={params.jel ?? ""}
            aria-label="JEL codes"
            placeholder="JEL codes, e.g. G21 E52"
            className={inputClass}
          />
          <select
            name="year"
            aria-label="Year"
            defaultValue={params.year ?? ""}
            className={inputClass}
          >
            <option value="">Any year</option>
            {years.map((option) => (
              <option key={option} value={option}>
                {option}
              </option>
            ))}
          </select>
          <input
            name="institution"
            defaultValue={institutionLabel ?? params.institution ?? ""}
            aria-label="Institution name or ROR id"
            placeholder="Institution name or ror_…"
            className={inputClass}
          />
          <button className="rounded-md bg-navy px-5 py-2 text-sm font-medium text-white hover:bg-accent-strong">
            Search
          </button>
          {edition ? <input type="hidden" name="edition" value={edition} /> : null}
        </form>
      </header>

      {ALERTS_ENABLED && hasQuery ? (
        <InlineNewsletterBox
          eyebrow="Newsletter"
          title={q ? `Track “${q}”` : "Track this search"}
          subtitle={
            q
              ? `Get notified when new conference papers by or matching “${q}” appear on EconWIP.`
              : "Get notified when new conference papers matching these filters appear on EconWIP."
          }
          buttonLabel="Track this search"
          contextLabel={q ?? "your search"}
          context={{
            ...(q ? { author_queries: [q], keywords: [q] } : {}),
            ...(jelCodes?.length ? { jel_codes: jelCodes } : {}),
          }}
          sourcePage="/search"
        />
      ) : null}

      {entities.length ? (
        <section>
          <SectionHead title="Top matches" />
          <div className="flex flex-wrap gap-1.5">
            {entities.slice(0, 8).map((entity) => (
              <Link prefetch={false}
                key={`${entity.entity_type}-${entity.entity_id}`}
                href={entityHref(entity, slugById, editionHrefById, nameFor)}
                className="group flex max-w-full items-baseline gap-2 rounded-sm border border-stone-line bg-paper px-3 py-2 text-sm hover:border-navy"
              >
                <span className="shrink-0 font-mono text-[10px] uppercase tracking-wider text-terracotta">
                  {ENTITY_LABEL[entity.entity_type]}
                </span>
                <span className="truncate text-ink group-hover:text-navy">{entity.label}</span>
                {entity.sublabel && entity.sublabel !== "JEL" && entity.sublabel !== "Author" ? (
                  <span className="hidden truncate text-xs text-muted sm:inline">{entity.sublabel}</span>
                ) : null}
              </Link>
            ))}
          </div>
        </section>
      ) : null}

      <section>
        {hasQuery ? (
          <SectionHead
            title="Papers"
            meta={`${offset + 1}–${offset + papers.length} of ${total.toLocaleString()}`}
          />
        ) : (
          <div className="border-y border-stone-line py-6 text-sm text-muted">
            <p className="text-ink">Try a topic, a name, or a JEL code.</p>
            <div className="mt-2 flex flex-wrap gap-1.5">
              {["monetary policy", "climate", "E52", "Chetty", "trade"].map((example) => (
                <Chip key={example} href={`/search/?q=${encodeURIComponent(example)}`}>
                  <span className="font-mono text-[11px]">{example}</span>
                </Chip>
              ))}
            </div>
          </div>
        )}

        {hasQuery ? (
          <PaperList
            papers={papers}
            descriptions={descriptions}
            total={total}
            activeFilters={activeFilters}
            emptyMessage="No papers match these filters. Try removing one."
            showConference
          />
        ) : null}
      </section>

      {hasQuery ? (
        <nav className="flex items-center justify-between text-sm">
          {offset > 0 ? (
            <Link prefetch={false} href={buildHref(Math.max(0, offset - PAGE_SIZE))} className="text-navy hover:underline">
              ← Previous
            </Link>
          ) : (
            <span />
          )}
          {offset + papers.length < total ? (
            <Link prefetch={false} href={buildHref(offset + PAGE_SIZE)} className="text-navy hover:underline">
              Next →
            </Link>
          ) : (
            <span />
          )}
        </nav>
      ) : null}
    </div>
  );
}
