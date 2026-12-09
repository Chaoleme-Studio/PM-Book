# PM Book — Agent & Engineering Guidelines (`agent.md`)

> 本文档为 PM Book 项目的最高工程与产品约束，所有开发者与 AI Agent 在修改代码前必须严格遵守。

---

## 1. 产品定位（生产级，非演示玩具）

- **PM Book (Project Manager Book)** 是面向多项目管理者的**本地优先生产级桌面工作台**（Electron + Vue 3 + TypeScript + Vite + Pinia）。
- **生产优先原则**：
  - 应用默认启动为**纯净生产库**，不默认灌入假演示数据；项目、人员、事项、会议、本地目录、合同和工时等业务数据持久化到本地 SQLite 数据库 `pmbook.db`。各对象的编辑能力以实际界面和 CLI 为准，不假定全部 CRUD 已完成。
  - 仅在用户主动进入示例工作区时加载示例，示例使用独立的 `pmbook-sample.db`，可切回生产库。
  - **不做对象存储 / NAS**：本地硬盘存放真实文件，PM Book 维护项目根目录映射、默认六段目录（`00 需求对接` 至 `05 会议纪要`）、17 类软件验收清单映射及稳定 FileID 关联。目录模板可配置，已有项目目录不强制改名；历史验收清单中的旧目录名是参考，不属于新默认模板。
  - **V2 工作模型**：事项以需求和任务组织，需求可多级拆解，任务可独立存在。任务中的 `@人员` 加入同一任务的参与人，负责人单独指定；保留历史个人提及待办，不新建同类待办。
  - **自由报告**：日报、周报、月报及其他报告应支持自由编写并持续修改；保留历史快照的原文、明细和来源。实际工时与计划/预填工时分开统计；外部 Agent 可使用 CLI 按版本读取和更新报告，不能无声覆盖并发编辑。

---

## 2. 目录结构规范（对齐 QuickLook Fast 工程规范）

```text
PmBook/
├── agent.md                  # 本工程规范（最高约束）
├── public/
│   ├── icon.jpg              # 原始图标源图（兼容历史根目录 icon.jpg）
│   └── branding/             # 静态运行时图标资产（由 scripts/generate-icons.mjs 生成）
│       ├── icon-source.png   # 居中裁剪的正方形高清源图
│       ├── app.png           # 512×512 应用窗口图标
│       ├── app.icns          # macOS 应用图标
│       ├── tray.png          # Windows / Linux 系统托盘图标 (32×32)
│       ├── tray-macos.png    # macOS 顶部状态栏图标 (18×18)
│       └── tray-macos@2x.png # macOS Retina 状态栏图标 (36×36)
├── scripts/                  # 所有工程、启动、打包与 CLI 脚本统一收拢于此
│   ├── generate-icons.mjs    # 从 public/icon.jpg 生成全平台正方形与托盘图标
│   ├── dev.mjs               # Vite 热更新 + Electron 代码监听与重启
│   ├── pack.cjs              # Electron 应用打包脚本（输出到 build/release/）
│   └── pmbook-cli.mjs        # 同源本地 CLI 工具
├── build/                    # 所有构建生成物统一归口（已加入 .gitignore）
│   ├── dist/                 # Vite 渲染进程编译产物
│   ├── dist-electron/        # Electron 主进程 & Preload 编译产物
│   └── release/              # 客户端打包输出目录
├── electron/                 # Electron 主进程、安全 Preload、存储、本地文件系统与设置
├── src/                      # Vue 3 + TypeScript 渲染进程源码与 CSS 样式
├── docs/                     # 产品 PRD、领域模型、文件系统、架构与模块文档
└── tests/                    # 自动化单元测试
```

---

## 3. 原生窗口与跨平台系统集成规范

- **禁止手写假窗口控制按钮**：
  - 严禁在前端手动绘制最小化、最大化、关闭按钮！
  - **macOS**：采用 `frame: true` + `titleBarStyle: 'hiddenInset'` + `trafficLightPosition: { x: 14, y: 13 }`，保留 100% 系统原生红黄绿按钮、原生双击标题栏缩放与原生全屏行为；顶栏左侧仅预留原生交通灯避让区。
  - **Windows / Linux**：采用 `frame: true` 系统原生标题栏与窗口边框，完整支持原生双击最大化、Windows Snap 贴靠及 Linux Wayland/X11 合成器缩放。
- **系统设置（必须使用清爽的 Switch 开关控件，修改即刻生效并持久化）**：
  - `showDock`（macOS）：控制应用是否显示在 Dock 栏（`app.setActivationPolicy`）。
  - `showTray`（全平台）：控制顶部状态栏 / 系统托盘图标是否显示，动态创建或销毁 `Tray`。
  - `showTaskbar`（Windows）：控制窗口是否显示在任务栏（`win.setSkipTaskbar`）。
  - `closeToTray`（全平台）：点击关闭按钮时收起到状态栏/托盘而非直接退出（依赖 `showTray`）。
- **安全边界**：始终开启 `contextIsolation: true`、`sandbox: true`、`nodeIntegration: false`，渲染进程仅通过 `window.desktop` 暴露的白名单 IPC 访问本地能力，主进程所有 IPC 必须校验 `isMainFrame(event)`。

---

## 4. 视觉审美与布局硬性规定

- **严禁使用暖黄/米白底色搭配青绿色的旧样式（禁止套用任何 Emil skill 模板配色）**。
- **统一现代专业桌面视觉体系（Cool Neutral + Cobalt Blue）**：
  - **浅色模式**：纯净白画布 `#FFFFFF`、冷灰架构侧栏 `#F6F8FA`、清晰细边框 `#E5E7EB`、深炭色文字 `#0F172A`、专业钴蓝强调色 `#2563EB`。
  - **深色模式**：深碳蓝底色 `#0B0E14`、分层面板 `#131722`、亮蓝强调色 `#3B82F6`、柔和边框 `rgba(255,255,255,0.08)`。
- **全屏流体自适应布局（严禁居中锁窄）**：
  - 主工作区容器必须 `w-full flex-1 min-w-0` 铺满窗口全部可用宽度；最大化或 2K/4K 全屏时，表格、卡片网格、驾驶舱分栏与三栏文件管理器必须自然延展，严禁出现内容缩在画面中央留大片空白的布局缺陷。
  - 所有开关类设置（Dock、状态栏图标、任务栏、托盘收起等）必须采用统一的现代胶囊 Switch 开关组件，禁止裸露原生复选框。

---

## 5. 常用开发命令

```bash
pnpm run icons       # 从 public/icon.jpg 重新生成 public/branding/ 全套图标（兼容历史根目录 icon.jpg）
pnpm run dev         # 启动支持前端热更新和主进程重启的开发客户端
pnpm run dev:web     # 浏览器快速预览前端
pnpm run build       # 全量类型检查 + 输出到 build/dist 与 build/dist-electron
pnpm test            # 运行 Electron 核心与本地文件系统测试
pnpm run pmbook -- help # 运行 scripts/pmbook-cli.mjs 本地 CLI
```
