import { siteUrl } from "@/lib/urls";

/**
 * `/llms.txt` — a short Markdown map for AI crawlers and LLM agents that honour
 * the emerging convention. Deliberately small and stable; it points at the
 * canonical human pages rather than duplicating data.
 */
export const revalidate = 86400;

export function GET() {
  const base = siteUrl();
  const body = `# Economics Work in Progress (Econ WIP)

> A corpus of economics conference programmes: papers, authors, institutions and JEL topics, spanning years before publication. Source: official conference programmes, normalised and linked.

## Primary sections
- [Conferences](${base}/conferences/): every conference series and its latest published programme.
- [Institutions](${base}/institutions/): economics institutions ranked by conference papers.
- [Topics (JEL)](${base}/jel/): conferences, institutions and papers by JEL research field.
- [Methodology](${base}/methodology/): how programmes are collected, matched to institutions (ROR) and classified (JEL).

## Notes
- Conference pages: \`${base}/conferences/{series-slug}/{year}/\` (e.g. \`${base}/conferences/aea/2026/\`).
- Institution pages: \`${base}/institution/{slug}/\`.
- JEL pages: \`${base}/jel/{code}/\` (e.g. \`${base}/jel/G/\`).
- Author pages: \`${base}/author/{slug}/\` — raw name occurrences (not merged identities); indexable and listed in ${base}/sitemap-authors.xml.
- Machine-readable sitemaps: ${base}/sitemap.xml (root-level children: ${base}/sitemap-static.xml, ${base}/sitemap-series.xml, ${base}/sitemap-editions.xml, ${base}/sitemap-institutions.xml, ${base}/sitemap-jel.xml, ${base}/sitemap-deadlines.xml, ${base}/sitemap-authors.xml).
`;
  return new Response(body, {
    headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "public, s-maxage=86400" },
  });
}
