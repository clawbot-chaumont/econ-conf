import Link from "next/link";
import { notFound, permanentRedirect } from "next/navigation";
import type { Metadata } from "next";
import { supabase } from "@/lib/supabase";
import { pct } from "@/lib/format";
import { createJelNamer, isJelCode, normalizeJel } from "@/lib/jel";
import { getJelDescriptions, getDeadlines, getJelBaseline } from "@/lib/data";
import { rpcRowsOrThrow } from "@/lib/db";
import type {
  JelConferenceRow,
  JelInstitutionRow,
  JelSubcodeRow,
  PaperSearchRow,
} from "@/lib/types";
import type { RankedBarItem } from "@/components/RankedBarList";
import { FocusGrid, RankedBarList } from "@/components/RankedBarList";
import type { ActiveFilter } from "@/components/PaperList";
import type { PaperFilterFacet } from "@/components/PaperFilterForm";
import { PaperFilters } from "@/components/PaperFilters";
import {
  Breadcrumb,
  Chip,
  Kicker,
  PageFooter,
  SectionHead,
  Segmented,
} from "@/components/ui";
import { ogImage } from "@/lib/og";
import { canonicalUrl } from "@/lib/urls";
import { resolveJelSlug, getJelSlugNamer } from "@/lib/slugs";
import { jelSlug } from "@/lib/slug";
import { JsonLd, graph } from "@/components/JsonLd";
import { breadcrumbList, dataset, isJelIndexable, itemList, jelDefinedTerm } from "@/lib/seo";

export const revalidate = 600;

type SearchParams = {
  sub?: string;
  metric?: string;
  conference?: string;
  institution?: string;
  q?: string;
  offset?: string;
  small?: string;
};

export async function generateMetadata({
  params,
}: {
  params: Promise<{ slug: string }>;
}): Promise<Metadata> {
  const { slug } = await params;
  const row = await resolveJelSlug(slug);
  if (!row) return { title: "Topic not found", robots: { index: false } };

  const descriptions = await getJelDescriptions();
  const name = createJelNamer(descriptions)(row.code) ?? row.name ?? null;
  // Canonical URL must be the exact slug this request arrived on. The index only
  // carries codes observed in the global baseline, so for a code with papers but
  // no baseline row (e.g. C15) `row` is the verbose parent; echoing the request
  // slug keeps metadata from pointing a live page at its parent.
  const url = canonicalUrl(`/jel/${decodeURIComponent(slug).toLowerCase()}`);
  const title = name
    ? `JEL ${row.code} · ${name} — conferences and papers`
    : `JEL ${row.code} — conferences and papers`;
  const description = name
    ? `${name} (JEL ${row.code}): which economics conferences and institutions work in this field, ranked by papers presented.`
    : `Conferences, institutions and papers classified under JEL code ${row.code}.`;

  // Thin-content guard: a JEL code with <5 papers stays crawlable but is kept
  // out of the index (consultant §2).
  const baseline = await getJelBaseline();
  const l2 = row.code.length >= 2 ? row.code.slice(0, 2) : row.code;
  const papers = baseline
    .filter((r) =>
      row.code.length === 1
        ? r.level === "level1" && r.code === row.code
        : r.level === "level2" && r.level2 === l2,
    )
    .reduce((sum, r) => sum + Number(r.papers), 0);

  return {
    title,
    description,
    alternates: { canonical: url },
    robots: isJelIndexable(papers) ? { index: true, follow: true } : { index: false, follow: true },
    openGraph: {
      type: "article",
      title,
      description,
      url,
      images: [{ url: ogImage("jel", row.code), width: 1200, height: 630 }],
    },
    twitter: { card: "summary_large_image", title, description },
  };
}

