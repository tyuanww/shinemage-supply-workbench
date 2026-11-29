# 跟进中心的 Admin Kit 组件参考

采购需要按条件定位订单行，核对具体批次的交付事实，保存跟进，再回到原筛选结果。建议保留 Supply 的紧凑表格和只读预览。采购从表格定位订单行，经预览打开指定批次，保存后返回原结果。Admin Kit 提供通用交互参考，组件沿用 Supply 当前实现和 Ant Design 6.6.5。

## 核对的 Admin Kit 页面

路径相对本机 Admin Kit 根目录 `/Users/hutou/Desktop/供应链情况/admin-kit-shadcnblocks`。表中的交互结论来自对组件和页面入口的源码核对。

| 参考组件 | 源码行为 | 对跟进中心的取舍 |
| --- | --- | --- |
| `src/components/ecommerce/order-list-1.tsx`，`EcommerceOrderList1`、`MobileOrderCard`、`OrderActions` | 本地样本支持文本、日期、付款和履约筛选，表头排序、列显隐及空结果均有实现。条件和显示列经 `replaceState` 写入 URL，`popstate` 可回读。桌面使用 `src/components/ui/table.tsx` 的表格，手机改成卡片。没有行选择和分页。各行详情、移动卡片和菜单都指向同一个固定演示详情。 | 采用常用条件在前、列设置在结果上方的通用顺序。沿用 Supply 的服务端查询、表格分页、手机精简列和展开行。保持每一行自己的详情链接、批量选择和返回焦点。 |
| `src/components/ecommerce/order-list-2.tsx`，`EcommerceOrderList2`、`OrderBoardColumn` | 实际是横向看板。搜索、关注项、渠道和列合计以本地状态运行。React DnD 拖放替换内存里的 `stage`，刷新恢复样本，各卡进入相同演示详情。 | 保留状态分组作为备选参考。采购单号需要按列比对，同一订单行也能包含多个批次。拖动卡片无法表达这种关系，当前方案保留从指定批次办理业务的入口。 |
| `src/components/ecommerce/order-list-3.tsx`，`EcommerceOrderList3`、`JourneyTrack`、`RowActions` | 宽屏左侧分面，结果是带阶段轨的网格行。搜索、状态、来源、地点、日期、金额、发票条件、排序和重置针对 `src/lib/ecommerce-sales-orders.ts` 的样本生效。状态计数来源为样本总集。详情链接携带订单 `code`。新增、复制报价、发送更新是演示入口。筛选留在组件状态。 | 左侧分面作为高频多条件场景的备选。若采用分面，计数取相同业务范围内的可下钻结果。阶段轨放到订单行预览或详情，采购清单保留日期、数量和状态等高密度信息。 |
| `src/components/ecommerce/order-detail-1.tsx`，`EcommerceOrderDetail1`、`JourneyCard` | 对象标识、履约阶段、商品、订单备注及 `Order activity` 都基于固定演示数据。返回箭头和备注编辑按钮没有处理函数。创建面单跳转另一个演示页。 | 采用对象标识靠前、活动按事件回读的通用模式。数据源采用 Supply 订单行时间线，批次事实和来源跟随当前批次。 |
| `src/components/ecommerce/order-detail-2.tsx`，`DetailTrack`、`RecordPaymentSheet` | `src/app/(admin)/ecommerce/(orders)/order-detail-2/page.tsx` 按 `code` 读取本地样本，匹配失败时用第一单，前后导航按样本顺序。返回链接固定到演示订单列表。对象状态轨、明细和 Notes 来自演示数据。Radix `Sheet` 可开关，附件可在内存中增删，保存按钮只关闭抽屉。 | 采用对象状态和重点明细靠前、短表单进抽屉的通用模式。详情按实际订单行 ID 读取，保存要等 API 成功再回读，返回沿用原查询。 |
| `src/components/project-management/issue-list-1.tsx`，`IssueListHeader`、`IssueGroup`、`CreateIssueSheet` | 状态多选改变可见分组和总数，始终保留至少一种状态。组可折叠，组内新增会预填状态。`src/components/project-management/create-issue-sheet.tsx` 有表单，提交只添加内存里的样本记录。行是分组列表。 | 状态入口和按当前对象预填动作可作参考。现有阶段筛选的业务语义沿用 Supply，记录动作按订单行或批次分别绑定 ID。 |
| `src/components/project-management/issue-list-2.tsx`，`IssueListHeader`、`IssueGroup`、`IssueRow` | 紧凑分组行有真实的状态筛选、总数及折叠状态。新增和行内分配按钮未接处理逻辑。无通用搜索、列设置或批量勾选。 | 状态分组和可折叠组头可用于后续按交付情况扫查。当前订单查询沿用同列对照和独立的批量入口。 |

