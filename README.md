# SHINEMAGE 供应链工作台

导入 Excel 采购表，按 OA 需求、采购单和交付批次跟进排期、催货、发货与实收。

首次试用可以[启动工作台并导入合成采购表](#快速开始)。接手开发可以先[按业务任务定位源码](#架构设计)，再[用首页筛选跑通第一次验证](CONTRIBUTING.md#验证首页筛选)。

## 项目介绍

SHINEMAGE 是一个自托管的采购跟进工作台。采购每天查还有哪些货要催、哪些货在途。产品经理按店铺查交期和新品节点。管理层按订单和批次核对交付卡点，查看采购负荷和供应商表现。

多款成品共用一个盖子时，工作台把它们关联到同一笔子件采购事项。采购打开一条记录就能看受影响的成品，并回查原表的工作表和行号。

改统计或导入时，先确定业务对象。**导入批次**记录一次文件接入的来源、预览和提交结果。**订单行**是一条成品或物料采购记录。**要货批次**记录这条订单的分批交付。同一订单行可以分多批到货，首页按订单行统计交期风险，风险批次清单按要货批次展开。

![采购流转图。预览采购表并确认提交后，两款成品关联到同一笔盖子采购事项。采购按未发量、在途和实收分别跟进。](supply-workbench/docs/images/procurement-flow.png)

## 快速开始

### 本地试用

准备 Git、Docker 和 Docker Compose v2。用独立的 `shinemage-demo` 项目启动应用和 PostgreSQL，应用使用本机 `127.0.0.1:8080`。

```sh
git clone https://github.com/tyuanww/shinemage-supply-workbench.git
cd shinemage-supply-workbench/supply-workbench

docker compose -p shinemage-demo -f docker/compose.yml build app
docker compose -p shinemage-demo -f docker/compose.yml up -d --wait db
docker compose -p shinemage-demo -f docker/compose.yml run --rm --no-deps -T --entrypoint node app --experimental-strip-types scripts/db-lifecycle.ts migrate
docker compose -p shinemage-demo -f docker/compose.yml run --rm --no-deps -T --entrypoint node app --experimental-strip-types scripts/db-lifecycle.ts seed
docker compose -p shinemage-demo -f docker/compose.yml up -d app
```

服务就绪后，[健康接口](http://127.0.0.1:8080/api/v1/health)返回 HTTP 200，`ok` 为 `true`，`db` 为 `up`。需要切换端口、看日志或停止服务时，查看[本机运行手册](supply-workbench/RUNBOOK.md)。

### 导入一份样本

1. 打开[本机登录页](http://127.0.0.1:8080/login)。**用户**填演示采购员 `0199f0a0-0000-7000-8000-000000000002`，**访问码**填 `dev-code`。点击 **登录**，进入采购员的 **个人工作台**。
2. 打开 **数据接入**，上传[合成采购表](supply-workbench/fixtures/synthetic/po-master-procurement.xlsx?raw=true)。工作台识别为 **采购订单总表** 后自动打开预览。
3. 在 **采购事项关联预览** 核对成品和共用子件，再点击 **确认导入**。
4. 在子件采购单 `PO20261117009103` 这一行点击 **查看来源**，核对文件、工作表和原行，再点 **查看关联订单**。在 **关联成品** 查看三条成品订单行，展开 **来源版本** 回查原表。在 **订单行备注** 写下跟进情况，点击 **保存备注**，刷新后可在同一区域回读。

<details>
<summary>查看导入后的采购事项页面</summary>

![采购履约中的子件订单行详情，展示三条关联成品订单、来源版本和刷新后仍可见的订单行备注](supply-workbench/docs/images/procurement-component.png)

</details>

本机试用使用合成数据。把真实采购表、数据库备份和部署凭据保存在受控位置。

## 版本

本页的入口和开发步骤对应 `main`。复现历史版本时检出对应标签。例如，`v0.3.44` 支持下载采购订单总表模板、导出确认日表和按要货批次导回。[查看所有标签](https://github.com/tyuanww/shinemage-supply-workbench/tags)

## 功能展示

### 导入与回查

提交前在预览里核对 OA、成品订单和关联子件。确认后可从采购事项回到关联成品，也可查看来源版本与原表位置。两张页面截图均取自 2026 年 12 月 10 日的合成数据验收。[截图版本与复现步骤](supply-workbench/docs/readme-diagrams.md#页面截图)

![数据接入中的导入批次处于核对阶段，列出成品订单、原表行号和查看来源按钮](supply-workbench/docs/images/procurement-import-preview.png)

### 按角色工作

| 角色 | 在哪里看 | 可以做什么 |
| --- | --- | --- |
| 采购 | 采购履约中的「待处理」和「订单查询」 | 按未发量和工厂找待催批次，复制催单。在「在途待收」核对已发数量，按批次登记发货与实收。 |
| 产品经理 | 采购履约、新品开发、产品档案 | 在采购履约查订单与任务排期、按店铺交付。在独立的「新品开发」看项目节点，在「产品档案」查 SKU 和包装资料。 |
| 管理层 | 首页、采购履约中的「管理看板」 | 首页默认看进行中事项，点「交期风险」就地筛选明细，再按需打开风险批次清单。点新品对接人查看名下项目。在管理看板查采购负荷和供应商表现。查看或打印已有周报时，打开该份周报的详情链接。 |
| 审核人 | 数据接入中的「关联待处理」 | 核对待审记录及候选关联。已有的 `/master` 链接可直接打开审核队列。 |
| 管理员 | 数据接入、账户菜单中的「系统设置」 | 在「导入批次历史」点「按来源查看」回查 Excel 数据源。在系统设置维护用户、角色和阈值，查看审计记录。 |

### 客户能查什么

现有应用面向内部采购、产品经理、审核和管理岗位。规划中的客户查询有两个入口。消费者按本人订单查交付状态，B 端客户按本企业订单、商品和日期查交付明细。两者共用组件和状态展示规则，客户数据由服务端按身份和可见字段返回。接入来源和权限仍待业务确认。[客户查询与逐页设计](supply-workbench/DESIGN.md#10-面向客户的查询与看板整理)

## 架构设计

浏览器使用 React 和 Ant Design。一个 Fastify 应用服务提供 Web 页面和 `/api/v1`。应用层编排业务用例，领域层负责规则。PostgreSQL 保存结构化记录，上传文件卷保留原表和附件。

![运行架构图。浏览器进入同源 Fastify 服务，业务用例和规则访问 PostgreSQL 和上传文件卷。](supply-workbench/docs/images/workbench-architecture.png)

| 找什么 | 维护源 |
| --- | --- |
| 页面、路由与菜单 | [页面清单与访问条件](supply-workbench/apps/web/src/app/page-manifest.tsx) · [侧栏分组](supply-workbench/apps/web/src/app/sidebar-groups.ts) · [各页面实现](supply-workbench/apps/web/src/pages/) |
| API 与权限 | [HTTP 入口](supply-workbench/apps/server/src/http/) · [请求与响应契约](supply-workbench/packages/contracts/src/) · [能力清单](supply-workbench/packages/contracts/src/capabilities.ts) |
| 业务规则与写入 | [领域规则](supply-workbench/packages/domain/src/) · [应用用例](supply-workbench/packages/application/src/) · [数据库查询、仓储与迁移](supply-workbench/packages/persistence/src/) |
| Excel 导入 | [模板注册表](supply-workbench/packages/importers/src/registry.ts) · [导入用例](supply-workbench/packages/application/src/imports/) · [合成样本](supply-workbench/fixtures/synthetic/) |
| 部署结构与配图 | [Compose 配置](supply-workbench/docker/compose.yml) · [配图源文件](supply-workbench/docs/readme-diagrams.md) |

## 文档与开发

| 我想做什么 | 从哪里开始 |
| --- | --- |
| 启动试用，换端口或查日志 | [本机运行手册](supply-workbench/RUNBOOK.md) |
| 安装依赖，验证一个改动并准备 PR | [贡献指南](CONTRIBUTING.md) |
| 找各页面的 antd 组件与验收规则 | [内部页面组件与验收](supply-workbench/DESIGN.md#11-内部页面组件与验收) |
| 找客户查询范围 | [客户查询设计](supply-workbench/DESIGN.md#101-入口按用户要查的对象设计) |
| 加页面、能力或导入模板 | [扩展生成器](supply-workbench/docs/extension-generator.md) |
| 选择验证范围或排查 CI | [CI 验证](supply-workbench/docs/ci-verification.md) |

提交前核对[项目约定](AGENTS.md)。报告问题时附上复现步骤和合成样本。[GitHub Issues](https://github.com/tyuanww/shinemage-supply-workbench/issues)

## 许可证

源码采用 [MIT 许可证](LICENSE)。
