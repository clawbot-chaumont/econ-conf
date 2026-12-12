import type { MetadataRoute } from "next";
import { siteUrl } from "@/lib/urls";

/**
 * Crawler policy.
 *
 * Entity pages (conferences, institutions, JEL) are the programmatic-SEO surface and
 * are open to every crawler, including AI/LLM agents, so they can rank and be cited.
 *
 * Disallowed, because they render unbounded dynamic views or must stay out of the index:
 *   /search, /api/ — interactive, query-driven.
 *   *?*            — filter/pagination variants; their canonical points at the clean page.
 *
 * Author pages are crawlable: those with >= 3 appearances are indexed, thinner
 * stubs self-declare `noindex, follow` at the page level (so crawlers still walk
 * their links). No sitemap lists them, and they are not disallowed here.
 */
const DISALLOW = ["/search", "/api/", "*?*"];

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
      { userAgent: AI_AND_SEARCH_CRAWLERS, allow: "/", disallow: DISALLOW },
    ],
    sitemap: `${base}/sitemap.xml`,
    host: base,
  };
}
