import Link from "next/link";
import type { Metadata } from "next";
import { supabase } from "@/lib/supabase";
import { getJelDescriptions } from "@/lib/data";
import { isJelCode } from "@/lib/jel";
import { authorSlug } from "@/lib/slug";
import { getInstitutionSlugIndex } from "@/lib/entitySlugs";
import { authorPath, institutionPath } from "@/lib/urls";
import type { PaperSearchRow, SearchEntity } from "@/lib/types";
import { PaperList, type ActiveFilter } from "@/components/PaperList";
import { Button, Chip, PageFooter, SectionHead, Sheet, inputClass } from "@/components/ui";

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
  const { data } = await supabase().rpc("search_papers", {
    p_q: q,
    p_year: year,
    p_jel_codes: jelCodes && jelCodes.length ? jelCodes : null,
    p_institution_id: institutionId,
    p_edition_id: edition,
    p_limit: limit,
    p_offset: offset,
  });
  return (data ?? []) as PaperSearchRow[];
}

async function searchEntities(q: string, limit: number): Promise<SearchEntity[]> {
  const { data } = await supabase().rpc("search_entities", { p_q: q, p_limit: limit });
  return (data ?? []) as SearchEntity[];
}


const PAGE_SIZE = 40;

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

function entityHref(entity: SearchEntity, slugById: Map<string, string>): string {
  if (entity.entity_type === "conference") return `/conference/${entity.entity_id}`;
  if (entity.entity_type === "institution")
    return institutionPath(slugById.get(entity.entity_id) ?? entity.entity_id);
  if (entity.entity_type === "jel") return `/jel/${entity.entity_id}`;
  return authorPath(authorSlug(entity.label));
}

export default async function SearchPage({
  searchParams,
}: {
  searchParams: Promise<SearchParams>;
}) {
  const params = await searchParams;
  const sb = supabase();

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

  const yearsPromise = sb.from("edition").select("year");
  const entitiesPromise = q
    ? searchEntities(q, 10)
    : Promise.resolve([] as SearchEntity[]);
  const editionPromise = edition
    ? sb
        .from("edition")
        .select("edition_id, year, series(name, short_name)")
        .eq("edition_id", edition)
        .maybeSingle()
    : Promise.resolve({ data: null });

  const requestedInstitution = params.institution?.trim() || null;
  const institutionPromise = (async (): Promise<{
    id: string | null;
    label: string | null;
  }> => {
    if (!requestedInstitution) return { id: null, label: null };
    if (/^(ror_|inst_|institution_)/i.test(requestedInstitution)) {
      const { data } = await sb
        .from("mv_institution_summary")
        .select("canonical_name")
        .eq("institution_id", requestedInstitution)
        .maybeSingle();
      return {
        id: requestedInstitution,
        label:
          (data as { canonical_name?: string } | null)?.canonical_name ?? requestedInstitution,
      };
    }
    const entities = await searchEntities(requestedInstitution, 20);
    const candidateIds = entities
      .filter((entity) => entity.entity_type === "institution")
      .slice(0, 10)
      .map((entity) => entity.entity_id);
    if (!candidateIds.length) return { id: null, label: requestedInstitution };
    const { data: candidates } = await sb
      .from("mv_institution_summary")
      .select("institution_id, canonical_name")
      .in("institution_id", candidateIds)
      .order("papers", { ascending: false })
      .limit(1);
    const best = ((candidates ?? []) as {
      institution_id: string;
      canonical_name: string;
    }[])[0];
    return best
      ? { id: best.institution_id, label: best.canonical_name }
      : { id: null, label: requestedInstitution };
  })();

  const papersPromise = institutionPromise.then((resolved) =>
    searchPapers(
      q,
      year && Number.isFinite(year) ? year : null,
      edition,
      jelCodes && jelCodes.length ? jelCodes : null,
      resolved.id,
      offset,
      PAGE_SIZE,
    ),
  );

  const [papers, yearsResult, entitiesRaw, editionResult, resolvedInstitution, descriptions] =
    await Promise.all([
      papersPromise,
      yearsPromise,
      entitiesPromise,
      editionPromise,
      institutionPromise,
      getJelDescriptions(),
    ]);

  const institutionLabel = resolvedInstitution.label;

  const total = papers.length ? Number((papers[0] as PaperSearchRow).total) : 0;
  const years = [...new Set(((yearsResult.data ?? []) as { year: number }[]).map((row) => row.year))].sort(
    (a, b) => b - a,
  );
  const entities = entitiesRaw.filter(
    (entity) => entity.entity_type !== "jel" || (isJelCode(entity.entity_id) && entity.entity_id.length <= 2),
  );
  const slugById = new Map((await getInstitutionSlugIndex()).map((row) => [row.id, row.slug]));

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
    return suffix ? `/search?${suffix}` : "/search";
  };

  const clearHref = (key: keyof SearchParams): string => {
    const query = new URLSearchParams();
    if (q && key !== "q") query.set("q", q);
    if (params.year && key !== "year") query.set("year", params.year);
    if (params.jel && key !== "jel") query.set("jel", params.jel);
    if (params.institution && key !== "institution") query.set("institution", params.institution);
    if (edition && key !== "edition") query.set("edition", edition);
    const suffix = query.toString();
    return suffix ? `/search?${suffix}` : "/search";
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
          action="/search"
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

      {entities.length ? (
        <section>
          <SectionHead title="Top matches" />
          <div className="flex flex-wrap gap-1.5">
            {entities.slice(0, 8).map((entity) => (
              <Link
                key={`${entity.entity_type}-${entity.entity_id}`}
                href={entityHref(entity, slugById)}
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
                <Chip key={example} href={`/search?q=${encodeURIComponent(example)}`}>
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
          />
        ) : null}
      </section>

      {hasQuery ? (
        <nav className="flex items-center justify-between text-sm">
          {offset > 0 ? (
            <Link href={buildHref(Math.max(0, offset - PAGE_SIZE))} className="text-navy hover:underline">
              ← Previous
            </Link>
          ) : (
            <span />
          )}
          {offset + papers.length < total ? (
            <Link href={buildHref(offset + PAGE_SIZE)} className="text-navy hover:underline">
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