### 两套布局在同一笔订单上的取舍

使用同一笔含两个要货批次的合成订单。第二批逾期且部分到货，采购任务是在筛选结果里定位这批，核对交期与数量，保存订单行备注，再返回原订单行。

| 方案 | 首屏和下钻 | 取舍 |
| --- | --- | --- |
| A．顶部筛选加紧凑表格 | 顶部显示搜索、线别和常用条件，接结果数和视图设置。采购扫同列定位订单，用行内预览核对第二批，再进入详情保存。手机保留搜索及核心结果列。 | 推荐。搜索和批量操作共享结果区。固定采购单号与勾选列能给宽表保留行身份。批次细节按需展开。 |
| B．订单行清单加常驻预览 | 保留与 A 相同的顶部条件。宽屏左侧列出订单行，右侧随所选订单行更新批次和数量，手机改用按需预览。 | 在一组结果内连续核对多单时可省去关闭抽屉。双栏占用表格宽度，窄屏仍需将清单和批次分步呈现。 |

## Supply 可直接复用的实现与验收

以下验收使用同一组合成订单。列出的通过条件是实现验收目标。本页核对以源码和组件文档为准。

| 区块 | 可直接复用的 Supply 路径 | 需要适配的事项及通过条件 |
| --- | --- | --- |
| 共享顶栏与面包屑 | [Shell](../../apps/web/src/app/Shell.tsx) · [顶栏](../../apps/web/src/app/shell-frame.tsx) · [WorkspaceBreadcrumb](../../apps/web/src/app/workspace-breadcrumb.tsx) · [WorkbenchPage 与 PageHeader](../../apps/web/src/shared/ui/page.tsx) | 桌面在顶栏左侧、手机在正文起点各显示一次当前位置。详情项正确标记 `aria-current="page"`。从筛选结果进入详情时，面包屑祖先仍链接到原查询。 |
| 搜索和筛选 | [LineFilters](../../apps/web/src/pages/lines/list/line-filters.tsx) · [readDesk 与 writeDesk](../../apps/web/src/features/follow-up/line-list/desk.ts) · [查询地址](../../apps/web/src/features/follow-up/line-list/follow-up-address.ts) | 重排搜索、线别、阶段和 **只看逾期**。按 Enter 后验证请求与地址都含应用条件，刷新得到同一匹配结果。窄屏先看到搜索和活动筛选入口，相关控件可换行。 |
| 表格、分页及显示设置 | [LineTable](../../apps/web/src/pages/lines/list/line-table.tsx) · [移动列](../../apps/web/src/pages/lines/list/lines-mobile.tsx) · [LineViewBar](../../apps/web/src/pages/lines/list/view-bar.tsx) · [结果摘要](../../apps/web/src/pages/lines/list/line-summary.tsx) · [分页配置](../../apps/web/src/shared/ui/pagination.ts) | 按现有列定义保留身份列，次要列进入 **列** 设置。隐藏供应商列并改用舒适密度，刷新后两项保留。横向滚动仍可见采购单号与勾选列，手机可展开辅助字段。 |
| 批量选择 | [列表选择状态](../../apps/web/src/pages/lines/list/LineListPage.tsx#L126) · [LineBulkBar](../../apps/web/src/pages/lines/list/actions.tsx#L73) | 选中本页两行，结果操作区显示 **已选 2 行**。提交新搜索或切换页后清掉旧选择，交叉核对请求只命中当前可见查询中选中的订单行。 |
| 只读预览与详情返回 | [FollowUpPreviewDrawer](../../apps/web/src/pages/lines/list/FollowUpPreviewDrawer.tsx) · [预览 URL](../../apps/web/src/pages/lines/list/follow-up-preview-url.ts) · [详情导航](../../apps/web/src/pages/lines/detail/desk-navigation.tsx) · [列表焦点恢复](../../apps/web/src/pages/lines/list/LineListPage.tsx#L95) | 首屏优先展示订单行标识、下一到货和批次事实。按 Esc 关闭后原预览按钮获得焦点。进入详情再返回时，查询、页码、列设置及滚动位置恢复，焦点落到原订单行链接。原行退出结果时焦点落到结果区。 |
| 订单行时间线与批次来源 | [DetailTimeline](../../apps/web/src/pages/lines/detail/DetailTimeline.tsx) · [批次来源](../../apps/web/src/pages/lines/detail/batch-sources.tsx) · [订单行详情](../../apps/web/src/pages/lines/detail/LineDetailPage.tsx) | 订单行级历史留在历史区。批次区直接从当前批次读交付明细、来源和可用的跟进记录。`TimelineEventSchema` 仅在部分事件提供 `batchId`，统一批次时间线涉及数据合同，需另行评估。定位第二批后，核对该区显示第二批的来源、发货和收货，原表入口按现有权限决定。 [事件合同](../../packages/contracts/src/follow-up-views.ts#L225) |
| 跟进、发货和收货 | [备注与工厂承诺](../../apps/web/src/pages/lines/detail/procurement.tsx#L160) · [发货收货表单会话](../../apps/web/src/pages/lines/detail/RecordSession.tsx) · [履约记录](../../apps/web/src/pages/lines/detail/fulfillment.tsx) | 主流程核对第二批后写订单行备注。另验第二批工厂承诺，沿用 `ProcurementFollowUp` 区分订单行备注与批次承诺。保存后刷新核对对应批次及事件。登录只读角色后同一深链可读授权信息，写入口由能力控制，服务端另验写请求。另一独立用例登记同一批部分发货和收货，回读数量、记录来源和对应批次。 |

## 主题、依赖与许可

- Admin Kit 的 `src/lib/theme-presets.ts` 有 Amethyst Haze 浅深两套预设。Supply 在 `palette.ts` 定义语义配色，通过 `tokens.ts` 与 `antd.ts` 应用于页面、表格、焦点和浮层。浅色和深色分别观察表格选中态、抽屉、链接、风险文字和键盘焦点，状态始终有可读文字。 [Supply 配色](../../apps/web/src/theme/palette.ts) · [布局 token](../../apps/web/src/theme/tokens.ts) · [Ant Design 主题](../../apps/web/src/theme/antd.ts) · [主题对比度测试](../../test/web/w01.test.ts)
- 当前本机 Admin Kit 的 `components.json` 标明 `radix-vega`。Supply 的 Radix Rhea 约定体现在紧凑导航和账户菜单，左栏展开 208 px、收起 56 px、顶栏 52 px，手机菜单触点至少 44 px。继续复用导航壳层和账户已有的 Radix Avatar、Dropdown Menu，业务表格和抽屉走 Ant Design。验证滚动后共享顶栏仍可见，抽屉覆盖顶栏，手机菜单和焦点交互与本项目一致。 [Supply 壳层与设计规范](../../DESIGN.md#3-壳层) · [Web 依赖](../../apps/web/package.json)
- Kit 的表格封装使用 Tailwind 类和原生表格元素，`Sheet` 使用 `radix-ui` 的 `Dialog` 与 CVA。订单页还依赖 Next.js 链接或图片，拖放看板依赖 React DnD。Supply 使用 Vite、React Router 和 Ant Design。页面组件依靠现有的查询、合同类型和业务组件实现，沿用当前依赖清单。 [Web 依赖](../../apps/web/package.json) · [Supply 表格约定](../../DESIGN.md#42-列表)
- 本机模板 `README.md` 指向供应商许可。当前公开条款将代码和实质版式的再现纳入衍生物，并将组件或衍生物发布到公开仓库列为限制示例。Supply 的 `origin` 是公开 MIT 仓库。本方案以已存在的 Supply 组件独立实现通用交互。本机副本的采购条款版本与例外授权待单独确认。 [Shadcnblocks 许可](https://www.shadcnblocks.com/license) · [Supply 许可证](../../../LICENSE)

## 实际验证

- 读取 Admin Kit 七个参考组件、对应页面入口及相关依赖源，核对筛选、动态链接、表单和演示按钮的实际处理。
- 按 `pnpm-lock.yaml` 中的 `antd@6.6.5` 执行 `antd info <组件> --version 6.6.5 --format json`，并查 `antd doc Table --version 6.6.5 --format json`。确认 `Table.rowSelection`、`Table.sticky`、`Table.pagination.placement`、`Drawer.focusable`、`Drawer.keyboard`、`Drawer.afterOpenChange`、`Breadcrumb.items`、`Descriptions.items` 和 `Timeline.items` 可用。`Tag.variant` 支持 `filled`、`solid`、`outlined`。
- 本页证据范围为源码和组件文档。浏览器原型以第一轮验收记录为准，正式的权限回归、跟进保存与返回链路按实现步骤分别验收。
