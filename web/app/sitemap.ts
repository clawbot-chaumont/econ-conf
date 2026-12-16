import type { MetadataRoute } from "next";
import {
  getAllConferenceEditions,
  getAllInstitutions,
  getJelBaseline,
  getSeriesIndex,
} from "@/lib/data";
import { getJelSlugIndex, getSeriesSlugIndex } from "@/lib/slugs";
import { isInstitutionIndexable } from "@/lib/seo";
import { getInstitutionSlugMap } from "@/lib/entitySlugs";
import { canonicalUrl, conferenceEditionPath, institutionPath } from "@/lib/urls";

/**
 * Entity-split sitemaps (consultant §3). Next serves these at `/sitemap/[id].xml`
 * and links them from the `/sitemap.xml` index. Each child is capped at Google's
 * 50k-URL limit by truncating.
 *
 *   static        /, /conferences, /institutions, /jel, /deadlines, /methodology
 *   series        evergreen `/conferences/<slug>` hubs (accumulate links)
 *   editions      `/conferences/<slug>/<year>` programme/CFP pages
 *   institutions  `/institution/<id>` (indexable tail)
 *   jel           `/jel/<code-slug>` research hubs
 *   deadlines     `/deadlines/<code-slug>` field deadline hubs
 *
 * Authors are intentionally absent: occurrence-level raw-name author pages are
 * noindex (ADR-024) and must never enter the index.
 */
export const revalidate = 3600;


const PAGE = 50_000;

const IDS = ["static", "series", "editions", "institutions", "jel", "deadlines"] as const;
type SitemapId = (typeof IDS)[number];

export async function generateSitemaps() {
  return IDS.map((id) => ({ id }));
}

export default async function sitemap(props: { id: Promise<string> }): Promise<MetadataRoute.Sitemap> {
  const id = (await props.id) as SitemapId;
  const now = new Date();

  if (id === "static") {
    return [
      { path: "", priority: 1, freq: "daily" as const },
      { path: "/conferences", priority: 0.9, freq: "weekly" as const },
      { path: "/deadlines", priority: 0.9, freq: "daily" as const },
      { path: "/newsletter", priority: 0.5, freq: "monthly" as const },
      { path: "/institutions", priority: 0.8, freq: "weekly" as const },
      { path: "/jel", priority: 0.7, freq: "weekly" as const },
      { path: "/methodology", priority: 0.4, freq: "monthly" as const },
    ].map((route) => ({
      url: canonicalUrl(route.path),
      lastModified: now,
      changeFrequency: route.freq,
      priority: route.priority,
    }));
  }

  if (id === "series") {
    const series = await getSeriesSlugIndex();
    return series.slice(0, PAGE).map((row) => ({
      url: canonicalUrl(`/conferences/${row.slug}`),
      lastModified: now,
      changeFrequency: "weekly",
      priority: 0.8,
    }));
  }

  if (id === "editions") {
    const [editions, slugs] = await Promise.all([getAllConferenceEditions(), getSeriesSlugIndex()]);
    const slugBySeries = new Map(slugs.map((row) => [row.series_id, row.slug]));
    // Latest edition per series (highest year) earns higher priority.
    const latestYear = new Map<string, number>();
    for (const row of editions) {
      latestYear.set(row.series_id, Math.max(latestYear.get(row.series_id) ?? 0, row.year));
    }
    return editions
      .filter((row) => slugBySeries.has(row.series_id))
      .slice(0, PAGE)
      .map((row) => {
        const isLatest = latestYear.get(row.series_id) === row.year;
        return {
          url: canonicalUrl(conferenceEditionPath(slugBySeries.get(row.series_id)!, row.year)),
          lastModified: row.last_updated ? new Date(row.last_updated) : now,
          changeFrequency: isLatest ? ("weekly" as const) : ("monthly" as const),
          priority: isLatest ? 0.8 : 0.5,
        };
      });
  }

  if (id === "institutions") {
    const institutions = await getAllInstitutions();
    // Only indexable institutions (>=5 papers or >=2 editions); thin ones are
    // noindex on the page and must not appear here either.
    const slugById = await getInstitutionSlugMap();
    return institutions
      .filter((row) => isInstitutionIndexable(Number(row.papers), Number(row.editions)))
      .slice(0, PAGE)
      .map((row) => ({
        url: canonicalUrl(institutionPath(slugById[row.institution_id] ?? row.institution_id)),
        lastModified: now,
        changeFrequency: "monthly",
        priority: 0.5,
      }));
  }

  if (id === "deadlines") {
    return (await getJelSlugIndex())
      .filter((row) => row.code.length <= 2)
      .slice(0, PAGE)
      .map((row) => ({
        url: canonicalUrl(`/deadlines/${row.slug}`),
        lastModified: now,
        changeFrequency: "daily",
        priority: row.code.length === 1 ? 0.8 : 0.7,
      }));
  }

  // jel — level-1 and level-2 codes only (deep codes are drill-downs off the
  // level-2 hub and share its content).
  const baseline = await getJelBaseline();
  const slugs = await getJelSlugIndex();
  const slugByCode = new Map(slugs.map((row) => [row.code, row.slug]));
  const codes = new Set<string>();
  for (const row of baseline) {
    // Only codes with enough papers to clear the thin-content threshold.
    if (row.level === "level1" && row.code && Number(row.papers) >= 5) codes.add(row.code);
    if (row.level === "level2" && row.level2 && Number(row.papers) >= 5) codes.add(row.level2);
  }
  return [...codes]
    .filter((code) => slugByCode.has(code))
    .slice(0, PAGE)
    .map((code) => ({
      url: canonicalUrl(`/jel/${slugByCode.get(code)}`),
      lastModified: now,
      changeFrequency: code.length === 1 ? "weekly" : "monthly",
      priority: code.length === 1 ? 0.7 : 0.6,
    }));
}
