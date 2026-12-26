# 在本机运行工作台

## 启动工作台

从仓库的[本地试用](../README.md#本地试用)启动 `shinemage-demo`。下面的命令都在仓库的 `supply-workbench/` 目录执行。

## 检查服务

```sh
docker compose -p shinemage-demo -f docker/compose.yml ps
docker compose -p shinemage-demo -f docker/compose.yml logs --tail 80 app
curl -fsS http://127.0.0.1:8080/api/v1/health
```

服务就绪后，健康响应包含 `"ok":true` 和 `"db":"up"`。

应用启动前读取数据库迁移记录。记录与镜像内的迁移文件完整匹配后，应用才启动调度和 HTTP 服务。启动报错时先核对 `DATABASE_URL` 指向的数据库、应用账号对迁移表的读取权限，以及运行迁移所用的镜像。数据库迁移在应用和调度停止时单独执行。

### 检查杭州公网与恢复验收

1. 从公网读取 `https://supply.tyuan.chat/api/v1/health`，记录时间、HTTP 状态和超时。遇到 Cloudflare `1033` 时，保留响应中可见的 Ray ID。
2. 在杭州 WSL 读取 `http://127.0.0.1:8080/api/v1/health`，核对 HTTP `200` 及 `"ok":true`、`"db":"up"`。
3. 在杭州 WSL 读取连接器的 `http://127.0.0.1:18096/ready`，同时核对 Cloudflare 中供应链隧道的活动连接数。公网报 `1033` 时，恢复验收记为未通过。用 `journalctl -u shinemage-cloudflared.service` 查同一时段的 `TCP 7844` 握手及注册日志。
4. 公网与源站健康后，用原角色从公网重放失败的只读操作，保留原路由及查询条件。核对业务 JSON 或页面数据，记录角色、请求时间、状态和结果。通过后记为恢复。将观测到的间歇超时与待查原因留在故障记录。

## 导入示例采购表

按[导入一份样本](../README.md#导入一份样本)登录、导入并查看采购事项。

数据库和上传记录保存在本机 Docker 卷。

接入中心发布新批次前核对原件与预览记录中的 SHA-256。若页面提示原件缺失或校验不一致，有原件校验记录的预览可在补传字节一致的原文件后重试。旧预览缺少校验记录，或重新上传的文件内容已变更时，须核对新预览再提交。对已生效批次缺件，用[恢复文件校验](#核对恢复后的上传文件)定位引用，再从受控副本找同一摘要的原件。

### 为已批准的完整厂报签发业务日声明

由获准签发人使用对应环境的受控配置。环境提供 `IMPORT_COVERAGE_HMAC_SECRET` 和 `IMPORT_COVERAGE_ALLOWED_ISSUERS`。签发人用英文逗号分隔，签发脚本和服务端都会去除首尾空格并忽略空项。启用声明时须至少有一名有效签发人，否则服务拒绝启动。审批记录填写唯一的 `attestationId`、名单内的 `issuer`、`factoryPartyId`、`factoryReportDay` 和 `payloadSha256`。业务日使用 `YYYY-MM-DD`，摘要使用已批准原件的 64 位小写 SHA-256。

整期修订另填 `factoryRevision` 对象，其中包含同一工厂同一期当前版本的 `replacesBatchId`、`approvedBy`、`reason` 和 `evidenceRef`。签发命令根据文件字节核对摘要，绑定工厂与完整快照，只输出 15 分钟内可使用的声明。批准记录继续保存在受控位置。

```sh
pnpm build
umask 077
node --import ./docker/register.mts scripts/issue-factory-report-attestation.ts \
  "$APPROVAL_JSON" "$FACTORY_WORKBOOK" > "$ATTESTATION_FILE"
```

用有导入权限的账号打开「数据接入」，选择同一原件和代工厂。展开「填写厂报签发声明」，粘贴完整声明并点「开始解析」。核对回执的报表业务日和修订依据后确认。

程序调用时先向 `POST /api/v1/imports/detect` 上传同一原件，取得 `fileId`。在 `POST /api/v1/imports` 提供该 `fileId`、`factory-progress-v1` 模板及同一工厂，声明放在 `x-import-coverage-attestation` 请求头。用返回的批次 ID 打开 `/imports/<批次 ID>` 核对预览。预览使用过的声明 ID 无法再预览。同日修订如果前序已变化，须核对现行版本并重新审批。

## 切换本机端口

在 macOS 上直接运行 Node 服务时，启动前设置 `WORKBENCH_LISTEN_HOST=127.0.0.1`，用 `PORT` 指定端口，默认是 `8080`。仅本机可访问时，`lsof -nP -iTCP:8080 -sTCP:LISTEN` 应显示 `127.0.0.1:8080`。直接运行时还要单独准备数据库、上传目录和登录配置。

Compose 容器内保留默认监听地址 `0.0.0.0`，由宿主机端口映射限制访问范围。不要在容器内设置回环监听，否则端口映射无法到达服务。

如果 `8080` 已占用，把环境变量 `SUPPLY_DEV_PORT` 设为一个空闲端口，例如 `18080`。在每条 Compose 命令的 `-f docker/compose.yml` 后加 `-f docker/compose.local.yml`。该覆盖文件需要 Docker Compose 2.24.4 或更高版本。用新端口打开登录页和健康接口。 [Compose 端口覆盖规则](https://docs.docker.com/reference/compose-file/merge/#replace-value)

同一台机器同时运行多套环境时，为每套环境指定自己的 `-p` 项目名和端口。项目名不同的环境使用各自的数据库和上传卷。

### 合成数据验收环境

用 `docker/compose.acceptance.yml` 覆盖试用配置。默认项目名为 `shinemage-synthetic-acceptance`，应用监听 `127.0.0.1:18080`。项目拥有自己的数据库、上传卷和备份卷。

在仓库外准备权限为 `0600` 的环境文件。给 `SUPPLY_ACCEPTANCE_DB_PASSWORD`、`SUPPLY_ACCEPTANCE_LOGIN_CODE` 和 `SUPPLY_ACCEPTANCE_SESSION_SECRET` 分别生成独立值，例如各运行一次 `openssl rand -hex 24`。需要并行运行时，为各环境分别设置端口、项目名及环境文件。

```sh
acceptance_compose() {
  docker compose --env-file /path/to/acceptance.env \
    -f docker/compose.yml -f docker/compose.acceptance.yml "$@"
}
acceptance_compose config --quiet
acceptance_compose build app
acceptance_compose up -d --wait db
acceptance_compose run --rm --no-deps -T --entrypoint node app --experimental-strip-types scripts/db-lifecycle.ts migrate
acceptance_compose run --rm --no-deps -T --entrypoint node app --experimental-strip-types scripts/db-lifecycle.ts seed
acceptance_compose up -d app
curl --retry 10 --retry-delay 1 --retry-all-errors -fsS --max-time 5 http://127.0.0.1:18080/api/v1/health
acceptance_compose up -d backup
```

如果杭州构建访问 Debian 默认源超时，可给 `acceptance_compose build` 传入 `--build-arg DEBIAN_MIRROR_HOST=mirrors.ustc.edu.cn`。先从构建环境确认该镜像能读取 Debian 主仓和安全更新仓。镜像仅改变下载主机，APT 继续校验 Debian 的软件包签名。

合成环境由验收人员通过本机端口使用。先确认登录页和页面顶栏均显示「测试环境」，再开始上传样本。登录码可以选择任一合成角色，适合执行采购与审核权限用例。杭州多人验收使用另行分配的测试身份和获准的访问入口，按治理清单验证与正式环境的双向隔离。

合成 Compose 根据 `SUPPLY_ACCEPTANCE_PORT` 为本站分配独立的 Cookie 和会话签名范围。独立启动的测试站可设置 `WORKBENCH_ACCEPTANCE_SESSION_SCOPE`，默认采用应用监听端口。恢复站与测试站使用不同范围及各自的 `SESSION_SECRET`。启用分离后，升级前的测试会话要重新登录。

获准验收飞书周报发布时，在合成站的受控环境文件中设置 `SUPPLY_ACCEPTANCE_FEISHU_REPORT_APP_ID`、`SUPPLY_ACCEPTANCE_FEISHU_REPORT_APP_SECRET` 和 `SUPPLY_ACCEPTANCE_FEISHU_REPORT_FOLDER_TOKEN`。为发布应用授予测试目录权限，用合成周报核对实际接收目录。独立启动时，须设置 `WORKBENCH_ACCEPTANCE_LABEL=enabled`，并用 `WORKBENCH_ACCEPTANCE_FEISHU_REPORT_` 前缀传入对应值。

合成 Compose 只向应用传测试发布配置。独立测试进程若收到 `FEISHU_REPORT_FOLDER_TOKEN`，或专用配置缺项，管理层的发布请求返回 `409 FEISHU_NOT_CONFIGURED`。正式进程使用现有发布变量，混入测试发布值时也返回 409。飞书登录沿用原配置。

### 演练同迁移版本的发布和回退

在装有本机 Docker、Compose、`jq`、Python 3 和 OpenSSL 的验收机运行。按仓库的锁文件安装依赖，并安装 Chrome。进入包含演练脚本的工作树根目录。选择 `origin/main` 历史里的候选提交和上一个发布提交，使用完整 SHA。

```bash
bash supply-workbench/docker/rehearse-release.sh \
  "$CANDIDATE_SHA" "$PREVIOUS_SHA" /path/to/new-evidence-dir -- \
  node --experimental-strip-types "$PWD/supply-workbench/e2e/release-risk-smoke.ts"
```

脚本只创建独立 Compose 项目、合成库和临时上传卷，使用两个回环端口。它检查两版的数据库迁移文件一致，分别从指定提交构建镜像。候选验收和切换使用同一镜像 ID。采购身份经过「今日事项 → 交期风险」打开同一笔合成订单的第 1 批。需要换 Debian 源时，可设置 `SW_REHEARSAL_DEBIAN_MIRROR`，沿用上面的镜像源要求。

从证据目录读取 `images.json` 和 `phases.tsv`。确认拒绝验收后原应用容器仍在服务，切换后使用候选镜像，回退后使用上一镜像。数据库容器和上传卷应贯穿各阶段。用 `candidate-check.log` 和 `cutover-check.log` 核对采购打开的订单与批次。结束后脚本清理本次 Compose 项目，保留验收记录。

迁移目录不同的版本按[备份恢复和升级](#用既有单账号的备份准备分离后的数据库)演练。杭州生产发布仍按批准的窗口执行，切换后按[杭州公网验收](#检查杭州公网与恢复验收)回读。

### 分离应用、迁移与备份的数据库账号

先在独立 PostgreSQL 16 验收实例中准备三个登录账号。迁移账号持有业务数据库并运行应用迁移。应用账号读写业务表，持有 pg-boss 调度 schema。备份账号只能读取转储需要的数据库对象，上传目录按独立的只读权限挂载。每个账号使用独立凭据。通过受控密钥流程发放密码，分别给迁移命令、应用服务和备份进程注入连接配置。

业务迁移完成后，用数据库管理员连接目标库运行：

```sh
psql -X -v migration_role=supply_migration -v runtime_role=supply_runtime \
  -v backup_role=supply_backup -f docker/install-workbench-db-roles.sql
```

在同一应用镜像下使用应用账号的 `DATABASE_URL` 初始化调度。此步骤仅用于首次安装。之后以该账号正常启动应用。

```sh
node --input-type=module -e '
  import { PgBoss } from "./apps/server/node_modules/pg-boss/dist/index.js";
  const boss = new PgBoss({ connectionString: process.env.DATABASE_URL, createSchema: false });
  await boss.start();
  await boss.stop();
'
```

检查应用健康、已注册调度和一次业务写入。应用账号修改 `public.schema_migrations` 或业务表结构应返回 PostgreSQL `42501`。用备份账号运行 `pg_dump`，在独立库恢复并核对数据。用同一账号尝试写入业务表或调度表应返回 `42501`。

业务迁移由同一迁移账号运行，新增业务表和序列继承读写或只读授权。调度 schema 及其对象由应用账号维护。授权脚本遇到由其他角色持有的调度对象会回滚。应用数据库备份包含库内对象和数据。恢复到另一实例时，通过受控流程重新发放账号和授权。

#### 用既有单账号的备份准备分离后的数据库

在获批窗口停止业务写入和旧站调度。核验同一备份时点的 PostgreSQL 转储与上传归档，记录并保留原环境的连接配置、数据库和上传卷。先在独立实例创建由迁移账号所有的空库，准备三个登录账号。用数据库管理员连接新库执行：

```sh
PGDATABASE=restored_supply bash docker/restore-workbench-db-roles.sh \
  /path/to/verified/sw-snapshot.dump supply_migration supply_runtime supply_backup
```

脚本面向仅有 `public` 与 `pgboss` 的工作台归档。它分别将业务表恢复到迁移账号、将调度表和任务恢复到应用账号，并应用相应备份授权。额外的报表 schema 和权限按对应实例清单另行恢复。业务与调度分段恢复。任一阶段失败时保留输出并隔离该目标，在新空库重试。连接和密钥均使用目标实例的受控配置。

将同一份备份的上传目录解包到独立卷，执行 [上传文件核对](#核对恢复后的上传文件)。先用原应用版本和新应用账号核对历史采购回执、原件、待执行任务和调度，再使用迁移账号执行待发布的数据库迁移，最终以候选应用复核来源及权限。验证新备份账号能再次转储数据库。测试期间只使用获准的测试通知，避免两个调度同时对同一批业务生效。正式开放写入前检查旧调度已停。若需恢复原入口，在新环境写入发生后先保全并核对新增业务数据与任务状态，再按获批恢复窗口操作。

#### 启动回退镜像前核对数据库

从版本记录取回原应用镜像，使用同一时点的数据库与上传卷。在绑定入口和启动旧调度前，先用原镜像的数据库检查核对恢复库。设置 `RECOVERY_NETWORK` 为恢复库所在的隔离 Docker 网络，`RECOVERY_ENV` 为受控的恢复库连接文件，`ROLLBACK_IMAGE` 为原镜像。连接文件中的 `DATABASE_URL` 使用目标应用账号。

```sh
docker run --pull never --rm --network "$RECOVERY_NETWORK" --env-file "$RECOVERY_ENV" \
  "$ROLLBACK_IMAGE" node --input-type=module -e '
    import { createDb, databaseHealth } from "./packages/persistence/dist/index.js";
    const handle = await createDb({ driver: "pg", url: process.env.DATABASE_URL });
    try {
      const health = await databaseHealth(handle.exec);
      console.log(JSON.stringify(health));
      if (!health.ok) process.exitCode = 1;
    } finally {
      await handle.close();
    }
  '
```

命令必须返回 0 且输出 `"ok":true`。若检查失败，保留目标隔离状态，核对是否使用了已升级的数据库或不完整的备份。检查通过后，在隔离环境启动应用并复核采购来源、原文件和待执行任务，再接回入口。

#### 保全切换后已经写入的数据

发布前保留旧版应用和一对数据库转储、上传归档。新版开放写入后若需回退，先关闭业务入口，停止新版应用、调度和其他写入进程，记录停写时间和当前应用镜像。用该站已批准的 Compose 配置和备份账号，把当前库与上传目录备份到本次发布的独立目录。以下目录名中的发布编号按现场替换。

```sh
docker compose --env-file "$SITE_ENV" -p "$SITE_PROJECT" \
  -f docker/compose.yml -f "$SITE_OVERRIDE" \
  run --rm --no-deps -T --pull never --entrypoint bash \
  -e BACKUP_DIR=/backups/release-20261130-01-after backup /backup.sh
```

在各自的备份目录用 `sha256sum -c` 核对对应清单，记录两份清单、镜像版本、停写时间与上传卷。将新版备份恢复到独立库和上传卷。启动任何应用前，先用只读查询记录待执行任务的编号、状态和计划时间。在另一个隔离副本用匹配镜像、[文件校验](#核对恢复后的上传文件)及业务回读确认新增批次、原件和人工操作。回读副本关闭外部通知和正式入口，避免到期任务改写冻结副本的状态。任一核对失败，保留冻结副本和完整发布记录，继续排查。

旧版应用使用发布前成套备份做回退。启动回退调度前，结合新旧两份任务记录，确认旧备份中哪些待执行任务在新版期间已经完成。业务负责人按订单、回执、人工操作和任务编号签收待补记录及应继续执行的任务，确认后再恢复正式写入。

### 验证周报只读账号

在独立的合成 PostgreSQL 16 实例中，先运行应用迁移并生成一份周报。用数据库管理员连接目标库，在该实例首次安装周报视图时运行 `psql -X -f docker/install-reporting-reader.sql`。安装脚本同时创建 `supply_report_reader` 权限组和 `supply_reporting.weekly_report_summary` 视图。现有同名对象会使安装回滚。

在同一实例单独创建一个报表登录账号。用 `psql` 的 `\password` 交互命令设置密码，或通过受控密钥流程设置。授予 `supply_report_reader` 组成员资格：

```sql
GRANT supply_report_reader TO my_report_login WITH INHERIT TRUE, SET FALSE;
```

用报表账号检查视图。每周返回当前已生成版本的周起始日、生成时间、应到批次数和逾期批次数。缺少的历史指标显示为空值。用报表账号读取 `public.weekly_reports.data`、读取 `public.stored_files.stored_path` 或在读写事务里修改视图均应返回 PostgreSQL `42501`。

此安装独立于应用启动和迁移。正式启用前由业务负责人确认可见字段、消费方和范围，运维以实际身份复验基础表和附件权限。恢复到新实例时通过受控流程重建报表账号与授权。应用数据库备份不保存集群角色及其密码。

### 核对恢复后的上传文件

Compose 的 `backup` 服务在备份成功后等待 24 小时。备份失败时，服务记录错误并在 1 小时后重试。用启动该项目时的 Compose 配置运行 `logs --tail 80 backup`，查看失败原因和最近成功的备份时间。检查上传卷、备份卷及 PostgreSQL 后，在独立环境恢复最近的成套备份。

数据库与上传目录恢复到隔离环境后，检查已登记文件、导入原件、采购来源、送货单、产品及版本图片、产品和新品工作簿原件、产品工作簿图片、周报导出。数据库连接沿用 `psql` 的环境变量，上传目录应指向已解包的恢复副本。

```sh
PGDATABASE=restored_supply UPLOADS_DIR=/path/to/restored-uploads bash docker/verify-restored-files.sh
```

脚本用只读事务收集引用，核对每个文件的 SHA-256 和已登记的字节数。任何缺失、内容不符或不安全的文件路径都会返回非零退出码。远端飞书文档链接由接收方验收。较早的产品专用工作簿只保留了文件哈希。恢复时检查已登记留存的原件和工作簿图片。

#### 在另一台机器验收恢复

从发布记录选同一时点的数据库转储、上传归档和清单。在源端验证清单和两份归档的 SHA-256，记下应用提交和 PostgreSQL 主版本。接收密钥由恢复机保管。源端取得接收证书后加密成套文件，传输密文。

在恢复机解密后复核原清单，再将数据库和上传目录恢复到隔离副本。按[分离账号的恢复步骤](#用既有单账号的备份准备分离后的数据库)配置迁移、运行和备份账号。由备份账号运行文件校验，核对业务计数和文件引用。用实际账号验证备份账号无法写业务表、运行账号无法改表结构。使用配套应用回查采购原行、确认到货日和厂报来源。

备份时记录生效厂报的批次、报表业务日和实际发布时间。恢复后用管理员进入「数据接入」，在「导入批次历史」点「按来源查看」，选「代工厂进度」核对这三项。没有登记业务日的旧厂报应显示「未登记」。用审核员身份检查历史归档的原件登记及原行，本批待处理数应为零。用采购身份从订单回查已关联的厂报来源。采购调用 `/api/v1/settings/data-sources` 和本批审核队列均应返回 `403`。

合成验收可把已发布的采购原件在恢复副本中原样重传。确认新回执指向原发布，订单和有效发布数一致。记录使用的清单、恢复版本、文件检查及权限结果。正式备份的异机存放、密钥留存和实际恢复窗口由运维和业务负责人确认。

对需要恢复生效的厂报，按同一批次记录环境、报表业务日、回执批次 ID、业务表读回行数以及采购从订单回查的页签和原行号。回执可读且该批业务表读回为零时，记录本批未生效。读回与预期一致后，用审核员和采购身份走通关联及回查。分别登记应用部署、隔离合成验收和正式批次生效的结论。

### 总监首页的新品排期来源

服务端可用 `DEVELOPMENT_SCHEDULE_DIR` 指定受控的只读目录。每个品牌放一份以品牌名命名的工作簿，保留飞书导出的「开发中产品」工作表及首行字段。也可放该工作表的 UTF-8 CSV，同一品牌只放一个文件。容器运行时，把该目录只读挂载到配置的容器内路径。更新时在同一目录用完整文件原子替换，重新打开首页即可读到新排期。测试样表在 [合成新品排期](fixtures/synthetic/director-schedule/)。

业务页以最近一次生效的采购总表文件上传时间，按业务时区显示数据截止日。新品项目按「开发中产品」每个有产品名称的记录计数，按原表的项目对接人显示名汇总。同名人员需要在来源表使用可区分的显示名。未填对接人的项目单列为待分配，预计入仓的月份和文字约定保留原文。

#### 对账首页新品与结构化项目

用已签收的品牌、店铺、业务日及工作簿 SHA-256。固定本次采集时点，在受控位置保存该 Excel 原件和两个获准读取的 API 响应，分别是 `GET /api/v1/dashboard/director/schedule` 和 `GET /api/v1/product-development?store=<店铺>`。首页 API 响应没有业务日，采集人须同时记录两个响应的截止时间和环境。以下命令在应用目录运行。

```sh
pnpm build
node --experimental-strip-types --import ./docker/register.mts \
  scripts/reconcile-development-schedule.ts "$WORKBOOK" "$HOMEPAGE_JSON" "$PROJECTS_JSON" \
  --brand "$BRAND" --store "$STORE" --business-date "$BUSINESS_DATE" --sha256 "$WORKBOOK_SHA256"
```

报告用原件摘要、页签和行号匹配，保留漏项、重复、未登记来源、字段变化和首页尚需映射的里程碑。完整日期同时核对规范值和页面显示原文，月份或文字交期保留原样。命令退出 0 表示本次字段和范围核对通过，退出 2 需处理差异，退出 1 需核对输入。报告供业务签收，项目键跨版本规则与首页来源切换按已批准的范围单独验收。

### 离线核对采购 Excel 与 API 快照

先按已签收的范围留存采购总表 XLSX、原始生效回执 `GET /api/v1/imports/<批次 ID>` 和该批次的全量明细分页响应 `GET /api/v1/imports/<批次 ID>/rows`。把分页响应按页码保存成一个 JSON 数组，保留每页的 `items` 和 `page`。重传批次请从原回执采集。

在受控目录保存已授权上游的原始响应和映射文件。接入方把该次采集转换成留存快照 `{ source, records }`。每条 `records` 含请求游标 `cursor`、规范化页原文 `raw` 和按原文字节计算的 `sha256`。首页游标为 `null`。规范化页含 `scope`、`from`、`through`、`snapshot`、`nextCursor` 和 `rows`，末页的 `nextCursor` 为 `null`。每行记录 `externalId`、`version`、`po`、`barcode`、`name`、`quantity`、`unit` 和 `status`。标识与条码用字符串，未明确的单位用 `null`。

范围合同 JSON 使用以下字段。把已签收的业务依据和四份文件的 SHA-256 摘要填进去。

| 字段 | 填写方式 |
| --- | --- |
| `period` | 同一业务范围 `scope` 和起止业务日 `from`、`through`，两端都包含。 |
| `periodField`、`keyFields` | 当前支持 `oaSubmittedOn` 与 `["po","barcode","name"]`。不同来源需要先验证再使用该映射。 |
| `scopeEvidence`、`excelUnit` | 记录已批准的范围依据。只有确认了 Excel 单位及其依据时才填写 `excelUnit.value` 和 `excelUnit.evidence`。 |
| `batchId`、`apiSource` | 原始生效回执的批次号，以及与留存快照 `source` 一致的来源标识。使用便于追溯的标识，凭据留在受控配置。 |
| `workbookSha256`、`receiptSha256`、`rowsSha256`、`captureSha256` | 依次填写工作簿、原始回执、明细页数组、API 留存快照四份文件的摘要。 |

在应用目录运行。把报告写到同一受控目录，业务人员可按页签、行号和订单行定位差异。

```sh
node --import ./tools/reconcile/register.mts scripts/reconcile-procurement-api.ts \
  "$SCOPE_JSON" "$WORKBOOK" "$RECEIPT_JSON" "$RECEIPT_PAGES_JSON" "$API_CAPTURE_JSON" > "$REPORT_JSON"
```

退出 0 表示输入范围内的行已对齐，退出 2 表示仍有差异或单位待核实，退出 1 表示输入或证据不完整。命令读取本地留存文件，并把报告写到标准输出。保留标准化映射和授权记录供复核。正式连接器、试运行和切换走各自验收与批准。

## 停止工作台

```sh
docker compose -p shinemage-demo -f docker/compose.yml down
```

数据卷供下次启动继续使用。
