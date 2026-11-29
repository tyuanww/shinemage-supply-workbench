# SHINEMAGE 供应链工作台｜项目约定

## 维护源

- 项目的公开上游是 `tyuanww/shinemage-supply-workbench`。开发和推送前，在实际工作目录核对分支、工作树状态和 Git 远端。[参与开发](CONTRIBUTING.md)
- 应用位于 `supply-workbench/`。查找运行、验证和扩展入口时，从仓库 README 开始。[仓库入口](README.md)

## 并行开发

- 独立板块从最新的 `origin/main` 各建工作树和分支。开工前约定共享壳层、主题和业务契约的改动归属。依赖未合并改动时，记录依赖与合并顺序。
- 并行预览各用独立端口、合成数据库和上传目录。使用 Compose 时，为每套环境指定独立项目名和上传卷。单板块验收后，在 `127.0.0.1:8080` 用整合版本验证跨页路径。[本机端口与数据隔离](supply-workbench/RUNBOOK.md#切换本机端口)

## 二次开发

- 先确定角色、业务对象、触发条件和可观察结果。订单行、要货批次和导入批次各有自己的用途。改交期、导入或统计口径时，核对受影响的今日、进度、看板和周报。
- 新增能力、页面或导入模板前，先用扩展生成器的 `--dry-run` 核对影响。以代码清单为准。[扩展生成器](supply-workbench/docs/extension-generator.md) · [能力清单](supply-workbench/packages/contracts/src/capabilities.ts) · [页面清单](supply-workbench/apps/web/src/app/page-manifest.tsx) · [模板注册表](supply-workbench/packages/importers/src/registry.ts)
- 页面可见性和 API 授权分别验证。涉及内部需求时，使用有权限的需求与验收资料确认业务口径。

## 页面设计

- 先用同一组合成数据并排评审相关页面。写清角色、首屏问题、主操作和下钻对象，再从 Admin Kit 选参考模块并记录可复用的组件。实现时复用仓库的 React 组件与主题。用到 Ant Design API 时，按锁文件版本用 MCP 或 CLI 核对。[设计选型](supply-workbench/DESIGN.md#1-共用组件与交互)
- 页面顶部使用共享顶栏和面包屑。筛选放在结果前，每项信息只显示在使用它的位置。提交前对照[首屏信息与文案](supply-workbench/DESIGN.md#71-首屏信息与文案)。
- 改版前列出要保留的深链、查询参数、详情返回和键盘焦点。验收时在真实页面按用户任务走通。新增对外查询还须检查服务端身份、对象范围，以及深链、附件和导出的可见字段。[截图与交互验收](supply-workbench/DESIGN.md#8-截图验收)

## 验证和数据

- 按改动范围运行工程检查。浏览器验收记录被测提交、平台和合成场景。CI 失败时先核对断言位置、最后完成的检查和运行器报告，再定位业务回归或运行时限。验证数据库写入时使用一次性测试库。[CI 验证](supply-workbench/docs/ci-verification.md)
- 仓库示例使用合成数据。将真实业务数据和生产配置保存在受控位置。杭州生产发布另行确认。
