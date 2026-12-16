#!/usr/bin/env node
/**
 * Live sitemap verification.
 *
 * Usage:
 *   node scripts/verify-sitemaps.mjs [--base https://econwip.eu] [--sample N]
 *
 * Checks:
 *  1. /sitemap.xml and every referenced child return HTTP 200 with
 *     `Content-Type: application/xml`.
 *  2. XML parses structurally with the sitemaps.org namespace, XML declaration,
 *     non-empty urlset, no empty sitemap in the index, and no priority/changefreq.
 *  3. Every <loc> uses the single canonical origin, has no query params, returns
 *     HTTP 200 (no redirect), is not noindex, and matches its canonical link.
 *
 * With --sample N, step 3 fetches at most N URLs per child sitemap after checking
 * every <loc> string syntactically; without it every URL is fetched.
 */

const args = process.argv.slice(2);
let base = "https://econwip.eu";
let sample = 0;
for (let i = 0; i < args.length; i += 1) {
  if (args[i] === "--base" && args[i + 1]) base = args[++i];
  else if (args[i] === "--sample" && args[i + 1]) sample = Number.parseInt(args[++i], 10) || 0;
}
base = base.replace(/\/+$/, "");
const expectedOrigin = new URL(base).origin;
const SITEMAP_NS = "http://www.sitemaps.org/schemas/sitemap/0.9";
// Keep concurrency modest: sitemap verification can hit ~2k uncached SSR pages
// and a single-vCPU origin sheds load with transient 5xx if hammered.
const CONCURRENCY = Number(process.env.SITEMAP_VERIFY_CONCURRENCY ?? 3);
const MAX_ATTEMPTS = 4;

const errors = [];
const fail = (message) => errors.push(message);

function decodeXml(value) {
  return value
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'");
}

function parseLocs(xml) {
  return [...xml.matchAll(/<loc>([\s\S]*?)<\/loc>/g)].map((m) => decodeXml(m[1].trim()));
}

function checkXmlEnvelope(xml, kind, url) {
  if (!xml.startsWith('<?xml version="1.0" encoding="UTF-8"?>')) {
    fail(`${url}: missing XML declaration`);
  }
  if (!xml.includes(`<${kind} xmlns="${SITEMAP_NS}">`)) {
    fail(`${url}: missing/incorrect ${SITEMAP_NS} namespace on <${kind}>`);
  }
  if (xml.includes("<priority>")) fail(`${url}: contains <priority>`);
  if (xml.includes("<changefreq>")) fail(`${url}: contains <changefreq>`);
}

async function fetchWithRetry(url) {
  let lastError;
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
    try {
      const res = await fetch(url, { redirect: "manual" });
      if (res.status < 500 && res.status !== 429) return res;
      if (attempt === MAX_ATTEMPTS) return res;
    } catch (err) {
      lastError = err;
      if (attempt === MAX_ATTEMPTS) throw err;
    }
    await new Promise((resolve) => setTimeout(resolve, 400 * 2 ** (attempt - 1)));
  }
  throw lastError ?? new Error(`fetch failed: ${url}`);
}

async function fetchXml(url) {
  const res = await fetchWithRetry(url);
  if (res.status !== 200) fail(`${url}: expected 200, got ${res.status}`);
  const contentType = res.headers.get("content-type") ?? "";
  if (!/^application\/xml\b/i.test(contentType)) {
    fail(`${url}: expected application/xml Content-Type, got "${contentType}"`);
  }
  const text = await res.text();
  checkXmlEnvelope(text, text.includes("<sitemapindex") ? "sitemapindex" : "urlset", url);
  return { status: res.status, text };
}

async function mapPool(items, limit, fn) {
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const index = next++;
      await fn(items[index], index);
    }
  });
  await Promise.all(workers);
}

