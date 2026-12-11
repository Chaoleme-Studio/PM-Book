# 04 · 技术架构与 CLI

> 返回 [文档总览](./README.md) · 前置阅读：[本地文件系统映射规范](./03-local-filesystem-spec.md) · 下一篇：[十大 UI 模块功能规格](./05-modules-spec.md) · 远期规划：[团队协作与中心服务端规划](./07-team-collaboration-future.md)

---

## 1. 总体技术架构

PM Book 使用 Electron、Vue、Pinia 和本地 SQLite。桌面端与独立 CLI 共用同一个数据库，合同归属、工时归集、周期规则、报告项目归属和事项状态流转等业务逻辑已进入共享核心；业务表的常规读取和行写入使用共享 Drizzle 仓储。日常写入仍有全量工作区快照和三方合并，尚未全部改为记录级事务。

```text
┌─────────────────────────────────────────────────────────────────────────────┐
│                          Renderer Process (Sandbox)                         │
│  Vue 3.5 + TypeScript 5.9 + Vite 8 + Pinia 3 + Reka UI + 原生 CSS Tokens    │
│  • 业务页面 / 多标签页 / 右侧检查器 / ⌘K / 窗口内速记 / 浅色与暗黑主题       │
│  • 仅通过 window.desktop (Typed Bridge) 与主进程通信，严禁直接访问 Node API   │
└───────────────────────────────────────┬─────────────────────────────────────┘
                                        │ contextBridge (IPC Invoke / Events)
┌───────────────────────────────────────▼─────────────────────────────────────┐
│                       Preload Script (electron/preload.ts)                  │
│  • process.isMainFrame 校验后暴露强类型白名单 API 到 window.desktop           │
└───────────────────────────────────────┬─────────────────────────────────────┘
                                        │ ipcMain.handle (isMainFrame 校验)
┌───────────────────────────────────────▼─────────────────────────────────────┐
│                        Main Process (electron/main.ts)                      │
│  • 窗口生命周期 & 系统托盘 (macOS Dock / Win Taskbar / Linux WorkArea)       │
│  • SQLite 存储引擎 (electron/db.ts -> node:sqlite, WAL, 每日自动备份)        │
│  • 深度递归文件系统映射 & 批量重定位 (electron/filesystem.ts + fs.watch)     │
│  • 监听 pmbook.db 外部变更，自动通知前端实时刷新 (workspace:external-change)  │
└───────────────────────────────────────┬─────────────────────────────────────┘
                                        │ 共用同一本地 SQLite 数据库 (pmbook.db)
┌───────────────────────────────────────▼─────────────────────────────────────┐
│                  Local CLI (scripts/pmbook-cli.mjs)                         │
│  • 终端执行 pnpm run pmbook -- <domain> <action> 直接查询与写入 pmbook.db    │
│  • 共享数据库、部分业务规则及人员仓储；其余规则仍待迁移                     │
└─────────────────────────────────────────────────────────────────────────────┘
```

---

## 2. Electron 主进程 / 预加载 / 渲染进程安全边界

遵循 Electron 安全最佳实践，核心实现见 [`electron/main.ts`](../electron/main.ts) 与 [`electron/preload.ts`](../electron/preload.ts)：

1. **沙箱与隔离配置（`BrowserWindow.webPreferences`）**
   - `contextIsolation: true`：隔离预加载脚本上下文与渲染进程页面环境。
   - `nodeIntegration: false`：渲染进程严禁直接访问 `require`、`fs`、`child_process` 或 `node:sqlite`。
   - `sandbox: true`：渲染进程运行于操作系统级沙箱内。
2. **导航与弹窗阻断**
   - `win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))` 拒绝未授权弹窗。
   - `win.webContents.on('will-navigate', (event) => event.preventDefault())` 阻止页面跳转至非预期地址。
3. **主帧 IPC 鉴权（`isMainFrame`）**
   - 所有 `ipcMain.handle` 均先调用 `isMainFrame(event)` 校验调用方确为当前主窗口 `mainFrame`。
   - `electron/preload.ts` 在 `if (process.isMainFrame)` 保护下才暴露 `window.desktop`。
