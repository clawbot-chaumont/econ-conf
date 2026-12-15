import { notFound } from "next/navigation";
import type { Metadata } from "next";
import { resolveSeriesSlug, getSeriesSlugIndex } from "@/lib/slugs";
import { getSeriesHub, getAllConferenceEditions } from "@/lib/data";
import { conferenceEditionPath } from "@/lib/urls";
import {
  renderConferenceEdition,
  conferenceEditionMetadata,
} from "@/components/ConferenceEditionView";

/**
 * Published programmes are effectively immutable; a long ISR window keeps the
 * rendered HTML on the CDN/incremental cache instead of re-rendering it every
 * 10 minutes. New data reaches visitors via `revalidateTag("conference-pages")`
 * (callable from the collector) or after this window elapses.
 */
export const revalidate = 604800;

/**
 * Prebuild the latest edition of every series as static HTML (SSG) so the CDN
 * answers the highest-traffic `/conferences/<slug>/<year>` pages without an
 * origin render. Older editions are left to `dynamicParams` (on-demand ISR) to
 * keep build-time database load bounded — prerendering all ~190 editions at
 * once saturates the connection pool and trips statement timeouts.
 */
export async function generateStaticParams() {
  const [editions, slugs] = await Promise.all([getAllConferenceEditions(), getSeriesSlugIndex()]);
  // Empty inputs at build time mean the DB was unreachable; fail the build
  // loudly rather than shipping a site with no prerendered edition pages.
  if (!slugs.length || !editions.length) {
    throw new Error("conference editions/slug index empty — Supabase unreachable at build time");
  }
  const slugBySeries = new Map(slugs.map((row) => [row.series_id, row.slug]));
  const latestYear = new Map<string, number>();
  for (const row of editions) {
    if (!slugBySeries.has(row.series_id)) continue;
    latestYear.set(row.series_id, Math.max(latestYear.get(row.series_id) ?? 0, row.year));
  }
  const params: { series: string; year: string }[] = [];
  for (const [seriesId, year] of latestYear) {
    params.push({ series: slugBySeries.get(seriesId)!, year: String(year) });
  }
  return params;
}

// slug -> series row is stable; edition discovery reads the series hub once.
async function resolveEdition(seriesSlug: string, yearStr: string) {
  const series = await resolveSeriesSlug(seriesSlug);
  const year = Number(yearStr);
  if (!series || !Number.isFinite(year)) return null;
  const hub = await getSeriesHub(series.series_id);
  const edition = hub?.editions.find((row) => row.year === year) ?? null;
  if (!edition) return null;
  return { series, edition };
}

async function hrefMap(): Promise<(editionId: string) => string> {
  const rows = await getSeriesSlugIndex();
  return (editionId: string) => {
    // Series id is a prefix of edition id in this corpus (e.g. "weai-2026").
    const match = rows.find((row) => editionId === row.series_id || editionId.startsWith(`${row.series_id}-`));
    const year = editionId.match(/(\d{4})$/)?.[1];
    if (match && year) return conferenceEditionPath(match.slug, year);
    return `/conference/${editionId}/`;
  };
}

export async function generateMetadata({
  params,
}: {
  params: Promise<{ series: string; year: string }>;
}): Promise<Metadata> {
  const { series: seriesSlug, year } = await params;
  const resolved = await resolveEdition(seriesSlug, year);
  if (!resolved) return { title: "Edition not found", robots: { index: false } };
  return conferenceEditionMetadata(resolved.edition.edition_id, `/conferences/${resolved.series.slug}/${year}`);
}

/**
 * NOTE: this route deliberately does NOT read `searchParams`. Doing so forced
 * the whole page to render dynamically with `Cache-Control: no-store`, so the
 * CDN could never answer it and every visitor hit the origin. The only query
 * param used here is `?jel=`, which now seeds the client-side programme filter
 * from the URL after hydration (see ProgrammeExplorer). That keeps a single
 * canonical, cacheable HTML response per edition while sharing still works.
 */
export default async function SeriesEditionPage({
  params,
}: {
  params: Promise<{ series: string; year: string }>;
}) {
  const { series: seriesSlug, year } = await params;
  const resolved = await resolveEdition(seriesSlug, year);
  if (!resolved) notFound();

  return renderConferenceEdition({
    editionId: resolved.edition.edition_id,
    jelFilter: null,
    hrefForEdition: await hrefMap(),
  });
}
