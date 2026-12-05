# PM Book (Project Manager Book)

> 面向多项目管理者的本地优先生产级桌面工作台（Electron + Vue 3 + TypeScript + Vite 8 + Tailwind CSS v4 + Pinia）。

完整工程规范与设计约束见 [agent.md](./agent.md)，全套产品与技术文档见 [docs/README.md](./docs/README.md)。

---

## 快速启动

```bash
# 1. 安装依赖
pnpm install

# 2. （可选）从根目录 icon.jpg 重新生成全平台正方形与应用/托盘图标到 public/branding/
pnpm run icons

# 3. 启动 Electron 桌面应用（预检 + 构建到 build/ + 拉起原生窗口客户端）
pnpm run dev

# 4. 仅在浏览器中快速预览开发
pnpm run dev:web

# 5. 全量类型检查、生产构建与单元测试
pnpm run build
pnpm test

# 6. 运行同源本地 CLI
pnpm run pmbook -- help
pnpm run pmbook -- items stale --days 14
```

---

## 目录结构（对齐 QuickLook Fast 规范）

```text
PmBook/
├── agent.md              # 工程规范、视觉/原生窗口与生产开发约束
├── icon.jpg              # 原始图标源图
├── public/
│   └── branding/         # 运行时静态图标（app.png / app.icns / tray.png / tray-macos.png）
├── scripts/              # 统一脚本目录（dev.mjs / generate-icons.mjs / pack.cjs / pmbook-cli.mjs）
├── build/                # 构建生成物统一目录（build/dist、build/dist-electron、build/release）
├── electron/             # 主进程、安全 Preload、原子存储、本地目录映射与跨平台设置
├── src/                  # Vue 3 + TypeScript + Tailwind CSS v4 渲染层
├── docs/                 # 7 篇互链产品与技术文档
└── tests/                # 自动化单元测试
```