4. **跨平台窗口与系统设置（[`electron/settings.ts`](../electron/settings.ts)）**
   - 默认数据目录为 `~/.pmbook`（Windows 为 `%USERPROFILE%\.pmbook`）；可迁移完整数据目录或切换到已有目录。用户主目录中的 `.pmbook-location.json` 保存当前目录的位置，`PMBOOK_HOME` 环境变量可为进程单独指定目录。
   - 完整迁移复制并校验数据库、备份、草稿、全局媒体和设置；设置页可选择目标并重启，CLI 须在退出应用后执行。迁移后原目录保留以供核对。单独的数据库目录 `dbDir` 和各项目的资料目录仍可分别调整。
   - 数据库目录迁移有日志和中断恢复；目录不可用、来源不一致或校验失败时阻断并提示。当前版本不自动发现或转换旧格式数据库。
   - 开发版与正式版的 Electron `userData` / `sessionData` 和 Chromium 配置位于当前数据目录的 `electron` 子目录；表单草稿位于该目录的 `drafts` 子目录。
   - macOS 支持 `showDock`（动态切换 `regular` / `accessory`）；Windows 支持 `showTaskbar`（`setSkipTaskbar`）；关闭窗口支持最小化至系统托盘 / macOS 菜单栏。

---

## 3. 前端工程栈与状态设计

- **Vue 3.5 (`<script setup lang="ts">`) + TypeScript 5.9 + Vite 8**：`pnpm run typecheck` 同时执行 `vue-tsc --noEmit -p tsconfig.json` 与 `tsc --noEmit -p tsconfig.electron.json`，保证渲染层与主进程全量零类型错误。
- **原生高精度样式体系（[`src/style.css`](../src/style.css)）**：
  - 不依赖 Tailwind CSS 运行时，完全基于原生 CSS 变量 Design Tokens 管理浅色/深色双主题（`--bg-surface`、`--bg-surface-2`、`--border-hairline`、`--text-primary`、`--text-muted`、`--accent`、`--ok`、`--warn`、`--danger`）；
  - 统一工作台原语：`.panel-card`、`.dense-table`、`.opus-layout`、`.payment-stage-card`、`.btn-primary` / `.btn-secondary` / `.btn-ghost`、`.pill`、`.seg-group` 与等宽数字 `.tabular` / `.mono`。
- **Reka UI + Lucide Icons**：使用 `reka-ui` 与 `lucide-vue-next` 提供一致的桌面端交互与线性图标。
- **Pinia Store（[`src/stores/pmbook.ts`](../src/stores/pmbook.ts)）**：
  - 所有业务变更经由语义化 Action 驱动，并以 **120ms 防抖 `persist()`** 调度保存。桌面端对进行中的保存排队，并处理外部写入后的三方合并及本地后续修改；保存失败时在界面暴露 `saveError`。
  - **严格生产 / 示例双库隔离**：生产数据读写 `pmbook.db`，示例体验模式读写完全独立的 `pmbook-sample.db`，进入或重置示例绝不覆盖真实业务数据。
  - **开发浏览器预览**：`pnpm dev:web` 使用独立的预览存储；正式构建在桌面数据库不可用时阻止工作区读写，不回退到浏览器存储。草稿缓存独立处理。

---

## 4. 本地 SQLite 持久化引擎（已实现：`electron/db.ts`）

现役连接使用 Node/Electron 内置 **`node:sqlite`（`DatabaseSync`）**。业务表通过共享 Drizzle 仓储参与调用方的同一连接和事务；当前使用同步适配器对接稳定版 Drizzle，不依赖 `better-sqlite3` 原生模块。

当前工作区保存仍接收完整快照并进行并发合并，但事务只对实际增删改或排序发生变化的业务行执行写入。读取工作区时，数据和修订号位于同一 SQLite 快照内。核心实体已采用关系表，部分检索与统计使用按需 SQL；报告快照和工作区配置等仍使用 JSON。数据库 Worker 和所有业务操作的记录级事务尚未完成。