function parseCanonical(html) {
  const linkTags = [...html.matchAll(/<link\b[^>]*>/gi)].map((m) => m[0]);
  for (const tag of linkTags) {
    if (!/\brel=["']canonical["']/i.test(tag) && !/\brel=canonical\b/i.test(tag)) continue;
    const href = /\bhref=["']([^"']+)["']/i.exec(tag)?.[1];
    if (href) return href.replace(/&amp;/g, "&");
  }
  return null;
}

function robotsMeta(html) {
  const metas = [...html.matchAll(/<meta\b[^>]*>/gi)].map((m) => m[0]);
  for (const tag of metas) {
    if (!/\bname=["']robots["']/i.test(tag) && !/\bname=robots\b/i.test(tag)) continue;
    const content = /\bcontent=["']([^"']+)["']/i.exec(tag)?.[1];
    if (content) return content.toLowerCase();
  }
  return null;
}

async function verifyPage(url) {
  const res = await fetchWithRetry(url);
  if (res.status !== 200) {
    fail(`${url}: page returned ${res.status} (redirects/errors not allowed in sitemap)`);
    return;
  }
  const contentType = res.headers.get("content-type") ?? "";
  if (!/text\/html/i.test(contentType)) {
    fail(`${url}: expected HTML page, got Content-Type "${contentType}"`);
    return;
  }
  const html = await res.text();
  const robots = robotsMeta(html);
  if (robots && /\bnoindex\b/.test(robots)) {
    fail(`${url}: page is noindex (${robots})`);
  }
  const canonical = parseCanonical(html);
  if (!canonical) {
    fail(`${url}: missing <link rel="canonical">`);
  } else if (canonical !== url) {
    fail(`${url}: canonical mismatch (${canonical})`);
  }
}

function validateLoc(loc, childUrl) {
  if (/econwip\.com/i.test(loc)) fail(`${childUrl}: legacy econwip.com URL listed (${loc})`);
  if (/\/\/www\.econwip\./i.test(loc)) fail(`${childUrl}: www host listed (${loc})`);
  let parsed;
  try {
    parsed = new URL(loc);
  } catch {
    fail(`${childUrl}: invalid URL ${loc}`);
    return false;
  }
  if (parsed.origin !== expectedOrigin) {
    fail(`${childUrl}: URL outside canonical origin ${expectedOrigin}: ${loc}`);
    return false;
  }
  if (parsed.search) {
    fail(`${childUrl}: URL has a query string: ${loc}`);
    return false;
  }
  return true;
}

async function main() {
  const indexUrl = `${base}/sitemap.xml`;
  const { text: indexXml } = await fetchXml(indexUrl);
  const sitemapBlocks = [...indexXml.matchAll(/<sitemap>([\s\S]*?)<\/sitemap>/g)].map((m) => m[1]);
  if (sitemapBlocks.length === 0) fail(`${indexUrl}: no child sitemaps listed`);

  const children = sitemapBlocks.map((block) => {
    const loc = parseLocs(block)[0];
    const lastmod = /<lastmod>([^<]+)<\/lastmod>/.exec(block)?.[1] ?? null;
    return { loc, lastmod };
  });

  const seenChildren = new Set();
  let totalUrls = 0;
  for (const child of children) {
    if (!child.loc) {
      fail(`${indexUrl}: sitemap entry without <loc>`);
      continue;
    }
    if (seenChildren.has(child.loc)) fail(`${indexUrl}: duplicate child ${child.loc}`);
    seenChildren.add(child.loc);
    if (child.lastmod && Number.isNaN(Date.parse(child.lastmod))) {
      fail(`${indexUrl}: invalid lastmod "${child.lastmod}" for ${child.loc}`);
    }
    if (!validateLoc(child.loc, indexUrl)) continue;
    if (!/\/sitemap-[a-z]+(?:-\d+)?\.xml$/.test(new URL(child.loc).pathname)) {
      fail(`${indexUrl}: child sitemap is not at root-level /sitemap-<name>.xml: ${child.loc}`);
    }

    const { text: childXml } = await fetchXml(child.loc);
    const urlBlocks = [...childXml.matchAll(/<url>([\s\S]*?)<\/url>/g)].map((m) => m[1]);
    if (urlBlocks.length === 0) {
      fail(`${child.loc}: empty <urlset> is listed in ${indexUrl}`);
      continue;
    }
    if (urlBlocks.length > 50_000) fail(`${child.loc}: exceeds 50,000 URLs (${urlBlocks.length})`);

    let maxChildLastmodMs = -Infinity;
    let childLastmod = null;
    const locs = [];
    const seenLocs = new Set();
    for (const block of urlBlocks) {
      const loc = parseLocs(block)[0];
      if (!loc) {
        fail(`${child.loc}: <url> without <loc>`);
        continue;
      }
      if (seenLocs.has(loc)) fail(`${child.loc}: duplicate <loc> ${loc}`);
      seenLocs.add(loc);
      const lm = /<lastmod>([^<]+)<\/lastmod>/.exec(block)?.[1] ?? null;
      if (lm) {
        const ms = Date.parse(lm);
        if (Number.isNaN(ms)) fail(`${child.loc}: invalid lastmod "${lm}" for ${loc}`);
        else if (ms > maxChildLastmodMs) {
          maxChildLastmodMs = ms;
          childLastmod = new Date(ms).toISOString();
        }
      }
      if (validateLoc(loc, child.loc)) locs.push(loc);
    }

    if (child.lastmod) {
      const expected = childLastmod;
      if (expected && new Date(child.lastmod).toISOString() !== expected) {
        fail(
          `${indexUrl}: ${child.loc} lastmod ${child.lastmod} is not the max URL lastmod (${expected})`,
        );
      }
      if (!expected) fail(`${indexUrl}: ${child.loc} has lastmod but no URL in child has one`);
    }

    totalUrls += urlBlocks.length;
    const targets = sample > 0 ? locs.slice(0, sample) : locs;
    console.log(
      `${new URL(child.loc).pathname}: ${urlBlocks.length} URLs (lastmod ${child.lastmod ?? "—"}); checking ${targets.length}…`,
    );
    await mapPool(targets, CONCURRENCY, verifyPage);
  }

  if (errors.length) {
    console.error(`\nFAILED: ${errors.length} issue(s)`);
    for (const message of errors.slice(0, 100)) console.error(` - ${message}`);
    if (errors.length > 100) console.error(` … and ${errors.length - 100} more`);
    process.exit(1);
  }
  console.log(
    `\nOK: ${children.length} child sitemap(s), ${totalUrls} URL(s) checked against ${expectedOrigin}` +
      (sample > 0 ? ` (sample ${sample} per child)` : ""),
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
