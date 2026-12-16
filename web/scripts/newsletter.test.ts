import test from "node:test";
import assert from "node:assert/strict";
import {
  ALL_JEL,
  buildSampleDigest,
  hasSelection,
  mergePreferences,
  normalizePreferences,
  normalizePreferencesPatch,
  renderConfirmationEmail,
  renderDigestEmail,
  renderWelcomeEmail,
} from "../../shared/newsletter.ts";

test("inline signup: context-only payload is valid and additive across contexts", () => {
  const institution = normalizePreferences({
    institution_slugs: ["stanford-university"],
    cadence: "weekly",
  });
  assert.equal(hasSelection(institution), true);
  const conference = normalizePreferences({
    conference_slugs: ["eea"],
    author_queries: ["Esther Duflo"],
    keywords: ["monetary policy", "climate finance"],
    cadence: "monthly",
  });
  const merged = mergePreferences(institution as unknown as Record<string, unknown>, conference);
  assert.deepEqual(merged.institution_slugs, ["stanford-university"]);
  assert.deepEqual(merged.conference_slugs, ["eea"]);
  assert.deepEqual(merged.author_queries, ["Esther Duflo"]);
  assert.deepEqual(merged.keywords, ["monetary policy", "climate finance"]);
  assert.equal(merged.cadence, "monthly");
});

test("empty selection normalises to an explicit ALL digest at the API boundary", () => {
  const empty = normalizePreferences({});
  assert.equal(hasSelection(empty), false);
  empty.jel_codes = [ALL_JEL];
  assert.deepEqual(empty.jel_codes, ["ALL"]);
});

test("preference update patch: partial update keeps untouched lists intact", () => {
  const current = normalizePreferences({
    jel_codes: ["G", "E52"],
    institution_slugs: ["stanford-university"],
    author_queries: ["Esther Duflo"],
    cadence: "weekly",
  });
  const patch = normalizePreferencesPatch({ jel_codes: ["G", "H"], cadence: "monthly" });
  assert.deepEqual(Object.keys(patch).sort(), ["cadence", "jel_codes"]);
  const next = { ...current, ...patch };
  assert.deepEqual(next.institution_slugs, ["stanford-university"]);
  assert.deepEqual(next.author_queries, ["Esther Duflo"]);
  assert.deepEqual(next.jel_codes, ["G", "H"]);
  assert.equal(next.cadence, "monthly");
});

test("legacy subscriber rows are backfilled into the new additive model", () => {
  const legacy = normalizePreferences({
    jel_letters: ["G"],
    institution_ids: ["ror_00f54p054"],
    cadence: "weekly",
  });
  assert.deepEqual(legacy.jel_codes, ["G"]);
  assert.deepEqual(legacy.institution_slugs, ["ror_00f54p054"]);
});

test("personalized digest email renders four blocks with selected context and links", () => {
  const prefs = normalizePreferences({
    jel_codes: ["E", "G"],
    conference_slugs: ["eea"],
    institution_slugs: ["stanford-university"],
    author_queries: ["Esther Duflo"],
    keywords: ["monetary policy"],
    cadence: "weekly",
  });
  const blocks = buildSampleDigest(prefs);
  assert.equal(blocks.length, 4);
  assert.match(blocks[0].title, /your institutions/);
  assert.match(blocks[1].title, /E, G/);
  assert.match(blocks[0].items[0].meta, /Stanford University/);
  assert.match(blocks[0].items[0].meta, /American Economic Association Annual Meeting 2026/);
  assert.doesNotMatch(blocks[0].items[0].meta, /indexed from/);
  const programmeBlock = blocks.find((block) => /programmes just published/.test(block.title));
  assert.ok(programmeBlock);
  assert.equal(programmeBlock.items.length, 1);
  assert.equal(programmeBlock.items[0].chart?.institutions.length, 5);
  assert.equal(programmeBlock.items[0].chart?.jel_codes.length, 5);
  assert.equal(programmeBlock.items[0].chart?.institutions[0].label, "Stanford University");
  const mail = renderDigestEmail({
    site: "https://www.econwip.eu",
    email: "reader@example.org",
    preferences: prefs,
    preferencesUrl: "https://www.econwip.eu/preferences/?token=mg_test",
    unsubscribeUrl: "https://www.econwip.eu/functions/v1/manage-alert?action=unsubscribe&token=rg_test",
    blocks,
  });
  assert.match(mail.subject, /EconWIP Frontier Digest/);
  assert.match(mail.html, /New papers from your institutions/);
  assert.match(mail.html, /Open calls for papers matching E, G/);
  assert.match(mail.html, /monetary policy/);
  assert.match(mail.html, /Edit preferences/);
  assert.match(mail.html, /Unsubscribe/);
  assert.match(mail.html, /Top 5 institutions/);
  assert.match(mail.html, /Top 5 JEL codes/);
});

