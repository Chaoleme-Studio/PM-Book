# PM Book（Project Manager Book）项目文档总览

> **单人本地优先 · 多项目个人工作操作系统（Local-First Multi-Project Desktop OS）**
> 面向同时掌管数十个项目（48+）的项目经理、项目负责人与分管主管，以“低负担录入、全链路溯源、磁盘原位映射、同源 CLI/AI 协同”为核心设计原则。

---

## 1. 执行摘要（Executive Overview）

**PM Book** 是一款基于本地磁盘与桌面客户端构建的多项目管理工作台。它既不是“个人轻量待办清单（Todo App）”，也不是“需要全员上云同步的重量级企业 PM SaaS”，而是**项目经理个人的本地多项目操作中枢**：

- **多视角统筹**：一套本地核心数据同时支持 **全局视角、项目视角、人员视角、事项视角、个人视角、溯源视角** 六大管理视图。
- **极简三元内核**：围绕 `Project（项目）`、`Person（全局共享人员池）`、`WorkItem（滚动工作事项）` 三个核心对象构建全业务网络，避免过早复杂化。
- **信息到事项的三层漏斗**：`SignalCapture（随手速记/外部信号） -> WorkItem（正式事项） -> ActionItem（轻量行动清单）`，既允许碎片信息先落袋，又保证正式台账干净有序。
- **硬盘即文件库**：本地硬盘存放真实文件（不拷贝、不上传 NAS/对象存储），PM Book 仅维护目录映射、FileID 标识、17 类软件验收交付物对表与事项/合同业务关联。
- **GUI 与 CLI 同源**：桌面图形界面与本地命令行（`cli/pmbook.mjs`）共用同一套本地数据契约与分析核心，支持自动化盘点、停滞审计与周报草稿生成。
- **AI 建议边界清晰**：AI 仅作为“本地项目记忆检索与建议助手”，所有回答附带可点击溯源引用，绝不擅自修改状态、终止事项或编造工时。

---

## 2. 技术栈概览

| 层次 | 选型与版本 | 职责说明 |
| :--- | :--- | :--- |
| 包管理 | **pnpm** (`12.16.1`) | 统一工作区依赖管理与构建脚本调度 |
| 桌面容器 | **Electron** (`45.3.4`) | 跨平台桌面窗口、系统托盘、IPC 安全边界与本地文件系统桥接 |
| 前端框架 | **Vue 3** (`3.5.47`) + **TypeScript** (`5.9.3`) | `<script setup lang="ts">` 组合式 API 与全链路强类型约束 |
| 构建工具 | **Vite** (`8.0.0`) + `vue-tsc` | 极速模块打包与静态类型校验 |
| 样式体系 | **Tailwind CSS v4** (`@tailwindcss/vite`) + CSS Design Tokens | 浅色/深色双主题、高密度台账排版、等宽数字对齐（`.tabular`） |
| 状态管理 | **Pinia** (`4.1.0`) | 集中式响应式业务状态与防抖持久化引擎 |
| 无障碍原语 & 图标 | **Reka UI** (`2.12.0`) + **Lucide** (`lucide-vue-next`) | 对话框、下拉菜单、标签页等基础交互原语与统一线性图标 |
| 本地持久化（当前 -> 演进） | **Electron userData JSON**（`localStorage` 降级） -> **SQLite + Drizzle ORM** | 当前实现零依赖本地 JSON 快照持久化；架构预留 SQLite/Drizzle 演进路径 |

---

## 3. 文档目录索引

| 编号 | 文档 | 核心内容摘要 | 适用读者 |
| :--- | :--- | :--- | :--- |
| 01 | [产品定位与 PRD 规范](./01-product-prd.md) | 解释“单人本地优先 ≠ 个人待办”、六大管理视角、三大核心对象、低负担录入原则、多标签桌面 UX 规范与 AI 边界 | 产品、设计、前端、测试 |
| 02 | [领域模型与数据结构](./02-domain-and-data-model.md) | 信号→事项→行动三层模型、9 种状态（严分 `已搁置` vs `已终止`）、4 个独立时间字段、`sources[]` 溯源、跨项目关联、共享人员池、合同四分区付款、不可变日志、冻结快照及 SQLite/Drizzle 演进 Schema | 架构师、全栈研发、数据建模 |
| 03 | [本地文件系统映射规范](./03-local-filesystem-spec.md) | “硬盘放真实文件，PM Book 管业务关系”、13 个标准生命周期目录、17 类软件验收交付物全量映射表、稳定 FileID 机制、Electron IPC 扫描与打开、Chokidar 增量监控与失联重连流程 | Electron 研发、交付实施、PM |
| 04 | [技术架构与同源 CLI](./04-architecture-and-cli.md) | Electron 主进程/预加载/渲染进程安全边界（`contextIsolation`/`sandbox`）、Pinia 与存储分层、GUI 与 `cli/pmbook.mjs` 同源架构、CLI 命令清单、JSON -> SQLite 迁移策略与隐私优先 AI 接入边界 | 桌面端研发、CLI/自动化开发 |
| 05 | [十大 UI 模块功能规格](./05-modules-spec.md) | 指挥中心、项目组合（48+）、信息收件箱、滚动事项 RAIL & 右侧抽屉、会议与纪要、共享人员池、Directory Opus 三栏本地资料映射、合同条款与四分区付款、工时与快照、AI 记忆/CLI/设置 | 前端研发、UI/UX、QA |
| 06 | [分阶段路线图与验收清单](./06-roadmap-and-acceptance.md) | Phase 1 本地工作台 -> Phase 2 会议与工时闭环 -> Phase 3 AI 记忆与 CLI 自动化 -> Phase 4 企业级多端协同演进规划，及端到端验收核对表 | 项目负责人、QA、交付验收 |

---

## 4. 代码仓库核心文件速查

- **类型定义**：[`src/types/pmbook.ts`](../src/types/pmbook.ts) —— 全部核心实体、状态、时间字段、文件引用、合同与工作台状态类型
- **种子数据与枚举规范**：[`src/data/seed.ts`](../src/data/seed.ts) —— 9 种状态定义、13 个生命周期目录、17 类验收清单、48 个项目及跨项目演示数据
- **状态与业务核心**：[`src/stores/pmbook.ts`](../src/stores/pmbook.ts) —— Pinia Store、多标签路由、事项流转、收件箱归并、本地文件映射与同源 CLI 运行器
- **Electron 主进程与安全边界**：[`electron/main.ts`](../electron/main.ts)、[`electron/preload.ts`](../electron/preload.ts)、[`electron/settings.ts`](../electron/settings.ts) —— 沙箱窗口、托盘常驻、平台自适应与安全 `window.desktop` 桥接
- **工程脚本**：[`package.json`](../package.json) —— `pnpm run typecheck`、`pnpm run build`、`pnpm test`、`pnpm run pack`

---

## 5. 文档约定

1. 本文档集严格区分 **当前已实现能力（Implemented in v0.1）** 与 **目标演进能力（Target / Roadmap）**，涉及 Schema 迁移或高级监听机制处均会显式标注。
2. 所有跨文档链接均使用相对路径（如 `./02-domain-and-data-model.md`），可直接于 GitHub、IDE 或本地 Markdown 阅读器中跳转。
