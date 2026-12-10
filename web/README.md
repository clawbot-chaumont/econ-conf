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
| `/alerts` | posts to Edge Function `subscribe-alert` |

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

## Deploy (Vercel)

1. New Vercel project with root directory `web/`.
2. Set `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`, and
   `NEXT_PUBLIC_SITE_URL` (production origin).
3. Deploy. The app is fully static/ISR except search and entity pages.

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
  `VERCEL_PROJECT_PRODUCTION_URL` → localhost. Set `NEXT_PUBLIC_SITE_URL=https://www.econwip.eu`
  in Vercel so canonicals/sitemaps use the production host.
- **Indexable pages** (conference, institution, JEL) set `alternates.canonical` to their
  clean path and `robots: index, follow`; filter/query variants canonicalise to the clean
  path (`*?*` is disallowed in `robots.txt`).
- **Structured data** is built with the helpers in `lib/seo.ts` and rendered by
  `<JsonLd>` (`components/JsonLd.tsx`) as an `@graph`. Only pass real values — builders
  omit missing fields, never invent data.
- **Crawlable prose**: keep the server-rendered summary/"at a glance" block in initial
  HTML (not behind a client component) so non-JS crawlers and AI extractors see it.
- **Sitemaps**: `app/sitemap.ts` (`generateSitemaps` → `static`, `conferences`,
  `institutions`, `jel`); the `/sitemap.xml` index is `app/sitemap-index/route.ts` via the
  rewrite in `next.config.ts`. When you add an indexable page type, add it to the matching
  child.
- **Authors are `noindex`** (raw-name occurrences, ADR-024) and never added to a sitemap.
- `/llms.txt` maps the primary sections for AI crawlers.

### pSEO hubs (ADR-033)

Four high-intent templates, all server-rendered with prose + JSON-LD:

- `/deadlines` and `/deadlines/[code-slug]` — field deadline hubs (`get_deadlines` RPC).
- `/conferences/[slug]` (evergreen series hub) and `/conferences/[slug]/[year]` (edition).
  `/conference/[editionId]` 308-redirects to the series/year URL.
- `/jel/[code-slug]` — JEL research hub; a bare `/jel/G2` 308-redirects to the slug.
- `/institution/[id]` — research radar with question-style headings.

Slugs are cosmetic (`lib/slug.ts`); the stable key is the id (`lib/slugs.ts` resolves both).
`/conferences?jel=<code>` filters series by top-3 JEL. Thin-content guard: institutions
`<5p & <2 editions`, JEL `<5p`, programme editions `<5p` are `noindex, follow` and absent
from sitemaps (`isIndexable` in `lib/seo.ts`). Sitemap children: `static, series, editions,
institutions, jel, deadlines`.
