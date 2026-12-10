/**
 * Country flag helpers. Institution countries come from ROR as plain English
 * names (e.g. "The Netherlands", "DR Congo", "Türkiye"), so we map them to
 * ISO 3166-1 alpha-2 codes and render a flag image from a CDN. Images are used
 * instead of Unicode regional-indicator emoji because Windows/Edge cannot
 * compose emoji flags (no color flag glyph font), so they would show as stray
 * letters or tofu boxes.
 */

const COUNTRY_ISO: Record<string, string> = {
  afghanistan: "AF",
  albania: "AL",
  algeria: "DZ",
  argentina: "AR",
  armenia: "AM",
  australia: "AU",
  austria: "AT",
  azerbaijan: "AZ",
  bahrain: "BH",
  bangladesh: "BD",
  belgium: "BE",
  bolivia: "BO",
  brazil: "BR",
  bulgaria: "BG",
  burundi: "BI",
  cameroon: "CM",
  canada: "CA",
  chile: "CL",
  china: "CN",
  colombia: "CO",
  "costa rica": "CR",
  croatia: "HR",
  cyprus: "CY",
  "czech republic": "CZ",
  czechia: "CZ",
  denmark: "DK",
  "dr congo": "CD",
  "democratic republic of the congo": "CD",
  ecuador: "EC",
  egypt: "EG",
  estonia: "EE",
  "faroe islands": "FO",
  finland: "FI",
  france: "FR",
  georgia: "GE",
  germany: "DE",
  ghana: "GH",
  greece: "GR",
  "hong kong": "HK",
  hungary: "HU",
  iceland: "IS",
  india: "IN",
  indonesia: "ID",
  iran: "IR",
  iraq: "IQ",
  ireland: "IE",
  israel: "IL",
  italy: "IT",
  "ivory coast": "CI",
  "côte d'ivoire": "CI",
  japan: "JP",
  jordan: "JO",
  kazakhstan: "KZ",
  kenya: "KE",
  kuwait: "KW",
  latvia: "LV",
  lebanon: "LB",
  liechtenstein: "LI",
  lithuania: "LT",
  luxembourg: "LU",
  macao: "MO",
  macau: "MO",
  malawi: "MW",
  malaysia: "MY",
  malta: "MT",
  mexico: "MX",
  monaco: "MC",
  montenegro: "ME",
  morocco: "MA",
  netherlands: "NL",
  "the netherlands": "NL",
  "new zealand": "NZ",
  nigeria: "NG",
  "north macedonia": "MK",
  norway: "NO",
  pakistan: "PK",
  peru: "PE",
  philippines: "PH",
  poland: "PL",
  portugal: "PT",
  qatar: "QA",
  romania: "RO",
  russia: "RU",
  "russian federation": "RU",
  "saudi arabia": "SA",
  serbia: "RS",
  singapore: "SG",
  slovakia: "SK",
  slovenia: "SI",
  "south africa": "ZA",
  "south korea": "KR",
  "korea": "KR",
  spain: "ES",
  sweden: "SE",
  switzerland: "CH",
  taiwan: "TW",
  thailand: "TH",
  tunisia: "TN",
  türkiye: "TR",
  turkey: "TR",
  uganda: "UG",
  ukraine: "UA",
  "united arab emirates": "AE",
  "united kingdom": "GB",
  "united states": "US",
  "united states of america": "US",
  uruguay: "UY",
  vietnam: "VN",
  zambia: "ZM",
};

export function countryIso(country: string | null | undefined): string | null {
  if (!country) return null;
  return COUNTRY_ISO[country.trim().toLowerCase()] ?? null;
}

/**
 * ISO alpha-2 code used as a short prefix for institution labels, e.g.
 * "FR CentraleSupélec". Rendered as text (not a Unicode emoji flag) because
 * Windows/Edge cannot compose regional-indicator flags; falls back to an empty
 * string when the country is unknown so labels never start with a stray space.
 */
export function countryEmojiCode(country: string | null | undefined): string {
  return countryIso(country) ?? "";
}

/**
 * Small, cacheable flag image for a country name (e.g. "germany" -> DE).
 * Returns `null` when the country has no ISO mapping so callers can skip it.
 * flagcdn serves lightweight SVGs that render identically on every platform.
 */
export function countryFlagUrl(country: string | null | undefined, width = 40): string | null {
  const iso = countryIso(country);
  if (!iso) return null;
  return `https://flagcdn.com/w${width}/${iso.toLowerCase()}.png`;
}
