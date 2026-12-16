/**
 * Pure newsletter contracts shared by the web app and the econ-conf-api Worker.
 *
 * A subscriber can follow any additive mix of JEL codes (`ALL` supported),
 * conference slugs/editions, institutions, author names and free-text keywords.
 * Nothing is required in pairs; an empty selection defaults to `ALL` (the
 * EconWIP Frontier Digest).
 */
export type NewsletterCadence = "weekly" | "monthly";

export type NewsletterPreferences = {
  jel_codes: string[];
  conference_slugs: string[];
  institution_slugs: string[];
  author_queries: string[];
  keywords: string[];
  cadence: NewsletterCadence;
};

export type NewsletterPreferencesPatch = Partial<NewsletterPreferences>;

export const NEWSLETTER_CADENCES: { value: NewsletterCadence; label: string }[] = [
  { value: "weekly", label: "Real-time updates" },
  { value: "monthly", label: "Monthly digest" },
];

export const ALL_JEL = "ALL";

export const EMPTY_PREFERENCES: NewsletterPreferences = {
  jel_codes: [],
  conference_slugs: [],
  institution_slugs: [],
  author_queries: [],
  keywords: [],
  cadence: "weekly",
};

export function normalizeStringList(value: unknown, max = 50, maxLength = 120): string[] {
  const arr = Array.isArray(value) ? value : typeof value === "string" && value.trim() ? [value] : [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of arr) {
    if (typeof raw !== "string") continue;
    const v = raw.trim().replace(/\s+/g, " ");
    if (!v || v.length > maxLength) continue;
    const key = v.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(v);
    if (out.length >= max) break;
  }
  return out;
}

/** JEL codes: 1–3 letters (A, E5, E52) or the special `ALL` token. */
export function normalizeJelCodes(value: unknown, max = 50): string[] {
  const arr = Array.isArray(value) ? value : typeof value === "string" && value.trim() ? [value] : [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of arr) {
    if (typeof raw !== "string") continue;
    const code = raw.trim().toUpperCase();
    if (!(code === ALL_JEL || /^[A-Z]{1,3}$/.test(code))) continue;
    if (seen.has(code)) continue;
    seen.add(code);
    out.push(code);
    if (out.length >= max) break;
  }
  return out;
}

/** Slugs/ids used for conferences and institutions: stable lowercase tokens. */
export function normalizeSlugs(value: unknown, max = 50): string[] {
  const arr = Array.isArray(value) ? value : typeof value === "string" && value.trim() ? [value] : [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of arr) {
    if (typeof raw !== "string") continue;
    const slug = raw.trim().toLowerCase();
    if (!/^[a-z0-9][a-z0-9._-]{0,119}$/.test(slug)) continue;
    if (seen.has(slug)) continue;
    seen.add(slug);
    out.push(slug);
    if (out.length >= max) break;
  }
  return out;
}

export function normalizeCadence(value: unknown): NewsletterCadence {
  return value === "monthly" ? "monthly" : "weekly";
}

export function unionList(a: readonly string[], b: readonly string[], max = 50): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const item of [...a, ...b]) {
    const key = item.toLowerCase();
    if (!item || seen.has(key)) continue;
    seen.add(key);
    out.push(item);
    if (out.length >= max) break;
  }
  return out;
}

/** Normalise the full stored/request shape, accepting legacy column names. */
export function normalizePreferences(input: Record<string, unknown> | null | undefined): NewsletterPreferences {
  const src = input ?? {};
  const legacyJel = normalizeJelCodes(src.jel_letters ?? [], 50);
  const legacyInst = normalizeSlugs(src.institution_ids ?? [], 50);
  const jel = normalizeJelCodes(src.jel_codes ?? [], 50);
  const inst = normalizeSlugs(src.institution_slugs ?? [], 50);
  return {
    jel_codes: unionList(jel, legacyJel, 50),
    conference_slugs: normalizeSlugs(src.conference_slugs ?? [], 50),
    institution_slugs: unionList(inst, legacyInst, 50),
    author_queries: normalizeStringList(src.author_queries ?? [], 50, 120),
    keywords: normalizeStringList(src.keywords ?? [], 30, 80),
    cadence: normalizeCadence(src.cadence),
  };
}

