#!/usr/bin/env bash
set -euo pipefail
umask 077
if [[ ${BASH_SOURCE[0]} == "$0" ]]; then
  echo 'Run bash tools/recovery/drill.sh' >&2
  exit 2
fi

cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.."

for tool in node initdb pg_ctl pg_isready createdb psql pg_dump pg_restore sha256sum tar; do
  command -v "$tool" >/dev/null || { echo "Required command: $tool" >&2; exit 2; }
done

sandbox=$(mktemp -d /tmp/sw-recovery.XXXXXXXX)
cleanup() {
  local status=$?
  if [[ -f "$sandbox/db/postmaster.pid" ]]; then
    if ! pg_ctl -D "$sandbox/db" -m fast -w stop; then
      echo "Failed to stop isolated PostgreSQL in $sandbox" >&2
      exit 1
    fi
  fi
  rm -rf -- "$sandbox"
  printf 'Removed isolated workspace %s\n' "$sandbox"
  exit "$status"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

export TMPDIR="$sandbox" HOME="$sandbox"
export PGHOST="$sandbox" PGPORT=5432 PGUSER=recovery PGCONNECT_TIMEOUT=5
source_db=recovery_source
target_db=recovery_restored
source_uploads="$sandbox/source-uploads"
restored_uploads="$sandbox/restored-uploads"
backup_dir="$sandbox/backups"
mkdir -- "$source_uploads" "$restored_uploads" "$backup_dir"
source_url="postgresql://recovery@localhost/$source_db?host=%2Ftmp%2F${sandbox##*/}"
target_url="postgresql://recovery@localhost/$target_db?host=%2Ftmp%2F${sandbox##*/}"

psql_db() {
  local database=$1
  shift
  psql -XqAt --no-password -v ON_ERROR_STOP=1 --dbname="$database" "$@"
}

snapshot() {
  psql_db "$1" -f tools/recovery/snapshot.sql > "$2"
}

verify_files() {
  PGDATABASE="$1" UPLOADS_DIR="$2" bash docker/verify-restored-files.sh
}

expect_invalid_file() {
  local reason=$1 digest=$2
  if verify_files "$target_db" "$restored_uploads" > "$sandbox/invalid.log" 2>&1; then
    echo "Restored-file verification accepted $reason" >&2
    return 1
  fi
  cat "$sandbox/invalid.log"
  grep -Eq "^${reason} .*sha256=${digest} " "$sandbox/invalid.log"
}

fail() {
  echo "$*" >&2
  exit 1
}

printf 'Recovery drill %s %s commit=%s\n' "$(uname -s)" "$(uname -m)" "$(git rev-parse HEAD)"
pg_ctl --version
node --version
initdb -D "$sandbox/db" --username="$PGUSER" --auth=trust --encoding=UTF8 >/dev/null
if ! pg_ctl -D "$sandbox/db" -l "$sandbox/postgres.log" \
  -o "-c listen_addresses='' -c unix_socket_directories=$PGHOST" -w start; then
  cat "$sandbox/postgres.log" >&2
  exit 1
fi
createdb --maintenance-db=postgres --template=template0 "$source_db"
createdb --maintenance-db=postgres --template=template0 "$target_db"
[[ "$(psql_db "$source_db" -c "SELECT (inet_server_addr() IS NULL AND current_setting('listen_addresses') = '')")" == t ]]
[[ "$(psql_db "$target_db" -c "SELECT count(*) FROM pg_class WHERE relnamespace = 'public'::regnamespace")" == 0 ]]
printf 'Isolated socket-only server and empty restore database confirmed\n'

node --experimental-strip-types --import ./tools/reconcile/register.mts tools/recovery/fixtures.mts prepare "$source_uploads" "$source_url" > "$sandbox/fixtures.tsv"
cat "$sandbox/fixtures.tsv"
workbook=$(awk -F '\t' '$1 == "workbook" { print $2 }' "$sandbox/fixtures.tsv")
note=$(awk -F '\t' '$1 == "note" { print $2 }' "$sandbox/fixtures.tsv")
workbook_size=$(awk -F '\t' '$1 == "workbook" { print $3 }' "$sandbox/fixtures.tsv")
note_size=$(awk -F '\t' '$1 == "note" { print $3 }' "$sandbox/fixtures.tsv")
psql_db "$source_db" -v "workbook=$workbook" -v "note=$note" \
  -v "workbook_size=$workbook_size" -v "note_size=$note_size" -f tools/recovery/legacy.sql
[[ "$(psql_db "$source_db" -c 'SELECT max(id) FROM schema_migrations')" == 0035_product_version_workbook_receipt ]]
[[ "$(psql_db "$source_db" -c 'SELECT count(*) FROM procurement_import_files')" == 0 ]]
snapshot "$source_db" "$sandbox/source.tsv"
verify_files "$source_db" "$source_uploads"
printf 'Legacy source populated through 0035 with no replay registry entries\n'

# Only the complete expired set has the manifest and age required by backup.sh.
old_stamp=20000101T010000Z
recent_stamp=20000102T010000Z
partial_stamp=20000103T010000Z
for stamp in "$old_stamp" "$recent_stamp"; do
  touch -- "$backup_dir/sw-$stamp.dump" "$backup_dir/uploads-$stamp.tgz" "$backup_dir/backup-$stamp.sha256"
done
touch -t 200001010100 "$backup_dir/backup-$old_stamp.sha256" "$backup_dir/sw-$partial_stamp.dump"
PGDATABASE="$source_db" UPLOADS_DIR="$source_uploads" BACKUP_DIR="$backup_dir" bash docker/backup.sh

for artifact in "sw-$old_stamp.dump" "uploads-$old_stamp.tgz" "backup-$old_stamp.sha256"; do
  [[ ! -e "$backup_dir/$artifact" ]] || fail "Expired backup retained: $artifact"
done
for artifact in "sw-$recent_stamp.dump" "uploads-$recent_stamp.tgz" "backup-$recent_stamp.sha256" "sw-$partial_stamp.dump"; do
  [[ -f "$backup_dir/$artifact" ]] || fail "Backup outside retention rule was removed: $artifact"
done
printf 'Expired manifest set removed. Recent manifest set and unclaimed dump retained\n'

manifests=("$backup_dir"/backup-*.sha256)
[[ ${#manifests[@]} == 2 ]] || fail 'Expected the recent fixture and one fresh manifest'
for candidate in "${manifests[@]}"; do
  if [[ ${candidate##*/} != "backup-$recent_stamp.sha256" ]]; then manifest=${candidate##*/}; fi
done
stamp=${manifest#backup-}
stamp=${stamp%.sha256}
dump="sw-$stamp.dump"
archive="uploads-$stamp.tgz"
(cd -- "$backup_dir" && cat -- "$manifest" && sha256sum -c -- "$manifest")
pg_restore --exit-on-error --single-transaction --no-owner --no-privileges \
  --dbname="$target_db" "$backup_dir/$dump"
tar -xzf "$backup_dir/$archive" -C "$restored_uploads"
[[ ! -e "$restored_uploads/.file-store-pending" ]] || fail 'Pending upload made it into archive'
snapshot "$target_db" "$sandbox/restore-before.tsv"
diff -u "$sandbox/source.tsv" "$sandbox/restore-before.tsv"
printf 'Legacy dump restored. All public-table rows match the source\n'

DATABASE_URL="$target_url" node --experimental-strip-types scripts/db-lifecycle.ts migrate
psql_db "$target_db" -f tools/recovery/readback.sql > "$sandbox/readback.tsv"
cat "$sandbox/readback.tsv"
find packages/persistence/src/migrations -maxdepth 1 -name '*.sql' -exec basename {} .sql \; | sort > "$sandbox/expected-migrations"
psql_db "$target_db" -c 'SELECT id FROM schema_migrations ORDER BY id' > "$sandbox/actual-migrations"
diff -u "$sandbox/expected-migrations" "$sandbox/actual-migrations"
grep -Fxq $'procurement\tPO20261117009001\trecovery-batch\t2026-11-30\trecovery-latest\t采购订单总表\t2\trecovery-original' "$sandbox/readback.tsv"
grep -Fxq $'delivery_note\trecovery-note\t'"$note" "$sandbox/readback.tsv"
snapshot "$target_db" "$sandbox/restore-after.tsv"
grep -Ev '^(schema_migrations|procurement_import_files)[[:space:]]' "$sandbox/source.tsv" > "$sandbox/source-business.tsv"
grep -Ev '^(schema_migrations|procurement_import_files)[[:space:]]' "$sandbox/restore-after.tsv" > "$sandbox/restored-business.tsv"
diff -u "$sandbox/source-business.tsv" "$sandbox/restored-business.tsv"
printf 'Upgrade applied all migration IDs, backfilled replay registration and preserved existing business rows\n'
DATABASE_URL="$target_url" node --experimental-strip-types scripts/db-lifecycle.ts migrate
snapshot "$target_db" "$sandbox/restore-repeat.tsv"
diff -u "$sandbox/restore-after.tsv" "$sandbox/restore-repeat.tsv"
printf 'Migration rerun preserved all rows and migration timestamps\n'

verify_files "$target_db" "$restored_uploads"
node --experimental-strip-types --import ./tools/reconcile/register.mts tools/recovery/fixtures.mts read "$restored_uploads"

note_path="$restored_uploads/${note:0:2}/$note"
mv -- "$note_path" "$sandbox/restored-note"
expect_invalid_file missing "$note"
# Change one byte and preserve length, so the reported failure must detect content.
cp -- "$sandbox/restored-note" "$note_path"
printf '\0' | dd of="$note_path" bs=1 count=1 conv=notrunc 2>/dev/null
expect_invalid_file hash_mismatch "$note"
mv -- "$sandbox/restored-note" "$note_path"
verify_files "$target_db" "$restored_uploads"

mkdir "$sandbox/damaged"
cp -- "$backup_dir/$dump" "$backup_dir/$archive" "$backup_dir/$manifest" "$sandbox/damaged/"
printf 'damage' >> "$sandbox/damaged/$archive"
if (cd -- "$sandbox/damaged" && sha256sum -c -- "$manifest") > "$sandbox/damaged.log" 2>&1; then
  fail 'Manifest accepted damaged upload archive'
fi
cat "$sandbox/damaged.log"
grep -Fxq "$archive: FAILED" "$sandbox/damaged.log"

snapshot "$source_db" "$sandbox/source-after.tsv"
diff -u "$sandbox/source.tsv" "$sandbox/source-after.tsv"
verify_files "$source_db" "$source_uploads"
node --experimental-strip-types --import ./tools/reconcile/register.mts tools/recovery/fixtures.mts read "$source_uploads"
[[ "$(cat "$source_uploads/.file-store-pending/recovery-pending")" == 'synthetic interrupted upload' ]]
(cd -- "$backup_dir" && sha256sum -c -- "$manifest")
printf 'Recovery drill passed. Legacy source and backup artifacts remain intact\n'