test("sample digest is dynamic: omitted inputs remove their blocks", () => {
  const noKeywords = buildSampleDigest(normalizePreferences({
    jel_codes: ["E"],
    conference_slugs: ["eea"],
  }));
  assert.equal(noKeywords.some((b) => /mentions of/i.test(b.title)), false);
  assert.equal(noKeywords.some((b) => /appearances/i.test(b.title)), false);
  assert.equal(noKeywords.some((b) => /New papers from your institutions/.test(b.title)), false);
  assert.equal(noKeywords.some((b) => /New conference programmes just published/.test(b.title)), true);

  const onlyAuthors = buildSampleDigest(normalizePreferences({ author_queries: ["Esther Duflo"] }));
  assert.equal(onlyAuthors.length, 1);
  assert.match(onlyAuthors[0].title, /Appearances by Esther Duflo/);
  assert.equal(onlyAuthors[0].items[0].title, "Cash transfers and schooling: long-run evidence from a field experiment");
  assert.match(onlyAuthors[0].items[0].meta, /Esther Duflo · American Economic Association Annual Meeting 2027 · Session: Development Economics/);
  assert.equal(onlyAuthors.some((b) => /institutions|CFP|programme/i.test(b.title)), false);

  const onlyKeyword = buildSampleDigest(normalizePreferences({ keywords: ["monetary policy"] }));
  assert.equal(onlyKeyword.length, 1);
  assert.match(onlyKeyword[0].title, /Mentions of monetary policy/);
  assert.match(onlyKeyword[0].items[0].title, /Monetary policy/);
  assert.match(onlyKeyword[0].items[0].meta, /3 matching papers across AEA 2026, EEA 2026 and SIC 2026/);
  assert.doesNotMatch(onlyKeyword[0].items[0].meta, /click through|3 matching titles/);

  const onlyConferences = buildSampleDigest(normalizePreferences({ conference_slugs: ["aea", "eea"] }));
  const programme = onlyConferences.find((b) => /programmes just published/.test(b.title));
  assert.equal(programme?.items.length, 2);
  assert.equal(programme?.items.every((item) => item.chart?.institutions.length === 5), true);
});

test("conference labels show the complete conference name plus edition", () => {
  const prefs = normalizePreferences({ conference_slugs: ["ewfs-2026"] });
  const withoutLabels = buildSampleDigest(prefs);
  assert.equal(/2026 2027/.test(withoutLabels[0].items[0]?.title ?? ""), false);
  const withLabels = buildSampleDigest(prefs, {
    conferenceLabels: { "ewfs-2026": "Eurasian Workshop on Financial Stability 2026" },
  });
  const programme = withLabels.find((b) => /programmes just published/.test(b.title));
  assert.equal(programme?.items[0].title, "Eurasian Workshop on Financial Stability 2026");
});