/** Partial patch: only keys present in the request are returned. */
export function normalizePreferencesPatch(input: Record<string, unknown> | null | undefined): NewsletterPreferencesPatch {
  const src = input ?? {};
  const patch: NewsletterPreferencesPatch = {};
  if (Array.isArray(src.jel_codes) || Array.isArray(src.jel_letters)) {
    patch.jel_codes = normalizeJelCodes(src.jel_codes ?? src.jel_letters, 50);
  }
  if (Array.isArray(src.conference_slugs)) {
    patch.conference_slugs = normalizeSlugs(src.conference_slugs, 50);
  }
  if (Array.isArray(src.institution_slugs) || Array.isArray(src.institution_ids)) {
    patch.institution_slugs = normalizeSlugs(src.institution_slugs ?? src.institution_ids, 50);
  }
  if (Array.isArray(src.author_queries)) {
    patch.author_queries = normalizeStringList(src.author_queries, 50, 120);
  }
  if (Array.isArray(src.keywords)) {
    patch.keywords = normalizeStringList(src.keywords, 30, 80);
  }
  if (src.cadence !== undefined) {
    patch.cadence = normalizeCadence(src.cadence);
  }
  return patch;
}

/** Additive merge used when an email subscribes again from another page. */
export function mergePreferences(
  existing: Partial<NewsletterPreferences> & Record<string, unknown>,
  incoming: NewsletterPreferences,
): NewsletterPreferences {
  const base = normalizePreferences(existing);
  return {
    jel_codes: unionList(base.jel_codes, incoming.jel_codes, 50),
    conference_slugs: unionList(base.conference_slugs, incoming.conference_slugs, 50),
    institution_slugs: unionList(base.institution_slugs, incoming.institution_slugs, 50),
    author_queries: unionList(base.author_queries, incoming.author_queries, 50),
    keywords: unionList(base.keywords, incoming.keywords, 30),
    cadence: incoming.cadence || base.cadence,
  };
}

/** Does this preferences object have any explicit context (else it is the ALL digest)? */
export function hasSelection(prefs: NewsletterPreferencesPatch): boolean {
  return Boolean(
    (prefs.jel_codes && prefs.jel_codes.length) ||
    (prefs.conference_slugs && prefs.conference_slugs.length) ||
    (prefs.institution_slugs && prefs.institution_slugs.length) ||
    (prefs.author_queries && prefs.author_queries.length) ||
    (prefs.keywords && prefs.keywords.length),
  );
}

export function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

export function humanizeSlug(slug: string): string {
  return slug
    .replace(/^(ror_|inst_)/, "")
    .replace(/[-_]+/g, " ")
    .replace(/\b\w/g, (c) => c.toUpperCase())
    .trim();
}

export type EmailContent = { subject: string; html: string; text: string };

/** Human-readable cadence label used in the setup summaries. */
export function cadenceDisplay(cadence: NewsletterCadence): string {
  return cadence === "monthly" ? "Monthly digest" : "Real-time updates";
}

/** Full conference name for a stored series/edition slug, with a readable fallback. */
export function conferenceDisplayName(slug: string, labels?: Record<string, string>): string {
  const explicit = labels?.[slug] ?? labels?.[slug.toLowerCase()];
  if (explicit) return explicit;
  return humanizeSlug(slug).replace(/\s+(19|20)\d{2}$/, "").trim() || slug;
}

function siteOrigin(site: string | undefined): string {
  return (site || "https://www.econwip.eu").replace(/\/+$/, "");
}

function preheaderHtml(text: string): string {
  return `<div style="display:none;max-height:0;overflow:hidden;opacity:0;color:transparent;mso-hide:all">${escapeHtml(text)}</div>`;
}

