import type { MetadataRoute } from "next";
import { getInstitutionOptions, getJelBaseline, getSeriesLatestEditions, getSeriesIndex } from "@/lib/data";
import { siteUrl } from "@/lib/urls";

export const revalidate = 3600;

export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const base = siteUrl();
  const now = new Date();

  const staticRoutes: MetadataRoute.Sitemap = [
    "",
    "/conferences",
    "/institutions",
    "/jel",
    "/methodology",
  ].map((path) => ({
    url: `${base}${path}`,
    lastModified: now,
    changeFrequency: "weekly",
    priority: path === "" ? 1 : 0.7,
  }));

  const [series, baseline, institutions] = await Promise.all([
    getSeriesIndex(),
    getJelBaseline(),
    getInstitutionOptions(),
  ]);

  const seriesIds = series.map((row) => row.series_id);
  const latest = await getSeriesLatestEditions(seriesIds);

  const conferenceRoutes: MetadataRoute.Sitemap = latest.map((row) => ({
    url: `${base}/conference/${row.edition_id}`,
    lastModified: now,
    changeFrequency: "weekly",
    priority: 0.8,
  }));

  const jelCodes = new Set<string>();
  for (const row of baseline) {
    if (row.level === "level1" && row.code) jelCodes.add(row.code);
    if (row.level === "level2" && row.level2) jelCodes.add(row.level2);
  }
  const jelRoutes: MetadataRoute.Sitemap = [...jelCodes].map((code) => ({
    url: `${base}/jel/${code}`,
    lastModified: now,
    changeFrequency: "monthly",
    priority: 0.6,
  }));

  const institutionRoutes: MetadataRoute.Sitemap = institutions.map((row) => ({
    url: `${base}/institution/${row.id}`,
    lastModified: now,
    changeFrequency: "monthly",
    priority: 0.5,
  }));

  return [...staticRoutes, ...conferenceRoutes, ...jelRoutes, ...institutionRoutes];
}
