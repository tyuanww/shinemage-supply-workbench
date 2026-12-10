# 参与开发

## 选择工作目录

克隆公开仓。已有克隆时，进入该仓库的本地目录。

```sh
git clone https://github.com/tyuanww/shinemage-supply-workbench.git
cd shinemage-supply-workbench
git remote -v
```

核对 `origin` 的读写地址。维护者的 `origin` 指向公开仓。使用 fork 时，将 PR 提到公开仓的 `main`。[SHINEMAGE 公开仓](https://github.com/tyuanww/shinemage-supply-workbench)

从同步后的 `main` 新建工作分支，再修改源码或文档。

在 Codex 开新对话时，将当前公开仓目录设为项目的主文件夹。项目约定随仓库版本更新。[项目约定](AGENTS.md)

## 安装依赖并验证

安装 Node.js 24 和项目指定的 pnpm 版本。从仓库根目录进入 `supply-workbench/`，再安装锁定依赖。pnpm 的具体版本写在 [package.json 的 packageManager 字段](supply-workbench/package.json)。

```sh
cd supply-workbench
node --version
pnpm --version
pnpm install --frozen-lockfile
```

下文的 pnpm 和 Compose 命令均在这个目录执行。本地试用的应用、PostgreSQL 和合成账号按 [README 的本地试用步骤](README.md#本地试用)启动。

数据库写入验证使用一次性测试库。将真实表格、数据库备份和部署凭据保存在受控位置。示例导入使用合成表格。[运行手册](supply-workbench/RUNBOOK.md)

## 验证首页筛选

以「交期风险」为例。先从页面清单找到 `/home`。首页的 `work-register.ts` 决定哪些订单行属于风险视图，`home-location.ts` 读取和写回 URL 中的视图、筛选和页码。[页面清单](supply-workbench/apps/web/src/app/page-manifest.tsx) · [事项筛选](supply-workbench/apps/web/src/pages/director-home/work-register.ts) · [首页 URL 状态](supply-workbench/apps/web/src/pages/director-home/home-location.ts)

先跑现有用例，改动后再跑一次。这两组用例覆盖首页首屏、风险订单行和旧收藏链接。

```sh
pnpm exec vitest run test/web/director-work-register.test.ts test/web/director-home-first-screen.test.ts
```

要在已启动的本地试用环境查看页面改动，重建并启动应用服务。

```sh
docker compose -p shinemage-demo -f docker/compose.yml up -d --build --no-deps app
```

1. 在本机登录页使用合成管理层账号 `0199f0a0-0000-7000-8000-000000000005`，访问码为 `dev-code`。直接打开 `/home`，确认选中「进行中事项」。
2. 点击「交期风险」。地址应为 `/home?view=risk`，事项跟踪明细显示风险订单行。再输入搜索词并重复点击「交期风险」，核对搜索条件仍在。
3. 打开旧收藏格式的地址 `/home?q=面膜`，核对选中「需要关注」且搜索词已恢复。[首页刷新与返回规则](supply-workbench/DESIGN.md#管理首页的刷新与返回)

如果改的是布局或批次下钻，复用[首页双栏布局验收](supply-workbench/e2e/home-overdue-layout-acceptance.ts)和[风险批次清单验收](supply-workbench/e2e/home-risk-inbox-acceptance.ts)。

## 按改动选择检查

| 改动 | 在哪里验证 |
| --- | --- |
| 页面或导航 | 运行 `pnpm exec vitest run test/web` 和 `pnpm --filter @sw/web build`。用对应角色走一遍入口、详情和返回。 |
| 业务规则或 API | 先跑 `test/domain/`、`test/application/` 或 `test/server/` 中受影响的用例。改权限时分别验证页面可见性和服务端授权。完整工程检查用 `pnpm verify`。 |
| 数据库迁移与约束 | 把 `DATABASE_URL` 指向一次性 PostgreSQL，再运行 `pnpm verify:pg`。该命令会执行迁移和写入检查。 |
| 跨页操作或导入流程 | 准备 Chrome 和 PostgreSQL 命令行工具，提交待验收版本后运行 `pnpm verify:e2e`。查看终端输出的验收记录目录。[本机检查](supply-workbench/docs/ci-verification.md#本机检查) |

新增页面、能力或模板时，先用对应生成器的 `--dry-run` 查看涉及的文件和清单。[扩展生成器](supply-workbench/docs/extension-generator.md)

## 合并改动

每个板块提交一个 PR。合并前同步当前的 `main`，等待 GitHub Actions 的 `verify` 通过。涉及界面操作时，在 PR 记录角色、复现步骤、合成样本和浏览器验收结果。杭州生产发布需另行确认。[CI 验证](supply-workbench/docs/ci-verification.md) · [项目约定](AGENTS.md)
