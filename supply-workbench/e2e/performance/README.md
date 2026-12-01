# 复跑供应链工作台性能对比

用同一台 Mac 的 Chrome 测三条用户路径。使用桌面尺寸和手机触控模拟，依次测采购账号的今日交期风险和跟进中心的按店铺交付，以及管理员账号的产品档案。用同一份合成库比较两个提交，分别测 500 和 5,000 条新增历史记录。全程使用本机专用端口、合成账号、合成数据库和独立上传目录。

## 准备两版构建和两档数据

准备本机 Docker、Node.js 24、锁文件对应的 pnpm、Chrome、Python 3 和 `jq`。在含本目录脚本的仓库根目录开一个 Bash 会话。将 `BASE_REF` 和 `CANDIDATE_REF` 设为要测的两个已提交版本。复跑已有结果时填报告中的完整提交 SHA。

```bash
set -eo pipefail
git fetch origin main codex/perf-procurement-products
export BASE_REF=${BASE_REF:-21b9ec5d0252125e93534152dd7d39882c15fcbf}
export CANDIDATE_REF=${CANDIDATE_REF:-8fbe00b66613d3aa70351348016ee9bbc7a10690}
export DEV_ACCESS_CODE=local-perf-only
export SESSION_SECRET=local-synthetic-perf-session-key-0123456789
unset PERF_BROWSER_JOURNEYS PERF_BROWSER_DEVICES PERF_BROWSER_PASSES PERF_BROWSER_REQUIRE_TIMING
REPO=$(git rev-parse --show-toplevel)
HARNESS="$REPO/supply-workbench"
RUN=$(mktemp -d "${TMPDIR:-/tmp}/sw-performance.XXXXXX")
PG="sw-perf-$$"
# 原始采样在合成数据生成的次一业务日。用相同的相对日期复跑。
export PERF_FIXTURE_DAY=$(python3 -c "from datetime import datetime, timedelta; from zoneinfo import ZoneInfo; print(datetime.now(ZoneInfo('Asia/Shanghai')).date() - timedelta(days=1))")

for side in base candidate; do
	if [[ "$side" == base ]]; then ref=$BASE_REF; else ref=$CANDIDATE_REF; fi
	sha=$(git -C "$REPO" rev-parse --verify "$ref^{commit}")
	git -C "$REPO" worktree add --detach "$RUN/$side" "$sha"
	printf '%s %s\n' "$side" "$sha" >> "$RUN/revisions.txt"
	(
		cd "$RUN/$side/supply-workbench"
		pnpm install --frozen-lockfile
		pnpm build
		pnpm --filter @sw/web build
	)
done
(cd "$HARNESS" && pnpm install --frozen-lockfile && pnpm build)

docker run -d --name "$PG" -p 127.0.0.1::5432 \
	-e POSTGRES_USER=sw -e POSTGRES_PASSWORD=sw postgres:16.16
PG_PORT=$(docker port "$PG" 5432/tcp | awk -F: '/^127\.0\.0\.1:/ {print $2}')
[[ "$PG_PORT" =~ ^[0-9]+$ ]]
wait_pg() {
	local attempt
	for ((attempt=0; attempt<120; attempt++)); do
		if docker exec "$PG" pg_isready -q -h 127.0.0.1 -U sw -d postgres; then return; fi
		sleep 0.25
	done
	return 1
}
db_url() {
	printf 'postgresql://sw:sw@127.0.0.1:%s/sw_perf_%s' "$PG_PORT" "$1"
}
wait_pg
for volume in 1 10; do
	rows=$((volume * 500))
	docker exec "$PG" createdb -U sw "sw_perf_$volume"
	(
		cd "$RUN/base/supply-workbench"
		export DATABASE_URL=$(db_url "$volume")
		node --experimental-strip-types --import ./docker/register.mts scripts/db-lifecycle.ts migrate
		node --experimental-strip-types --import ./docker/register.mts scripts/db-lifecycle.ts seed
	)
	(
		cd "$RUN/candidate/supply-workbench"
		DATABASE_URL=$(db_url "$volume") node --experimental-strip-types --import ./docker/register.mts scripts/db-lifecycle.ts migrate
	)
	for fixture in fixtures/demo/frontend-closeout.sql fixtures/demo/home-risk-inbox.sql e2e/performance/history.sql; do
		sed "s/now()/(now() - interval '1 day')/g" "$HARNESS/$fixture" |
			docker exec -i "$PG" psql -X -v ON_ERROR_STOP=1 -v history_rows="$rows" -U sw -d "sw_perf_$volume"
	done
	docker exec "$PG" psql -XAt -U sw -d "sw_perf_$volume" -c \
		"select json_build_object('products',(select count(*) from products),'lines',(select count(*) from order_lines),'batches',(select count(*) from delivery_batches),'history',(select count(*) from order_lines where id like 'z-perf-history-%'),'otherActive',(select count(*) from order_lines where id like 'z-perf-active-%'))" \
		> "$RUN/volume-$volume.json"
	jq -e --argjson rows "$rows" '.products == 103 and .lines == ($rows + 252) and .batches == 251 and .history == $rows and .otherActive == 240' "$RUN/volume-$volume.json"
done
printf '%s\n' "$PERF_FIXTURE_DAY" > "$RUN/fixture-day.txt"
{ uname -sm; node --version; pnpm --version; docker exec "$PG" postgres --version; uptime; } > "$RUN/environment.txt"
printf '%s\n' "$RUN"
```

