# 方案 A 业务、表单与组件评审

方案 A 的全宽清单、只读预览和详情返回路径成立。需要补足的是填写与核对时的业务上下文。先让采购认清正在操作的订单行、目标批次、可用数量和凭据，再按信息结构选组件。当前验收样本仍为 `UI-DEMO-005`。第 2 批计划 200 件，未发 80、在途待收 60、实收 60。整行实收 160 件。

## 哪些 Ant Design 设计值得保留

供应链后台常见的做法是给高密度表格足够宽度，提供批量选择、分页、固定的对象身份以及窄屏下钻。与同一业务对象相关的复杂表单仍需要字段分组、就地校验和明确的主要动作。IBM Carbon 与 SAP Fiori 都有对应设计。把这些成熟行为留在现有控件里，是 Supply 的实现选择。 [IBM Carbon 数据表格](https://www.carbondesignsystem.com/building-blocks/core/components/data-table/guidelines) · [IBM Carbon 表单](https://www.carbondesignsystem.com/building-blocks/core/patterns/forms) · [SAP Fiori 表格](https://www.sap.com/design-system/fiori-design-web/v1-148/foundations/best-practices/ui-elements/tables/table-overview)

| 决定 | 组件 | Supply 采用的设计 |
| --- | --- | --- |
| 保留 | `Table` 及内建分页 | 固定采购单号及选择列，保留每页全选、批量条、键盘滚动、手机展开和服务端分页。行宽与密度按工作台主题设置。 |
| 保留 | 可搜索的 `Select`、`RecordDatePicker`、`InputNumber` | 负责人和仓库按关键词检索，同名账号可分辨。日期可手输、可选日历，错误原文留在输入框。数量控件沿用精度和单位提示，并显示近旁的业务参考量。 |
| 保留 | 复杂 `Form`、`Form.List`、`Drawer`、`Upload.Dragger` | 到仓归单保留多目标分配、跨字段校验与草稿。复杂写入抽屉沿用焦点和错误行为。工作簿单文件选择或拖放沿用现有导入能力。数量、日期和凭据的业务校验继续由工作台维护。 |
| 保留设计和主题 | `Button`、必要的 `Alert` | 主操作用一个明确的动作词。失败和并发冲突用有说明和恢复动作的反馈。共享主题继续统一主按钮、禁用态和焦点。 |
| 优先减少 | `Card`、`Flex`、`Space`、`Typography`、`Descriptions`、`Divider`、`Timeline`，以及简单筛选和列菜单上的样式依赖 | 页面区块、键值、活动记录使用原生语义与 Supply token。只给需要独立阅读的区块加边框。状态带短文字，次要操作收入菜单，普通提示用就地文字。搜索、布尔筛选和普通备注使用更轻的控件。 |

本次用 Ant Design CLI 按仓库锁定的 6.6.5 核对了表格选择、分页、日期与数值输入、可搜索选择器、抽屉和上传能力。现行 `DESIGN.md` 明确要求列表使用 antd `Table`，它也有直接保留的业务价值。 [项目列表规范](../../DESIGN.md#42-列表) · [日期录入](../../apps/web/src/shared/ui/record-date-picker.tsx) · [归单表单](../../apps/web/src/pages/lines/list/arrival-forms.tsx)

## Ant Design X 归并到工作簿组件

当前 `/lines` 和 `/lines/:id` 无 `@ant-design/x` 直接调用。全 Web 源码扫描发现三处 `FileCard`，分别在产品工作簿预览、新品开发工作簿预览和新品原表来源；一处 `Attachments`，在产品档案工作簿选择区。现有用法是工作簿选择与展示。 [Ant Design X 定位](https://x.ant.design/components/overview/) · [产品预览](../../apps/web/src/pages/products/product-workbook-preview.tsx) · [新品工作簿](../../apps/web/src/pages/progress/product-development-workbook.tsx) · [新品原表](../../apps/web/src/pages/progress/product-development-progress.tsx) · [产品选择区](../../apps/web/src/pages/products/ProductEditDrawer.tsx)

1. 先把三处 `FileCard` 归并为一个工作簿信息行。显示文件名、已有的状态和来源信息。具备真实下载权限及入口时提供下载动作。用原生文本、链接及仓库现有图标即可。
2. 把产品档案的 `Attachments` 改为现有的单文件 Excel 选择模式。复用 `Upload.Dragger` 或同等的原生文件入口，保持一个键盘入口、拖入和选取、替换、删除、错误反馈，以及现有的「先解析预览，再确认提交」流程。移除组件后回归产品新建、更新与新品排期原表回查。仅文件名展示时无需引入 shadcn `Attachment`。 [现有导入区](../../apps/web/src/pages/imports/import-file-section.tsx) · [shadcn Attachment](https://ui.shadcn.com/docs/components/radix/attachment)
3. 作为独立改动在产品档案 PR #93 整合后实施，免得两边同时改产品文件。替换齐全后检查 Web 源码无调用，移除 `@ant-design/x` 依赖，重建并验收。体积收益届时用相同构建条件测量。 [产品档案 PR #93](https://github.com/tyuanww/shinemage-supply-workbench/pull/93)

## 表单按业务动作补齐

**共同信息顺序。** 标题写操作，紧接采购单号、品名或编码和批次序号。批次操作显示相关状态和当前事实。输入按业务顺序排，参考量和来源放在会用到它的字段旁。凭据字段写明可填写的单号或原表位置。底部按钮写实际动作。失败保留草稿，并在相关字段旁显示错误。提交成功后回读对应对象，持续校验重复提交和并发冲突。

| 动作 | 现有表单与业务 | 优先改进及验收 |
| --- | --- | --- |
| 写订单行备注 | 详情用单行文本。保存 `note` 到订单行。 | 改为带可见标签的多行文本，显示作用范围「整条订单行」。按钮用「保存订单行备注」。确认在订单行时间线回读。 |
| 记批次工厂承诺与提醒 | 批次目前用单行文本保存 `promise`。详情这条入口无提醒字段。「今日事项」已有类型、多行内容和下次跟进时间。 | 标为「工厂承诺记录」，显示第 N 批和上次承诺。结构化的「工厂承诺到货日」继续独立展示。开放且已分派批次的采购负责人和管理员才出现提醒字段。已安排的时间、取消提醒和工作台时区沿用现有校验。用本人、其他采购和只读角色验证范围。 |
| 新增批次 | 计划数量、收货方。实测该单已有两批，新增仍预填整行 300 件。接口已有可选采购确认日、工厂承诺到货日和工厂要求日。 | 显示整行订购量、已有批次计划摘要和单位。已有批次时让采购明确填写本批数量，不再预填整单。可把采购确认到货日作为选填，空值显示待确认。超计划如何办理沿用现有规则，改成硬限制需另定业务口径。验收新增批次的数量、日期与收货方回读。 |
| 修改采购确认到货日 | 当前日期输入与原因分开，历史已确认过时要求原因。 | 标明第 N 批，显示首次确认日、当前确认日和本次新日期。工厂承诺到货日、工厂要求日放在参考区。保存「采购确认到货日」，回读旧值、新值与原因。 |
| 记录工厂报发或登记核实实发 | 目前有类型、数量、日期、单位、交运依据。两个类型共用表单。 | 先显示第 N 批及未发参考量。选择类型后明确是「待核」还是「计入核实实发」。已有上报核实后保留原记录关联。源文件不可回查时显示具体缺失。打开第 2 批验证未发 80，并确认证据和状态准确。 |
| 登记收货 | 有数量、日期、处置、单位、收货及归批依据。 | 先显示当前在途待收 60 件、仓库与本批身份。本次实际收货量由采购按凭据填写。正常、返工待核及退回待核各自说明。当前凭据找不到目标批次时走「到仓待归单」。验收 60 件在途读数、部分收货、单位不一致、超收和作废的回读。 |
| 到仓待归单、负责人和更正 | 已有仓库、点收凭据、分配行、逐行依据、接手人、撤销和更正规则。 | 归单表单按「原始凭据、点收、分配」排列。每个目标保留 PO 和批次。变更负责人显示当前与接手人，清空或撤销时明确结果。失败后仍可阅读原记录。此组验收完成前保留现有复杂表单实现。 |

[备注与承诺](../../apps/web/src/pages/lines/detail/procurement.tsx) · [今日事项跟进表单](../../apps/web/src/features/today/TodayForms.tsx) · [提醒权限](../../packages/application/src/follow-up/use-cases/append-follow-up.ts) · [批次表单](../../apps/web/src/features/follow-up/record-forms/RecordForm.tsx) · [新增与发收入参](../../packages/contracts/src/requests.ts) · [改期](../../apps/web/src/pages/lines/detail/LineDetailPage.tsx) · [负责人](../../apps/web/src/pages/lines/detail/buyer-controls.tsx)

## 业务表达还缺什么

| 状态 | 业务表达 |
| --- | --- |
| 已有数据，补阅读位置 | 列表明示订单行身份和下一到货；预览标明哪一批逾期。详情并列显示采购确认日、首次确认日、工厂承诺到货日与工厂要求日，并在相应日期旁给来源。每批呈现发收数量、单位、登记人及凭据。 |
| 已有字段或入口，补表达 | 区分订单行备注、工厂承诺记录、采购确认到货日及批次提醒。报发待核、核实实发、在途待收、实收、返工退回、作废分别给状态文字。存在待归单、缺少单位、凭据不可回查、原表显示为空、超发或超收时显示具体状态，仍允许按权限下钻。 |
| 现有接口覆盖部分，单独收口 | 订单行时间线只读取首屏，部分事件没有通用批次 ID。首期详情显示确定归属的本批发收记录、工厂承诺与日期事实，另设订单行时间线。完整批次历史需另补事件关联与分页。已登录无业务角色对最新备注读型 POST 的边界也需单独验收。 |
| 有关联能力，需核对入口 | 「今日事项」已有跟进提醒和标异常。订单详情读模型包含异常及部分来源字段。评审先验证能否明确查到异常状态、责任对象和办理入口，再决定是否在详情复用异常动作。订单详情原表、附件和导出各沿用服务端授权。 |

[完整现状与权限矩阵](current-flow.md) · [批次履约](../../packages/contracts/src/fulfillment.ts) · [订单行时间线](../../packages/contracts/src/follow-up-views.ts)

## 业务确定后再选 shadcn 组件

本机付费 Admin Kit 用 `radix-vega`、Next.js 和 Tailwind 组织演示。Supply 用自己的 Amethyst Haze 和 radix-rhea 导航约定。采用其通用信息组织方式，包括 `order-list-1` 的表格工具栏、`order-detail-2` 的对象信息和 `Sheet` 结构、`order-detail-1` 的活动记录。公开仓库可用 shadcn 官方 MIT 组件作具体代码来源，付费版组件采用已核实的通用设计思路。 [本机组件映射](admin-kit.md) · [shadcn/ui MIT 许可](https://github.com/shadcn-ui/ui/blob/main/LICENSE.md) · [Shadcnblocks 条款](https://www.shadcnblocks.com/license)

| shadcn 通用组件 | 可以复用的设计 | 建议 |
| --- | --- | --- |
| `Field`、`FieldSet`、`Label`、`Textarea` | 纵向字段、说明、就地错误、语义分组和窄屏顺序 | 优先用于普通备注与简短字段，接现有 `RecordField` 的帮助和错误语义。业务校验沿用当前提交链。 [Field](https://ui.shadcn.com/docs/components/radix/field) |
| `DropdownMenu`、`Badge`、`Empty` | 列菜单复选、短状态、零结果下一步 | 列菜单沿用已安装的 Radix Dropdown Menu。状态和空结果使用项目主题，颜色搭配可读文字。 [Dropdown Menu](https://ui.shadcn.com/docs/components/radix/dropdown-menu) · [Empty](https://ui.shadcn.com/docs/components/radix/empty) |
| `Item`、`Attachment` | 标题、次要信息与操作组成一条文件记录 | 优先借 `Item` 的结构做工作簿信息行。出现真实的附件移除、下载或预览需求时，再选 `Attachment`。 [Item](https://ui.shadcn.com/docs/components/radix/item) · [Attachment](https://ui.shadcn.com/docs/components/radix/attachment) |
| `Sheet`、`Dialog` | 右侧面板的标题、滚动内容、固定操作，以及焦点管理 | 只读预览可以独立验证。写表单的抽屉和焦点回归通过后再评估替换。官方 Radix Sheet 要求工作台目前没有直接使用的对话框原语。 [Sheet](https://ui.shadcn.com/docs/components/radix/sheet) |
| `Data Table`、`Combobox`、`Calendar` | 有组合实现可参考 | Data Table 是基于 TanStack Table 的搭建指南。Calendar 使用 React DayPicker。已有订单表、搜索选择和可手输日期继续复用经过验收的实现。 [Data Table](https://ui.shadcn.com/docs/components/radix/data-table) · [Combobox](https://ui.shadcn.com/docs/components/radix/combobox) · [Calendar](https://ui.shadcn.com/docs/components/radix/calendar) |

## 实施次序与本轮验收

先按上述字段和业务状态做详情表单评审，覆盖「一单两批、部分发收、一个凭据未明的订单」。以动作、目标、字段、成功回读和失败反馈定稿。之后才按现有 A1 清单、A2 预览详情、A3 回跳权限落下组件。Ant Design X 单独从工作簿信息行开始，不占用跟进中心的业务改动。 [实施任务](option-a-modules.md#实现和验收)

本轮在 8081 使用采购甲打开了订单行备注、新增批次、登记发货和登记收货，并读取控件标签和默认值。确认备注为单行输入，新增批次预填 300 件，三种抽屉底部均为「确认」，而发货与收货已各有凭据输入。本轮尚未实测建议中的新表单与不同角色下的完整交付路径。
