import type { MetadataRoute } from "next";
import { siteUrl } from "@/lib/urls";

/**
 * Crawler policy.
 *
 * Entity pages (conferences, institutions, JEL) are the programmatic-SEO surface and
 * are open to every crawler, including AI/LLM agents, so they can rank and be cited.
 *
 * Disallowed, because they render unbounded query-driven views or an unbounded
 * set of origin-rendered pages:
 *   /search, /api/          — interactive, query-driven.
 *   /author/                — occurrence-level raw-name author pages. There are
 *                             ~24k of them, none are in the sitemap, and thin
 *                             stubs are already `noindex` (ADR-024). They are the
 *                             cheapest way for a crawler to mint thousands of
 *                             distinct cold origin renders (`resolve_author_slug`
 *                             + `get_author_appearances`), which is what pins the
 *                             single-vCPU Supabase origin during a crawl burst.
 *                             Disallowing keeps them reachable by users and
 *                             in-app links (robots only governs crawlers) while
 *                             removing the unbounded crawl fan-out. Users still
 *                             reach them via site search; the pages stay live.
 *
 * Filter/pagination variants (e.g. `/conferences?jel=E31`) are NOT disallowed
 * wholesale here: they carry a page-level canonical pointing at the clean page
 * and render `noindex` where appropriate, so crawlers discover and consolidate
 * them instead of losing the links. A blanket `*?*` disallow also blocked the
 * cacheable `/api/papers?...` loader and every legitimate query surface.
 */
const DISALLOW = ["/search", "/api/", "/author/"];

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
