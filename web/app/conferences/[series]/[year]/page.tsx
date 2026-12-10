import { notFound } from "next/navigation";
import type { Metadata } from "next";
import { resolveSeriesSlug, getSeriesSlugIndex } from "@/lib/slugs";
import { getSeriesHub } from "@/lib/data";
import { isJelCode, normalizeJel } from "@/lib/jel";
import {
  renderConferenceEdition,
  conferenceEditionMetadata,
} from "@/components/ConferenceEditionView";

export const revalidate = 600;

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
    if (match && year) return `/conferences/${match.slug}/${year}`;
    return `/conference/${editionId}`;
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

export default async function SeriesEditionPage({
  params,
  searchParams,
}: {
  params: Promise<{ series: string; year: string }>;
  searchParams: Promise<{ jel?: string }>;
}) {
  const [{ series: seriesSlug, year }, sp] = await Promise.all([params, searchParams]);
  const resolved = await resolveEdition(seriesSlug, year);
  if (!resolved) notFound();
  const jelFilter = sp.jel && isJelCode(sp.jel) ? normalizeJel(sp.jel) : null;

  return renderConferenceEdition({
    editionId: resolved.edition.edition_id,
    jelFilter,
    hrefForEdition: await hrefMap(),
  });
}
