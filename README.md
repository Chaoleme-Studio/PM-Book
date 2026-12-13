# PM Book

**Project Manager Book** 是一个面向项目经理及管理者的本地优先工作台。一个人可以在这里管理多个项目、共享人员、长期事项、会议、工时与本地项目资料。

项目使用 Electron、Vue 3、TypeScript、Pinia、SQLite 和 Highcharts 构建。当前以单人使用及代为记录为主；团队协作服务端属于[远期规划](./docs/07-team-collaboration-future.md)。

## 界面预览

以下截图来自独立示例工作区，项目、人员与工作内容均为演示数据。

![多项目指挥中心](./public/screenshots/cockpit.png)

| 事项台账与详情 | 合同多级功能模块树 |
| --- | --- |
| ![事项台账与详情](./public/screenshots/items.png) | ![合同多级功能模块树](./public/screenshots/contracts.png) |

| 信息收件箱与速记梳理 | 工作与工时 |
| --- | --- |
| ![信息收件箱与速记梳理](./public/screenshots/inbox.png) | ![工作与工时](./public/screenshots/worklogs.png) |

| 项目与人员多维分析 | 个人日历 |
| --- | --- |
| ![项目与人员多维分析](./public/screenshots/analytics.png) | ![个人日历](./public/screenshots/calendar.png) |

## 能做什么

- **合同与功能模块**：记录合同、多级功能模块清单（支持无限层级、XLSX / CSV 导入导出与批量粘贴、合同内/合同外标记，可从功能模块直接创建需求与任务）、条款、分期条件与收付款流水。
- **需求与任务**：围绕「需求」与「任务」组织；需求支持多级拆解，专项可通过需求名称组织，任务可以独立存在。普通任务可转为需求；需求须先处理下级事项才能转为任务，转换保留原有记录。截止时间与风险标记可按需设置。
- **周期任务与会议**：每周或每月重复的工作可新建为周期任务，支持选填结束日期；周期任务和周期会议在需求与任务页收纳于折叠组，普通需求、任务可按需置顶。日历按选中周列出固定事项，周期任务可选在日期格显示单日标记；会议按实际日程显示、可单次改期或标记不开。完成情况按期记录。
- **推进、本地资料与 `@人员`**：推进记录支持粘贴截图、拖拽文件并按合同功能模块按需创建本地工作目录，单次推进与附件独立关联；在任务中 `@人员` 会加入同一任务的参与人，负责人独立指定。历史个人待办及状态仍可查看。
- **工作工时与多级去重统计**：新记录关联已有需求、任务或会议，支持按人代填、任意日期补录与功能模块归属；历史未关联或对象已删除的记录保留。工时向上汇总至父需求与功能模块树，合同内外与是否关联模块是不同维度。
- **自由报告与周期统计**：日报、周报、月报及其他报告可像笔记一样自由编辑并继续修改；旧快照的原文和来源保留。周期统计可生成可编辑报告，实际工时与计划/预填工时分开列示。
- **里程碑与日历**：保留项目及合同整体节点，另可查看、筛选合同功能模块时间轴；日历可按日期新建会议、需求或任务，并以跨周条显示事项排期。会议可按日、周、月重复，本地显示，不发送系统提醒。
- **命令行与更新**：通过本地 CLI 查询、转换和更新数据；在设置中免登录检查 GitHub Release `update.json` 更新。

当前 AI 抽屉是**本地规则检索**，尚未接入大模型；会议逐字稿可以手工录入，自动转写仍为预留能力。全局搜索暂不检索 Office/PDF 文件正文。具体能力边界与远期规划见[路线图](./docs/06-roadmap-and-acceptance.md)。

## 开始使用

需要 Node.js 24 和 pnpm；仓库通过 `packageManager` 指定 pnpm 版本。

```bash
pnpm install
pnpm run electron:install
pnpm run dev                 # Vue 热更新；Electron 主进程修改后自动重启
```

其他常用命令：

```bash
pnpm run dev:web             # 浏览器预览，使用独立 localStorage
pnpm run lint
pnpm run build               # 类型检查、前端及 Electron 构建
pnpm test
pnpm run start               # 构建后启动桌面应用
pnpm run pack                # 当前平台的便携包，输出至 build/release/
```