### 4.1 数据库配置与表结构
- **并发与可靠性参数**：打开数据库时自动启用 `PRAGMA journal_mode = WAL;`、`PRAGMA foreign_keys = ON;` 与 `PRAGMA busy_timeout = 5000;`，提供本机多进程读取及等待写锁的基础；并发、失败与恢复仍需测试，不能保证永不锁库或永无冲突。
- **核心数据表**：`meta`、`projects`、`people`、`work_items`、`signals`、`meetings`、`files`、`contracts`、`worklogs`、`report_snapshots`、`notifications`、`notes`、`milestones`、`risks`，以及事项活动、会议参与人、合同模块和付款明细等关系表。FTS5 用于全文检索。
- **单调不复用内部 ID 序列**：实体前缀序列（`seq:P`、`seq:U`、`seq:WI`、`seq:MTG`、`seq:F`、`seq:CT`、`seq:SIG`、`seq:WL` 等）持久化存于 `meta` 表，删除或归档记录后不复用旧编号。旧 `payload` 表由数据库初始化入口拒绝。
- **版本基线与向前升级**：当前关系型结构以 `workspace_schema_v5` 为基线。低于该基线的数据库直接拒绝，不自动转换；已经是当前结构的数据库可以保留以前的版本记录。未来新增版本升级脚本在事务内执行，失败时回滚。只读 CLI 遇到待升级数据库会提示先升级。

### 4.2 自动备份与存储迁移
1. **每日自动快照备份（`runDailyBackupIfNeeded`）**：
   - 每天首次打开生产库时，通过 SQLite 原生 `VACUUM INTO` 生成一致性单文件备份至 `backups/pmbook-YYYY-MM-DD.db`，自动滚动保留最近 **14 天**。
   - 同时支持在设置页随时手动导出备份（`workspace:export-backup`）、重置前强制自动备份（`pmbook-before-reset-*.db`）以及一键迁移数据库存放目录（`workspace:migrate-db-dir`）。
2. **外部写入实时感知**：
   - 主进程使用 `fs.watch` 监听当前数据库目录；收到外部变化时，界面会按本地待保存状态刷新或合并。文件系统事件可能延迟或丢失，不能代替并发回归测试。

> **多端协同红线提示**：SQLite（尤其是 WAL 模式）仅限单机本地使用，**严禁**将 `pmbook.db` 放于 SMB / NAS / 网盘中供多人并发打开。未来团队协作的中心服务端规划详见 [07 · 团队协作与中心化服务端演进规划](./07-team-collaboration-future.md)。

---

## 5. 深度递归本地文件系统映射与重定位（已实现：`electron/filesystem.ts`）

PM Book 默认引用本地原文件，不把文件复制进数据库，也不创建软链接。主动执行移动、重命名或移至回收站时会操作真实文件：

1. **深度递归扫描（`scanProjectDirectory`）**：
   - 默认递归扫描项目根目录（`maxDepth = 8`、`maxFiles = 5000`），达到上限或遇到不可读取内容时报告扫描不完整；自动跳过隐藏文件（`.` 开头）、`node_modules`、`$RECYCLE.BIN` 及符号链接（`entry.isSymbolicLink()`，绝不追踪软链造成死循环）。
   - 记录 `relativePath`、顶层生命周期目录 `folder`、`sizeBytes`、`mtimeMs` 以及只读快速内容指纹 `sha256Prefix`（基于 `文件大小 + 前 64KB 内容` 计算的 16 位 SHA-256 摘要，纯只读不改动磁盘文件）。
2. **整项目根目录批量重定位（`batchRelocateProjectFiles`）**：
   - 当整个项目文件夹被移动或改名后，通过「重新定位根目录」选择新路径：
     - 优先按 `relativePath` 精确自动重映射（并校验 `sha256Prefix` 防止被同名异质文件冒充）；
     - 无法精确匹配的文件按“只读内容指纹 + 文件大小”及“同名文件”给出候选列表，展示在 **「批量重定位待确认项」** 面板中由人工一键确认关联（绝不静默误判）。
