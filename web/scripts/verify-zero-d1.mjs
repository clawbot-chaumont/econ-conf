// Fails if a static or default listing page queries D1. Needs a running server
// with D1_DIAGNOSTICS=1:  node scripts/verify-zero-d1.mjs http://localhost:3001
const base = process.argv[2] ?? "http://localhost:3001";
const PAGES = [
  "/search/",
  "/search/?offset=200",
  "/conferences/",
  "/conferences/aea/2027/",
  "/institutions/",
  "/institution/harvard-university/",
  "/jel/",
  "/deadlines/",
  "/api/papers/?scope=conference:aea-2027&offset=0&limit=20",
];

let failed = 0;
for (const page of PAGES) {
  // A unique parameter forces a cache miss, so a cached copy cannot pass.
  const url = new URL(page, base);
  url.searchParams.set("_check", String(Date.now()));
  const response = await fetch(url);
  await response.arrayBuffer();
  const queries = response.headers.get("x-d1-queries");
  const ok = response.status === 200 && queries === "0";
  if (!ok) failed += 1;
  console.log(`${ok ? "ok  " : "FAIL"} ${response.status} d1=${queries} rows_read=${response.headers.get("x-d1-rows-read")} ${page}`);
}
process.exit(failed ? 1 : 0);
