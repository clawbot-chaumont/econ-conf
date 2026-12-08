import Link from "next/link";
import { notFound } from "next/navigation";
import type { Metadata } from "next";
import { supabase } from "@/lib/supabase";
import { pct } from "@/lib/format";
import { countryFlag } from "@/lib/country";
import { createJelNamer } from "@/lib/jel";
import {
  getInstitutionPage,
  getInstitutionSeriesCounts,
  getJelDescriptions,
  getSeriesIndex,
} from "@/lib/data";
import { institutionKind, kindLabel } from "@/lib/institution";
import type { JelProfileRow, PaperSearchRow } from "@/lib/types";
import type { RankedBarItem } from "@/components/RankedBarList";
import { FocusGrid, RankedBarList } from "@/components/RankedBarList";
import type { ActiveFilter } from "@/components/PaperList";
import { PaperFilterForm, type PaperFilterFacet } from "@/components/PaperFilterForm";
import { ProgrammeSheet } from "@/components/ProgrammeSheet";
import {
  Breadcrumb,
  Button,
  Kicker,
  PageFooter,
  StatRibbon,
  selectClass,
} from "@/components/ui";
import { ogImage } from "@/lib/og";
import { ALERTS_ENABLED } from "@/lib/features";

export const revalidate = 600;

type SearchParams = { jel?: string; series?: string; compare?: string; q?: string; offset?: string };

type LetterShare = { letter: string; papers: number; share: number };

function letterShares(profile: JelProfileRow[], total: number): LetterShare[] {
  const byLetter = new Map<string, number>();
  for (const row of profile) {
    if (!row.jel_letter) continue;
    byLetter.set(row.jel_letter, (byLetter.get(row.jel_letter) ?? 0) + row.papers);
  }
  return [...byLetter.entries()]
    .map(([letter, papers]) => ({ letter, papers, share: total ? papers / total : 0 }))
    .sort((a, b) => b.papers - a.papers);
}

export async function generateMetadata({
  params,
}: {
  params: Promise<{ id: string }>;
}): Promise<Metadata> {
  const { id } = await params;
  const page = await getInstitutionPage(id);
  if (!page?.institution) return { title: "Institution not found" };
  const name = page.institution.canonical_name;
  return {
    title: name,
    description: `${page.institution.papers} papers across ${page.institution.conferences} conference series.`,
    openGraph: { title: name, images: [{ url: ogImage("inst", id), width: 1200, height: 630 }] },
    twitter: { card: "summary_large_image", title: name },
  };
}

