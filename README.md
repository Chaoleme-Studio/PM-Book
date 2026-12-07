# PM Book

**Project Manager Book** 是一个面向项目经理及管理者的本地优先工作台。一个人可以在这里管理多个项目、共享人员、长期事项、会议、工时与本地项目资料。

项目使用 Electron、Vue 3、TypeScript、Pinia、SQLite 和 Highcharts 构建。当前以单人使用及代为记录为主；团队协作服务端属于[远期规划](./docs/07-team-collaboration-future.md)。

## 界面预览

以下截图来自独立示例工作区，项目、人员与工作内容均为演示数据。

![多项目指挥中心](./public/screenshots/cockpit.png)

| 事项台账与详情 | 工作与工时 |
| --- | --- |
| ![事项台账与详情](./public/screenshots/items.png) | ![工作与工时](./public/screenshots/worklogs.png) |

| 项目与人员多维分析 | 个人日历 |
| --- | --- |
| ![项目与人员多维分析](./public/screenshots/analytics.png) | ![个人日历](./public/screenshots/calendar.png) |

## 能做什么

- **项目与人员**：查看并编辑项目矩阵，在共享人员池中维护参与关系、分工与跨项目投入。
- **事项与会议**：快速记录事项和推进，默认展示项目全员事项并支持按成员（主责、分工、参与）与待办时间窗口（已超期/今日/本周/本月/自定义）筛选；支持维护历史提出日期与精度、结构化来源、多人分工、跨项目关联及会议行动候选。
- **工作与工时**：选择任意日期记录工作，支持按人代填、补录、工作类别和可选记录性质；周末与内置国家法定节假日自动识别生效，按设置的小时数折算人天。
- **统计与汇报**：按项目、人员、事项和工作类别查看投入；通过日历、图表和周月报回顾，支持冻结报告快照和导出 CSV。
- **本地资料与合同**：映射已有目录、检查失联文件、重定位路径；记录合同、条款、分期条件、材料和收付款流水，支持手工维护合同条款并与事项双向关联。
- **命令行与更新**：通过本地 CLI 查询、导入和更新数据；在设置中检查 GitHub Release 更新。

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

桌面端工作数据存于 SQLite 数据库 `pmbook.db`。默认位置由 Electron 的 `userData` 决定：macOS 通常位于 `~/Library/Application Support/PM Book/`，开发版通常位于相邻的 `PM Book Dev/`；Windows 和 Linux 使用各自的应用数据目录。实际路径以应用设置页显示为准，也可以在设置中更换数据库目录。

示例工作区使用独立的 `pmbook-sample.db`。浏览器预览不连接桌面 SQLite，而使用浏览器的 `localStorage`。

设置页提供数据库备份；**数据库备份不包含项目目录中的原始文件**，原始文件需要单独备份。文件映射默认保存路径和关联信息；在应用中执行移动、重命名或移至回收站时，会操作磁盘上的实际文件。

## 本地 CLI

```bash
pnpm run pmbook -- help
pnpm run pmbook -- db path --json
pnpm run pmbook -- items stale --days 14 --json
pnpm run pmbook -- worklogs list --data "/path/to/pmbook.db" --json
```

Agent 可以使用 CLI 读取或写入本地工作库。存在多个候选库时，写入命令要求使用 `--data` 或 `PMBOOK_DATA` 明确指定目标。日常操作步骤与完整 CLI 命令示例请见 **[软件与 CLI 使用手册](./docs/user-guide.md)**；架构与实现边界见 [技术架构与 CLI](./docs/04-architecture-and-cli.md)。界面内的 CLI 抽屉是只读快捷查询面板，完整命令在系统终端执行。

## Linux 桌面入口

便携包解压后，可运行包内 `./pmbook-install-desktop` 为当前用户安装应用菜单入口；移动便携包后再次运行以更新路径。开发版可用 `pnpm run linux:install-desktop:dev` 安装独立入口。

## 发布与更新

普通推送不会触发 Release 工作流。发布 `v` 或 `V` 开头的版本 Release 时，GitHub Actions 构建 macOS arm64、Windows x64、Linux x64 和 Linux arm64 便携包，并附上校验文件与 `update.json`。设置页的检查更新免登录直接校验公开的 `update.json` 发布**元数据**（遇到 GitHub API 限流时自动回退直连拉取公开清单），不会自动下载安装包；下载后的文件需另行核对哈希。macOS 包目前为临时签名，未经过 Apple 公证。

## 文档与许可

- **[软件与 CLI 使用手册](./docs/user-guide.md)** · [文档索引](./docs/README.md) · [产品需求](./docs/01-product-prd.md) · [模块与交互](./docs/05-modules-spec.md) · [本地资料](./docs/03-local-filesystem-spec.md)
- 本项目采用 [Apache-2.0](./LICENSE)；第三方依赖遵循各自许可。Highcharts 有独立许可条款，请根据实际用途核对 [Highcharts 许可](https://www.highcharts.com/license)及其[终端用户许可](https://www.highcharts.com/license-eula)。