两个提交在每档数据上共用同一个数据库。两档都有 103 个产品、251 个交付批次和 240 条额外在采订单。较大档增加无关已完成订单及对应快照、库存和在途行。合成时间相对测量日提前一天，业务日按上海时区计算。请在同一上海业务日跑完一组配对测量。两版必须都兼容最终库结构。

以下函数通过 `docker/register.mts` 在本机启动编译后的服务和 Vite 正式构建，设置 `NODE_ENV=production`。测量预加载只接受 `127.0.0.1` 上的 `sw_perf_*` 数据库、开发认证和本机监听，请求日志按进程新建。运行前确认 `19331` 和 `19332` 空闲。计时期间暂停其他构建、测试和测量。

```bash
app_pids=()
stop_apps() {
	local pid
	for pid in "${app_pids[@]}"; do kill "$pid" 2>/dev/null || true; done
	for pid in "${app_pids[@]}"; do wait "$pid" 2>/dev/null || true; done
	app_pids=()
}
trap stop_apps EXIT
start_app() {
	local side=$1 port=$2 volume=$3 stem=$4 attempt
	local dir="$RUN/$side/supply-workbench"
	local sql_args=()
	if [[ -n "${5:-}" ]]; then sql_args=("PERF_SQL_TRACE=$5"); fi
	mkdir -p "$RUN/$stem-uploads"
	(
		cd "$dir"
		exec env -i PATH="$PATH" NODE_ENV=production AUTH_MODE=dev ALLOW_DEV_LOGIN=enabled \
			DEV_ACCESS_CODE="$DEV_ACCESS_CODE" SESSION_SECRET="$SESSION_SECRET" TZ_BUSINESS=Asia/Shanghai \
			PORT="$port" DATABASE_URL="$(db_url "$volume")" SERVE_WEB_DIR="$dir/apps/web/dist/app" \
			UPLOAD_DIR="$RUN/$stem-uploads" PERF_REQUEST_TRACE="$RUN/$stem-requests.ndjson" "${sql_args[@]}" \
			node --experimental-strip-types --import "$HARNESS/e2e/performance/instrument-requests.ts" \
			--import ./docker/register.mts docker/start.ts
	) > "$RUN/$stem-app.log" 2>&1 &
	app_pids+=("$!")
	for ((attempt=0; attempt<120; attempt++)); do
		kill -0 "$!" 2>/dev/null || return 1
		if curl -fs --max-time 1 "http://127.0.0.1:$port/api/v1/health" | jq -e '.ok and .db == "up"' >/dev/null; then return; fi
		sleep 0.25
	done
	return 1
}
port_for() {
	if [[ "$1" == base ]]; then printf 19331; else printf 19332; fi
}
cd "$HARNESS"
```