test("user institution is highlighted in the chart or replaces the 5th bar", () => {
  const prefs = normalizePreferences({ conference_slugs: ["eea"] });
  const inTop = buildSampleDigest(prefs, { myInstitution: "Stanford University" });
  const topChart = inTop.find((b) => /programmes just published/.test(b.title))!.items[0].chart!;
  assert.equal(topChart.institutions.length, 5);
  assert.equal(topChart.institutions.filter((row) => row.highlight).length, 1);
  assert.equal(topChart.institutions[0].label, "Stanford University");
  assert.equal(topChart.institutions[0].highlight, true);

  const notInTop = buildSampleDigest(prefs, { myInstitution: "Instituto Tecnológico Autónomo de México" });
  const otherChart = notInTop.find((b) => /programmes just published/.test(b.title))!.items[0].chart!;
  assert.equal(otherChart.institutions.length, 5);
  assert.equal(otherChart.institutions[4].label, "Instituto Tecnológico Autónomo de México");
  assert.equal(otherChart.institutions[4].highlight, true);
  assert.equal(otherChart.institutions.filter((row) => row.highlight).length, 1);
});

test("confirmation and welcome emails carry full preference names, cadence and unsubscribe links", () => {
  const prefs = normalizePreferences({
    conference_slugs: ["eea"],
    institution_slugs: ["stanford-university"],
    keywords: ["monetary policy"],
    cadence: "monthly",
  });
  const conferenceLabels = { eea: "European Economic Association Congress" };
  const confirm = renderConfirmationEmail({
    site: "https://www.econwip.eu",
    confirmUrl: "https://www.econwip.eu/functions/v1/manage-alert?action=confirm&token=rg_test",
    unsubscribeUrl: "https://www.econwip.eu/functions/v1/manage-alert?action=unsubscribe&token=rg_test",
    contextLabel: "EconWIP Frontier Digest",
    preferences: prefs,
    conferenceLabels,
  });
  assert.equal(confirm.subject, "One click to confirm your EconWIP alerts 📬");
  assert.match(confirm.html, /EconWIP · Economics Work in Progress/);
  assert.match(confirm.html, /One click away from the research frontier/);
  assert.match(confirm.html, /Confirm my subscription/);
  assert.match(confirm.html, /Your current setup:/);
  assert.match(confirm.html, /JEL fields: ALL/);
  assert.match(confirm.html, /Conferences: European Economic Association Congress/);
  assert.doesNotMatch(confirm.html, /Conferences: Eea/);
  assert.match(confirm.html, /Keywords: monetary policy/);
  assert.match(confirm.html, /Cadence: Monthly digest/);
  assert.match(confirm.html, /Unsubscribe/);
  const welcome = renderWelcomeEmail({
    site: "https://www.econwip.eu",
    preferencesUrl: "https://www.econwip.eu/preferences/?token=mg_test",
    unsubscribeUrl: "https://www.econwip.eu/functions/v1/manage-alert?action=unsubscribe&token=rg_test",
    preferences: prefs,
    email: "reader@example.org",
    conferenceLabels,
  });
  assert.equal(welcome.subject, "You’re in! Welcome to EconWIP Frontier Digest");
  assert.match(welcome.html, /Welcome to the EconWIP Frontier Digest/);
  assert.match(welcome.html, /ALL JEL fields/);
  assert.match(welcome.html, /Monthly digest/);
  assert.match(welcome.html, /monthly roundup/);
  assert.match(welcome.html, /European Economic Association Congress/);
  assert.match(welcome.html, /Edit my preferences/);
  assert.match(welcome.html, /Latest conferences and papers/);
});

test("welcome copy adapts to real-time cadence instead of contradicting it", () => {
  const prefs = normalizePreferences({ jel_codes: ["E", "G"], cadence: "weekly" });
  const welcome = renderWelcomeEmail({
    site: "https://www.econwip.eu",
    preferencesUrl: "https://www.econwip.eu/preferences/?token=mg_test",
    unsubscribeUrl: "https://www.econwip.eu/functions/v1/manage-alert?action=unsubscribe&token=rg_test",
    preferences: prefs,
    email: "reader@example.org",
  });
  assert.match(welcome.html, /JEL fields E, G/);
  assert.match(welcome.html, /Real-time updates/);
  assert.match(welcome.html, /as they happen/);
  assert.doesNotMatch(welcome.html, /weekly digest/i);
});
