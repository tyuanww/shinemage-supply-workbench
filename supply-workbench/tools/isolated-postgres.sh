#!/usr/bin/env bash
set -euo pipefail
umask 077
if [[ ${BASH_SOURCE[0]} == "$0" ]]; then
  echo 'Use pnpm verify:scale or pnpm verify:recovery' >&2
  exit 2
fi
preload=''
case "$1" in
  scale) preload='-c shared_preload_libraries=pg_stat_statements -c track_functions=all' ;;
  recovery) ;;
  *) exit 2 ;;
esac

sandbox=$(mktemp -d "/tmp/sw-$1.XXXXXXXX")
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
export PGHOST="$sandbox" PGPORT=5432 PGUSER="$1" PGCONNECT_TIMEOUT=5
printf '%s %s %s commit=%s\n' "$1" "$(uname -s)" "$(uname -m)" "$(git rev-parse HEAD)"
pg_ctl --version
node --version
initdb -D "$sandbox/db" --username="$PGUSER" --auth=trust --encoding=UTF8 >/dev/null
if ! pg_ctl -D "$sandbox/db" -l "$sandbox/postgres.log" \
  -o "-c listen_addresses='' -c unix_socket_directories=$PGHOST $preload" -w start; then
  cat "$sandbox/postgres.log" >&2
  exit 1
fi

if [[ "$1" == scale ]]; then
  createdb --maintenance-db=postgres --template=template0 scale
  node --experimental-transform-types --import ./tools/reconcile/register.mts tools/scale/verify.mts
else
  source tools/recovery/run.sh
fi
