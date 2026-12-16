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
  { value: "weekly", label: "Real time update" },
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

type ConfirmationArgs = {
  site: string;
  confirmUrl: string;
  unsubscribeUrl: string;
  contextLabel: string;
  preferences: NewsletterPreferences;
};

function preferenceLines(prefs: NewsletterPreferences, humanize = true): string[] {
  const lines: string[] = [];
  if (prefs.jel_codes.length) lines.push(`JEL fields: ${prefs.jel_codes.join(", ")}`);
  if (prefs.conference_slugs.length) {
    lines.push(`Conferences: ${prefs.conference_slugs.map(humanize ? humanizeSlug : (s) => s).join(", ")}`);
  }
  if (prefs.institution_slugs.length) {
    lines.push(`Institutions: ${prefs.institution_slugs.map(humanize ? humanizeSlug : (s) => s).join(", ")}`);
  }
  if (prefs.author_queries.length) lines.push(`Authors: ${prefs.author_queries.join(", ")}`);
  if (prefs.keywords.length) lines.push(`Keywords: ${prefs.keywords.join(", ")}`);
  lines.push(`Cadence: ${prefs.cadence === "monthly" ? "Monthly digest" : "Real time update"}`);
  return lines;
}

export function renderConfirmationEmail(args: ConfirmationArgs): EmailContent {
  const site = args.site || "EconWIP";
  const subject = `Confirm your ${args.contextLabel ? `${args.contextLabel} ` : ""}EconWIP newsletter`;
  const lines = preferenceLines(args.preferences);
  const summaryHtml = lines.map((line) => `<li>${escapeHtml(line)}</li>`).join("");
  const html = `<div style="font-family:system-ui,-apple-system,Segoe UI,sans-serif;max-width:560px;margin:0 auto;color:#1c1917">
    <p style="font-size:12px;letter-spacing:.12em;text-transform:uppercase;color:#b4532a">EconWIP newsletter</p>
    <h1 style="font-size:24px;line-height:1.2;margin:8px 0 12px">Confirm your subscription${args.contextLabel ? ` to ${escapeHtml(args.contextLabel)}` : ""}</h1>
    <p style="line-height:1.6">Please confirm you want to receive the EconWIP newsletter. You can change your fields, conferences, institutions, authors, keywords or cadence at any time.</p>
    <p><a href="${args.confirmUrl}" style="display:inline-block;background:#1a5fb4;color:#fff;padding:12px 20px;border-radius:6px;text-decoration:none">Confirm subscription</a></p>
    <p style="font-size:13px;color:#57534e;line-height:1.6">You selected:</p>
    <ul style="font-size:13px;color:#57534e;line-height:1.6">${summaryHtml}</ul>
    <p style="color:#666;font-size:12px">If you did not request this, ignore this email. <a href="${args.unsubscribeUrl}">Unsubscribe</a>.</p>
  </div>`;
  const text = `Confirm your EconWIP newsletter${args.contextLabel ? ` for ${args.contextLabel}` : ""}: ${args.confirmUrl}\n${lines.join("\n")}\nUnsubscribe: ${args.unsubscribeUrl}`;
  return { subject, html, text };
}

export function renderWelcomeEmail(args: {
  site: string;
  preferencesUrl: string;
  unsubscribeUrl: string;
  preferences: NewsletterPreferences;
  email: string;
}): EmailContent {
  const site = args.site || "EconWIP";
  const lines = preferenceLines(args.preferences);
  const html = `<div style="font-family:system-ui,-apple-system,Segoe UI,sans-serif;max-width:560px;margin:0 auto;color:#1c1917">
    <p style="font-size:12px;letter-spacing:.12em;text-transform:uppercase;color:#b4532a">EconWIP newsletter</p>
    <h1 style="font-size:24px;line-height:1.2;margin:8px 0 12px">You're subscribed</h1>
    <p style="line-height:1.6">Thanks for confirming. Your EconWIP ${args.preferences.cadence} digest will bring newly indexed conference papers, open calls for papers and programme drops matching your selections.</p>
    <ul style="font-size:13px;color:#57534e;line-height:1.6">${lines.map((line) => `<li>${escapeHtml(line)}</li>`).join("")}</ul>
    <p><a href="${args.preferencesUrl}">Edit your preferences</a> any time — no account needed.</p>
    <p style="font-size:14px">Three places to start:</p>
    <ul>
      <li><a href="${site}/">Latest conferences and papers</a></li>
      <li><a href="${site}/jel">Explore JEL topics</a></li>
      <li><a href="${site}/institutions">Compare institutions</a></li>
    </ul>
    <p style="color:#666;font-size:12px"><a href="${args.unsubscribeUrl}">Unsubscribe</a></p>
  </div>`;
  const text = `You're subscribed to the EconWIP newsletter.\n${lines.join("\n")}\nPreferences: ${args.preferencesUrl}\nBrowse: ${site}/\nUnsubscribe: ${args.unsubscribeUrl}`;
  return { subject: "You're subscribed to EconWIP", html, text };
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
