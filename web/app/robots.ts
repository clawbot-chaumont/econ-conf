import type { MetadataRoute } from "next";
import { siteUrl } from "@/lib/urls";

/**
 * Crawler policy.
 *
 * Entity pages (conferences, institutions, JEL) are the programmatic-SEO surface and
 * are open to every crawler, including AI/LLM agents, so they can rank and be cited.
 *
 * Disallowed, because they render unbounded query-driven views or non-page
 * endpoints:
 *   /search, /api/          — interactive, query-driven.
 *
 * Author pages (`/author/<slug>/`) are crawlable and indexable (ADR-040).
 *
 * Filter/sort variants (e.g. `/jel/J?conference=…`) are NOT disallowed wholesale:
 * a `*?*` disallow would also block the cacheable `/api/papers?...` loader and
 * would hide the `noindex` directive from crawlers. Those pages instead render
 * `noindex, follow` with a canonical to the clean URL (see `entityRobots`).
 */
const DISALLOW = ["/search", "/api/"];

const AI_AND_SEARCH_CRAWLERS = [
  "GPTBot",
  "OAI-SearchBot",
  "ChatGPT-User",
  "PerplexityBot",
  "Perplexity-User",
  "ClaudeBot",
  "Claude-Web",
  "anthropic-ai",
  "Google-Extended",
  "Applebot",
  "Applebot-Extended",
  "CCBot",
  "cohere-ai",
  "Bytespider",
  "Amazonbot",
  "DuckDuckBot",
  "Bingbot",
];

export default function robots(): MetadataRoute.Robots {
  const base = siteUrl();
  return {
    rules: [
      { userAgent: "*", allow: "/", disallow: DISALLOW },
      // Image Search must be able to crawl every image asset (share cards,
      // icons, OG images). Never block Googlebot-Image in robots.txt.
      { userAgent: "Googlebot-Image", allow: "/" },
      { userAgent: AI_AND_SEARCH_CRAWLERS, allow: "/", disallow: DISALLOW },
    ],
    sitemap: `${base}/sitemap.xml`,
    host: base,
  };
}
