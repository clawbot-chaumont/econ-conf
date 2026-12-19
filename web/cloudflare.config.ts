import { bindings, defineConfig, defineWorker, triggers } from "cf/config";
import { createWorkersCacheConfig } from "@vinext/cloudflare/cache/config";

const cache = await createWorkersCacheConfig();

export default defineConfig({
  accountId: "faa0e6477b1406bc058013989246a2b2",
  worker: defineWorker({
    ...cache,
    name: "econ-conf-web",
    entrypoint: "worker-entry.ts",
    compatibilityDate: "2026-12-14",
    // Workers Logs were disabled on econ-conf-web, leaving the D1 quota incident
    // with no server-side diagnostics. Persist logs + invocation logs so the
    // structured `d1_quota_exceeded` entries (error code + failing query name)
    // from lib/db.ts are searchable in the dashboard.
    observability: {
      enabled: true,
      headSamplingRate: 1,
      logs: {
        enabled: true,
        headSamplingRate: 1,
        invocationLogs: true,
        persist: true,
      },
    },
    assets: {
      htmlHandling: "none",
      notFoundHandling: "none",
      runWorkerFirst: ["/*", "!/_next/static/*", "!/*/_next/static/*", "!/payloads/*"],
    },
    env: {
      ...cache.env,
      ASSETS: bindings.assets(),
      // Canonical production origin used for sitemaps, canonicals and OG URLs.
      NEXT_PUBLIC_SITE_URL: bindings.text("https://econwip.eu"),
      NEXT_PUBLIC_API_BASE_URL: bindings.text("https://econ-conf-api.economicsconferences-app.workers.dev"),
      // Service binding to the API Worker (avoids same-zone Worker-to-Worker
      // fetch restrictions; used by /api/alerts/* proxies).
      API: bindings.worker({ worker: "econ-conf-api" }),
      // Cloudflare D1 corpus read replica (serving data only; subscriber and
      // alert tables live in Supabase project pqumpgxxspnevkpgjlvi, accessed by
      // econ-conf-api). Slim v2 corpus DB: paper search/sort/FTS only.
      DB_CORPUS: bindings.d1({ id: "5e74f9d3-bf52-48ba-a1e2-062c31537d4c" }),
      // Legacy full corpus DB: only for rare un-precomputed RPC fallback.
      DB_CORPUS_LEGACY: bindings.d1({ id: "eaef7d7b-98f9-4a80-ba57-8419d744450f" }),
      PAYLOAD_PUBLISH_ID: bindings.text("v3"),
      // Change after every D1 corpus update: cached pages live until it does.
      DATA_VERSION: bindings.text("2026-12-19"),
      DATA_BACKEND: bindings.text("d1"),
      // Per-request D1 instrumentation headers (set "0" to disable overhead).
      D1_DIAGNOSTICS: bindings.text("1"),
      // Legacy Supabase fallback / edge-function calls until econ-conf-api is live.
      SUPABASE_SERVICE_ROLE_KEY: bindings.secret(),
      REVALIDATE_SECRET: bindings.secret(),
      CRON_SECRET: bindings.secret(),
    },
    triggers: [
      triggers.fetch({ pattern: "econwip.eu/*", zone: "econwip.eu" }),
      triggers.fetch({ pattern: "*.econwip.eu/*", zone: "econwip.eu" }),
    ],
    exports: {
      ...cache.exports,
    },
  }),
});
