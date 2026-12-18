import { canonicalUrl } from "@/lib/urls";

/**
 * Shared structured-data node builders. Each returns a schema.org node object;
 * pages combine them into one `@graph` via {@link graph}. Every builder omits
 * fields whose source value is missing — we never invent data.
 */

type Node = Record<string, unknown>;

/**
 * Truncate prose to at most `maxChars`, cutting on a word boundary and marking
 * the cut with an ellipsis. Google shows roughly 155–160 characters of a
 * snippet, so callers format their sentence to put the salient facts first.
 */
export function trimWords(text: string, maxChars = 155): string {
  if (text.length <= maxChars) return text;
  const cut = text.slice(0, maxChars - 1);
  const lastSpace = cut.lastIndexOf(" ");
  return `${(lastSpace > 0 ? cut.slice(0, lastSpace) : cut).trimEnd()}…`;
}

/**
 * Drop a trailing 4-digit year (optionally parenthesised) from a name, so a
 * series name that still embeds its edition year does not render as
 * "… 2026 2026" when the year is shown alongside the edition. Requires leading
 * whitespace so acronyms and numbers that merely end in digits are untouched.
 */
export function stripTrailingYear(name: string): string {
  return name.replace(/\s+\(?(19|20)\d{2}\)?\s*$/, "").trim();
}

/** Join the non-empty parts with a single literal space (for summary sentences). */
export function spaced(...parts: (string | number | null | undefined)[]): string {
  return parts
    .filter((part) => part !== null && part !== undefined && `${part}`.trim() !== "")
    .join(" ");
}

export function breadcrumbList(
  items: { name: string; path?: string }[],
): Node {
  return {
    "@type": "BreadcrumbList",
    itemListElement: items.map((item, index) => ({
      "@type": "ListItem",
      position: index + 1,
      name: item.name,
      ...(item.path ? { item: canonicalUrl(item.path) } : {}),
    })),
  };
}

export function webSite(origin: string): Node {
  return {
    "@type": "WebSite",
    "@id": `${origin}/#website`,
    name: "Economics Work in Progress",
    alternateName: "Econ WIP",
    url: origin,
    description:
      "Economics conference programmes, papers, authors, institutions and JEL topics, spanning years before publication.",
    potentialAction: {
      "@type": "SearchAction",
      target: { "@type": "EntryPoint", urlTemplate: `${origin}/search?q={search_term_string}` },
      "query-input": "required name=search_term_string",
    },
  };
}

export function siteOrganization(origin: string): Node {
  return {
    "@type": "Organization",
    "@id": `${origin}/#organization`,
    name: "Economics Work in Progress",
    alternateName: "Econ WIP",
    url: origin,
    logo: `${origin}/icon.png`,
  };
}

/** `Event` node for a conference edition. */
export function conferenceEvent(input: {
  name: string;
  description?: string | null;
  startDate?: string | null;
  endDate?: string | null;
  url: string;
  city?: string | null;
  country?: string | null;
  host?: string | null;
  cancelled?: boolean;
}): Node {
  const address: Node = { "@type": "PostalAddress" };
  if (input.city) address.addressLocality = input.city;
  if (input.country) address.addressCountry = input.country;
  return {
    "@type": "Event",
    "@id": `${input.url}#event`,
    name: input.name,
    ...(input.description ? { description: input.description } : {}),
    ...(input.startDate ? { startDate: input.startDate } : {}),
    ...(input.endDate ? { endDate: input.endDate } : {}),
    eventAttendanceMode: "https://schema.org/OfflineEventAttendanceMode",
    eventStatus: input.cancelled
      ? "https://schema.org/EventCancelled"
      : "https://schema.org/EventScheduled",
    url: input.url,
    location: {
      "@type": "Place",
      name: [input.city, input.country].filter(Boolean).join(", ") || input.name,
      address: Object.keys(address).length > 1 ? address : undefined,
    },
    ...(input.host
      ? { organizer: { "@type": "Organization", name: input.host } }
      : {}),
  };
}

/** `ItemList` of named members with an optional count (sessions, venues, ...). */
export function itemList(input: {
  name: string;
  items: { name: string; url?: string; count?: number }[];
}): Node {
  return {
    "@type": "ItemList",
    name: input.name,
    numberOfItems: input.items.length,
    itemListElement: input.items.map((item, index) => ({
      "@type": "ListItem",
      position: index + 1,
      item: {
        "@type": "Thing",
        name: item.name,
        ...(item.url ? { url: item.url } : {}),
      },
    })),
  };
}