export default async function JelPage({
  params,
  searchParams,
}: {
  params: Promise<{ slug: string }>;
  searchParams: Promise<SearchParams>;
}) {
  const { slug } = await params;
  const sp = await searchParams;
  const sb = supabase();

  const resolved = await resolveJelSlug(slug);
  if (!resolved) notFound();
  // Legacy bare-code or non-canonical slug → 308 to the canonical slug URL.
  const provided = decodeURIComponent(slug).toLowerCase();
  if (provided !== resolved.slug && provided !== resolved.code.toLowerCase()) {
    permanentRedirect(`/jel/${resolved.slug}`);
  }
  if (provided === resolved.code.toLowerCase()) {
    permanentRedirect(`/jel/${resolved.slug}`);
  }
  const pathCode = resolved.code;

  const rawSub = sp.sub ? normalizeJel(sp.sub) : null;
  const sub = rawSub && rawSub.length > pathCode.length && rawSub.startsWith(pathCode) ? rawSub : null;
  // A `sub` that does not extend this code is stale (old query-string URLs) or
  // malformed. Rendering the parent while the URL still says `?sub=C0` is what
  // made a drill-down look like a no-op; resolve it instead of silently dropping.
  if (rawSub && !sub) notFound();
  const selected = sub ?? pathCode;
  const metric = sp.metric === "share" ? "share" : "count";
  const includeSmall = sp.small === "1";
  const conference = sp.conference?.trim() || null;
  const institutionFilter = sp.institution?.trim() || null;
  const paperQuery = sp.q?.trim() || null;
  const paperOffset = Math.max(0, Number(sp.offset) || 0);
  const PAPER_PAGE = 40;

  const [descriptions, subcodes, allConferencesRaw, allInstitutions, papers] =
    await Promise.all([
      getJelDescriptions(),
      rpcRowsOrThrow<JelSubcodeRow>(
        "get_jel_subcodes",
        sb.rpc("get_jel_subcodes", { p_code: selected }),
      ),
      rpcRowsOrThrow<JelConferenceRow>(
        "get_jel_conferences",
        sb.rpc("get_jel_conferences", { p_code: selected, p_limit: 100 }),
      ),
      // One call at the larger limit; the top-15 ranking is sliced from it below.
      // Fetching it twice (15 and 500) doubled the heaviest JEL query per load.
      rpcRowsOrThrow<JelInstitutionRow>(
        "get_jel_institutions",
        sb.rpc("get_jel_institutions", { p_code: selected, p_limit: 500 }),
      ),
      rpcRowsOrThrow<PaperSearchRow>(
        "search_papers",
        sb.rpc("search_papers", {
          p_jel_codes: [selected],
          p_edition_id: conference,
          p_institution_id: institutionFilter,
          p_q: paperQuery,
          p_offset: paperOffset,
          p_limit: PAPER_PAGE,
        }),
      ),
    ]);

  const nameFor = createJelNamer(descriptions);
  // Slug for a child code, derived from the same taxonomy the /jel/[slug] route
  // resolves against, so a chip lands directly on the canonical sub-field page
  // instead of a `?sub=` query on this route.
  const slugNamer = await getJelSlugNamer();
  const subSlug = (code: string) => jelSlug(code, slugNamer(code));

  const level1 = pathCode.slice(0, 1);
  const level1Name = nameFor(level1);
  const selectedName = nameFor(selected);

  // get_jel_conferences returns one row per series (its latest edition with
  // matches). Dedupe by series defensively so a not-yet-migrated RPC (or a
  // stale cache) can never render two editions of the same conference.
  const conferencesWithPapers = (() => {
    const bySeries = new Map<string, JelConferenceRow>();
    for (const row of allConferencesRaw) {
      if (row.papers > 0 && !bySeries.has(row.series_id)) bySeries.set(row.series_id, row);
    }
    return [...bySeries.values()];
  })();
  const totalPapers = papers.length ? Number(papers[0].total) : 0;

  const jelInstitutions = allInstitutions.slice(0, 15);
  const institutionItems: RankedBarItem[] = jelInstitutions.map((row) => ({
    id: row.institution_id,
    label: row.canonical_name,
    country: row.country,
    value: row.papers,
    formattedValue: `${row.papers.toLocaleString()} papers`,
    href: `/institution/${row.institution_id}`,
    tooltip: `${row.canonical_name}${row.country ? ` (${row.country})` : ""} · ${row.papers.toLocaleString()} ${selected} papers`,
  }));

  const known = Boolean(selectedName) || totalPapers > 0 || conferencesWithPapers.length > 0;
  if (!known) notFound();

  const ranked = [...conferencesWithPapers]
    .filter((row) => includeSmall || row.papers >= 5)
    .sort((a, b) =>
      metric === "share" ? (b.share ?? 0) - (a.share ?? 0) : b.papers - a.papers,
    )
    .slice(0, 15);

  const topByCount = conferencesWithPapers[0] ?? null;
  const topByShare = [...conferencesWithPapers].sort((a, b) => (b.share ?? 0) - (a.share ?? 0))[0] ?? null;

  const selectedConference = conference
    ? conferencesWithPapers.find((row) => row.edition_id === conference) ?? null
    : null;

  function pageHref(next: Partial<SearchParams>): string {
    const values: SearchParams = {
      sub: sub ?? undefined,
      metric: metric === "share" ? "share" : undefined,
      conference: conference ?? undefined,
      institution: institutionFilter ?? undefined,
      q: paperQuery ?? undefined,
      offset: paperOffset ? String(paperOffset) : undefined,
      small: includeSmall ? "1" : undefined,
      ...next,
    };
    const query = new URLSearchParams();
    for (const [key, value] of Object.entries(values)) {
      if (value) query.set(key, value);
    }
    const qs = query.toString();
    return `/jel/${pathCode}${qs ? `?${qs}` : ""}`;
  }

  const conferenceItems: RankedBarItem[] = ranked.map((row) => ({
    id: row.edition_id,
    label: `${row.name} ${row.year}`,
    value: metric === "share" ? row.share ?? 0 : row.papers,
    formattedValue: `${row.papers.toLocaleString()} / ${row.program_papers.toLocaleString()} (${pct(row.share)})`,
    href: pageHref({ conference: row.edition_id }),
    tooltip: `${row.name} ${row.year} (latest edition) · ${row.papers.toLocaleString()} of ${row.program_papers.toLocaleString()} papers (${pct(row.share)})`,
  }));

  const activeFilters: ActiveFilter[] = selectedConference
    ? [
        {
          label: `${selectedConference.name} ${selectedConference.year}`,
          href: pageHref({ conference: undefined }),
        },
      ]
    : [];

  // Server-driven facets for the papers ledger. Options come from the FULL set
  // for this JEL code (every edition, every institution), not the current page.
  const institutionOptions = [...allInstitutions]
    .sort((a, b) => a.canonical_name.localeCompare(b.canonical_name))
    .map((row) => ({ value: row.institution_id, label: row.canonical_name }));
  const conferenceOptions = [...conferencesWithPapers]
    .sort((a, b) => (b.year ?? 0) - (a.year ?? 0))
    .map((row) => ({ value: row.edition_id, label: `${row.name} ${row.year}` }));
  const paperFacets: PaperFilterFacet[] = [
    {
      key: "institution",
      label: "Filter by institution",
      placeholder: "All institutions",
      options: institutionOptions,
    },
    {
      key: "conference",
      label: "Filter by conference",
      placeholder: "All conferences",
      options: conferenceOptions,
    },
  ];

  const levelLabel = pathCode.length === 1 ? "Field" : pathCode.length === 2 ? "Sub-field" : "Code";
  const canDrill = subcodes.length > 0;

  const canonical = canonicalUrl(`/jel/${resolved.slug}`);
  const termName = selectedName ?? level1Name ?? null;
  const openDeadlines = await getDeadlines(resolved.code, false, 500);
  const summarySentence = `${
    selectedName ? `${selectedName} (${selected})` : `JEL ${selected}`
  } is covered by ${totalPapers.toLocaleString()} papers across ${conferencesWithPapers.length.toLocaleString()} conference series and ${allInstitutions.length.toLocaleString()} institutions on Econ WIP.${
    openDeadlines.length ? ` ${openDeadlines.length} open call${openDeadlines.length === 1 ? "" : "s"} for papers currently tag ${resolved.code}.` : ""
  }`;
  const jsonLd = graph([
    jelDefinedTerm({ code: pathCode, name: termName, url: canonical }),
    breadcrumbList([
      { name: "Home", path: "/" },
      { name: "Topics", path: "/jel" },
      { name: `${pathCode}${selectedName ? ` · ${selectedName}` : ""}`, path: `/jel/${resolved.slug}` },
    ]),
    dataset({
      name: `${termName ?? pathCode} (JEL ${pathCode}) conference research`,
      description: summarySentence,
      url: canonical,
      keywords: [termName ?? pathCode, `JEL ${pathCode}`, "economics conferences", "research topics"],
    }),
    ...(ranked.length
      ? [
          itemList({
            name: `Conferences ranked by ${pathCode}`,
            items: ranked.map((row) => ({
              name: `${row.name} ${row.year}`,
              url: canonicalUrl(`/conference/${row.edition_id}`),
              count: row.papers,
            })),
          }),
        ]
      : []),
  ]);

  return (
    <div className="space-y-8">
      <JsonLd data={jsonLd} />
      <header className="space-y-4">
        <Breadcrumb
          items={[
            { label: "Home", href: "/" },
            { label: "Topics", href: "/jel" },
            ...(() => {
              const hierarchy =
                selected.length === 1
                  ? [selected]
                  : selected.length === 2
                    ? [selected.slice(0, 1), selected]
                    : [selected.slice(0, 1), selected.slice(0, 2), selected];
              return hierarchy.map((crumb, index) => {
                const crumbName = nameFor(crumb);
                const isLast = index === hierarchy.length - 1;
                // Ancestors go to their canonical page (the parent field's own
                // slug); the current code links back to this URL's sub-field view.
                const href = isLast
                  ? sub
                    ? `/jel/${resolved.slug}?sub=${selected}`
                    : undefined
                  : crumb === pathCode
                    ? `/jel/${resolved.slug}`
                    : `/jel/${subSlug(crumb)}`;
                return {
                  label: `${crumb}${crumbName ? ` · ${crumbName}` : ""}`,
                  href,
                };
              });
            })(),
          ]}
        />

        <div className="flex flex-wrap items-center gap-2">
          {pathCode !== selected ? (
            <Chip
              href={`/jel/${subSlug(pathCode)}`}
              title={`Back to ${pathCode}`}
            >
              {pathCode} <span aria-hidden>×</span>
            </Chip>
          ) : null}
        </div>

        <div>
          <Kicker>{levelLabel}</Kicker>
          <h1 className="mt-1 font-serif text-4xl leading-tight text-ink sm:text-5xl">
            <span className="rounded-sm border border-stone-line px-2 py-0.5 align-middle font-mono text-2xl text-navy">
              {selected}
            </span>
            {selectedName ? <span className="ml-3 text-ink">{selectedName}</span> : null}
          </h1>
          {/* Crawlable prose summary for non-JS / AI extraction; mirrors JSON-LD. */}
          <p className="mt-2 max-w-prose text-sm leading-relaxed text-muted">{summarySentence}</p>
          <div className="mt-3 flex flex-wrap gap-3 text-sm">
            <Link href={`/deadlines/${resolved.slug}`} className="text-navy hover:underline">
              Open {pathCode} deadlines {new Date().getUTCFullYear() + 1} →
            </Link>
            <Link href={`/conferences?jel=${pathCode}`} className="text-muted hover:text-navy">
              Conferences led by {pathCode} →
            </Link>
          </div>
        </div>

        <dl className="grid grid-cols-2 border-y border-stone-line sm:grid-cols-3 sm:divide-x sm:divide-stone-line">
          {[
            { label: "Papers", value: totalPapers, unit: "tagged" },
            { label: "Conferences", value: conferencesWithPapers.length, unit: "series" },
            { label: "Institutions", value: jelInstitutions.length, unit: "presenting" },
          ].map((cell, index) => (
            <div
              key={cell.label}
              className={`min-w-0 px-4 py-4 sm:px-5 ${
                index === 2 ? "col-span-2 border-t border-stone-line sm:col-span-1 sm:border-t-0" : ""
              }`}
            >
              <dt className="font-mono text-[10px] uppercase tracking-[0.12em] text-muted sm:tracking-[0.16em]">{cell.label}</dt>
              <dd className="metric mt-1 text-3xl leading-none text-ink tabular-nums">
                {cell.value.toLocaleString()}
                <span className="ml-1.5 align-baseline text-xs font-normal text-muted">{cell.unit}</span>
              </dd>
            </div>
          ))}
        </dl>
      </header>

      {canDrill ? (
        <section>
          <SectionHead
            title={selected.length === 1 ? "Sub-fields" : "Sub-sub fields"}
            meta="click to narrow the view"
          />
          <div className="flex flex-wrap gap-1.5">
            {subcodes.map((row) => {
              const active = row.code === selected;
              const subName = nameFor(row.code);
              const href = active
                ? `/jel/${subSlug(pathCode)}`
                : `/jel/${subSlug(row.code)}`;
              return (
                <Chip
                  key={row.code}
                  href={href}
                  active={active}
                  scroll
                  title={`${subName ?? "JEL"} (${row.code})`}
                >
                  <span className="text-ink">{subName ?? "JEL"}</span>
                  <span className={`font-mono ${active ? "text-white/80" : "text-muted"}`}>({row.code})</span>
                  <span className={`metric ${active ? "text-white/80" : "text-muted"}`}>
                    {row.papers.toLocaleString()}
                  </span>
                </Chip>
              );
            })}
          </div>
        </section>
      ) : null}

      <FocusGrid
        left={
          <RankedBarList
            title={`Conferences ranked by ${selected}`}
            subtitle="Closest matches by papers"
            metricLabel={metric === "share" ? "papers / program · share" : "papers / program"}
            items={conferenceItems}
            scaleMode={metric === "share" ? "percent" : "max"}
            maxItems={15}
            empty={
              includeSmall
                ? `No conferences list ${selected} papers yet.`
                : `No conferences with 5 or more ${selected} papers. Include small samples to see all.`
            }
            headerAction={
              <Segmented
                options={[
                  { value: "count", label: "Count" },
                  { value: "share", label: "% of program" },
                ]}
                value={metric}
                renderHref={(next) => pageHref({ metric: next === "share" ? "share" : undefined })}
              />
            }
          />
        }
        right={
          <RankedBarList
            title={`Institutions ranked by ${selected}`}
            subtitle="Most active institutions"
            metricLabel="papers"
            items={institutionItems}
            scaleMode="max"
            maxItems={10}
            empty={`No institutions have ${selected} papers yet.`}
          />
        }
      />

      <div className="flex flex-wrap items-center gap-3 text-xs text-muted">
        <Chip
          href={pageHref({ small: includeSmall ? undefined : "1", conference: undefined })}
          scroll
        >
          {includeSmall ? "Hide small samples (<5 papers)" : "Include small samples (<5 papers)"}
        </Chip>
        <span>Bars show {metric === "share" ? "share of each conference program" : "paper counts"}.</span>
      </div>

      {activeFilters.length ? (
        <div className="flex flex-wrap gap-2">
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

      <section id="papers" className="scroll-mt-24">
        <div className="mb-3 flex flex-wrap items-baseline justify-between gap-2">
          <h2 className="font-serif text-2xl text-ink">
            Papers{selectedConference ? ` at ${selectedConference.name} ${selectedConference.year}` : ""}
          </h2>
          <span className="font-mono text-[10px] uppercase tracking-[0.14em] text-muted">
            {totalPapers.toLocaleString()} matching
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

        <PaperFilters
          scope={{ kind: "jel", code: pathCode }}
          initialPapers={papers}
          initialTitle={selectedName ? `${pathCode} · ${selectedName}` : pathCode}
          descriptions={descriptions}
          facets={paperFacets}
          values={{
            q: paperQuery ?? undefined,
            institution: institutionFilter ?? undefined,
            conference: conference ?? undefined,
          }}
          basePath={`/jel/${pathCode}`}
          showConference
          emptyMessage={
            conference
              ? "No papers match this conference filter."
              : `No ${selected} papers to show.`
          }
        />

        {totalPapers > PAPER_PAGE ? (
          <nav className="mt-3 flex items-center justify-between text-sm" aria-label="Papers pagination">
            {paperOffset > 0 ? (
              <Link
                href={pageHref({ offset: paperOffset - PAPER_PAGE > 0 ? String(paperOffset - PAPER_PAGE) : undefined })}
                className="text-navy hover:underline"
              >
                ← Previous
              </Link>
            ) : (
              <span />
            )}
            <span className="font-mono text-[10px] uppercase tracking-[0.1em] text-muted">
              {Math.min(paperOffset + papers.length, totalPapers).toLocaleString()} of{" "}
              {totalPapers.toLocaleString()}
            </span>
            {paperOffset + PAPER_PAGE < totalPapers ? (
              <Link
                href={pageHref({ offset: String(paperOffset + PAPER_PAGE) })}
                className="text-navy hover:underline"
              >
                Next →
              </Link>
            ) : (
              <span />
            )}
          </nav>
        ) : null}
      </section>

      <PageFooter
        back={{ href: `/jel/${level1}`, label: `← ${level1}${level1Name ? ` · ${level1Name}` : ""}` }}
        trailing={
          <Link href="/jel" className="text-navy hover:underline">
            All JEL codes
          </Link>
        }
      />
    </div>
  );
}
