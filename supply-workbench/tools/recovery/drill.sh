#!/usr/bin/env bash
set -euo pipefail

if (( $# != 0 )); then
  echo 'Usage: bash tools/recovery/drill.sh' >&2
  exit 2
fi

script_dir=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)
# The worker inherits tools through PATH and creates every PostgreSQL and file path.
exec env -i "PATH=$PATH" LC_ALL=C TZ=UTC bash --noprofile --norc -c 'source "$1"' recovery-drill "$script_dir/run.sh"