## 跑浏览器主场景

浏览器主结果在 10 倍历史上跑五个配对轮次，每轮每版走两遍各设备角色组合。奇数轮先测基线，偶数轮先测候选。每次只运行一个浏览器进程，页面按自身逻辑并发请求。Chrome 以无头模式运行。桌面尺寸为 1440 × 900，手机为 390 × 844，启用触控和 3 倍设备像素比。网络未限速。

```bash
for volume in 10; do
	mkdir -p "$RUN/browser-$volume"
	for side in base candidate; do start_app "$side" "$(port_for "$side")" "$volume" "browser-$volume-$side"; done
	for block in 1 2 3 4 5; do
		if (( block % 2 )); then sides=(base candidate); else sides=(candidate base); fi
		for side in "${sides[@]}"; do
			stem="browser-$volume-$side"
			if [[ "$side" == base ]]; then arm=base; else arm=after; fi
			result="$RUN/browser-$volume/paired-browser-$arm-$block.json"
			PERF_BROWSER_TRIALS=2 PERF_BROWSER_CHANNEL=chrome PERF_BROWSER_LABEL="$stem-$block" \
				PERF_BROWSER_SERVER_SHA="$(git -C "$RUN/$side" rev-parse HEAD)" \
				PERF_BROWSER_ORIGIN="http://127.0.0.1:$(port_for "$side")" \
				PERF_REQUEST_TRACE="$RUN/$stem-requests.ndjson" PERF_BROWSER_OUT="$result" \
				node --experimental-strip-types e2e/performance/browser-bench.ts
			jq -e '.failedJourneys == [] and (.summary | length > 0) and all(.summary[]; .attempts == .expected and .failures == 0 and .clickTimingMisses == 0)' "$result"
		done
	done
	stop_apps
	python3 e2e/performance/summarize-browser.py "$RUN/browser-$volume" --dataset "${volume}x"
done
```

`fresh` 在新浏览器上下文中执行，登录和起始页已就绪。`repeat` 在同一上下文重新进入起始页后执行。两者共用已启动的应用与 PostgreSQL。主指标 `clickToReadableMs` 从操作事件计到业务内容连续两帧可见。请求计数覆盖本次动作发出的同源 API 和文件请求，直到所有已发请求完成且连续 160 毫秒没有新请求。`httpReadUnionMs` 和 `pgReadUnionMs` 合并重叠的时间区间，后者包含应用观察到的连接池等待与查询，另存查询次数和返回行数。用请求 ID 关联每个动作与服务端的记录。

按数据档、设备、角色、动作和 `fresh` 或 `repeat` 对齐比较。核对结果中的应用提交、Web 入口文件及其 SHA-256。用 `samples` 合并各轮样本，再计算 p50、p95 和最小至最大值。保留每轮差异、失败数和原始输出。

## 跑 HTTP 回放和查询计划

HTTP 回放用合成账号直接调用接口，先完成登录和 `/me`，每个配对轮次中，每侧先预热一次，再计时四次。五个配对轮次合计每侧每档二十次。脚本按场景选择串行请求或组内并发，涉及翻页时按 HTTP 回放的分页策略请求。浏览器结果保留实际页面请求拓扑和业务内容可读耗时。HTTP 回放报告单次请求的完整响应时间、查询、响应大小和内容断言。

