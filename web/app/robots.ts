import type { MetadataRoute } from "next";
import { siteUrl } from "@/lib/urls";

export default function robots(): MetadataRoute.Robots {
  return {
    rules: [
      {
        userAgent: "*",
        allow: "/",
        // Block only URLs that render dynamic, uncached views: the interactive
        // search form and any query-parameter variant (filters, pagination,
        // compare). Clean path-based pages are listed in the sitemap and served
        // from cache.
        disallow: ["/search", "/api/", "*?*"],
      },
    ],
    sitemap: `${siteUrl()}/sitemap.xml`,
  };
}
