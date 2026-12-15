#!/usr/bin/env node
/**
 * Phase 2 performance / D1-read benchmark for main actions.
 * Usage: node scripts/phase2/benchmark_actions.mjs https://econ-conf-web.economicsconferences-app.workers.dev
 */
const base = (process.argv[2] ?? "http://localhost:3001").replace(/\/$/, "");

const actions = [
  ["home", "/"],
  ["conferences hub", "/conferences"],
  ["series hub (aea)", "/conferences/aea"],
  ["conference edition (aea 2026)", "/conferences/aea/2026"],
  ["institutions index", "/institutions"],
  ["institution page (MIT)", "/institution/massachusetts-institute-of-technology"],
  ["JEL field (E)", "/jel/e-macroeconomics-and-monetary-economics"],
  ["author page (Michael Weber)", "/author/michael-weber"],
  ["deadlines hub", "/deadlines"],
  ["search page (monetary policy)", "/search?q=monetary+policy"],
  ["API papers page 1 (edition)", "/api/papers?scope=conference%3Aaea-2026&offset=0&limit=40"],
  ["API papers page 2 (edition)", "/api/papers?scope=conference%3Aaea-2026&offset=40&limit=40"],
  ["API papers page 1 (institution)", "/api/papers?scope=institution%3Aror_042nb2s44&offset=0&limit=40"],
  ["API papers page 2 (institution)", "/api/papers?scope=institution%3Aror_042nb2s44&offset=40&limit=40"],
  ["API papers page 2 (JEL E5)", "/api/papers?scope=jel%3AE5&offset=40&limit=40"],
  ["API papers text search (monetary policy)", "/api/papers?scope=conference%3Aaea-2026&q=monetary%20policy&offset=0&limit=40"],
  ["API suggest MIT", "/api/suggest/?q=MIT"],
  ["API suggest LSE", "/api/suggest/?q=LSE"],
  ["API suggest E5", "/api/suggest/?q=E5"],
  ["API suggest G1", "/api/suggest/?q=G1"],
  ["API suggest AI", "/api/suggest/?q=AI"],
];

async function measure(path, cacheBust) {
  const url = `${base}${path}${path.includes("?") ? "&" : "?"}bench=${cacheBust}`;
  const t0 = performance.now();
  let res = await fetch(url, { redirect: "follow", headers: { "user-agent": "econwip-phase2-bench" } });
  let body = await res.arrayBuffer();
  const ms = Math.round((performance.now() - t0) * 10) / 10;
  return {
    status: res.status,
    ms,
    bytes: body.byteLength,
    queries: res.headers.get("x-d1-queries"),
    rows: res.headers.get("x-d1-rows"),
    rowsRead: res.headers.get("x-d1-rows-read"),
    edge: res.headers.get("x-edge-cache"),
  };
}

const out = [];
for (const [name, path] of actions) {
  const first = await measure(path, Date.now());
  const second = await measure(path, Date.now());
  out.push({ name, path, first, second });
  console.log(
    `${name.padEnd(40)} first=${String(first.status).padEnd(3)} ${String(first.ms).padStart(7)}ms ` +
      `queries=${first.queries ?? "-"} rowsRead=${first.rowsRead ?? "-"} edge=${first.edge ?? "-"} | ` +
      `second=${second.ms}ms queries=${second.queries ?? "-"} rowsRead=${second.rowsRead ?? "-"} edge=${second.edge ?? "-"}`,
  );
}
console.log("\nJSON=" + JSON.stringify(out));