```bash
for volume in 1 10; do
	for side in base candidate; do start_app "$side" "$(port_for "$side")" "$volume" "http-$volume-$side"; done
	for block in 1 2 3 4 5; do
		if (( block % 2 )); then sides=(base candidate); else sides=(candidate base); fi
		for side in "${sides[@]}"; do
			workspace=()
			if [[ "$side" == candidate ]]; then workspace=(--delivery-workspace); fi
			node --import ./docker/register.mts e2e/performance/run-http.ts --origin "http://127.0.0.1:$(port_for "$side")" \
				--warmup 1 --iterations 4 --out "$RUN/http-$volume-$side-$block.json" "${workspace[@]}" \
				> "$RUN/http-$volume-$side-$block-summary.json"
		done
	done
	stop_apps
done

for volume in 1 10; do
	for side in base candidate; do
		stem="sql-$volume-$side"
		start_app "$side" "$(port_for "$side")" "$volume" "$stem" "$RUN/$stem-input.ndjson"
		node --import ./docker/register.mts e2e/performance/run-http.ts --origin "http://127.0.0.1:$(port_for "$side")" \
			--user 0199f0a0-0000-7000-8000-000000000001 --warmup 0 --iterations 1 \
			--scenarios product-table,product-name,product-barcode,product-overview,product-overview-other,product-purchases,product-purchases-exact,product-stock \
			--out "$RUN/$stem-http.json" > "$RUN/$stem-http-summary.json"
		stop_apps
		DATABASE_URL=$(db_url "$volume") node e2e/performance/explain-product-sql.ts \
			--trace "$RUN/$stem-input.ndjson" --out "$RUN/$stem-plans.json"
	done
done
```

如果候选不含交付工作区查询参数，去掉 `--delivery-workspace`。`EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON)` 在单独的只读事务中实际执行采样到的产品 SQL。普通浏览器、HTTP 计时不启用 SQL 文本采集。采集的参数只来自合成数据。

## 跑应用进程和 PostgreSQL 冷启动

结束前述测量后，在每个样本前重启本次创建的专用 PostgreSQL 16 容器。重启会清空 PostgreSQL 共享缓冲区。宿主机和 Docker 虚拟机的文件系统缓存可能仍热，应用启动与登录也会访问数据库。保留冷样本的单独 JSON 和对应请求日志。

```bash
stop_apps
for volume in 1 10; do
	for block in 1 2 3 4 5; do
		if (( block % 2 )); then sides=(base candidate); else sides=(candidate base); fi
		for side in "${sides[@]}"; do
			stem="cold-$volume-$side-$block"
			docker restart "$PG" >/dev/null
			PG_PORT=$(docker port "$PG" 5432/tcp | awk -F: '/^127\.0\.0\.1:/ {print $2}')
			[[ "$PG_PORT" =~ ^[0-9]+$ ]]
			wait_pg
			mkdir -p "$RUN/$stem-uploads"
			DATABASE_URL=$(db_url "$volume") PORT=$(port_for "$side") UPLOAD_DIR="$RUN/$stem-uploads" \
				PERF_REQUEST_TRACE="$RUN/$stem-requests.ndjson" node --import ./docker/register.mts e2e/performance/run-cold.ts \
				--app "$RUN/$side/supply-workbench" --out "$RUN/$stem.json" > "$RUN/$stem-app.log" 2>&1
		done
	done
done
```

`startupMs` 从启动新 Node 进程到首次 TCP 连接成功，探针每 10 毫秒尝试一次。随后记录合成账号登录、登录后第一次产品概览和立即重复读取。HTTP 耗时从发起请求到完整读取响应体。脚本记录 PostgreSQL 的版本、`shared_buffers` 和 postmaster 启动时间，最后关闭应用。比较前检查各次 PostgreSQL 启动时间确实更新。

如果 Web 静态文件保存在应用工作树之外，传入 `--web-dir /path/to/verified-vite-dist`。所用静态文件须对应同一提交。

取走 `$RUN` 中的提交、环境、规模、请求记录和结果。`docker stop "$PG"` 可停掉本次专用数据库。清理临时工作树前，用 `git worktree list` 和各工作树的 `git status --short` 核对。