桌面开发模式只监听本机。主进程重启前会等待已提交的工作区保存；尚未提交的表单内容可能在重启或页面刷新时丢失。

## 数据存放在哪里

桌面端与 CLI 默认将业务数据库和配置存于用户主目录下的 `.pmbook` 目录（macOS / Linux 为 `~/.pmbook`，Windows 为 `%USERPROFILE%\\.pmbook`），包含主数据库 `pmbook.db`、配置文件 `config.json`、每日自动备份 `backups/`、表单草稿 `drafts/` 与日志 `logs/`。开发版与正式版共用 `electron/` 作为 Electron 配置和会话目录。首次迁移可识别的旧数据库时先备份、校验并保留旧文件；遇到候选不明确或迁移失败会提示处理。实际数据库路径以应用设置页显示为准，也可自定义数据库目录。旧 Chromium 会话不会自动迁移，原目录保留；仅存在旧 localStorage 的草稿不会自动显示，已写入 `drafts/` 的草稿仍保留。

示例工作区使用独立的 `pmbook-sample.db`。新建示例包含功能模块节点、按创建当天生成的跨天排期及会议日程；已有示例库不会自动覆盖，可在示例模式的设置页显式补充，原示例项目和模块不匹配时会阻止添加。浏览器预览不连接桌面 SQLite，而使用浏览器的 `localStorage`。

设置页提供数据库备份；**数据库备份不包含项目目录中的原始文件**，原始文件需要单独备份。文件映射默认保存路径和关联信息；在应用中执行移动、重命名或移至回收站时，会操作磁盘上的实际文件。

## 本地 CLI

```bash
pnpm run pmbook -- help
pnpm run pmbook -- db path --json
pnpm run pmbook -- items stale --days 14 --json
pnpm run pmbook -- worklogs list --data "/path/to/pmbook.db" --json
```

Agent 可以使用 CLI 读取或写入本地工作库。存在多个候选库时，写入命令要求使用 `--data` 或 `PMBOOK_DATA` 明确指定目标。日常操作步骤与完整 CLI 命令示例请见 **[软件与 CLI 使用手册](./docs/user-guide.md)**；架构与实现边界见 [技术架构与 CLI](./docs/04-architecture-and-cli.md)。界面内的 CLI 抽屉是只读快捷查询面板，完整命令在系统终端执行。

外部 Agent 可通过 `reports list`、`reports get`、`reports create` 和 `reports update` 读写报告；更新前需读取报告的 `version`，并通过 `--if-version` 提交。版本不符时 CLI 拒绝覆盖，需重新读取并合并。

## Linux 桌面入口

便携包解压后，可运行包内 `./pmbook-install-desktop` 为当前用户安装应用菜单入口；移动便携包后再次运行以更新路径。开发版可用 `pnpm run linux:install-desktop:dev` 安装独立入口。

## 发布与更新

普通推送不会触发 Release 工作流。发布 `v` 或 `V` 开头的版本 Release 时，GitHub Actions 构建 macOS arm64、Windows x64、Linux x64 和 Linux arm64 便携包，并附上校验文件与 `update.json`。设置页的检查更新免登录直接校验公开的 `update.json` 发布**元数据**（遇到 GitHub API 限流时自动回退直连拉取公开清单），不会自动下载安装包；下载后的文件需另行核对哈希。macOS 包目前为临时签名，未经过 Apple 公证。

## 文档与许可

- **[软件与 CLI 使用手册](./docs/user-guide.md)** · [文档索引](./docs/README.md) · [产品需求](./docs/01-product-prd.md) · [模块与交互](./docs/05-modules-spec.md) · [本地资料](./docs/03-local-filesystem-spec.md)
- 本项目采用 [Apache-2.0](./LICENSE)；第三方依赖遵循各自许可。Highcharts 有独立许可条款，请根据实际用途核对 [Highcharts 许可](https://www.highcharts.com/license)及其[终端用户许可](https://www.highcharts.com/license-eula)。

## 社区

[LINUX DO](https://linux.do/)
