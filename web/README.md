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
