/**
 * Canonical site origin, without a trailing slash.
 *
 * Resolution order:
 *   1. `NEXT_PUBLIC_SITE_URL` — explicit production domain (e.g. https://www.econwip.eu).
 *      Declared on the Worker in `cloudflare.config.ts` and inlined at build time.
 *   2. `http://localhost:3000` — local dev only.
 *
 * THIS MUST NEVER RESOLVE TO LOCALHOST IN PRODUCTION: sitemaps, canonical tags and
 * OpenGraph URLs all derive from it.
 */
export const siteUrl = () => {
  const explicit = process.env.NEXT_PUBLIC_SITE_URL?.trim();
  if (explicit) return explicit.replace(/\/$/, "");
  return "http://localhost:3000";
};

/**
 * Normalize a site path to the canonical trailing-slash shape used by
 * `trailingSlash: true`. The root stays `/`; query/hash are stripped.
 */
export const withTrailingSlash = (path: string): string => {
  const clean = path.split("?")[0].split("#")[0] || "/";
  const withSlash = clean.startsWith("/") ? clean : `/${clean}`;
  return withSlash === "/" ? "/" : `${withSlash.replace(/\/+$/, "")}/`;
};

/** Absolute canonical URL for a site path; the query string is always dropped. */
export const canonicalUrl = (path: string): string => `${siteUrl()}${withTrailingSlash(path)}`;

/**
 * Canonical path for an institution page: `/institution/<slug>/`. The slug is
 * keyword-bearing and collision-aware (see `lib/entitySlugs`); it is the key the
 * page resolves by. The only place these paths are built — links, canonical
 * tags, sitemap and redirects all go through it so the shape never drifts.
 */
export const institutionPath = (slug: string): string =>
  withTrailingSlash(`/institution/${slug || "institution"}`);

/**
 * Canonical path for a conference edition:
 * `/conferences/<series-slug>/<year>/`. The legacy `/conference/<editionId>`
 * shape 308-redirects here, so every internal link must build the canonical
 * form directly to avoid a redirect hop.
 */
export const conferenceEditionPath = (seriesSlug: string, year: number | string): string =>
  withTrailingSlash(`/conferences/${seriesSlug}/${year}`);

/**
 * Canonical path for an author page: `/author/<slug>/`. The slug is the readable,
 * collision-aware key the page resolves back to one raw name. The only place
 * these paths are built — links, canonical tags and redirects all agree.
 */
export const authorPath = (slug: string): string =>
  withTrailingSlash(`/author/${slug || "author"}`);

/** Base URL of the Cloudflare `econ-conf-api` Worker (ported Edge Functions). */
export const apiBaseUrl = (): string =>
  (process.env.NEXT_PUBLIC_API_BASE_URL ?? "https://econ-conf-api.economicsconferences-app.workers.dev").replace(/\/$/, "");

/** Absolute URL for a ported edge function on the Cloudflare API Worker. */
export const functionsUrl = (name: string) => `${apiBaseUrl()}/functions/v1/${name}`;

/**
 * Headers required to invoke an Edge Function from the browser.
 *
 * This is the ONLY place the public anon key is still used client-side. The
 * Supabase gateway requires a JWT `apikey` header even to reach Edge Functions.
 * The anon role has ALL table/view/RPC grants revoked (migration 0041), so this
 * key is "powerless" for the database — it can only reach the Edge Functions,
 * which validate their own inputs/secrets server-side. Reads never use it.
 */
export const functionsHeaders = (): Record<string, string> => ({
  "Content-Type": "application/json",
});
