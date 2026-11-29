#!/usr/bin/env bash
set -euo pipefail
umask 077

if [[ $# -ne 4 ]]; then
  echo 'Usage: PGDATABASE=<empty target> restore-workbench-db-roles.sh <dump> <migration-role> <runtime-role> <backup-role>' >&2
  exit 2
fi
: "${PGDATABASE:?Set PGDATABASE to the empty restore target}"
archive=$1
migration_role=$2
runtime_role=$3
backup_role=$4
script_dir=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)

ready=$(psql -XqAt -v ON_ERROR_STOP=1 -v "migration_role=$migration_role" <<'SQL'
SELECT EXISTS (
    SELECT 1 FROM pg_database AS db JOIN pg_roles AS roles ON roles.oid = db.datdba
    WHERE db.datname = current_database() AND roles.rolname = :'migration_role'
)
AND NOT EXISTS (
    SELECT 1 FROM pg_namespace
    WHERE nspname NOT IN ('public', 'information_schema') AND nspname !~ '^pg_'
)
AND NOT EXISTS (SELECT 1 FROM pg_class WHERE relnamespace = to_regnamespace('public'))
AND NOT EXISTS (SELECT 1 FROM pg_proc WHERE pronamespace = to_regnamespace('public'))
AND NOT EXISTS (SELECT 1 FROM pg_type WHERE typnamespace = to_regnamespace('public'));
SQL
)
if [[ "$ready" != t ]]; then
  echo 'Use an empty restore database owned by the migration role' >&2
  exit 1
fi

list=$(mktemp)
trap 'rm -f -- "$list"' EXIT
# The installer creates the scheduler schema as admin. Restore its contents as the runtime role.
pg_restore --list -- "$archive" |
  awk '/^[0-9]+; [0-9]+ [0-9]+ SCHEMA - pgboss[[:space:]]/ { count++; next }
       /^[0-9]+; [0-9]+ [0-9]+ COMMENT - SCHEMA pgboss[[:space:]]/ { next }
       /^[0-9]+; [0-9]+ [0-9]+ SCHEMA - / && $6 != "public" { extra_schema = 1 }
       { print }
       END { if (count != 1 || extra_schema) exit 1 }' > "$list" || {
  echo 'Expected a workbench backup with pg-boss and no additional schemas' >&2
  exit 1
}

restore=(pg_restore --dbname="$PGDATABASE" --single-transaction --no-owner --no-privileges --use-list="$list")
"${restore[@]}" --exclude-schema=pgboss --role="$migration_role" -- "$archive"
psql -X -v "migration_role=$migration_role" -v "runtime_role=$runtime_role" -v "backup_role=$backup_role" \
  -f "$script_dir/install-workbench-db-roles.sql"
"${restore[@]}" --schema=pgboss --strict-names --role="$runtime_role" -- "$archive"
