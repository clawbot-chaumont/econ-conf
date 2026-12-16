import test from "node:test";
import assert from "node:assert/strict";
import {
  MAX_URLS_PER_SITEMAP,
  SITEMAP_NAMESPACE,
  maxLastmod,
  normalizeLastmod,
  renderSitemapIndex,
  renderUrlset,
  sitemapFilename,
  splitSitemapEntries,
} from "../lib/sitemap-xml.ts";

test("urlset has XML declaration, sitemaps.org namespace and no priority/changefreq", () => {
  const xml = renderUrlset([
    { loc: "https://econwip.eu/conferences/", lastmod: "2026-12-16T10:20:30.000Z" },
    { loc: "https://econwip.eu/methodology/" },
  ]);
  assert.ok(xml.startsWith('<?xml version="1.0" encoding="UTF-8"?>\n'));
  assert.match(xml, new RegExp(`<urlset xmlns="${SITEMAP_NAMESPACE}">`));
  assert.match(xml, /<loc>https:\/\/econwip\.eu\/conferences\/<\/loc><lastmod>2026-12-16T10:20:30\.000Z<\/lastmod>/);
  assert.match(xml, /<loc>https:\/\/econwip\.eu\/methodology\/<\/loc><\/url>/);
  assert.doesNotMatch(xml, /priority|changefreq/);
});

test("lastmod is emitted only from valid source dates and never invents one", () => {
  assert.equal(normalizeLastmod(null), null);
  assert.equal(normalizeLastmod(""), null);
  assert.equal(normalizeLastmod("not-a-date"), null);
  assert.equal(normalizeLastmod("2026-12-15"), "2026-12-15T00:00:00.000Z");

  const xml = renderUrlset([
    { loc: "https://econwip.eu/newsletter/", lastmod: "not-a-date" },
    { loc: "https://econwip.eu/conferences/", lastmod: "2026-12-15" },
  ]);
  assert.doesNotMatch(xml, /newsletter\/<\/loc><lastmod>/);
  assert.match(xml, /conferences\/<\/loc><lastmod>2026-12-15T00:00:00\.000Z<\/lastmod>/);
});

test("sitemap index uses max child lastmod and omits it when unknown", () => {
  const xml = renderSitemapIndex([
    { loc: "https://econwip.eu/sitemap-static.xml" },
    { loc: "https://econwip.eu/sitemap-editions.xml", lastmod: "2026-12-16T08:00:00.000Z" },
  ]);
  assert.ok(xml.startsWith('<?xml version="1.0" encoding="UTF-8"?>\n'));
  assert.match(xml, new RegExp(`<sitemapindex xmlns="${SITEMAP_NAMESPACE}">`));
  assert.match(xml, /<loc>https:\/\/econwip\.eu\/sitemap-static\.xml<\/loc><\/sitemap>/);
  assert.match(
    xml,
    /<loc>https:\/\/econwip\.eu\/sitemap-editions\.xml<\/loc><lastmod>2026-12-16T08:00:00\.000Z<\/lastmod><\/sitemap>/,
  );
  assert.equal(
    maxLastmod([
      { lastmod: "2026-12-15T00:00:00Z" },
      { lastmod: "2026-12-16T12:00:00Z" },
      { lastmod: null },
    ]),
    "2026-12-16T12:00:00.000Z",
  );
  assert.equal(maxLastmod([{ lastmod: null }, { lastmod: "bad" }]), null);
});

test("large sitemaps split at 50k URLs and switch to numbered filenames", () => {
  assert.deepEqual(splitSitemapEntries([]), []);
  const exactly = Array.from({ length: MAX_URLS_PER_SITEMAP }, (_, i) => ({
    loc: `https://econwip.eu/${i}/`,
  }));
  assert.equal(splitSitemapEntries(exactly).length, 1);
  assert.equal(sitemapFilename("institutions", 0, 1), "sitemap-institutions.xml");

  const over = [...exactly, { loc: "https://econwip.eu/overflow/" }];
  const chunks = splitSitemapEntries(over);
  assert.equal(chunks.length, 2);
  assert.equal(chunks[0].length, MAX_URLS_PER_SITEMAP);
  assert.equal(chunks[1].length, 1);
  assert.equal(sitemapFilename("institutions", 0, 2), "sitemap-institutions-1.xml");
  assert.equal(sitemapFilename("institutions", 1, 2), "sitemap-institutions-2.xml");
});

test("XML special characters in locs are escaped", () => {
  const xml = renderUrlset([{ loc: "https://econwip.eu/search/?a=1&b=2" }]);
  assert.match(xml, /<loc>https:\/\/econwip\.eu\/search\/\?a=1&amp;b=2<\/loc>/);
});