type ConfirmationArgs = {
  site: string;
  confirmUrl: string;
  unsubscribeUrl: string;
  contextLabel: string;
  preferences: NewsletterPreferences;
  /** Optional series_id/edition_id → full conference name lookup from the corpus. */
  conferenceLabels?: Record<string, string>;
};

function preferenceLines(prefs: NewsletterPreferences, conferenceLabels?: Record<string, string>): string[] {
  const lines: string[] = [];
  const jelFields = prefs.jel_codes.length ? prefs.jel_codes.join(", ") : ALL_JEL;
  lines.push(`JEL fields: ${jelFields}`);
  if (prefs.conference_slugs.length) {
    lines.push(
      `Conferences: ${prefs.conference_slugs
        .map((slug) => conferenceDisplayName(slug, conferenceLabels))
        .join(", ")}`,
    );
  }
  if (prefs.institution_slugs.length) {
    lines.push(`Institutions: ${prefs.institution_slugs.map(humanizeSlug).join(", ")}`);
  }
  if (prefs.author_queries.length) lines.push(`Authors: ${prefs.author_queries.join(", ")}`);
  if (prefs.keywords.length) lines.push(`Keywords: ${prefs.keywords.join(", ")}`);
  lines.push(`Cadence: ${cadenceDisplay(prefs.cadence)}`);
  return lines;
}

export function renderConfirmationEmail(args: ConfirmationArgs): EmailContent {
  const subject = "One click to confirm your EconWIP alerts 📬";
  const preview = "Lock in your custom feed for working papers, CFPs, and conference programmes.";
  const lines = preferenceLines(args.preferences, args.conferenceLabels);
  const summaryHtml = lines.map((line) => `<li>${escapeHtml(line)}</li>`).join("");
  const html = `${preheaderHtml(preview)}
  <div style="font-family:system-ui,-apple-system,Segoe UI,sans-serif;max-width:600px;margin:0 auto;color:#1c1917;background:#ffffff">
    <div style="padding:24px 24px 10px;border-bottom:1px solid #e7e5e4">
      <p style="margin:0;font-size:12px;font-weight:600;letter-spacing:.1em;text-transform:uppercase;color:#1a5fb4">EconWIP · Economics Work in Progress</p>
    </div>
    <div style="padding:24px">
      <h1 style="font-size:26px;line-height:1.2;margin:0 0 14px;color:#16233a">One click away from the research frontier</h1>
      <p style="margin:0;font-size:15px;line-height:1.65;color:#44403c">You’re almost set to receive the <strong style="color:#1c1917">EconWIP Frontier Digest</strong>—your curated radar for newly indexed conference papers, open calls for papers, and programme drops.</p>
      <p style="margin:26px 0 24px"><a href="${escapeHtml(args.confirmUrl)}" style="display:inline-block;background:#1a5fb4;color:#ffffff;padding:13px 22px;border-radius:8px;text-decoration:none;font-size:15px;font-weight:600">Confirm my subscription</a></p>
      <div style="border:1px solid #e7e5e4;background:#faf9f6;border-radius:10px;padding:16px 18px">
        <p style="margin:0;font-size:13px;font-weight:600;letter-spacing:.02em;color:#1c1917">Your current setup:</p>
        <ul style="margin:8px 0 0;padding-left:18px;font-size:13px;line-height:1.7;color:#57534e">${summaryHtml}</ul>
      </div>
      <p style="margin:16px 0 0;font-size:12.5px;line-height:1.6;color:#57534e;font-style:italic">Want to fine-tune this? Once confirmed, you can narrow it down by specific JEL codes, conferences, institutions, authors or keywords, and switch cadence—anytime, with no account required.</p>
      <div style="border-top:1px solid #e7e5e4;padding-top:14px;margin-top:24px;font-size:12px;line-height:1.6;color:#78716c">
        Didn’t request this? Simply ignore and delete this email—you won’t be subscribed. · <a href="${escapeHtml(args.unsubscribeUrl)}" style="color:#57534e">Unsubscribe</a>
      </div>
    </div>
  </div>`;
  const text = `EconWIP · Economics Work in Progress

One click away from the research frontier

You’re almost set to receive the EconWIP Frontier Digest—your curated radar for newly indexed conference papers, open calls for papers, and programme drops.

Confirm my subscription: ${args.confirmUrl}

Your current setup:
${lines.map((line) => `- ${line}`).join("\n")}

Want to fine-tune this? Once confirmed, you can narrow it down by specific JEL codes, conferences, institutions, authors or keywords, and switch cadence—anytime, with no account required.

Didn’t request this? Simply ignore and delete this email—you won’t be subscribed.
Unsubscribe: ${args.unsubscribeUrl}`;
  return { subject, html, text };
}

