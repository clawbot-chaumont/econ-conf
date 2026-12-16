# econ-conf web

Next.js 16 App Router frontend for the Supabase serving database. It reads the
public `v_*` views, `mv_*` aggregates and `rpc()` functions created by
`supabase/migrations/`; no server code of its own except the Supabase calls.

## Routes

| Route | Data source |
|---|---|
| `/` | `get_home_deadlines`, `mv_global_jel_baseline`, `edition` |
| `/conferences` | `edition` + `mv_conference_summary` |
| `/conference/[editionId]` | `rpc get_conference_page`, `rpc search_papers` |
| `/institutions` | `mv_institution_summary`, `rpc search_entities` |
| `/institution/[id]` | `rpc get_institution_page` |
| `/jel`, `/jel/[code]` | `mv_global_jel_baseline`, `rpc get_jel_page` |
| `/search` | `rpc search_papers` (q, JEL, year, institution, edition) |
| `/author/[name]` | `rpc get_author_appearances` |
| `/newsletter` | personalised newsletter builder + sample digest preview (`subscribe-alert`, `alerts-preferences`) |
| `/preferences` | token-authenticated preference editor (`alerts-preferences`) |
| `/alerts` | redirects to `/newsletter` (or `/preferences` when a token is present) |

Social cards use the deployed `og-image` Edge Function via `lib/og.ts`.

## Local development

```bash
cd web
cp .env.local.example .env.local   # fill URL + anon key
npm install
npm run dev                        # http://localhost:3000
```

`.env.local` is gitignored. Only the **anon** key belongs here; never the
service_role key.

## Checks

```bash
npm run typecheck
npm run build
npm start
```

## Deploy (Cloudflare Workers: vinext + D1 + econ-conf-api)

The site runs on two Workers:

| Worker | Source | Role |
|---|---|---|
| `econ-conf-web` | `web/` (vinext) | SSR site; direct D1 binding `DB_CORPUS` reads (`DATA_BACKEND=d1`); Workers Cache + KV for ISR/data cache |
| `econ-conf-api` | `workers/api/` (`wrangler.jsonc`) | 7 ported edge functions + daily cron; D1 `DB_CORPUS` (read) and `DB_ALERTS` (private user tables) |

### Databases (strictly separated)
- `DB_CORPUS` (`econ-conf-corpus`) stores ONLY serving corpus data + precomputed
  `mv_*` tables + `search_fts_entities` (FTS5 trigram). Rebuilt by the publish
  pipeline; never contains subscriber/user rows.
- `DB_ALERTS` (`econ-conf-alerts`) stores `subscribers`, `alert_logs`,
  `correction_requests`, `rate_limits`; never touched by a corpus refresh.

### Local build & publish
```bash
cd web
npm run build:vinext   # Vite build with prod canonical/API URLs
npm run deploy:vinext  # or: npx cf deploy --prebuilt --mode production --secrets-file <file>

cd ../workers/api
npx wrangler deploy   # deploy econ-conf-api + cron 0 6 * * *
```
- Corpus D1 rebuild: `.venv/bin/python web/scripts/d1_make_seed.py` creates
  `workers/api/src/corpus/seed.sqlite`; load SQL files via `wrangler d1 execute
  econ-conf-corpus --remote --file ...` (schema first, then data), then create
  `search_fts_entities` via FTS5 trigram and populate from `mv_search_entities`.
- `NEXT_PUBLIC_SITE_URL=https://econwip.eu` and
  `NEXT_PUBLIC_API_BASE_URL=https://econ-conf-api.economicsconferences-app.workers.dev`
  are set by the `build:vinext` script (overrides `web/.env.local` localhost).
- `econ-conf-web` has `DB_CORPUS`, KV, service binding `API` → `econ-conf-api`,
  and secrets `REVALIDATE_SECRET`, `CRON_SECRET` (legacy `SUPABASE_*` kept only
  as fallback while `DATA_BACKEND=d1` is active).
- Newsletter preference columns require `supabase/migrations/0076_newsletter_flexible.sql` on the alerts Supabase project (`pqumpgxxspnevkpgjlvi`).
- `econ-conf-api` secrets: `RESEND_API_KEY`, `EMAIL_FROM`, `ADMIN_EMAIL`,
  `CRON_SECRET`. `DEV_EMAIL_MODE` is local-only (`PUBLIC_SITE_URL` pointing at
  localhost logs emails instead of sending); production never silently drops
  mail — if Resend secrets are missing it returns `email_failed`. Check
  `GET https://econ-conf-api.economicsconferences-app.workers.dev/health` for
  `email.configured`, `email.missing` and `email.dev_log_only`. Turnstile stays
  optional until `TURNSTILE_SECRET` is set.
- The 7 edge functions live at
  `https://econ-conf-api.economicsconferences-app.workers.dev/functions/v1/<name>`
  (`subscribe-alert`, `alerts-preferences`, `manage-alert`,
  `send-deadline-reminders`, `submit-correction`, `og-image`, `wrapped-card`).
  `og-image`/`wrapped-card` are generated with `workers-og` and cached with the
  Cache API + `Cache-Control` (no R2).