3. **子目录改名批量映射（`batchRelocateSubfolder`）**：
   - 当项目内某个子目录改名（如 `04 工作记录/一期` → `04 工作记录/二期`），可按相对路径前缀一键批量更新全部受影响文件的映射路径并保留原有 `FileID` 与业务引用。
4. **受控真实磁盘操作与安全分离**：
   - **移动 / 重命名（`moveOrRenameDiskFile`）**：支持在界面中直接将本地真实文件移动到其他生命周期目录或改名（跨分区自动降级复制+清理，且目标存在同名文件时拒绝静默覆盖），并同步更新 SQLite 中的路径。
   - **严格区分「移除关联」与「移至系统回收站」**：
     - 「移除关联（`unlinkFileRef`）」仅删除 PM Book 内的记录与事项引用，**永不触碰本地磁盘原文件**；
     - 「移至系统回收站（`shell.trashItem`）」需二次点击确认，将本地真实文件安全送入操作系统回收站并清除关联。
5. **实时目录变更监听（`watchProjectDirectory`）**：
   - 主进程尝试监听多个已绑定项目目录，变动后触发校验；跨平台行为及监听数量受到系统限制，手动扫描用于补漏。

---

## 6. 本地 CLI（`scripts/pmbook-cli.mjs`）

独立 CLI 入口 [`scripts/pmbook-cli.mjs`](../scripts/pmbook-cli.mjs) 可通过 `pnpm run pmbook -- <domain> <action>` 运行，与桌面端共享 `pmbook.db`，无需打开 GUI。`--data <path>` 可指定 SQLite 数据库，`--json` 可输出结构化结果；CLI 会拒绝将 JSON 文件作为数据库。已迁入 [`packages/core`](../packages/core) 的合同归属、层级统计、周期日期及活动规则由两端共同调用；尚未迁入的业务仍需检查两侧实现。

### 6.1 已实现查询命令（Query）

| 命令 | 说明 |
| :--- | :--- |
| `pmbook db path [--json]` | 查看数据库路径、来源、是否存在或存在多库歧义 |
| `pmbook config project-base [--root <现有目录>]` | 查看或设置本机项目文件夹的默认上级目录 |
| `pmbook projects list [--all] [--json]` | 列出活跃（或含已归档）项目及其本地根目录 |
| `pmbook people list [--all] [--json]` | 列出共享人员池成员；默认仅活跃项目成员，`--all` 包含停用和外部成员 |
| `pmbook people load [--all] [--json]` | 按 `hoursPerDay` 汇总本周（或全部历史）各成员已登记工时与折合人天 |
| `pmbook items list [--project P-001] [--json]` | 查询事项台账（自动包含跨项目关联事项） |
| `pmbook items stale [--days 14] [--json]` | 筛选非终态且超过指定天数未推进的活跃事项 |
| `pmbook contracts list [--project P-001] [--json]` | 查询合同 |
| `pmbook contracts modules --contract CT-001 [--json]` | 查询多级合同功能模块 |
| `pmbook milestones list [--project P-001] [--json]` | 查询项目和功能模块节点 |
| `pmbook todos list [--person U-01] [--status pending|done|all] [--json]` | 查询保留的历史个人提及待办 |
| `pmbook meetings list [--project P-001] [--json]` | 查询会议记录及每场未关闭遗留行动项数量 |
| `pmbook worklogs list [--from DATE] [--to DATE] [--project P-001] [--json]` | 查询指定日期区间与项目的工作记录 |
| `pmbook resources inventory [--project P-001] [--json]` | 盘点项目本地资料总数、正常/失联数与 `99-未归档` 滞留数 |
| `pmbook reports list [--project P-001] [--kind daily\|weekly\|monthly\|other] [--json]` | 查询报告及当前版本 |
| `pmbook reports get --id <报告ID> [--json]` | 读取报告正文、版本及保留的原始来源 |
| `pmbook reports preview [--json]` | 查看当前自然周统计预览，实际工时与计划/预填分开计算 |