export function renderWelcomeEmail(args: {
  site: string;
  preferencesUrl: string;
  unsubscribeUrl: string;
  preferences: NewsletterPreferences;
  email: string;
  /** Optional series_id/edition_id → full conference name lookup from the corpus. */
  conferenceLabels?: Record<string, string>;
}): EmailContent {
  const site = siteOrigin(args.site);
  const subject = "You’re in! Welcome to EconWIP Frontier Digest";
  const preview = "Never miss a conference drop or CFP again. Here is where to start.";
  const prefs = args.preferences;
  const jelSummary =
    prefs.jel_codes.length && !prefs.jel_codes.includes(ALL_JEL)
      ? `JEL fields ${prefs.jel_codes.join(", ")}`
      : "ALL JEL fields";
  const cadence = cadenceDisplay(prefs.cadence);
  const cadenceSentence =
    prefs.cadence === "monthly"
      ? "we’ll send you freshly indexed conference papers, open calls for papers (CFPs), and new programme drops in a monthly roundup."
      : "we’ll alert you to freshly indexed conference papers, open calls for papers (CFPs), and new programme drops as they happen.";
  const lines = preferenceLines(prefs, args.conferenceLabels);
  const html = `${preheaderHtml(preview)}
  <div style="font-family:system-ui,-apple-system,Segoe UI,sans-serif;max-width:600px;margin:0 auto;color:#1c1917;background:#ffffff">
    <div style="padding:24px 24px 10px;border-bottom:1px solid #e7e5e4">
      <p style="margin:0;font-size:12px;font-weight:600;letter-spacing:.1em;text-transform:uppercase;color:#1a5fb4">EconWIP · Economics Work in Progress</p>
    </div>
    <div style="padding:24px">
      <h1 style="font-size:26px;line-height:1.2;margin:0 0 14px;color:#16233a">Welcome to the EconWIP Frontier Digest</h1>
      <p style="margin:0 0 12px;font-size:15px;line-height:1.65;color:#44403c">You’re officially subscribed—great choice.</p>
      <p style="margin:0 0 20px;font-size:15px;line-height:1.65;color:#44403c">Keeping up with new economics research shouldn’t mean refreshing dozens of conference pages and departmental sites. We track the frontier so you can focus on the research.</p>
      <div style="border:1px solid #e7e5e4;background:#faf9f6;border-radius:10px;padding:16px 18px">
        <p style="margin:0 0 6px;font-size:13px;font-weight:600;letter-spacing:.02em;color:#1c1917">What to expect:</p>
        <p style="margin:0;font-size:13.5px;line-height:1.65;color:#57534e">Based on your current settings (<strong style="color:#1c1917">${escapeHtml(jelSummary)}</strong> · <strong style="color:#1c1917">${escapeHtml(cadence)}</strong>), ${escapeHtml(cadenceSentence)}</p>
        <ul style="margin:10px 0 0;padding-left:18px;font-size:12.5px;line-height:1.7;color:#57534e">${lines.map((line) => `<li>${escapeHtml(line)}</li>`).join("")}</ul>
      </div>
      <div style="margin-top:22px">
        <p style="margin:0 0 4px;font-size:15px;font-weight:600;color:#16233a">Make it truly yours</p>
        <p style="margin:0 0 14px;font-size:14px;line-height:1.65;color:#44403c">Receiving too much or too little? Fine-tune your feed by JEL field, institution, conference, author, or keyword anytime—<strong style="color:#1c1917">no login or password needed.</strong></p>
        <p style="margin:0"><a href="${escapeHtml(args.preferencesUrl)}" style="display:inline-block;background:#1a5fb4;color:#ffffff;padding:12px 20px;border-radius:8px;text-decoration:none;font-size:14px;font-weight:600">Edit my preferences</a></p>
      </div>
      <div style="margin-top:24px;border-top:1px solid #e7e5e4;padding-top:18px">
        <p style="margin:0 0 8px;font-size:15px;font-weight:600;color:#16233a">Don’t wait for your next alert—dive in now:</p>
        <ul style="margin:0;padding-left:18px;font-size:14px;line-height:1.85;color:#44403c">
          <li><a href="${site}/" style="color:#1a5fb4">Latest conferences and papers</a> — See what research just dropped this week.</li>
          <li><a href="${site}/jel/" style="color:#1a5fb4">Explore JEL topics</a> — Track the pulse of your specific subfields.</li>
          <li><a href="${site}/institutions/" style="color:#1a5fb4">Compare institutions</a> — See which departments are driving the latest programmes.</li>
        </ul>
      </div>
      <p style="margin:22px 0 0;font-size:14px;line-height:1.6;color:#44403c">Glad to have you with us,<br><strong style="color:#1c1917">The EconWIP Team</strong></p>
      <div style="border-top:1px solid #e7e5e4;padding-top:14px;margin-top:24px;font-size:12px;line-height:1.6;color:#78716c">
        Too many emails? <a href="${escapeHtml(args.preferencesUrl)}" style="color:#57534e">Edit your cadence</a> or <a href="${escapeHtml(args.unsubscribeUrl)}" style="color:#57534e">Unsubscribe</a> anytime.
      </div>
    </div>
  </div>`;
  const text = `EconWIP · Economics Work in Progress

Welcome to the EconWIP Frontier Digest

You’re officially subscribed—great choice.

Keeping up with new economics research shouldn’t mean refreshing dozens of conference pages and departmental sites. We track the frontier so you can focus on the research.

What to expect:
Based on your current settings (${jelSummary} · ${cadence}), ${cadenceSentence}
${lines.map((line) => `- ${line}`).join("\n")}

Make it truly yours
Receiving too much or too little? Fine-tune your feed by JEL field, institution, conference, author, or keyword anytime—no login or password needed.
Edit my preferences: ${args.preferencesUrl}

Don’t wait for your next alert—dive in now:
- Latest conferences and papers: ${site}/
- Explore JEL topics: ${site}/jel/
- Compare institutions: ${site}/institutions/

Glad to have you with us,
The EconWIP Team

Too many emails? Edit your cadence (${args.preferencesUrl}) or Unsubscribe (${args.unsubscribeUrl}) anytime.`;
  return { subject, html, text };
}