- `POST /api/revalidate` calls `revalidateTag`; `GET /api/warm` pings the
  canonical production origin daily.

## Notes

- RPCs are `SECURITY INVOKER`; they rely on `anon` having `SELECT` on the
  academic tables. Do not revoke those grants.
- **Read API:** the academic dataset is public; `anon` can read the base tables
  and RPCs from any client (the anon key is public). Direct reads of the `mv_*`
  aggregates are also open. This is intentional: the data is public and there is
  no write path exposed to `anon`.
- **Write surface:** the public write endpoints (`subscribe-alert`,
  `submit-correction`) enforce origin CORS (`supabase/functions/_shared/cors.ts`,
  allowing `econwip.eu`, localhost and the `*-fkjdhks-projects.vercel.app`
  preview origins), Cloudflare Turnstile, a honeypot, and a server-side
  per-IP/per-email rate limit (`rate_limits` / `bump_rate_limit`, migration
  `0040`). Only `service_role` can insert into `subscribers` /
  `correction_requests`.
- `0033` (origin-gating the READ API via RLS) is written but **not applied**: it
  would break the `SECURITY INVOKER` RPCs and direct `mv_*` reads. Apply it only
  together with converting those RPCs to `SECURITY DEFINER`.
- Vercel SSR requests carry no `Origin` and are treated as server-to-server;
  server-side functions may add extra origins with `ALLOWED_ORIGINS`.
- Rebuild the `mv_*` views (and `mv_search_entities`) after a data reload:
  `REFRESH MATERIALIZED VIEW <name>;`

## SEO conventions

See ADR-032 in `docs/decisions.md`. In short:

- **Canonical origin** comes from `siteUrl()` (`lib/urls.ts`): `NEXT_PUBLIC_SITE_URL` →
  localhost. `NEXT_PUBLIC_SITE_URL=https://econwip.eu` is declared in
  `cloudflare.config.ts` and inlined at build time so canonicals/sitemaps use the
  production host.
- **Indexable pages** (conference, institution, JEL) set `alternates.canonical` to their
  clean path and `robots: index, follow`; filter/query variants canonicalise to the clean
  path (`*?*` is disallowed in `robots.txt`).
- **Structured data** is built with the helpers in `lib/seo.ts` and rendered by
  `<JsonLd>` (`components/JsonLd.tsx`) as an `@graph`. Only pass real values — builders
  omit missing fields, never invent data.
- **Crawlable prose**: keep the server-rendered summary/"at a glance" block in initial
  HTML (not behind a client component) so non-JS crawlers and AI extractors see it.
- **Sitemaps**: builders in `lib/sitemap.ts` + pure XML helpers in `lib/sitemap-xml.ts`.
  `/sitemap.xml` (`app/sitemap-index/route.ts`) lists only non-empty root-level children
  `/sitemap-static.xml`, `/sitemap-series.xml`, `/sitemap-editions.xml`,
  `/sitemap-institutions.xml`, `/sitemap-jel.xml`, `/sitemap-deadlines.xml` (served via
  `app/sitemap-data/[name]/route.ts` + rewrites in `next.config.ts`; old
  `/sitemap/<name>.xml` paths 301 to the root form). Children over 50k URLs split into
  `-1.xml`, `-2.xml`, … with each index entry's `<lastmod>` set to its max URL lastmod.
  `lastmod` is emitted only from real data timestamps (never `now()`). When you add an
  indexable page type, add it to the matching child and the verifier.
- **Authors are `noindex`** (raw-name occurrences, ADR-024) and never added to a sitemap.
- `/llms.txt` maps the primary sections for AI crawlers.
- **Verify**: `npm run test:sitemap` checks the XML contract; `npm run verify:sitemaps`
  (optional `--base` / `--sample N`) fetches `/sitemap.xml`, every child, and every page
  URL, checking 200 status, `application/xml`, canonical match and absence of `noindex`.

### pSEO hubs (ADR-033)

Four high-intent templates, all server-rendered with prose + JSON-LD:

- `/deadlines` and `/deadlines/[code-slug]` — field deadline hubs (`get_deadlines` RPC).
- `/conferences/[slug]` (evergreen series hub) and `/conferences/[slug]/[year]` (edition).
  `/conference/[editionId]` 308-redirects to the series/year URL.
- `/jel/[code-slug]` — JEL research hub; a bare `/jel/G2` 308-redirects to the slug.
- `/institution/[id]` — research radar with question-style headings.

Slugs are cosmetic (`lib/slug.ts`); the stable key is the id (`lib/slugs.ts` resolves both).
`/conferences?jel=<code>` filters series by top-3 JEL. Thin-content guard: institutions
`<3 papers & <2 editions`, JEL `<5p`, programme editions `<5p`, and empty TBA edition stubs
are `noindex, follow` and absent from sitemaps (`lib/seo.ts`). Sitemap children: `static,
series, editions, institutions, jel, deadlines`.
