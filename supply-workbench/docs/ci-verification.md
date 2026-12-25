# CI 验证

PR 的 `verify` 工作流按文件改动选择工程、数据库、前端、报表和轻量检查。发生共享代码、依赖或 CI 变更时走全量。打开 `verify` 作业摘要可以核对被测提交和实际执行的作业。

Linux 或 Windows 采购浏览器验收失败时，先看失败作业的摘要。摘要区分运行准备、应用启动、浏览器验收、入口核对和清理。浏览器产生失败结果时，摘要显示错误片段及可识别的断言位置。没有浏览器报告时，摘要显示运行器收到的错误。安装和编译失败见对应步骤日志。已上传的证据包可下载，包含 `run.json` 和已生成的 `preaccept/result.json`。

浏览器验收日志每 30 秒记录已经完成的检查数、最后完成的检查及累计时间。浏览器子进程的总时限为 Linux 和 Windows 9 分钟、其他平台 7 分钟，包含报告写入和浏览器关闭。各项检查沿用自己的等待时间。

## 复用 PR 验证

仓库所有者发起的同仓 PR 成功通过 `verify` 后，使用 GitHub 的 **Create a merge commit** 合入 `main`，可复用已完成的工程检查。合并提交必须有两个父提交，依次为合并前的 `main` 和已验证的 PR 源提交。工作流还会核对合并前的 `main` 是否与验证基线一致、合并后的文件树是否与 PR 验证时一致，以及 `.github/` 在合并前后是否一致。复用时，`main` 执行轻量检查，摘要链接到原验证轮次。

使用 squash 或 rebase 合并、验证证据不匹配或查询失败时，`main` 按实际改动重新选择检查。

## 核对文档链接和图片

普通 Markdown 和 `supply-workbench/docs/images/` 下的常规非可执行 `.png`、`.jpg`、`.jpeg`、`.gif`、`.webp` 文件可以走轻量检查。图片扩展名不区分大小写。混合改动会同时执行其他文件所需的检查，出现未归类文件时执行全量检查。

将文档和图片提交到本地分支，再从仓库根目录运行轻量检查。检查读取 Git 提交中的文件，报告新出现的缺失链接目标，包括删除图片而引用文档没有改动的情况。

```sh
git fetch https://github.com/tyuanww/shinemage-supply-workbench.git main
python3 -B .github/ci/check_light.py FETCH_HEAD HEAD
```

## 在 GitHub 上验证主分支

从公开仓取回最近的 `main`。用有仓库写入权限的账号触发 `verify`，传入该提交的完整 SHA。

```sh
git fetch https://github.com/tyuanww/shinemage-supply-workbench.git main
release_sha=$(git rev-parse FETCH_HEAD)
gh workflow run verify.yml --repo tyuanww/shinemage-supply-workbench --ref main -f sha="$release_sha"
```

Windows 原生浏览器验收使用同一提交的合成样本、Edge 和一次性 PostgreSQL。验收结果记录提交 SHA 和浏览器实际加载的入口文件指纹。

```sh
gh workflow run windows-acceptance.yml --repo tyuanww/shinemage-supply-workbench --ref main -f sha="$release_sha"
```

## 本机检查

在 `supply-workbench/` 运行 `pnpm verify`。本机浏览器验收需要 Chrome 与 PostgreSQL 工具 `initdb`、`pg_ctl` 和 `createdb`。可用 `PGBIN` 指向 PostgreSQL 的可执行文件目录。提交待验收的版本后，运行 `pnpm verify:e2e`。工作流和浏览器验收写入各自的一次性测试库。

## 本机数据规模与恢复验证

从 `supply-workbench/` 运行。两个命令均在私有临时目录里启动只监听 Unix socket 的 PostgreSQL，使用合成数据，退出时停库并清理。使用普通用户、Node.js 24、本机 PostgreSQL 工具和已安装的工作区依赖。

```sh
pnpm verify:scale
pnpm verify:recovery
```

规模验证需要 PostgreSQL 15 或更高版本和同版本的 `pg_stat_statements`。命令通过 Fastify 的开发登录和请求注入访问今日和个人工作台，不包含网络和浏览器渲染。每档用 12 个并发工作者合计发 120 个请求，两个入口各 60 次，每次取首屏 50 项。任一业务断言或成本门槛失败都以非零状态退出。

| 场景 | 通过条件 |
| --- | --- |
| 采购甲 500 条订单，采购乙依次有 0、5,000、50,000 条，各带批次、跟进和异常 | 三档响应都与预热结果逐字节一致，顶层 SQL 调用次数及结果行数相同。最大一档还检查调用数、扫描行数和共享块访问量。 |
| 5,000 条导入明细，已有 1,000 条跳过决定 | 新增一条决定，涉及明细表的语句总共只处理一行，回读有 1,001 条跳过。 |
| 501 行厂报、产品新建、产品重导 | 每场景跨过 500 行分块边界，顶层 SQL 最多 32 次。厂报不写产品版本。每次产品提交批量记录一次，逐产品计算 501 份快照。按条码核对每一版的品名、图片、来源、操作人和事务。 |

### 数据库成本门槛

- 50,000 条他人订单时，今日和个人工作台平均每个请求最多 14 次 SQL，含事务控制。合并跟进与承诺读取、复用首批候选后，同一组数据实测从 1,860 次降到 1,680 次。
- `seq_rows` 统计订单行、采购单、交付批次、跟进和异常五张表的顺序扫描行数。按每请求最多扫描四遍 50,500 行计，总量不超过 24,240,000 行。旧版约五遍，调整后约三遍，留一遍给执行计划变化。
- `shared_blocks` 包括共享块读取和缓存命中。最大一档按每次请求每条本人订单最多 12 次访问计，上限 720,000 次。本机 PostgreSQL 15 的基线约为每条 16.5 次，调整后约为 7.9 次。此门槛同时约束顺序扫描和大量索引探测，不能解读为实际读盘次数。
- 501 行导入的 SQL 上限沿用 32 次，新版重导实测 28 次。顶层调用数单列延迟版本记录语句。隔离库启用函数计数，分别用 `version_checks`、`version_batches` 和 `snapshots` 表示逐条记录、批量记录和快照函数的实际调用次数。产品提交期望分别为 0、1、501。结果行数包含写入影响行。

`p50`、`p95`、`p99` 的单位为毫秒，`rps` 为每秒完成请求数。每次请求完成时采样 Node 的 RSS、堆使用字节数和连接池排队数，输出各自峰值。`exec_ms` 为顶层语句累计执行时间，包含并发重叠。`wal_bytes` 为对应的预写日志字节数，`temp_blocks` 为写入的临时块数。时延与内存只作同环境对照。

恢复验证的依赖、合成样本、迁移及损坏反例见[迁移与恢复演练](recovery-drill.md)。