### 6.2 已实现写入命令（Write）

| 命令 | 说明 |
| :--- | :--- |
| `pmbook db upgrade` | 将当前关系型数据库升级到本版结构 |
| `pmbook config move-home --root <空目录>` | 退出应用后迁移完整数据目录，原目录保留以供核对 |
| `pmbook config use-home --root <已有数据目录>` | 退出应用后切换已有数据目录，不合并工作区 |
| `pmbook projects create --name <名称> [--client <甲方>] [--root <目录>]` | 创建新项目（自动分配单调 `P-xxx` 编号） |
| `pmbook people create --name <姓名> [--dept <部门>]` | 向共享人员池新增成员（自动分配 `U-xx` 编号） |
| `pmbook items create --title <标题> [--project P-001] [--type 需求|任务] [--owner U-ME]` | 新建需求或任务并记录 CLI 来源 |
| `pmbook items create --title <标题> --frequency weekly\|monthly --start YYYY-MM-DD [--until YYYY-MM-DD] [--calendar true\|false]` | 新建周期任务并在折叠组中展示；每月遇到不足的日期时按月底安排 |
| `pmbook items update --id WI-001 [--pinned true\|false] [--frequency weekly\|monthly] [--start YYYY-MM-DD] [--until YYYY-MM-DD\|none] [--calendar true\|false]` | 设置置顶属性或修改已有周期任务的规则；普通事项可按置顶排序，周期任务始终位于周期组，结束日期可清除 |
| `pmbook items complete --id WI-001 --occurrence YYYY-MM-DD [--completed-at <时间>] [--note <说明>]` | 为周期任务指定期次记录或更新完成事实；未记录不推断为未完成 |
| `pmbook items update --id WI-001 [--summary <描述>] [--due YYYY-MM-DD]` | 更新事项，支持上级、合同模块、起止日期等字段 |
| `pmbook items convert --id WI-001 --to 需求|任务` | 转换类型；需求有下级时不能转为任务 |
| `pmbook items delete-preview --id WI-001 --json` | 查看删除影响、工作区标识与当前修订号 |
| `pmbook items delete --id WI-001 --workspace-uid <标识> --if-revision <修订号> --children keep\|delete --worklogs keep\|delete --confirm true` | 根据预览选择保留或删除下级和工作记录；版本变化时中止，实际文件与历史报告不删除 |
| `pmbook items progress --id <WI-001> --text <进展说明>` | 向指定事项追加推进记录并刷新 `lastMovedAt` |
| `pmbook items status --id <WI-001> --status <状态> [--reason <终止原因>]` | 变更事项状态；转为 `已终止` 时强制要求 `--reason` |
| `pmbook milestones create --project P-001 --title <标题> [--contract CT-001] [--module MOD-001]` | 新建整体或模块节点 |
| `pmbook todos done --id MTD-001` | 完成一条历史个人提及待办 |
| `pmbook reports create --title <标题> [--kind daily\|weekly\|monthly\|other] [--project P-001] [--content <文本>\|--content-file <路径>]` | 创建可继续编辑的报告 |
| `pmbook reports update --id <报告ID> --if-version <版本> [--title <标题>] [--kind daily\|weekly\|monthly\|other] [--project P-001\|none] [--content <文本>\|--content-file <路径>] [--tags <标签>]` | 按版本修改报告，`--project none` 清除项目归属 |
| `pmbook worklogs add --note <内容> --item WI-001 [--date YYYY-MM-DD] [--hours 2]` | 关联已有需求或任务登记；可改用 `--meeting MTG-001`，周期任务和会议均须加 `--occurrence YYYY-MM-DD` |
| `pmbook worklogs update --id <WL-001> [--item WI-001] [--meeting MTG-001] [--occurrence YYYY-MM-DD] [--hours 3] [--date YYYY-MM-DD] [--note <内容>]` | 修订或更换关联对象；历史未关联记录可继续编辑 |
| `pmbook meetings create --title <标题> [--date YYYY-MM-DD] [--time HH:mm] [--frequency daily\|weekly\|monthly] [--until YYYY-MM-DD] [--summary <摘要>] [--note <纪要>]` | 创建单次或周期会议，摘要、纪要和时间可留空；不指定时间时只保存日期 |
| `pmbook meetings update --id MTG-001 [--occurrence YYYY-MM-DD] [--date YYYY-MM-DD] [--time HH:mm\|none] [--frequency daily\|weekly\|monthly\|none] [--summary <摘要>]` | 修改系列或指定场次；场次日期使用原始日期，`--time none` 清除时间 |

