# 跟进中心现状与功能拆解

采购主流程从 `/lines` 筛出订单行，通过预览判断要检查哪一批，在 `/lines/:id` 核对交付并登记跟进，再回到原筛选结果。本文记录基线 `16eb4d21117ed22598cd7b37564877305622210a` 的源码行为。角色列的首屏问题是按现有入口整理的任务，已实测的操作和截图见[首轮验收](README.md#已验证)。

## 页面与角色

| 入口与角色 | 首屏问题 | 主操作与对象 | 可观察结果与回跳 |
| --- | --- | --- | --- |
| `/lines` · 采购、管理员 | 这笔订单在哪一行，哪一批要先核对？ | 用单号、品名或编码搜索，按线别、阶段、逾期收窄。按采购单号打开详情，或先从同一行打开预览。支持勾选本页订单行执行批量操作。 | 看到匹配行数、下一到货、阶段及负责人。订单行预览关闭后回到原结果。由列表进详情时，可回到原查询。 |
| `/lines` · 审核、经理、负责人 | 哪些订单行符合条件，当前进到哪里？ | 查询、预览、打开详情或导出当前筛选。通过有权限的原表链接核查。 | 保留同一套查询与详情链路。采购写操作由独立权限控制。 |
| `/lines?lens=delivery` · 同一入口下的店铺交付 | 哪些成品订单影响所选店铺，需要查哪条交付？ | 选店铺及全部事项或我的事项。提供订单清单、OA 查询、停留天数和指标下钻。旧当前进度链接进入此视图并保留查询条件。首页风险入口按给定的店铺、风险日期和订单行集合打开。 | 店铺交付、订单查询分别保留 URL 条件。详情可返回原店铺交付入口。带 `importBatchId` 的范围固定使用订单查询。 |
| `/lines/:id` · 采购、管理员 | 这是不是我要跟的订单行，哪一批承诺何时到，发了和收了多少，有什么依据？ | 核对订单标识、采购排期和批次。按业务对象保存订单行备注或批次工厂承诺。开放批次可登记发货、收货。 | 详情和订单时间线重读。订单行备注区另刷新最新备注。由列表进入时，显式返回恢复原 URL 并尝试定位原行。 |
| `/lines/:id` · 审核、经理、负责人 | 承诺、进展、差异和来源是否能核对？ | 查看订单行、批次履约、原表来源和订单时间线。可打开的来源入口随权限变化。 | 查看一般订单和批次详情无需为订单行负责人。带店铺参数的详情另做店铺范围匹配。 |

页面经共享 `Shell`、顶栏和面包屑挂载。工作区中的跟进中心菜单标记为 `gate: always`，订单行详情是深链。服务端请求独立判断会话和权限。 [页面清单](../../apps/web/src/app/page-manifest.tsx) · [共享外壳](../../apps/web/src/app/Shell.tsx) · [列表入口](../../apps/web/src/pages/lines/list/LineListPage.tsx) · [店铺交付入口](../../apps/web/src/pages/progress/DeliveryOrders.tsx) · [进度清单](../../apps/web/src/pages/progress/progress-current.tsx) · [详情入口](../../apps/web/src/pages/lines/detail/LineDetailPage.tsx)

## 订单查询与预览

| 功能 | 现有行为与数据来源 | 权限和结果 | 源码 |
| --- | --- | --- | --- |
| 搜索、筛选、分页 | 初始是全部线，第 1 页，每页 50 行。搜索按钮或回车提交 `q`，服务端在采购单号、原始品名、商品编码和条码上做包含匹配。页首有成品线、物料线、全部线、阶段和只看逾期。只看逾期读取订单行的最早开放批次确认到货日投影。条件变化回到第 1 页。URL 另接收负责人、供应商、工厂、指定在途工厂和导入批次。订单查询仅在导入范围内向订单行列表请求透传店铺。 | `GET /api/v1/lines` 需要会话和 `data.read`。服务端把 `buyer=me` 解析为当前用户。列表查询、合计和明细没有默认的负责人过滤。查看结果可聚焦结果区。手机默认收起阶段和逾期。 | [筛选](../../apps/web/src/pages/lines/list/line-filters.tsx) · [URL 转请求](../../apps/web/src/features/follow-up/line-list/desk.ts) · [请求解析](../../apps/server/src/http/follow-up/query.ts) · [数据库查询](../../packages/persistence/src/queries/follow-up/line-list.ts) |
| 常用视图与结果概览 | 预设是我的逾期、未建要货、宜侬在途。自定义视图按用户 ID 存在当前浏览器的 `localStorage`，保存筛选条件。视图切换保留列密度与隐藏列。列表直接给出总数，展开结果概览后调用 `GET /api/v1/lines/summary`，显示订单行数、逾期、今日应到、待确认和阶段分布。 | 登录用户可以保存自定义视图。按当前查询读概览，需要 `data.read`。清空筛选保留线别、显示设置及有效导入上下文。 | [预设和存储](../../apps/web/src/features/follow-up/line-list/views.ts) · [视图控件](../../apps/web/src/pages/lines/list/view-bar.tsx) · [概览](../../apps/web/src/pages/lines/list/line-summary.tsx) |
| 列设置与 Excel 导出 | 桌面列由成品、物料线别决定，全部线使用成品列。采购单号固定，其余列可隐藏。紧凑或舒适密度和隐藏列写入 `density`、`hide`。手机使用固定主列和展开行，窄手机把下一到货移出主列。普通 Excel 导出传当前断点的实际展示列键，按当前筛选跨页导出。 | `GET /api/v1/lines/export.xlsx` 需要 `data.read`。服务端按线别列键白名单选取列。页面提交的列键包含采购单号。 | [列渲染及导出地址](../../apps/web/src/features/follow-up/line-list/rendered-columns.ts) · [桌面表](../../apps/web/src/pages/lines/list/line-table.tsx) · [手机表](../../apps/web/src/pages/lines/list/lines-mobile.tsx) · [导出用例](../../packages/application/src/follow-up/use-cases/export-lines.ts) |
| 批量选择 | 表头勾选限本页。选中后工具栏显示已选行数，当前页请求或重载变化清空选择。按角色呈现批量分配、按总表生成批次、导出确认日表。按总表生成传 `includeCompleted: false`，返回创建数量和逐行跳过原因。 | `POST /api/v1/lines/bulk/assign` 和 `…/hint-batches` 需要 `lines.write`。`…/confirmed-arrival.xlsx` 需要 `records.write`。采购在列表的分派候选为自己，管理员可选有效写权限账号。服务端逐行限制分派，其他采购已有负责人时，仅该负责人或管理员可以改。 | [列表选择](../../apps/web/src/pages/lines/list/LineListPage.tsx) · [批量动作](../../apps/web/src/pages/lines/list/actions.tsx) · [分派候选](../../apps/web/src/features/follow-up/line-list/directory.ts) · [分派用例](../../packages/application/src/follow-up/use-cases/assign-lines.ts) · [所有权判断](../../packages/application/src/shared/owner-assignment.ts) |
| 订单行预览 | 预览写入 `drawer=preview&lineId=…`，并行读取 `GET /api/v1/lines/:id` 与 `…/:id/timeline`。显示行摘要、开放批次最早采购确认到货日、各批交期及计划、已发、已收、订单时间线和跟进记录。详情及批次链接携带原查询，批次链接带 `focusBatch`。 | 需要 `data.read`。抽屉提供查看详情和关闭入口。关闭只清理预览参数，尽量恢复触发按钮焦点。通过预览深链打开或触发元素消失时，回落到订单查询结果区。 | [预览抽屉](../../apps/web/src/pages/lines/list/FollowUpPreviewDrawer.tsx) · [预览 URL](../../apps/web/src/pages/lines/list/follow-up-preview-url.ts) · [关闭焦点](../../apps/web/src/pages/lines/list/LineListPage.tsx) |
| 主体预览与到仓待归单 | 供应商、工厂等有主体记录时另开主体抽屉，由 `/api/v1/parties/:id` 读取，可继续进主体详情。到仓抽屉维护到仓凭据、候选订单行和分配，可通过详情收货凭据链接打开。 | 主体读取需要 `data.read`。到仓列表、详情、登记、更正都要求 `records.write`，GET 也经过通用 `data.read` 检查。生效分配只允许该分配人或管理员更正和撤销。 | [主体预览](../../apps/web/src/pages/lines/list/PartyPreviewDrawer.tsx) · [到仓抽屉](../../apps/web/src/pages/lines/list/arrival-desk.tsx) · [到仓用例](../../packages/application/src/follow-up/use-cases/manage-arrivals.ts) |

## 订单行详情与批次证据

| 功能 | 数据、对象与可观察结果 | 权限和状态 | 源码 |
| --- | --- | --- | --- |
| 订单行身份与详情 | 标题显示采购单号，附品名、商品编码或条码和订单行 ID。详情读模型合并订单行、采购单、来源快照、采购及排期事实、要货批次、工厂上报、异常与跟进。提示最近导入已缺失和部分导入暂未判定两种状态。子件详情按采购来源展示。 | `GET /api/v1/lines/:id` 需要 `data.read`。详情查询按订单行 ID 和可选 `store` 匹配。详情响应包含用于核对的来源字段，跳转到导入批次核对原行另需 `imports.read`。 | [读模型](../../packages/persistence/src/queries/follow-up/line-detail.ts) · [详情](../../apps/web/src/pages/lines/detail/LineDetailPage.tsx) · [采购详情](../../apps/web/src/pages/lines/detail/procurement.tsx) |
| 批次交付与改期 | 批次卡片显示批号、状态、交期、履约数量及证据。履约摘要区分未发、待收、实收、待核、超发、超收和实收缺交运依据。采购可加批次、补计划单位、记工厂承诺或修改采购确认到货日。已有确认到货日改期要求原因。 | 用例校验 `records.write`。详情对取消订单行隐藏加批次入口，对关闭和取消批次隐藏编辑。登记发货和收货按钮仅在开放批次出现。现有 API 另有批次关闭、取消、重开、删除等操作。 | [批次详情](../../apps/web/src/pages/lines/detail/LineDetailPage.tsx) · [履约与记录](../../apps/web/src/pages/lines/detail/fulfillment.tsx) · [阶段按钮判断](../../apps/web/src/features/follow-up/line-detail/actions.ts) · [批次领域规则](../../packages/domain/src/batch/change.ts) · [HTTP 动作](../../apps/server/src/http/follow-up/routes.ts) |
| 订单行备注与批次跟进 | 详情的「保存备注」发送 `kind: note` 和订单行 ID。「记工厂承诺」发送 `kind: promise`，另带批次 ID。提交成功清空草稿，并重读详情与时间线。订单行最新备注只从无批次的 `note` 中读，按创建时间及 ID 取最新。保存失败保留草稿和错误。 | 新增跟进需要 `records.write`。服务端核对行、批次归属与相关主体。普通话术无负责人限制。API 中的下次跟进提醒要求已分派的开放批次、订单行未取消，且由采购负责人或管理员设置。当前这两个表单没有提醒字段。 | [跟进表单](../../apps/web/src/pages/lines/detail/procurement.tsx) · [新建跟进](../../packages/application/src/follow-up/use-cases/add-follow-up.ts) · [对象校验与审计](../../packages/application/src/follow-up/use-cases/append-follow-up.ts) · [最新备注查询](../../packages/persistence/src/queries/follow-up/latest-notes.ts) |
| 订单时间线与批次事件 | 订单时间线汇总订单行跟进和异常，以及批次当前状态时间点、交期变更、发货、收货和已登记的送货单状态，按时间倒序。详情显示跟进正文与提醒，预览显示时间线概况并单列跟进记录。详情批次卡片就地显示发收货、履约事实和原表。批次状态事件取当前批次状态时间，无法覆盖全部状态迁移历史。 | 时间线 GET 需要 `data.read`。API 每次返回 50 条并给游标，列表预览和详情都只请求首批。当前页面的批次区没有独立可分页时间线。 | [时间线聚合](../../packages/persistence/src/queries/follow-up/timeline.ts) · [详情时间线](../../apps/web/src/pages/lines/detail/DetailTimeline.tsx) · [预览时间线](../../apps/web/src/pages/lines/list/FollowUpPreviewDrawer.tsx) |
| 发货、收货与来源 | 手工发货区分工厂报发和实发登记。已关联核实的报发单独标识。工厂出货表可采纳到批次并保留补证状态。收货区分历史收货、实收、退回或返工，也可来自到仓归批。记录展示业务日期、数量单位、证据、登记时间和作废原因。批次原表区分工厂需求生成来源、采购表参考、工厂表已归属出货和本单参考。历史原表暂不可查有单独提示。 | 详情在 `records.write` 下打开 URL 驱动的发货、收货或建批抽屉，保存后关闭并刷新。服务端写操作也要求 `records.write`。发货、收货、送货单和跟进撤销由服务端限制为创建人在 10 秒内执行。批次记录作废要求窗口已过、有原因且为创建人或管理员。到仓分配产生的收货走凭据更正。原表组显示文件、工作表和行号，打开导入批次需要 `imports.read`。 | [登记会话](../../apps/web/src/pages/lines/detail/RecordSession.tsx) · [发收货记录](../../apps/web/src/pages/lines/detail/fulfillment.tsx) · [批次原表](../../apps/web/src/pages/lines/detail/batch-sources.tsx) · [撤销](../../packages/application/src/follow-up/use-cases/undo-record.ts) · [作废规则](../../packages/domain/src/batch/change.ts) |

## 鉴权与回跳核对

- `data.read` 授予采购、审核、经理、负责人及管理员。`lines.write` 和 `records.write` 授予采购和管理员。`imports.read` 授予采购、审核和管理员。GET、HEAD 按能力拦截，具体路由用 `requireActor` 保证会话。详情、列表、普通导出按同一读能力授权。产品档案的入口状态由现有包装层处理，跟进中心的查询、读详情及写跟进走现有订单 API。 [角色定义](../../packages/domain/src/permissions/can.ts) · [读网关](../../apps/server/src/http/read-access.ts) · [HTTP 鉴权钩子](../../apps/server/src/http/app.ts) · [路由包装](../../apps/web/src/app/page-manifest.tsx)
- `POST /api/v1/follow-ups/latest-notes` 是读取端点。静态调用链仅要求有效会话、通过请求体校验并按传入订单行 ID 查询。GET、HEAD 鉴权钩子不会覆盖该 POST，用例也未单独判断 `data.read`。详情的可编辑最新备注区另外受 `records.write` 控制。已有集成用例覆盖无登录以及审核、经理、负责人读取，已登录且无业务角色需补充验证。 [HTTP 命令](../../apps/server/src/http/follow-up/commands.ts) · [应用用例](../../packages/application/src/follow-up/use-cases/list-latest-notes.ts) · [现有测试](../../apps/server/test/latest-notes.int.test.ts)
- 送货单上传要求会话与 `records.write`。文件下载走 `/files/:id`，送货单分支要求有效会话、`data.read` 和活动送货单引用。核对原表的导入接口经 `imports.read`，文件和导出各走自己的服务端入口。 [送货单路由](../../apps/server/src/http/follow-up/delivery-note.ts) · [附件读用例](../../packages/application/src/platform/use-cases/read-stored-file.ts) · [平台路由](../../apps/server/src/http/platform/routes.ts) · [导入路由](../../apps/server/src/http/imports/routes.ts)
- 列表与预览的详情链接在路由状态保存 `lineDeskSearch` 和 `lineDeskOriginId`。详情的「返回跟进中心」恢复该查询并带回 `lineDeskFocus`。列表等待读取和导入模板上下文结束后，优先聚焦原行标题链接，找不到则落到结果区。有主动输入或模态对话框占用焦点时不抢焦点。预览从列表打开时，详情返回的查询会去掉预览抽屉参数。浏览器后退、刷新、直接打开深链有各自的历史状态，需实测。 [详情返回规则](../../apps/web/src/pages/lines/detail/desk-navigation.tsx) · [列表焦点](../../apps/web/src/pages/lines/list/LineListPage.tsx) · [历史焦点保护](../../apps/web/src/shared/hooks/browser-entry-history.tsx) · [列表滚动恢复](../../apps/web/src/pages/lines/list/desk-scroll.ts)
- `focusBatch` 指向详情批次卡片，入口焦点逻辑滚动并聚焦该卡片。查询来源也可能是店铺交付、进度、今日、首页、看板、导入或相关订单。导入范围先验证订单行归属和允许的回查上下文。跟进中心重排前应逐一保留这些入口状态。 [详情返回规则](../../apps/web/src/pages/lines/detail/desk-navigation.tsx) · [批次定位](../../apps/web/src/pages/lines/detail/related-order-return.tsx) · [导入范围核验](../../apps/web/src/pages/lines/detail/import-detail-verification.ts)

## 验收证据

本次已回查页面入口、URL 转换、HTTP 路由、应用权限、持久化查询和已有用例。下表是完整的回归清单。首轮已跑过的子集和发现的浏览器后退焦点差异见[首轮验收](README.md#已验证)。

| 场景 | 可观察结果 | 仓库已有测试证据 |
| --- | --- | --- |
| 采购在搜索、线别和逾期条件下打开第 2 批，写批次承诺或订单行备注并返回 | 两类内容分别落到批次和订单行。详情时间线刷新，返回恢复搜索条件、视图、分页和显示设置，原行或结果区恢复焦点。分别走显式返回、浏览器后退和刷新后回退。 | [预览与批次链接](../../test/web/follow-up-preview.test.ts) · [滚动恢复规则](../../test/web/desk-scroll.test.ts) · [最新备注](../../apps/server/test/latest-notes.int.test.ts) |
| 用同一组合成订单行核对多批次、工厂报发、核实实发、到仓归批、历史缺证 | 批次口径和原表归属可分别核对。报发待核、已核实和已作废显示独立状态。只读账号可读取一般详情，以角色权限限制原表、到仓、附件和写入。 | [订单与来源](../../apps/server/test/follow-up-sources.int.test.ts) · [发收货和附件](../../apps/server/test/follow-up.int.test.ts) · [跟进记录规则](../../test/application/follow-up-records.test.ts) |
| 切换手机与桌面、线别、列显示和翻页 | 本页全选范围可见，请求变更后清空选择，导出遵循当前筛选和对应展示列。加入零结果及原行退出当前结果条件。 | [导出筛选全集和列](../../apps/server/test/export-lines.int.test.ts) |
| 用采购本人、其他采购、审核、经理、负责人、管理员、已登录无业务角色和无会话核对边界 | 分别验证页面可见性、订单深链、按店铺限域、普通备注、提醒与分派所有权、导入原表、活动附件和两种导出。已登录无业务角色单独验证读型 POST。 | [交期导出角色与写入](../../apps/server/test/confirmed-arrival-import.int.test.ts) · [最新备注读取及跟进写入](../../apps/server/test/latest-notes.int.test.ts) |
