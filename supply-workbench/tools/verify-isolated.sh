#!/usr/bin/env bash
set -euo pipefail
if [[ $# != 1 || ( $1 != scale && $1 != recovery && $1 != bench-today ) ]]; then
  echo 'Usage: bash tools/verify-isolated.sh scale|recovery|bench-today' >&2
  exit 2
fi
cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.."
exec env -i "PATH=$PATH" LC_ALL=C TZ=UTC bash --noprofile --norc -c 'source tools/isolated-postgres.sh "$1"' verify "$1"