export type DigestChartRow = { label: string; value: number; highlight?: boolean };
export type DigestChart = { institutions: DigestChartRow[]; jel_codes: DigestChartRow[] };
export type DigestBlockItem = { title: string; meta: string; href?: string; chart?: DigestChart };

export type DigestBlock = {
  eyebrow: string;
  title: string;
  items: DigestBlockItem[];
};

const SAMPLE_INSTITUTION_SETS: string[][] = [
  ["Stanford University", "Harvard University", "European Central Bank", "NBER", "World Bank"],
  ["London School of Economics", "Bank of England", "University of Oxford", "Deutsche Bundesbank", "IMF"],
  ["MIT", "University of Chicago", "Federal Reserve Board", "Columbia University", "BIS"],
  ["Toulouse School of Economics", "Banque de France", "Bocconi University", "University of Zurich", "CEPR"],
];

const SAMPLE_JEL_SETS: { code: string; name: string }[][] = [
  [
    { code: "E5", name: "Monetary Policy" },
    { code: "G2", name: "Financial Institutions" },
    { code: "J2", name: "Labor Demand" },
    { code: "F3", name: "International Finance" },
    { code: "H2", name: "Taxation" },
  ],
  [
    { code: "G1", name: "Financial Markets" },
    { code: "E4", name: "Money and Interest Rates" },
    { code: "F4", name: "Trade" },
    { code: "O3", name: "Innovation" },
    { code: "Q5", name: "Environmental Economics" },
  ],
];