export default async function InstitutionPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<SearchParams>;
}) {
  const { id } = await params;
  const sp = await searchParams;
  const sb = supabase();

  const jelFilter = sp.jel && /^[A-Za-z]$/.test(sp.jel) ? sp.jel.toUpperCase() : null;
  const seriesFilter = sp.series?.trim() || null;
  const compareId = sp.compare?.trim() || null;
  const paperQuery = sp.q?.trim() || null;
  const paperOffset = Math.max(0, Number(sp.offset) || 0);
  const PAPER_PAGE = 40;

  // Start the paper query immediately when the path id is already an
  // institution id; ROR URLs need the page lookup to resolve first.
  const earlyPaper = /^(inst_|ror_)/.test(id)
    ? sb.rpc("search_papers", {
        p_institution_id: id,
        p_jel_codes: jelFilter ? [jelFilter] : null,
        p_series_id: seriesFilter,
        p_q: paperQuery,
        p_offset: paperOffset,
        p_limit: PAPER_PAGE,
      })
    : Promise.resolve(null);

  const [
    page,
    comparePage,
    seriesRows,
    descriptions,
    pickerResult,
    earlyPaperResult,
  ] = await Promise.all([
      getInstitutionPage(id),
      compareId && compareId !== id ? getInstitutionPage(compareId) : Promise.resolve(null),
      getSeriesIndex(),
      getJelDescriptions(),
      sb
        .from("mv_institution_summary")
        .select("institution_id, canonical_name")
        .order("papers", { ascending: false })
        .limit(25),
      earlyPaper,
    ]);

  if (!page?.institution) notFound();

  const inst = page.institution;
  const compareInst = comparePage?.institution ?? null;

  const primarySeriesIds = page.top_conferences.map((row) => row.series_id);

  // Resolve each series to its latest edition with a published programme so the
  // breakdown lists conferences (not editions) and links land on a programme.
  const targetResult = primarySeriesIds.length
    ? await supabase().rpc("series_latest_edition").in("series_id", primarySeriesIds)
    : { data: [] };
  const seriesTarget = new Map<string, string>(
    ((targetResult.data ?? []) as { series_id: string; edition_id: string }[]).map((row) => [
      row.series_id,
      row.edition_id,
    ]),
  );

  const compareCountRowsPromise =
    compareInst && primarySeriesIds.length
      ? getInstitutionSeriesCounts([compareInst.institution_id], primarySeriesIds)
      : null;

  const seriesFullNames = new Map<string, string>();
  for (const row of seriesRows) {
    seriesFullNames.set(row.series_id, row.name || row.short_name);
  }
  const seriesName = (seriesId: string) => seriesFullNames.get(seriesId) ?? seriesId.toUpperCase();

  const nameFor = createJelNamer(descriptions);

  const totalClassified = page.jel_profile.reduce((sum, row) => sum + row.papers, 0);
  const letters = letterShares(page.jel_profile, totalClassified);

  const compareTotal = comparePage?.jel_profile.reduce((sum, row) => sum + row.papers, 0) ?? 0;
  const compareLetters = comparePage
    ? new Map(letterShares(comparePage.jel_profile, compareTotal).map((row) => [row.letter, row]))
    : null;

  const compareCountRows = compareCountRowsPromise ? await compareCountRowsPromise : [];
  const compareCounts = new Map(
    compareCountRows.map((row) => [`${row.institution_id}:${row.series_id}`, row.papers]),
  );
  const compareTotalPapers = compareInst?.papers ?? 0;

  const paperResult =
    earlyPaperResult ??
    (await sb.rpc("search_papers", {
      p_institution_id: inst.institution_id,
      p_jel_codes: jelFilter ? [jelFilter] : null,
      p_series_id: seriesFilter,
      p_q: paperQuery,
      p_offset: paperOffset,
      p_limit: PAPER_PAGE,
    }));
  const papers = (paperResult.data ?? []) as PaperSearchRow[];
  const paperTotal = papers.length ? Number(papers[0].total) : 0;

  // The materialised "top conferences" view is capped at 10 series, so it can't
  // drive a complete "All conferences" filter. Pull every paper once (unfiltered
  // by series/JEL) to enumerate the institution's full set of series.
  const universeResult = await sb.rpc("search_papers", {
    p_institution_id: inst.institution_id,
    p_limit: 500,
  });
  const universeSeriesIds = [
    ...new Set(((universeResult.data ?? []) as PaperSearchRow[]).map((paper) => paper.series_id)),
  ];

  // Dropdown facets built from the institution's FULL profile — every series
  // in which it publishes and every JEL code across all its papers — so the
  // selects cover the whole corpus, not just the current page of results.
  const facetSeriesIds = universeSeriesIds.sort((a, b) => seriesName(a).localeCompare(seriesName(b)));
  const facetJelCodes = [
    ...new Set(
      page.jel_profile
        .flatMap((row) => [row.jel_level2, row.jel_letter])
        .filter((code): code is string => Boolean(code)),
    ),
  ]
    .map((code) => code.toUpperCase())
    .sort();
  const paperFacets: PaperFilterFacet[] = [
    {
      key: "series",
      label: "Filter by conference",
      placeholder: "All conferences",
      options: facetSeriesIds.map((sid) => ({ value: sid, label: seriesName(sid) })),
    },
    {
      key: "jel",
      label: "Filter by JEL code",
      placeholder: "All JEL codes",
      options: facetJelCodes.map((code) => ({
        value: code,
        label: `${code}${nameFor(code) ? ` · ${nameFor(code)}` : ""}`,
      })),
    },
  ];

  const topConference = page.top_conferences[0] ?? null;

  function pageHref(next: Partial<SearchParams>): string {
    const values: SearchParams = {
      jel: jelFilter ?? undefined,
      series: seriesFilter ?? undefined,
      compare: compareInst ? compareId ?? undefined : undefined,
      q: paperQuery ?? undefined,
      offset: paperOffset ? String(paperOffset) : undefined,
      ...next,
    };
    const query = new URLSearchParams();
    for (const [key, value] of Object.entries(values)) {
      if (value) query.set(key, value);
    }
    const qs = query.toString();
    return `/institution/${inst.institution_id}${qs ? `?${qs}` : ""}`;
  }

  // URL of the papers section reset to page 0, preserving the active filters.
  const papersPath = `/institution/${inst.institution_id}`;
  const prevOffset = Math.max(0, paperOffset - PAPER_PAGE);
  const nextOffset = paperOffset + PAPER_PAGE;

  const venues: RankedBarItem[] = page.top_conferences.map((row) => {
    const comparePapers = compareCounts.get(`${compareInst?.institution_id}:${row.series_id}`) ?? 0;
    const fullName = seriesName(row.series_id);
    const valueLabel = `${row.papers.toLocaleString()} (${pct(row.share_of_institution)})`;
    const compareLabel = compareInst
      ? `vs ${compareInst.canonical_name}: ${comparePapers.toLocaleString()}${
          compareTotalPapers ? ` (${pct(comparePapers / compareTotalPapers)})` : ""
        }`
      : undefined;
    return {
      id: row.series_id,
      label: fullName,
      value: row.papers,
      formattedValue: valueLabel,
      href: `/conference/${seriesTarget.get(row.series_id) ?? row.series_id}`,
      tooltip: compareLabel ? `${fullName} · ${valueLabel} · ${compareLabel}` : `${fullName} · ${valueLabel}`,
    };
  });

  const fields: RankedBarItem[] = letters.map((row) => {
    const compareShare = compareLetters?.get(row.letter)?.share;
    const letterName = nameFor(row.letter);
    const valueLabel = pct(row.share);
    const compareLabel = compareInst ? `vs ${compareInst.canonical_name}: ${pct(compareShare ?? 0)}` : undefined;
    return {
      id: row.letter,
      code: row.letter,
      label: letterName ?? `JEL ${row.letter}`,
      value: row.share,
      formattedValue: valueLabel,
      href: pageHref({ jel: row.letter === jelFilter ? undefined : row.letter }),
      tooltip: `${letterName ?? `JEL ${row.letter}`} · ${valueLabel}${compareLabel ? ` · ${compareLabel}` : ""}`,
    };
  });

  const activeFilters: ActiveFilter[] = [];
  if (seriesFilter) {
    activeFilters.push({
      label: seriesName(seriesFilter),
      href: pageHref({ series: undefined }),
    });
  }
  if (jelFilter) {
    const jelName = nameFor(jelFilter);
    activeFilters.push({
      label: `${jelFilter}${jelName ? ` · ${jelName}` : ""}`,
      href: pageHref({ jel: undefined }),
    });
  }

  const kind = institutionKind(inst.canonical_name);
  const flag = countryFlag(inst.country);
  const compareOptions = ((pickerResult.data ?? []) as { institution_id: string; canonical_name: string }[])
    .filter((row) => row.institution_id !== inst.institution_id);

  return (
    <div className="space-y-8">
      <header className="space-y-4">
        <Breadcrumb
          items={[
            { label: "Home", href: "/" },
            { label: "Institutions", href: "/institutions" },
            { label: inst.canonical_name },
          ]}
        />

        <div>
          <Kicker>{kindLabel(kind)}</Kicker>
          <h1 className="mt-1 font-serif text-4xl leading-tight text-ink sm:text-5xl">
            {inst.canonical_name}
          </h1>
          <p className="mt-1 flex items-center gap-1.5 text-sm text-muted">
            {flag ? (
              <span aria-hidden className="text-base leading-none">
                {flag}
              </span>
            ) : null}
            {inst.country ?? "Country unknown"}
          </p>
        </div>

        <StatRibbon
          items={[
            {
              label: "Papers presented",
              value: inst.papers.toLocaleString(),
              hint: "papers",
            },
            {
              label: "Conference editions attended",
              value: inst.editions.toLocaleString(),
              hint: inst.editions === 1 ? "edition" : "editions",
            },
          ]}
        />

        <div className="flex flex-wrap items-center gap-x-3 gap-y-2 text-sm">
          {inst.ror_id ? (
            <Button
              href={inst.ror_id.startsWith("http") ? inst.ror_id : `https://ror.org/${inst.ror_id}`}
              variant="ghost"
            >
              ROR profile ↗
            </Button>
          ) : null}
        </div>

        <div className="flex flex-wrap items-center gap-2 text-sm">
          {compareInst ? (
            <Link
              href={pageHref({ compare: undefined })}
              className="inline-flex items-center gap-1.5 rounded-sm bg-terracotta-soft px-2.5 py-1 text-xs text-terracotta hover:bg-terracotta hover:text-white"
            >
              vs {compareInst.canonical_name} <span aria-hidden>×</span>
            </Link>
          ) : null}
          <form method="get" action={`/institution/${inst.institution_id}`} className="flex items-center gap-1.5">
            {jelFilter ? <input type="hidden" name="jel" value={jelFilter} /> : null}
            {seriesFilter ? <input type="hidden" name="series" value={seriesFilter} /> : null}
            <select
              name="compare"
              aria-label="Compare with another institution"
              defaultValue={compareId ?? ""}
              className={selectClass}
            >
              <option value="">Compare with another institution…</option>
              {compareOptions.map((row) => (
                <option key={row.institution_id} value={row.institution_id}>
                  {row.canonical_name}
                </option>
              ))}
            </select>
            <button className={`${selectClass} text-muted hover:border-navy hover:text-navy`}>Compare</button>
          </form>
        </div>
      </header>

      <FocusGrid
        left={
          <RankedBarList
            title="Where the institution publishes"
            subtitle="Top venues"
            metricLabel="papers · share"
            items={venues}
            scaleMode="max"
            maxItems={10}
            empty="No conference appearances recorded."
          />
        }
        right={
          <div>
            <RankedBarList
              title="Main research topics (JEL code)"
              subtitle="Share of classified papers"
              metricLabel="share"
              items={fields}
              scaleMode="max"
              maxItems={10}
              empty="No classified papers yet."
            />
            {inst.papers < 15 ? (
              <p className="mt-3 font-mono text-[10px] uppercase tracking-[0.12em] text-muted">
                Fewer than 15 papers — a field profile is indicative only.{" "}
                <Link href={pageHref({ jel: undefined })} className="text-navy hover:underline">
                  See all papers
                </Link>
              </p>
            ) : null}
          </div>
        }
      />

      <section id="papers" className="scroll-mt-24">
        <div className="mb-3 flex flex-wrap items-baseline justify-between gap-2">
          <h2 className="font-serif text-2xl text-ink">Papers</h2>
          <span className="font-mono text-[10px] uppercase tracking-[0.14em] text-muted">
            {paperTotal.toLocaleString()} matching
          </span>
        </div>

        {activeFilters.length ? (
          <div className="mb-3 flex flex-wrap gap-2">
            {activeFilters.map((filter) => (
              <Link
                key={filter.label}
                href={filter.href}
                className="inline-flex items-center gap-1 rounded-full border border-stone-line bg-paper px-2.5 py-1 text-xs text-ink hover:border-navy hover:text-navy"
              >
                {filter.label} <span aria-hidden>×</span>
              </Link>
            ))}
          </div>
        ) : null}

        <PaperFilterForm
          action={papersPath}
          values={{ q: paperQuery ?? undefined, series: seriesFilter ?? undefined, jel: jelFilter ?? undefined }}
          facets={paperFacets}
          preserve={{ compare: compareInst ? compareId ?? undefined : undefined }}
          resetHref={papersPath}
        />

        <ProgrammeSheet
          papers={papers}
          sessions={[]}
          view="papers"
          filter={null}
          onClear={papersPath}
          total={paperTotal}
          descriptions={descriptions}
          emptyMessage="No papers match these filters."
        />

        {paperTotal > PAPER_PAGE ? (
          <nav className="mt-3 flex items-center justify-between text-sm" aria-label="Papers pagination">
            {paperOffset > 0 ? (
              <Link
                href={pageHref({ offset: prevOffset ? String(prevOffset) : undefined })}
                className="text-navy hover:underline"
              >
                ← Newer
              </Link>
            ) : (
              <span />
            )}
            <span className="font-mono text-[10px] uppercase tracking-[0.1em] text-muted">
              {Math.min(paperOffset + papers.length, paperTotal).toLocaleString()} of{" "}
              {paperTotal.toLocaleString()}
            </span>
            {nextOffset < paperTotal ? (
              <Link href={pageHref({ offset: String(nextOffset) })} className="text-navy hover:underline">
                Older →
              </Link>
            ) : (
              <span />
            )}
          </nav>
        ) : null}
      </section>

      <PageFooter
        back={{ href: "/institutions", label: "← All institutions" }}
        trailing={
          <Link
            href={`/search?q=${encodeURIComponent(inst.canonical_name)}`}
            className="text-navy hover:underline"
          >
            Search the web for this institution →
          </Link>
        }
      />

      {ALERTS_ENABLED ? (
        <section className="border-l-[3px] border-terracotta bg-terracotta-soft/50 px-5 py-4">
          <h2 className="font-serif text-base text-ink">Follow {inst.canonical_name}</h2>
          <p className="mt-1 text-sm text-muted">
            Get a 14-day reminder before each CFP deadline for conferences where this institution
            publishes.
          </p>
          <Link
            href={`/alerts?institution=${encodeURIComponent(inst.institution_id)}`}
            className="mt-2 inline-block text-sm text-navy hover:underline"
          >
            Set up alerts →
          </Link>
        </section>
      ) : null}
    </div>
  );
}
