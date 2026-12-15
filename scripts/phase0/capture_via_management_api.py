#!/usr/bin/env python3
"""Phase 0: capture the live Supabase catalog via the Management API.

Alternative to `capture_schema.sh` when psql/pg_dump are not installed. Uses
`SUPABASE_ACCESS_TOKEN` (a Supabase personal access token) and the read-only
`POST /v1/projects/<ref>/database/query` endpoint. Writes under
`supabase/baseline/live/`. Never writes to the database.
"""
from __future__ import annotations

import json
import os
import sys
from pathlib import Path
from urllib.request import Request, urlopen

PROJECT_REF = "weyuadbzizjiqolgzprc"
TOKEN = os.environ.get("SUPABASE_ACCESS_TOKEN")
OUT = Path("supabase/baseline/live")
URL = f"https://api.supabase.com/v1/projects/{PROJECT_REF}/database/query"


def query(sql: str):
    req = Request(
        URL,
        data=json.dumps({"query": sql}).encode(),
        headers={"Authorization": f"Bearer {TOKEN}", "Content-Type": "application/json"},
    )
    with urlopen(req, timeout=180) as res:
        return json.loads(res.read())


def scalar(sql: str):
    rows = query(sql)
    if not rows:
        return None
    return next(iter(rows[0].values()))


def tsv(rows: list[dict]) -> str:
    if not rows:
        return ""
    cols = list(rows[0].keys())
    lines = ["\t".join(cols)]
    for r in rows:
        lines.append("\t".join("" if r.get(c) is None else str(r.get(c)).replace("\t", " ").replace("\n", "\\n") for c in cols))
    return "\n".join(lines) + "\n"


def main() -> int:
    if not TOKEN:
        print("SUPABASE_ACCESS_TOKEN is not set", file=sys.stderr)
        return 2
    OUT.mkdir(parents=True, exist_ok=True)

    def save(name: str, sql: str, as_tsv: bool = True):
        rows = query(sql)
        text = tsv(rows) if as_tsv else "\n".join(str(next(iter(r.values()))) for r in rows) + "\n"
        (OUT / name).write_text(text, encoding="utf-8")
        print(f"wrote {name} ({len(rows)} rows)")

    save("01_extensions.txt",
         "select e.extname, e.extversion, n.nspname as schema from pg_extension e join pg_namespace n on n.oid=e.extnamespace order by 1")
    save("02_tables.txt", """
        select c.relname, c.relkind, pg_get_userbyid(c.relowner) as owner,
               c.relrowsecurity as rls_enabled, c.relforcerowsecurity as rls_forced,
               c.reltuples::bigint as approx_rows
        from pg_class c join pg_namespace n on n.oid=c.relnamespace
        where n.nspname='public' and c.relkind in ('r','p','v','m','f')
        order by c.relkind, c.relname""")
    save("03_columns.txt", """
        select table_name, ordinal_position, column_name, data_type, udt_name,
               is_nullable, column_default, character_maximum_length,
               is_identity, is_generated, generation_expression
        from information_schema.columns where table_schema='public'
        order by table_name, ordinal_position""")
    save("04_constraints.txt", """
        select conrelid::regclass::text as table_name, conname, contype,
               pg_get_constraintdef(oid) as definition, convalidated
        from pg_constraint where connamespace='public'::regnamespace
        order by table_name, conname""")
    save("05_indexes.txt", """
        select tablename, indexname, indexdef from pg_indexes
        where schemaname='public' order by tablename, indexname""")
    save("06_views.txt", """
        select c.relname, c.relkind, pg_get_viewdef(c.oid, true) as definition
        from pg_class c join pg_namespace n on n.oid=c.relnamespace
        where n.nspname='public' and c.relkind in ('v','m') order by c.relkind, c.relname""")
    save("07_functions.tsv", """
        select p.oid::regprocedure::text as signature, pg_get_functiondef(p.oid) as definition
        from pg_proc p join pg_namespace n on n.oid=p.pronamespace
        where n.nspname='public' and p.prokind='f'
        order by p.proname, p.oid::regprocedure::text""")
    save("08_functions_meta.txt", """
        select p.oid::regprocedure::text as signature, p.proname,
               p.prosecdef as security_definer, p.provolatile, p.proconfig,
               p.proacl::text as acl
        from pg_proc p join pg_namespace n on n.oid=p.pronamespace
        where n.nspname='public' and p.prokind='f'
        order by p.proname, p.oid::regprocedure::text""")
    save("get_conference_edition.sql", """
        select pg_get_functiondef(p.oid) || ';' as definition
        from pg_proc p join pg_namespace n on n.oid=p.pronamespace
        where n.nspname='public' and p.proname='get_conference_edition'""", as_tsv=False)
    save("09_policies.txt", """
        select schemaname, tablename, policyname, permissive, roles::text as roles,
               cmd, qual, with_check
        from pg_policies where schemaname='public' order by tablename, policyname""")
    save("10_grants.txt", """
        select c.relname as object, c.relkind,
               case when a.grantee=0 then 'PUBLIC' else pg_get_userbyid(a.grantee) end as grantee,
               a.privilege_type, a.is_grantable
        from pg_class c join pg_namespace n on n.oid=c.relnamespace
        cross join lateral aclexplode(coalesce(c.relacl, acldefault('r', c.relowner))) as a
        where n.nspname='public' and c.relkind in ('r','p','v','m','S')
        order by c.relname, grantee, a.privilege_type""")
    save("11_function_grants.txt", """
        select p.oid::regprocedure::text as signature,
               case when a.grantee=0 then 'PUBLIC' else pg_get_userbyid(a.grantee) end as grantee,
               a.privilege_type
        from pg_proc p join pg_namespace n on n.oid=p.pronamespace
        cross join lateral aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) as a
        where n.nspname='public' and p.prokind='f'
        order by signature, grantee""")
    save("12_triggers.txt", """
        select t.tgrelid::regclass::text as table_name, t.tgname,
               pg_get_triggerdef(t.oid) as definition, t.tgenabled
        from pg_trigger t join pg_class c on c.oid=t.tgrelid
        join pg_namespace n on n.oid=c.relnamespace
        where n.nspname='public' and not t.tgisinternal
        order by table_name, tgname""")
    save("13_cron_and_roles.txt", """
        select 'role_setting' as kind, rolname as name, unnest(rolconfig) as setting
        from pg_roles where rolname in ('anon','authenticated','service_role','postgres')
        union all
        select 'cron.job', jobname, schedule || ' :: ' || command from cron.job
        order by 1, 2""")
    save("14_enum_types.txt", """
        select t.typname, string_agg(e.enumlabel, ',' order by e.enumsortorder) as labels
        from pg_type t join pg_enum e on e.enumtypid=t.oid order by t.typname""")
    save("15_schema_migrations.txt",
         "select version, name, applied_at from supabase_migrations.schema_migrations order by version")
    save("16_row_counts.sql", """
        select 'select ' || quote_literal(c.relname) || ' as table_name, count(*) as rows from public.' ||
               quote_ident(c.relname) || ';'
        from pg_class c join pg_namespace n on n.oid=c.relnamespace
        where n.nspname='public' and c.relkind in ('r')
        order by c.relname""", as_tsv=False)
    print("Done.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
