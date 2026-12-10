import type { MetadataRoute } from "next";
import {
  getAllConferenceEditions,
  getAllInstitutions,
  getJelBaseline,
  getSeriesIndex,
  getSeriesLatestEditions,
} from "@/lib/data";
import { siteUrl } from "@/lib/urls";

/**
 * Entity-split sitemaps. Next serves these at `/sitemap/[id].xml` and links them
 * from the `/sitemap.xml` index. Each child is capped at Google's 50k-URL limit
 * by offsetting into the entity list.
 *
 * Authors are intentionally absent: occurrence-level raw-name author pages are
 * noindex (ADR-024) and must never enter the index.
 */
export const revalidate = 3600;

const PAGE = 50_000;

const IDS = ["static", "conferences", "institutions", "jel"] as const;
type SitemapId = (typeof IDS)[number];

export async function generateSitemaps() {
  return [{ id: "static" }, { id: "conferences" }, { id: "institutions" }, { id: "jel" }];
}

export default async function sitemap(props: { id: Promise<string> }): Promise<MetadataRoute.Sitemap> {
  const id = (await props.id) as SitemapId;
  const base = siteUrl();
  const now = new Date();

  if (id === "static") {
    return [
      { path: "", priority: 1, freq: "daily" as const },
      { path: "/conferences", priority: 0.9, freq: "weekly" as const },
      { path: "/institutions", priority: 0.8, freq: "weekly" as const },
      { path: "/jel", priority: 0.7, freq: "weekly" as const },
      { path: "/methodology", priority: 0.4, freq: "monthly" as const },
    ].map((route) => ({
      url: `${base}${route.path}`,
      lastModified: now,
      changeFrequency: route.freq,
      priority: route.priority,
    }));
  }

  if (id === "conferences") {
    const [editions, series] = await Promise.all([getAllConferenceEditions(), getSeriesIndex()]);
    const latest = await getSeriesLatestEditions(series.map((row) => row.series_id));
    // A series' latest programme edition earns a higher priority / faster cadence.
    const latestBySeries = new Map(latest.map((row) => [row.series_id, row.edition_id]));
    return editions.slice(0, PAGE).map((row) => ({
      url: `${base}/conference/${row.edition_id}`,
      lastModified: row.last_updated ? new Date(row.last_updated) : now,
      changeFrequency: latestBySeries.get(row.series_id) === row.edition_id ? "weekly" : "monthly",
      priority: latestBySeries.get(row.series_id) === row.edition_id ? 0.8 : 0.5,
    }));
  }

  if (id === "institutions") {
    const institutions = await getAllInstitutions();
    return institutions.slice(0, PAGE).map((row) => ({
      url: `${base}/institution/${row.institution_id}`,
      lastModified: now,
      changeFrequency: "monthly",
      priority: 0.5,
    }));
  }

  // jel
  const baseline = await getJelBaseline();
  const codes = new Set<string>();
  for (const row of baseline) {
    if (row.level === "level1" && row.code) codes.add(row.code);
    if (row.level === "level2" && row.level2) codes.add(row.level2);
  }
  return [...codes].slice(0, PAGE).map((code) => ({
    url: `${base}/jel/${code}`,
    lastModified: now,
    changeFrequency: code.length === 1 ? "weekly" : "monthly",
    priority: code.length === 1 ? 0.7 : 0.6,
  }));
}