任务标题、描述、推进和关联工作记录中的 `@人员` 将人员加入同一任务，不创建个人待办。CLI 对未知的完整 `@姓名` 在保存业务记录时创建临时人员；同名歧义须使用 `@姓名(U-ID)` 明确身份。会议纪要或笔记正文未转为事项前保留提及，未明确项目的会议可保持无项目。完整参数以 `pmbook help` 为准。

周期任务复用同一个任务、附件和工作记录；更改规则或结束日期不会删除已经保存的完成记录和工时。`--occurrence` 表示规则中的原始期次，历史已引用的期次仍可用于补录；工作记录日期可与期次不同。仅工时登记不会自动记录完成。日历固定事项按选中周展示，网格显示由 `--calendar` 控制。

报告正文保存在 `report_snapshots` 的独立可编辑字段中，旧快照的原文、明细和引用继续保留；从周期统计创建的报告同样保存当时的来源。`reports get --json` 返回 `version`；`reports update` 持有 SQLite 写锁时校验该版本，不匹配则拒绝写入。正文参数按纯文本整体替换，不传正文时保留现有富文本。桌面端与 CLI 并发修改同一字段时，保留冲突副本并提示用户核对。

创建快照时，只有结构化项目引用与工作明细一致且指向唯一项目，才保存该来源项目并参与筛选。明确设置的 `reportProjectId`（包括清空）始终优先，CLI 通过 `projectAssignment` 区分显式归属、来源项目与未指定。现有快照的来源在数据库向前升级时确定，原文、明细和引用保持不变。

---

## 7. 隐私优先的 AI 集成边界（Privacy-First AI Boundaries）

PM Book 对 AI 能力确立了明确的数据安全与权限红线：

1. **本地索引优先，最小化上下文暴露**：
   - 当前内置 AI 助手完全基于本地确定性检索运行，零网络上传；未来接入可选 LLM 或本地 FTS5/Embedding 检索时，严禁自动打包上传整个本地项目文件夹或全量数据库。
2. **强制溯源引用（Mandatory Citations）**：
   - AI 回答中的核心结论挂载可点击 `AiCitation`（`{ type: 'item' | 'file', id, label }`），支持一键打开右侧检查器原文核验。
3. **只建议、不越权（Suggest-Only Guardrail）**：
   - **内置 AI 抽屉没有写权限**：不能直接修改 `WorkItem.status`、不能执行 `confirmTerminateWorkItem`、不能写入 `Worklog`、不能移动或删除磁盘文件。外部 Agent 可按用户授权使用本地 CLI 读写工作库及报告，并遵守报告版本校验。

## 8. 更新检查

设置页默认免登录、免 Token 检查 GitHub Releases，支持 `ETag` 协商缓存，并在 GitHub REST API 触发匿名限流（HTTP 403/429）时通过公开 `releases.atom` 与静态下载直链校验 `update.json` 元数据；缺少清单的 Release 不作为可用更新。预发布版本可在设置中开启。主进程不会读取系统通用 `GITHUB_TOKEN`，避免其他仓库或过期的开发环境变量干扰公开更新检查。检查过程不自动下载或安装应用，浏览器下载后仍需自行校验文件哈希。