function sampleChart(index: number, myInstitution?: string | null): DigestChart {
  const insts = SAMPLE_INSTITUTION_SETS[index % SAMPLE_INSTITUTION_SETS.length];
  const jels = SAMPLE_JEL_SETS[index % SAMPLE_JEL_SETS.length];
  const weights = [42, 35, 28, 22, 17];
  const instRows: DigestChartRow[] = insts.map((label, i) => ({ label, value: weights[i] }));
  if (myInstitution) {
    const matchIndex = instRows.findIndex((row) => row.label.toLowerCase() === myInstitution.toLowerCase());
    if (matchIndex >= 0) {
      instRows[matchIndex] = { ...instRows[matchIndex], highlight: true };
    } else {
      // Not in the top 5: replace the 5th bar with the user's institution in orange.
      instRows[4] = { label: myInstitution, value: Math.max(6, weights[4] - 4), highlight: true };
    }
  }
  return {
    institutions: instRows,
    jel_codes: jels.map((j, i) => ({ label: `${j.code} · ${j.name}`, value: weights[i] - i * 2 })),
  };
}

function titleCase(value: string): string {
  return value.charAt(0).toUpperCase() + value.slice(1);
}

const SAMPLE_AUTHOR_PAPERS = [
  {
    title: "Cash transfers and schooling: long-run evidence from a field experiment",
    venue: "American Economic Association Annual Meeting 2027",
    session: "Development Economics",
  },
  {
    title: "The value of a statistical life in low-income settings",
    venue: "EEA Annual Congress 2026",
    session: "Health & Education",
  },
  {
    title: "Climate adaptation and household consumption",
    venue: "NBER Summer Institute 2026",
    session: "Environment & Development",
  },
];

function sampleKeywordTitle(keyword: string, index: number): string {
  const templates = [
    (k: string) => `${titleCase(k)}: evidence from European conference programmes`,
    (k: string) => `New evidence on ${k} from firm-level data`,
    (k: string) => `${titleCase(k)} and the macroeconomy`,
  ];
  return templates[index % templates.length](keyword);
}

function sampleConferenceLabel(slug: string, labels?: Record<string, string>): string {
  const explicit = labels?.[slug];
  if (explicit) return explicit;
  const humanized = humanizeSlug(slug);
  if (/\b(19|20)\d{2}$/.test(humanized)) return humanized;
  return slug === "aea"
    ? "American Economic Association Annual Meeting 2027"
    : slug === "eea"
      ? "EEA Annual Congress 2027"
      : `${humanized} 2027`;
}

const SAMPLE_INSTITUTION_PAPERS = [
  {
    title: "The transmission of policy rates through bank balance sheets",
    conference: "American Economic Association Annual Meeting 2026",
  },
  {
    title: "Climate risk premia in sovereign bond markets",
    conference: "European Economic Association Congress 2026",
  },
  {
    title: "Firm heterogeneity and the wage-price pass-through",
    conference: "NBER Summer Institute 2026",
  },
  {
    title: "Migration, labor supply and regional wage adjustment",
    conference: "Royal Economic Society Annual Conference 2026",
  },
];

/**
 * Dynamic sample digest: only blocks matching the subscriber's selections are
 * rendered. An empty builder previews the default ALL-economics digest.
 */
