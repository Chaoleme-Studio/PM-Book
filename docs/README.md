# PM Book 文档

PM Book 是面向项目经理和管理者的本地优先工作台：以项目、人员和事项组织会议、资料、工作记录与工时。当前以单人操作、按需代录为主。

[返回项目首页](../README.md) · [界面截图](../README.md#界面预览)

## 从哪里开始

| 文档 | 内容 | 性质 |
| --- | --- | --- |
| [01 产品定位与需求](./01-product-prd.md) | 使用场景、管理视角和交互原则 | 产品目标与当前边界 |
| [02 领域模型与数据结构](./02-domain-and-data-model.md) | 项目、人员、事项、来源、工时及持久化关系 | 当前模型与后续设计 |
| [03 本地文件映射](./03-local-filesystem-spec.md) | 目录模板、文件引用、扫描、重定位和限制 | 当前功能与使用边界 |
| [04 技术架构与 CLI](./04-architecture-and-cli.md) | Electron、SQLite、备份、命令行和更新 | 当前实现 |
| [05 页面与模块](./05-modules-spec.md) | 工作台、事项、人员、资料、分析和报告的页面职责及联动 | 当前功能说明 |
| [06 路线图与验收](./06-roadmap-and-acceptance.md) | 已具备的能力、待完善事项与回归检查 | 状态和验收清单 |
| [07 团队协作远期规划](./07-team-collaboration-future.md) | 中心服务端、权限与本地/共享数据边界 | 仅规划，当前不实施 |

## 当前技术栈

- **桌面与界面**：Electron、Vue 3、TypeScript、Pinia、Reka UI、Lucide、项目内 CSS。
- **图表**：Highcharts；[许可条款](https://www.highcharts.com/license)独立于项目自身许可。
- **存储**：Electron 主进程使用 `node:sqlite` 读写 `pmbook.db`；示例工作区使用独立数据库。纯浏览器预览使用 `localStorage`。
- **CLI**：[`scripts/pmbook-cli.mjs`](../scripts/pmbook-cli.mjs) 直接读写同一 SQLite 数据格式。GUI 与 CLI 有各自的命令实现，不能假定所有业务规则已经抽成唯一服务。
- **构建与校验**：pnpm、Vite、TypeScript、ESLint 和 Node 测试。具体依赖版本以 [`package.json`](../package.json) 与锁文件为准。

## 文档约定

本文档保留产品设计目标；遇到当前能力、拟议功能和远期架构时，以各章节标注为准。新功能上线或交互改变后，应同步修改相应页面说明、数据口径和截图，避免把设想写成已经实现。文档中的项目和人员示例不代表真实业务状态。