/** `ResearchOrganization` node for an institution, keyed by ROR when present. */
export function institutionOrganization(input: {
  name: string;
  url: string;
  rorId?: string | null;
  country?: string | null;
  knowsAbout?: string[];
}): Node {
  const ror = input.rorId
    ? input.rorId.startsWith("http")
      ? input.rorId
      : `https://ror.org/${input.rorId}`
    : null;
  return {
    "@type": "ResearchOrganization",
    "@id": `${input.url}#organization`,
    name: input.name,
    url: input.url,
    ...(ror ? { identifier: ror, sameAs: [ror] } : {}),
    ...(input.country
      ? { address: { "@type": "PostalAddress", addressCountry: input.country } }
      : {}),
    ...(input.knowsAbout && input.knowsAbout.length
      ? { knowsAbout: input.knowsAbout }
      : {}),
  };
}

/** `DefinedTerm` node for a JEL classification code. */
export function jelDefinedTerm(input: { code: string; name?: string | null; url: string }): Node {
  return {
    "@type": "DefinedTerm",
    "@id": `${input.url}#term`,
    name: input.name ?? input.code,
    termCode: input.code,
    inDefinedTermSet: { "@type": "DefinedTermSet", name: "JEL Classification" },
    url: input.url,
  };
}

/**
 * `Dataset` node — signals to Google Dataset Search and academic crawlers that a
 * hub is a structured corpus. Used on /methodology, series hubs and JEL hubs.
 */
export function dataset(input: {
  name: string;
  description: string;
  url: string;
  temporalCoverage?: string | null;
  spatialCoverage?: string | null;
  keywords?: string[];
  creatorName?: string;
}): Node {
  return {
    "@type": "Dataset",
    name: input.name,
    description: input.description,
    url: input.url,
    isAccessibleForFree: true,
    ...(input.temporalCoverage ? { temporalCoverage: input.temporalCoverage } : {}),
    ...(input.spatialCoverage
      ? { spatialCoverage: { "@type": "Place", name: input.spatialCoverage } }
      : {}),
    ...(input.keywords && input.keywords.length ? { keywords: input.keywords } : {}),
    creator: {
      "@type": "Organization",
      name: input.creatorName ?? "Economics Work in Progress (Econ WIP)",
    },
  };
}

/**
 * Thin-content guard for programmatic pages (consultant §2). Pages below the
 * threshold emit `noindex, follow` and are kept out of sitemaps, so the index
 * only ever holds pages with enough real data to rank.
 */
export const INDEX_THRESHOLDS = {
  institutionPapers: 3,
  institutionEditions: 2,
  jelPapers: 5,
  conferencePapers: 5,
} as const;

export function isInstitutionIndexable(papers: number, editions: number): boolean {
  return papers >= INDEX_THRESHOLDS.institutionPapers || editions >= INDEX_THRESHOLDS.institutionEditions;
}

export function isJelIndexable(papers: number): boolean {
  return papers >= INDEX_THRESHOLDS.jelPapers;
}

export function isConferenceIndexable(papers: number, hasProgramme: boolean): boolean {
  // A programme edition needs real papers; an upcoming edition (no programme yet)
  // is a legitimate, useful CFP page and stays indexable.
  return !hasProgramme || papers >= INDEX_THRESHOLDS.conferencePapers;
}

export type EditionSubstance = {
  papers: number;
  startDate?: string | null;
  cfpDeadline?: string | null;
  cfpStatus?: string | null;
  cfpVerifiedAt?: string | null;
};

/**
 * An edition is worth crawling when it has a published programme or at least a
 * verified date (conference start date, or a confirmed/verified CFP deadline).
 * Empty "TBA" stubs are neither useful to readers nor eligible for a sitemap.
 * Used by both the page's robots meta and the editions sitemap so they agree.
 */
export function isEditionSubstantive(input: EditionSubstance): boolean {
  if (input.papers > 0) return true;
  if (input.startDate) return true;
  const hasCfp = Boolean(input.cfpDeadline);
  return hasCfp && (input.cfpStatus === "confirmed" || Boolean(input.cfpVerifiedAt));
}

export function isEditionIndexable(input: EditionSubstance): boolean {
  if (!isEditionSubstantive(input)) return false;
  if (input.papers > 0) return input.papers >= INDEX_THRESHOLDS.conferencePapers;
  return true;
}

/** True when the request carries at least one non-empty query parameter. */
export function hasQueryParams(
  searchParams?: Record<string, string | string[] | undefined> | null,
): boolean {
  if (!searchParams) return false;
  return Object.values(searchParams).some((value) =>
    Array.isArray(value) ? value.some(Boolean) : Boolean(value),
  );
}

/**
 * robots meta for an entity page (ADR-040). Filter/sort variants such as
 * `/jel/J?conference=…` are `noindex, follow`: the canonical already points at the
 * clean URL, and the variant should not compete with it in the index. Everything
 * else follows the page's own indexability rule.
 */
export function entityRobots(
  indexable: boolean,
  searchParams?: Record<string, string | string[] | undefined> | null,
): { index: boolean; follow: true } {
  return { index: indexable && !hasQueryParams(searchParams), follow: true };
}
