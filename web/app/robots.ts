import type { MetadataRoute } from "next";
import { siteUrl } from "@/lib/urls";

/**
 * Crawler policy.
 *
 * Entity pages (conferences, institutions, JEL) are the programmatic-SEO surface and
 * are open to every crawler, including AI/LLM agents, so they can rank and be cited.
 *
 * Disallowed, because they render unbounded query-driven views:
 *   /search, /api/ — interactive, query-driven.
 *
 * Filter/pagination variants (e.g. `/conferences?jel=E31`) are NOT disallowed
 * wholesale here: they carry a page-level canonical pointing at the clean page
 * and render `noindex` where appropriate, so crawlers discover and consolidate
 * them instead of losing the links. A blanket `*?*` disallow also blocked the
 * cacheable `/api/papers?...` loader and every legitimate query surface.
 *
 * Author pages are crawlable: those with >= 3 appearances are indexed, thinner
 * stubs self-declare `noindex, follow` at the page level (so crawlers still walk
 * their links). No sitemap lists them, and they are not disallowed here.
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
      { userAgent: AI_AND_SEARCH_CRAWLERS, allow: "/", disallow: DISALLOW },
    ],
    sitemap: `${base}/sitemap.xml`,
    host: base,
  };
}
