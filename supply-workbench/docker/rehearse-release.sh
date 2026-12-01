#!/usr/bin/env bash
set -euo pipefail
umask 077

fail() { printf '%s\n' "$*" >&2; exit 1; }

if [[ $# -lt 5 || $4 != -- ]]; then
  fail '用法: rehearse-release.sh CANDIDATE_SHA PREVIOUS_SHA EVIDENCE_DIR -- CHECKER [ARGS...]'
fi
candidate_sha=$1
previous_sha=$2
evidence_dir=$3
shift 4
checker=("$@")

repo=$(git -C "$(dirname "$0")" rev-parse --show-toplevel)
for sha in "$candidate_sha" "$previous_sha"; do
  [[ $sha =~ ^[0-9a-f]{40}$ ]] || fail '必须使用完整的 40 位提交 SHA'
  git -C "$repo" merge-base --is-ancestor "$sha^{commit}" refs/remotes/origin/main ||
    fail "提交不在本地 origin/main 历史: $sha"
done
[[ $candidate_sha != "$previous_sha" ]] || fail '候选与回退提交必须不同'
git -C "$repo" merge-base --is-ancestor "$previous_sha" "$candidate_sha" ||
  fail '回退提交必须是候选提交的祖先'
migration_dir=supply-workbench/packages/persistence/src/migrations
candidate_schema=$(git -C "$repo" rev-parse "$candidate_sha:$migration_dir")
previous_schema=$(git -C "$repo" rev-parse "$previous_sha:$migration_dir")
[[ $candidate_schema == "$previous_schema" ]] || fail '迁移目录已变化。请使用数据库恢复演练。'
migration=$(git -C "$repo" ls-tree --name-only "$candidate_schema" |
  LC_ALL=C sort | awk '/^[0-9][0-9][0-9][0-9]_[a-z0-9_]+\.sql$/ { latest=$0 } END { sub(/\.sql$/, "", latest); print latest }')
[[ -n $migration ]] || fail '找不到最新数据库迁移'

if [[ -n ${DOCKER_HOST:-} && -z ${DOCKER_CONTEXT:-} ]]; then
  socket=$DOCKER_HOST
else
  docker_context=${DOCKER_CONTEXT:-$(docker context show)}
  socket=$(docker context inspect "$docker_context" --format '{{ .Endpoints.docker.Host }}')
fi
[[ $socket == unix:///* && -S ${socket#unix://} ]] || fail '演练需要本机 Docker Unix socket'
docker_local() { env -u DOCKER_CONTEXT -u DOCKER_HOST docker --host "$socket" "$@"; }

free_port() {
  python3 -c 'import socket; s = socket.socket(); s.bind(("127.0.0.1", 0)); print(s.getsockname()[1])'
}
live_port=${SW_REHEARSAL_LIVE_PORT:-$(free_port)}
candidate_port=${SW_REHEARSAL_CANDIDATE_PORT:-$(free_port)}
for port in "$live_port" "$candidate_port"; do
  if [[ ! $port =~ ^[1-9][0-9]{3,4}$ ]] || (( port < 1024 || port > 65535 || port == 8080 )); then
    fail '请使用 1024–65535 间的独立演练端口，8080 留给工作台'
  fi
done
[[ $live_port != "$candidate_port" ]] || fail '两个演练端口必须不同'

evidence_parent=$(cd "$(dirname "$evidence_dir")" && pwd -P) || fail '证据目录的上级目录必须存在'
evidence_dir="$evidence_parent/$(basename "$evidence_dir")"
case "$evidence_dir/" in "$repo/"*) fail '证据目录必须在工作树外' ;; esac
mkdir "$evidence_dir" || fail '请使用新的证据目录'
scratch=$(mktemp -d "${TMPDIR:-/tmp}/sw-release-rehearsal.XXXXXXXX")
project="swrelease-$(openssl rand -hex 8)"
previous_tag="$project:previous"
candidate_tag="$project:candidate"
candidate_container="$project-candidate"
live_url="http://127.0.0.1:$live_port"
candidate_url="http://127.0.0.1:$candidate_port"
export SUPPLY_ACCEPTANCE_PORT=$live_port
SUPPLY_ACCEPTANCE_DB_PASSWORD=$(openssl rand -hex 24)
SUPPLY_ACCEPTANCE_LOGIN_CODE=$(openssl rand -hex 24)
SUPPLY_ACCEPTANCE_SESSION_SECRET=$(openssl rand -hex 32)
export SUPPLY_ACCEPTANCE_DB_PASSWORD SUPPLY_ACCEPTANCE_LOGIN_CODE SUPPLY_ACCEPTANCE_SESSION_SECRET
export SUPPLY_ACCEPTANCE_FEISHU_REPORT_APP_ID=''
export SUPPLY_ACCEPTANCE_FEISHU_REPORT_APP_SECRET=''
export SUPPLY_ACCEPTANCE_FEISHU_REPORT_FOLDER_TOKEN=''

compose() {
  local image=$1
  shift
  SW_REHEARSAL_IMAGE="$image" docker_local compose --env-file "$scratch/empty.env" -p "$project" \
    -f "$scratch/candidate/supply-workbench/docker/compose.yml" \
    -f "$scratch/candidate/supply-workbench/docker/compose.acceptance.yml" \
    -f "$scratch/image.yml" "$@"
}

cleanup() {
  local status=$? tag
  trap - EXIT
  if [[ $(docker_local inspect --format '{{index .Config.Labels "com.docker.compose.project"}}' "$candidate_container" 2>/dev/null) == "$project" ]]; then
    docker_local rm -fv "$candidate_container" >> "$evidence_dir/cleanup.log" 2>&1 || status=1
  fi
  if [[ -f $scratch/image.yml ]]; then
    compose "$previous_tag" down --volumes --remove-orphans >> "$evidence_dir/cleanup.log" 2>&1 || status=1
  fi
  for tag in "$previous_tag" "$candidate_tag"; do
    if docker_local image inspect "$tag" >/dev/null 2>&1; then
      docker_local image rm "$tag" >> "$evidence_dir/cleanup.log" 2>&1 || status=1
    fi
  done
  rm -rf -- "$scratch"
  exit "$status"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

build_image() {
  local phase=$1 sha=$2 tag=$3 source tree
  source="$scratch/$phase/supply-workbench"
  tree=$(git -C "$repo" rev-parse "$sha^{tree}")
  mkdir "$scratch/$phase" || fail "无法创建镜像构建目录: $phase"
  git -C "$repo" archive "$sha" -- supply-workbench | tar -xf - -C "$scratch/$phase" ||
    fail "无法完整提取提交: $sha"
  local args=(--tag "$tag" --file "$source/docker/Dockerfile"
    --label "org.opencontainers.image.revision=$sha" --label "org.shinemage.git.tree=$tree")
  if [[ -n ${SW_REHEARSAL_DEBIAN_MIRROR:-} ]]; then
    args+=(--build-arg "DEBIAN_MIRROR_HOST=$SW_REHEARSAL_DEBIAN_MIRROR")
  fi
  docker_local build "${args[@]}" "$source" > "$evidence_dir/build-$phase.log" 2>&1 ||
    fail "镜像构建失败，请查 build-$phase.log"
  [[ $(docker_local image inspect -f '{{index .Config.Labels "org.opencontainers.image.revision"}} {{index .Config.Labels "org.shinemage.git.tree"}}' "$tag") == "$sha $tree" ]] ||
    fail "镜像标签与 Git 提交不一致: $phase"
  docker_local image inspect -f '{{.Id}}' "$tag"
}

docker_local info >/dev/null
previous_id=$(build_image previous "$previous_sha" "$previous_tag")
candidate_id=$(build_image candidate "$candidate_sha" "$candidate_tag")
platform=$(docker_local image inspect -f '{{.Os}}/{{.Architecture}}' "$candidate_tag")
[[ $(docker_local image inspect -f '{{.Os}}/{{.Architecture}}' "$previous_tag") == "$platform" ]] ||
  fail '候选与回退镜像的架构不一致'
jq -n --arg project "$project" --arg migration "$migration" --arg platform "$platform" \
  --arg previousCommit "$previous_sha" --arg previousImage "$previous_id" \
  --arg candidateCommit "$candidate_sha" --arg candidateImage "$candidate_id" \
  '{project:$project, migration:$migration, platform:$platform,
    previous:{commit:$previousCommit,imageId:$previousImage}, candidate:{commit:$candidateCommit,imageId:$candidateImage}}' \
  > "$evidence_dir/images.json"

: > "$scratch/empty.env"
cat > "$scratch/image.yml" <<'YAML'
services:
  db:
    healthcheck:
      test: [CMD-SHELL, 'pg_isready -h 127.0.0.1 -U sw_acceptance -d sw_acceptance']
  app:
    image: ${SW_REHEARSAL_IMAGE:?}
    build: !reset null
YAML
compose "$previous_tag" up -d --wait db
db_id=$(compose "$previous_tag" ps -q db)
[[ -n $db_id ]] || fail '未找到演练数据库容器'
[[ $(docker_local inspect --format '{{range .Mounts}}{{if eq .Destination "/var/lib/postgresql/data"}}{{.Name}}{{end}}{{end}}' "$db_id") == "${project}_pgdata" ]] ||
  fail '数据库未使用演练专用卷'
db_lifecycle() {
  compose "$previous_tag" run --rm --no-deps --pull never -T --entrypoint node app \
    --experimental-strip-types --import ./docker/register.mts scripts/db-lifecycle.ts "$1"
}
db_lifecycle migrate
db_lifecycle seed
compose "$previous_tag" exec -T db psql -X -v ON_ERROR_STOP=1 -U sw_acceptance -d sw_acceptance \
  < "$scratch/candidate/supply-workbench/fixtures/demo/home-risk-inbox.sql"

health() {
  local phase=$1 origin=$2 attempt
  for ((attempt = 0; attempt < 45; attempt++)); do
    if curl -q --noproxy '*' -fsS --max-time 2 -o "$evidence_dir/$phase-health.json" "$origin/api/v1/health" 2>/dev/null &&
      jq -e --arg migration "$migration" '.ok == true and .db == "up" and .migration == $migration' \
        "$evidence_dir/$phase-health.json" >/dev/null; then
      return
    fi
    sleep 1
  done
  fail "健康检查或数据库迁移版本不符: $phase"
}

inspect_phase() {
  local phase=$1 container=$2 expected_id=$3 origin=$4
  local image mounts db_current
  image=$(docker_local inspect --format '{{.Image}}' "$container")
  mounts=$(docker_local inspect --format '{{range .Mounts}}{{if eq .Destination "/data/uploads"}}{{.Name}}{{end}}{{end}}' "$container")
  db_current=$(compose "$previous_tag" ps -q db)
  [[ $image == "$expected_id" && $mounts == "${project}_uploads" && $db_id == "$db_current" ]] ||
    fail "镜像、数据库容器或上传卷与演练记录不符: $phase"
  health "$phase" "$origin"
  printf '%s\t%s\t%s\t%s\t%s\n' "$phase" "$image" "$container" "$db_current" "$mounts" | tee -a "$evidence_dir/phases.tsv"
}

switch_live() {
  compose "$1" up -d --no-deps --no-build --pull never --force-recreate app
}
verify_business() {
  SW_REHEARSAL_PHASE="$1" SW_REHEARSAL_ORIGIN="$2" SW_REHEARSAL_LOGIN_CODE="$SUPPLY_ACCEPTANCE_LOGIN_CODE" \
    "${checker[@]}" > "$evidence_dir/$1-check.log" 2>&1
}
promote_if_approved() {
  "$@" || return 2
  docker_local rm -fv "$candidate_container" >/dev/null || return 3
  switch_live "$candidate_tag" || return 4
}

printf 'phase\timage_id\tapp_container\tdb_container\tupload_volume\n' > "$evidence_dir/phases.tsv"
switch_live "$previous_tag"
previous_container=$(compose "$previous_tag" ps -q app)
inspect_phase previous "$previous_container" "$previous_id" "$live_url"
compose "$candidate_tag" run -d --name "$candidate_container" --no-deps --pull never \
  -p "127.0.0.1:$candidate_port:8080" app >/dev/null
inspect_phase candidate "$candidate_container" "$candidate_id" "$candidate_url"
if promote_if_approved false; then
  fail '失败的验收竟然允许了切换'
else
  [[ $? == 2 ]] || fail '拒绝演练产生意外结果'
fi
[[ $(compose "$previous_tag" ps -q app) == "$previous_container" ]] || fail '拒绝验收时原应用容器发生变化'
inspect_phase rejected "$previous_container" "$previous_id" "$live_url"

cutover_failed=0
if promote_if_approved verify_business candidate "$candidate_url"; then
  (
    inspect_phase cutover "$(compose "$candidate_tag" ps -q app)" "$candidate_id" "$live_url" &&
      verify_business cutover "$live_url"
  ) || cutover_failed=1
else
  case $? in
    2) fail '候选验收失败，未切换。请查 candidate-check.log' ;;
    3) fail '候选容器清理失败，未切换' ;;
    4) cutover_failed=1 ;;
  esac
fi
switch_live "$previous_tag"
inspect_phase rollback "$(compose "$previous_tag" ps -q app)" "$previous_id" "$live_url"
[[ $cutover_failed == 0 ]] || fail '切换或切换后的验收失败，已验证回退'
printf '演练通过。结果位于 %s\n' "$evidence_dir"
