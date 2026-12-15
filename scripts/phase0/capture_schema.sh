#!/usr/bin/env bash
# Phase 0: capture the live Supabase schema + catalog + function definitions.
#
# Usage:
#   export SUPABASE_DB_URL='postgresql://postgres.<ref>:<password>@...'
#   scripts/phase0/capture_schema.sh
#
# Requires pg_dump/psql (e.g. `brew install libpq` and add its bin to PATH).
# Read-only against the database. Output: supabase/baseline/live/.
set -euo pipefail

if [[ -z "${SUPABASE_DB_URL:-}" ]]; then
  echo "SUPABASE_DB_URL is not set. Export the direct/pooler Postgres connection string first." >&2
  exit 2
fi
for bin in pg_dump psql; do
  if ! command -v "$bin" >/dev/null 2>&1; then
    echo "Missing $bin. Install PostgreSQL client tools (brew install libpq) and add them to PATH." >&2
    exit 2
  fi
done

cd "$(dirname "$0")/../.."
out="supabase/baseline/live"
mkdir -p "$out"

echo "1/3 pg_dump --schema-only (no owner, with grants/policies)..."
pg_dump "$SUPABASE_DB_URL" \
  --schema-only \
  --no-owner \
  --schema=public \
  --schema=extensions \
  > "$out/00_schema_public_extensions.sql"

echo "2/3 pg_dump --schema-only (full database, no owner, no privileges)..."
pg_dump "$SUPABASE_DB_URL" \
  --schema-only \
  --no-owner \
  --no-privileges \
  > "$out/00_schema_full.sql"

echo "3/3 catalog queries (tables, columns, views, functions, policies, grants, triggers)..."
psql "$SUPABASE_DB_URL" -v ON_ERROR_STOP=1 -f scripts/phase0/capture_live_catalog.sql

echo "Done. Review supabase/baseline/live/get_conference_edition.sql and 07_functions.sql"