export function buildSampleDigest(
  prefs: Pick<NewsletterPreferences, "jel_codes" | "conference_slugs" | "institution_slugs" | "author_queries" | "keywords">,
  options: { myInstitution?: string | null; conferenceLabels?: Record<string, string> } = {},
): DigestBlock[] {
  const jels = prefs.jel_codes.filter((c) => c !== ALL_JEL);
  const allEconomics = prefs.jel_codes.includes(ALL_JEL);
  const jelLabel = jels.length ? jels.join(", ") : "All economics";
  const institutions = prefs.institution_slugs.map(humanizeSlug);
  const conferences = prefs.conference_slugs.map((slug) => sampleConferenceLabel(slug, options.conferenceLabels));
  const authors = prefs.author_queries;
  const keywords = prefs.keywords;
  const hasExplicit = jels.length > 0 || allEconomics || institutions.length > 0 || conferences.length > 0 || authors.length > 0 || keywords.length > 0;
  const blocks: Omit<DigestBlock, "eyebrow">[] = [];

  if (institutions.length) {
    blocks.push({
      title: "New papers from your institutions",
      items: institutions.slice(0, 4).map((name, i) => {
        const paper = SAMPLE_INSTITUTION_PAPERS[i % SAMPLE_INSTITUTION_PAPERS.length];
        return {
          title: paper.title,
          meta: `${name} · ${jelLabel} · ${paper.conference}`,
        };
      }),
    });
  }

  if (jels.length || allEconomics || conferences.length || !hasExplicit) {
    const cfpConfs = conferences.length
      ? conferences
      : ["American Economic Association Annual Meeting 2027", "EEA Annual Congress 2027"];
    blocks.push({
      title: conferences.length && !jels.length && !allEconomics
        ? "Open calls for your tracked conferences"
        : `Open calls for papers matching ${jelLabel}`,
      items: cfpConfs.slice(0, 3).map((name, i) => ({
        title: name,
        meta: i === 0
          ? "Submission deadline 15 Apr 2026 · 14-day reminder included"
          : "Submission deadline 28 Feb 2026 · call verified",
      })),
    });
  }

  if (conferences.length) {
    blocks.push({
      title: "New conference programmes just published",
      items: conferences.slice(0, 5).map((conf, i) => {
        const chart = sampleChart(i, options.myInstitution);
        return {
          title: conf,
          meta: `${120 + i * 37} papers · ${80 + i * 11} institutions${jels.length ? ` · matching ${jelLabel}` : ""}`,
          chart,
        };
      }),
    });
  }

  if (keywords.length || authors.length) {
    const items: DigestBlockItem[] = [];
    authors.slice(0, 3).forEach((author, i) => {
      const sample = SAMPLE_AUTHOR_PAPERS[i % SAMPLE_AUTHOR_PAPERS.length];
      items.push({
        title: sample.title,
        meta: `${author} · ${sample.venue} · Session: ${sample.session}`,
      });
    });
    keywords.slice(0, 3).forEach((keyword, i) => {
      items.push({
        title: sampleKeywordTitle(keyword, i),
        meta: `${keyword} · 3 matching papers across AEA 2026, EEA 2026 and SIC 2026 · authors include M. Ferreira and L. Meyer`,
      });
    });
    const titleParts: string[] = [];
    if (keywords.length) titleParts.push(`mentions of ${keywords.slice(0, 3).join(" and ")}`);
    if (authors.length) titleParts.push(`appearances by ${authors.slice(0, 2).join(" and ")}`);
    const rawTitle = titleParts.length ? titleParts.join(" · ") : "Keywords & authors";
    blocks.push({
      title: rawTitle.charAt(0).toUpperCase() + rawTitle.slice(1),
      items,
    });
  }

  return blocks.map((block, index) => ({
    eyebrow: `${String(index + 1).padStart(2, "0")} · ${block.title.toLowerCase().includes("open calls") ? "Open CFPs" : block.title.toLowerCase().includes("programme") ? "Programme drops" : block.title.toLowerCase().includes("new papers") ? "New papers" : "Keywords & authors"}`,
    ...block,
  }));
}

