# 06 · 分阶段路线图与端到端验收清单（Roadmap & Acceptance Checklist）

> 返回 [文档总览](./README.md) · 前置阅读：[技术架构与同源 CLI](./04-architecture-and-cli.md) · [十大 UI 模块功能规格](./05-modules-spec.md) · 远期规划：[团队协作与中心服务端规划](./07-team-collaboration-future.md)

---

## 1. 分阶段交付路线图（Phased Delivery Roadmap）

### Phase 1：本地工作台底座与全模块闭环（Local Workbench Foundation）— 已完成
**目标**：完成单人本地优先多项目 OS 的完整桌面骨架、核心领域模型、十大 UI 模块交互闭环与 Electron 安全隔离。
- **核心交付**：
  - [x] Electron 45 + Vue 3.5 + TypeScript 5.9 + Vite 8 + Pinia + Reka UI + 原生高精度 CSS Design Tokens（`src/style.css`）工程底座与安全沙箱边界（`contextIsolation: true`、`sandbox: true`、`nodeIntegration: false`、`isMainFrame` IPC 鉴权）；
  - [x] 3 大核心对象（`Project`、`Person`、`WorkItem`）+ 9 态状态机（严分 `已搁置` / `已终止` 及强制终止原因）+ 4 个独立时间字段 + 多人参与/分工（`participantIds[]`、`assignments[]`）；
  - [x] 多标签工作区、左侧可折叠聚焦 RAIL、右侧可调宽检查器抽屉、`⌃Space` 全局速记、`⌘K` 命令面板、浅/深色双主题与通知历史；
  - [x] 13 个生命周期目录、17 类软件验收交付物矩阵、双向收/付款合同与任意多批次/多份发票/真实流水管理（零虚假预设节点）；
  - [x] 跨平台窗口自适应与系统托盘常驻（macOS Dock / Windows Taskbar / Linux 适配）。

### Phase 2：SQLite 存储引擎、真实文件系统重定位与日常实战闭环（Storage & Filesystem Sync）— 主体已完成
**目标**：落地零原生依赖的本地 SQLite 数据库引擎、深度递归真实文件系统映射与重定位、以及日常会议/工时实战闭环。
- **核心交付**：
  - [x] **内置 `node:sqlite` 持久化引擎（[`electron/db.ts`](../electron/db.ts)）**：生产库 `pmbook.db`（WAL 模式 + `foreign_keys` + `busy_timeout`）、单调不复用 ID 序列、每日 `VACUUM INTO` 自动备份（滚动保留 14 天）、手动导出备份、自定义数据库目录迁移与**物理隔离的示例工作区（`pmbook-sample.db`）**；
  - [x] **旧版 JSON 安全迁移**：首次启动自动检测 `pmbook-workspace.json`，先留存带时间戳 `.bak` 备份再事务导入 SQLite；
  - [x] **深度递归真实文件系统映射与重定位（[`electron/filesystem.ts`](../electron/filesystem.ts)）**：接入原生目录/文件选择对话框、深度递归扫描（跳过软链接与隐藏目录）、只读 64KB 快速指纹 `sha256Prefix`（不写 EXIF、不建软链接）、整项目根目录批量重定位与人工确认候选面板、子目录改名批量映射、真实磁盘移动/重命名、严格分离「移除关联」与「移至系统回收站（二次确认）」以及 `fs.watch` 目录变更监听；
  - [x] **诚实工时与周报快照冻结**：支持任意日期、任意成员（`personId ≠ recorderId`）、可空工时与事后编辑/删除；严格按 ISO 自然周统计并按汇总原始工时除以可配置 `hoursPerDay` 计算人天（消除累加舍入误差）；完整冻结周报快照明细；
  - [ ] 会议录音本地播放条、富文本纪要编辑器与外部语音转写导入管线；
  - [ ] 周报/月报多格式导出引擎（一键导出标准 Markdown 文件 / Excel `.xlsx` 工时汇总表及多周快照对比）。

### Phase 3：统一同源 CLI 自动化与本地 AI 记忆深化（Same-Core CLI & Local AI Memory）— 进行中
**目标**：让沉淀数月的跨项目记录真正变成“随时可问、可脚本自动化巡检与写入”的个人第二大脑。
- **核心交付**：
  - [x] **统一同源本地 CLI（[`scripts/pmbook-cli.mjs`](../scripts/pmbook-cli.mjs)）**：通过 `pnpm run pmbook -- <domain> <action>` 直接基于 `node:sqlite` 对 `pmbook.db` 执行全量 **查询 + 写入** 命令（`projects`/`people`/`items`/`meetings`/`worklogs`/`resources`/`reports`），并由主进程监听数据库外部写入触发桌面端实时刷新；
  - [x] **应用内 CLI 抽屉 & 本地规则 AI 助手**：内置溯源引用点击跳转与“只建议、不越权（Suggest-Only）”硬边界；
  - [ ] SQLite FTS5 全文索引与可选本地向量混合检索（完全离线或脱敏私有化模型网关下的深度跨项目问答）；
  - [ ] 会议转写文本结构化候选抽取插件（严格维持人工确认后入库红线）；
  - [ ] 定时巡检脚本模板（macOS LaunchAgent / cron 每日晨间停滞提醒与周五周报草稿生成）。

### Phase 4：未来远期演进 —— 团队协作与中心化服务端（Long-Term Future，不在当前个人版实施范围）
**目标**：在不破坏个人版离线本地优先体验的前提下，为未来可能的团队多角色协同明确架构边界与迁移前提。
- **核心规划（详见 [07 · 团队协作与中心化服务端演进规划](./07-team-collaboration-future.md)）**：
  - [ ] 中心化协作服务端（PostgreSQL + 受控对象存储 + 增量同步协议），**严禁**通过网络共享盘多端直接共用 SQLite；
  - [ ] 基于既有 `Person ≠ User` 与 `personId ≠ recorderId` 模型平滑叠加 RBAC 鉴权、成员自报/PM 代录协同与高敏合同/私人速记隔离边界；
  - [ ] 个人跨设备加密同步与受控只读汇报视图导出。