function renderChartHtml(chart: DigestChart): string {
  const group = (title: string, rows: DigestChartRow[]) => {
    const max = Math.max(1, ...rows.map((r) => r.value));
    return `<td valign="top" style="width:50%;padding-right:8px">
      <p style="margin:0 0 4px;font-size:10px;letter-spacing:.08em;text-transform:uppercase;color:#78716c">${escapeHtml(title)}</p>
      ${rows
        .slice(0, 5)
        .map(
          (row) => `<div style="margin:0 0 4px">
            <table width="100%" cellpadding="0" cellspacing="0" style="font-size:11px;color:#1c1917"><tr>
              <td style="padding:0;color:${row.highlight ? "#b4532a" : "#1c1917"};font-weight:${row.highlight ? "600" : "400"}">${escapeHtml(row.label)}</td>
              <td align="right" style="padding:0;color:#78716c">${row.value}</td>
            </tr></table>
            <div style="height:3px;background:#e7e5e4;margin-top:2px"><div style="height:3px;width:${Math.round((row.value / max) * 100)}%;background:${row.highlight ? "#b4532a" : "#1a5fb4"}"></div></div>
          </div>`,
        )
        .join("")}
    </td>`;
  };
  return `<table width="100%" cellpadding="0" cellspacing="0" style="margin-top:8px;border:1px solid #e7e5e4;background:#faf9f6;padding:8px"><tr>${group("Top 5 institutions", chart.institutions)}${group("Top 5 JEL codes", chart.jel_codes)}</tr></table>`;
}

export function renderDigestEmail(args: {
  site: string;
  email: string;
  preferences: NewsletterPreferences;
  preferencesUrl: string;
  unsubscribeUrl: string;
  blocks: DigestBlock[];
  cadenceLabel?: string;
}): EmailContent {
  const site = args.site || "EconWIP";
  const subject = `EconWIP Frontier Digest — ${args.cadenceLabel ?? (args.preferences.cadence === "monthly" ? "monthly edition" : "weekly edition")}`;
  const blocksHtml = args.blocks
    .map(
      (block) => `<div style="margin:24px 0 0;border-top:1px solid #e7e5e4;padding-top:16px">
      <p style="margin:0 0 4px;font-family:ui-monospace,monospace;font-size:11px;letter-spacing:.12em;text-transform:uppercase;color:#b4532a">${escapeHtml(block.eyebrow)}</p>
      <h2 style="margin:0 0 8px;font-size:17px;line-height:1.3">${escapeHtml(block.title)}</h2>
      <ul style="margin:0;padding-left:18px;font-size:14px;line-height:1.55">${block.items
        .map(
          (item) =>
            `<li style="margin:6px 0">${item.href ? `<a href="${escapeHtml(item.href)}" style="color:#1a5fb4">${escapeHtml(item.title)}</a>` : escapeHtml(item.title)}<br><span style="font-size:12px;color:#78716c">${escapeHtml(item.meta)}</span>${item.chart ? renderChartHtml(item.chart) : ""}</li>`,
        )
        .join("")}</ul>
    </div>`,
    )
    .join("");
  const html = `<div style="font-family:system-ui,-apple-system,Segoe UI,sans-serif;max-width:600px;margin:0 auto;color:#1c1917">
    <p style="font-size:12px;letter-spacing:.12em;text-transform:uppercase;color:#b4532a">EconWIP Frontier Digest</p>
    <h1 style="font-size:24px;line-height:1.2;margin:8px 0 8px">What economists are working on</h1>
    <p style="line-height:1.6;color:#57534e">Your personalised digest from conference programmes, years before publication.</p>
    ${blocksHtml}
    <div style="margin-top:24px;border-top:1px solid #e7e5e4;padding-top:14px;font-size:12px;color:#78716c">
      <a href="${args.preferencesUrl}">Edit preferences</a> · <a href="${args.unsubscribeUrl}">Unsubscribe</a> · <a href="${site}/">EconWIP</a>
    </div>
  </div>`;
  const text = [
    "EconWIP Frontier Digest",
    ...args.blocks.map((b) => `${b.eyebrow}\n${b.title}\n${b.items.map((i) => `- ${i.title}: ${i.meta}`).join("\n")}`),
    `Preferences: ${args.preferencesUrl}`,
    `Unsubscribe: ${args.unsubscribeUrl}`,
  ].join("\n\n");
  return { subject, html, text };
}