---

## 2. 端到端验收核对表（End-to-End Acceptance Checklist）

在进行版本发布或回归测试前，必须逐项通过以下端到端验收标准：

### A. 工程、安全与持久化基线（Engineering, Security & SQLite）
- [ ] **类型检查通过**：运行 `pnpm run typecheck`（`vue-tsc --noEmit -p tsconfig.json` + `tsc --noEmit -p tsconfig.electron.json`）返回退出码 `0`。
- [ ] **构建与单元测试通过**：运行 `pnpm run build` 与 `pnpm test` 全部用例通过。
- [ ] **Electron 安全隔离有效**：`electron/main.ts` 中 `contextIsolation: true`、`nodeIntegration: false`、`sandbox: true` 且 `setWindowOpenHandler` 拒绝非法弹窗；所有 IPC handler 均执行 `isMainFrame(event)` 校验。
- [ ] **SQLite WAL、备份与双库隔离**：生产库 `pmbook.db` 启用 WAL 与每日自动备份；切换至示例工作区仅读写 `pmbook-sample.db`，切回后真实生产数据完好无损；旧版 JSON 迁移先生成 `.bak` 再导入。
- [ ] **窗口与托盘行为正确**：关闭主窗口后收起至系统托盘/菜单栏并可重新唤醒；macOS Dock / Windows Taskbar 开关更改后立即生效并持久保存。

### B. 低负担录入与工作流（Low-Friction Capture & Workflow）
- [ ] **全局速记闭环**：在任意页面按 `⌃Space` 呼出速记窗，输入 `#项目名 @人员 内容` 并提交，信号立即落入「信息收件箱」。
- [ ] **收件箱三选一分拣**：同一批信号可分别测试“转为正式事项（`待确认` + 保留来源）”、“追加至已有事项时间线”及“归档丢弃”，原信号正确清除。
- [ ] **一句话建单**：在「滚动事项 RAIL」顶部输入标题并回车，直接创建 `WorkItem` 并打开右侧抽屉，无阻断式大表单弹窗。
- [ ] **非侵入 `@person`**：标记任何内部或外部人员后，人员池计数同步更新，不触发任何外部消息发送。

### C. 核心领域规则（Domain Rules & Traceability）
- [ ] **`已搁置` vs `已终止` 严格隔离**：
  - 转为 `已搁置` 无需弹窗，保留 `nextFollowUpAt` 用于周期回顾；
  - 转为 `已终止` **强制弹窗输入终止原因**，留空不可提交；确认后写入 `terminationReason`、清空 `nextFollowUpAt`、并在 `activities[]` 追加不可变 `terminated` 记录。
- [ ] **4 个独立时间与停滞检测**：模糊精度 `raisedPrecision: 'month' | 'unknown'` 正常显示；`lastMovedAt >= 14 天` 且非终态的事项在指挥中心与事项列表中高亮停滞天数。
- [ ] **跨项目关联可见**：主属 `P-002` 且 `relatedProjectIds` 包含 `P-001` 的事项，在切换到 `P-001` 项目视角时正确展示并标注来源。
- [ ] **会议纪要确认机制**：未确认的 `MeetingCandidate` 不会污染正式台账；逐条确认后按 `new` 或 `append` 模式写入正式事项并保留 `会议原文` 溯源。

### D. 本地资料重定位、双向合同与工时（Files, Contracts & Worklogs）
- [ ] **整目录批量重定位 & 子目录改名映射**：项目本地文件夹整体移动后，点击「重新定位根目录」能按相对路径自动批量修复；存在重命名或歧义项时展示在「批量重定位待确认项」面板供人工一键确认；「子目录改名批量映射」可按前缀批量更新路径并保留原 `FileID`。
- [ ] **真实磁盘移动/重命名与删除安全隔离**：在文件列表执行「移动/重命名」同步移动硬盘文件与更新数据库路径；点击「移除关联」仅删数据库引用绝不删硬盘文件；点击「移至回收站」需二次确认并将真实文件移入操作系统回收站。
- [ ] **99-未归档与 17 项验收矩阵**：保留「归档至 06」一键归档能力，17 类软件验收交付物缺口/就绪状态实时联动。
- [ ] **双向合同、多批次与多份发票**：可切换创建「收款合同」或「付款合同」并清晰显示方向徽章；新建合同不预设假分期或假回单；支持任意「+ 新增批次」（金额可留空显示「未填写」）、添加触发条件/申请材料/额外材料、关联多份发票文件及逐笔登记实际收/付款流水；无流水时诚实显示「暂无实付/实收流水」。
- [ ] **工时准确口径与快照冻结**：支持任意日期、任意人员、可空工时录入与修订；周汇总严格限定当前 ISO 自然周且按原始工时之和除以 `hoursPerDay` 折算人天；冻结快照后新增工时不影响历史冻结记录。

### E. AI 边界与同源 CLI（AI Guardrails & Same-Core CLI）
- [ ] **AI 只建议不越权**：在 AI 记忆面板提问返回带可点击 `AiCitation` 的回答，全过程不擅自修改任何数据状态。
- [ ] **同源 CLI 查询与写入闭环**：通过 `pnpm run pmbook -- ...` 执行查询命令（`items stale`、`resources inventory`、`people load`、`reports preview`）与写入命令（`items create`、`items progress`、`items status`、`worklogs add`），输出与 GUI 实时统计口径一致，且外部 CLI 写入后桌面端自动感知刷新。
