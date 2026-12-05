# 03 · 本地文件系统映射规范（Local Filesystem Mapping Spec）

> 返回 [文档总览](./README.md) · 前置阅读：[领域模型与数据结构](./02-domain-and-data-model.md) · 下一步：[技术架构与同源 CLI](./04-architecture-and-cli.md)

---

## 1. 核心理念：硬盘存放真实文件，PM Book 管理业务关系

许多项目工具试图“把项目资料全量上传到私有云/NAS/应用内部存储”，这在真实单人多项目工作中往往适得其反：
- 客户发来的微信文件、招投标加密压缩包、本地 IDE 工程、百兆设计稿本就躺在电脑的 `D:\7_Job\...` 或 `~/Projects/...` 中；
- 一旦复制进软件库，就会立刻出现**双份存储、修改不同步、离线无法用系统默认软件打开**的问题。

因此，PM Book 坚持以下架构铁律：
1. **零拷贝（Zero-Copy）**：PM Book **绝不复制、不托管物理文件内容**，物理文件始终原位存放在用户本机硬盘中（支持 Windows 盘符路径、macOS/Linux POSIX 路径）。
2. **仅存业务关系（Relation Graph Only）**：PM Book 数据库仅存储项目的 `rootPath`、文件的元数据引用（`LocalFileRef`）、稳定的 `FileID`、所属生命周期目录、对应的验收交付物编号（`acceptanceCode`）以及关联的 `WorkItem` ID（`linkedItems[]`）。
3. **本机原生打开**：双击文件或点击“系统打开”时，通过 Electron `shell.openPath` / `shell.showItemInFolder` 直接调用操作系统默认应用（Word / Excel / WPS / 预览 / VS Code / Finder / Explorer）。

---

## 2. 13 个标准项目生命周期目录

每个项目绑定一个本地根目录 `Project.rootPath`（例如 `D:\7_Job\01_人保e采商城二期`），其下推荐映射以下 13 个标准化生命周期目录（定义于 [`src/data/seed.ts`](../src/data/seed.ts) 的 `PM_LIFECYCLE_FOLDERS`）：

| 序号 | 目录名 | 阶段定位与典型存放内容 |
| :---: | :--- | :--- |
| 01 | `01-前期对接` | 客户初步沟通纪要、调研问卷、售前方案、演示 PPT |
| 02 | `02-采购与立项` | 采购比选表、供应商报价单、立项评审材料、预算测算表 |
| 03 | `03-合同与付款` | 合同扫描件、补充协议、技术附件、付款申请单、发票/回款水单 |
| 04 | `04-项目档案` | 项目章程、工作说明书（SOW）、需求规格说明书、概要/详细设计说明书 |
| 05 | `05-人员协作` | 项目通信录、干系人矩阵、角色分工表、外包入场备案 |
| 06 | `06-事项资料` | 围绕特定 `WorkItem` 产生的专题分析报告、数据统计表、专题复盘材料 |
| 07 | `07-会议记录` | 会议纪要文档、现场录音音频（`.m4a`/`.mp3`）、转写文本 |
| 08 | `08-研发与交付` | 源代码清单、测试计划、测试用例集、软件测试报告、部署/运维/用户手册 |
| 09 | `09-运营与运维` | 线上巡检日报/周报、监控告警统计、日常故障处理单 |
| 10 | `10-汇报与沟通` | 向分管领导或甲方汇报的阶段 PPT、双周报、里程碑总结 |
| 11 | `11-验收与移交` | 试运行计划/方案/问题汇总/总结报告、初验报告、项目终验报告、移交清单 |
| 12 | `12-结项归档` | 结项评审决议、经验教训复盘、全套资料最终封存归档包 |
| 99 | `99-未归档` | **临时缓冲区**：从微信/邮件/桌面刚拖入或扫描发现的未分类文件，提醒 PM 在空暇时一键归档至 `01`~`12` 并绑定事项 |

> **兼容性原则**：即使某个真实老项目磁盘上没有严格建全 13 个目录，PM Book 的目录树也**只展示已有文件或已映射的目录**，并在三栏浏览器的“未归档”与“本地目录绑定”中允许用户按需渐进式整理，**不强制一键重命名用户原有旧文件夹**。

---

## 3. 17 类软件验收交付物全量映射表

针对信息化/软件工程项目普遍要求的标准验收规范，PM Book 内置 `PM_ACCEPTANCE_CHECKLIST`（[`src/data/seed.ts`](../src/data/seed.ts)），将 17 类交付物自动对表到标准生命周期目录中，实现**交付齐套率自动盘点**（例如与二期付款条件直接挂钩）：

| 编号 (`code`) | 交付物名称 (`name`) | 标准映射目录 (`folder`) | 必备属性 (`required`) | 验收阶段归类 |
| :---: | :--- | :--- | :---: | :--- |
| `01` | 项目章程 | `04-项目档案` | 必备 | 立项与范围基线 |
| `02` | 工作说明书 (SOW) | `04-项目档案` | 必备 | 立项与范围基线 |
| `03` | 需求规格说明书 | `04-项目档案` | 必备 | 需求与设计基线 |
| `04` | 概要设计说明书 | `04-项目档案` | 必备 | 需求与设计基线 |
| `05` | 详细设计说明书 | `04-项目档案` | 可选 | 需求与设计基线 |
| `06` | 源代码清单 | `08-研发与交付` | 必备 | 研发与质量证据 |
| `07` | 测试计划 | `08-研发与交付` | 必备 | 研发与质量证据 |
| `08` | 测试用例集 | `08-研发与交付` | 必备 | 研发与质量证据 |
| `09` | 软件测试报告 | `08-研发与交付` | 必备 | 研发与质量证据 |
| `10` | 安装部署手册 | `08-研发与交付` | 必备 | 交付与运维移交 |
| `11` | 系统运维手册 | `08-研发与交付` | 必备 | 交付与运维移交 |
| `12` | 用户使用手册 | `08-研发与交付` | 必备 | 交付与运维移交 |
| `13` | 试运行计划 | `11-验收与移交` | 必备 | 试运行与验收 |
| `14` | 试运行方案 | `11-验收与移交` | 可选 | 试运行与验收 |
| `15` | 试运行问题汇总 | `11-验收与移交` | 必备 | 试运行与验收 |
| `16` | 试运行总结报告 | `11-验收与移交` | 必备 | 试运行与验收 |
| `17` | 项目终验报告 | `11-验收与移交` | 必备 | 试运行与验收 |

**齐套率计算逻辑**：
- 统计 `required === true` 的 15 项必备交付物（及全部 17 项）在当前项目 `files[]` 中是否存在 `acceptanceCode === code && status === 'ok'` 的有效映射文件；
- 若某份文件状态为 `missing`（路径失联），即使曾绑定 `acceptanceCode`，在付款前置条件核验中也视为“待修复”。

---

## 4. 稳定 FileID 身份与数据结构

为了确保**硬盘文件重命名、移动目录后，PM Book 中所有事项引用、会议引用、验收对表不丢失**，每个本地文件被抽象为拥有独立业务主键 `id`（`FileID`，如 `F-001`）的 `LocalFileRef`：

```ts
export interface LocalFileRef {
  id: string;                  // 稳定业务主键 FileID (e.g. 'F-003')
  projectId: string;           // 所属项目 ID
  folder: string;              // 逻辑归属生命周期目录 (如 '03-合同与付款' | '99-未归档')
  name: string;                // 文件名
  size: string;                // 可读大小 (如 '1.4 MB')
  updatedAt: string;           // 文件 mtime
  ext: string;                 // 扩展名 (pdf / docx / xlsx / m4a / md)
  status: 'ok' | 'missing';    // 磁盘连通状态
  acceptanceCode: string;      // 对应的 17 类验收编码 ('01'~'17' 或 '')
  linkedItems: string[];       // 关联的 WorkItem ID 列表
  absolutePath?: string;       // 当前真实磁盘绝对路径
  expectedPath?: string;       // 失联前记录的原路径
  detectedCandidate?: string;  // 扫描器自动侦测到的疑似新路径
  preview: string;             // 本地摘要/前几行文本预览
}
```

**为什么必须分离 `FileID` 与 `absolutePath`？**
在项目推进过程中，项目经理极常在 Finder/Explorer 里把 `合同_草稿.pdf` 改名为 `合同_终版_盖章.pdf`，或者从 `99-未归档` 拖进 `03-合同与付款`。如果系统以路径作为外键，所有事项引用瞬间断裂；而以 `FileID` 为外键时，路径仅仅是一个可被修复的属性字段。

---

## 5. Electron IPC 扫描、打开与增量同步机制

### 5.1 Electron 安全桥接规范（IPC Contracts）
遵循 Electron 沙箱安全边界（`contextIsolation: true`、`sandbox: true`、`nodeIntegration: false`），渲染进程禁止直接 `import 'node:fs'`，所有本地磁盘操作均通过 `electron/preload.ts` 暴露的 `window.desktop` 白名单接口调用，并在 `electron/main.ts` 中校验 `isMainFrame(event)` 与路径合法性：

| IPC 通道（规划/扩展） | 方向 | 职责与安全校验 |
| :--- | :--- | :--- |
| `fs:pick-directory` | Renderer -> Main | 调起原生目录选择框绑定项目 `rootPath` |
| `fs:scan-project-dir` | Renderer -> Main | 递归扫描指定 `rootPath`（限制最大深度与忽略 `.git`/`node_modules`/系统隐藏文件），返回 `{ folder, name, size, updatedAt, ext, absolutePath }[]` |
| `fs:open-path` | Renderer -> Main | 校验目标路径属于已注册项目根目录或合法文件后，调用 `shell.openPath` 使用系统默认程序打开 |
| `fs:reveal-in-folder` | Renderer -> Main | 调用 `shell.showItemInFolder` 在 Finder / Explorer 中高亮定位 |
| `fs:watch-start` / `fs:changed` | Main -> Renderer | 增量文件变更事件推送 |

*(注：当前 v0.1 Store 已内置 `mergeScannedDiskFiles`、`addLocalFileReference`、`relinkFile`、`archiveUnsortedFile` 等完整状态动作，可无缝对接上述 IPC 扫描返回结果。)*

### 5.2 Chokidar 增量监听与扫描策略（Target Phase 2）
为兼顾 48+ 个项目的体量与系统 I/O 性能：
1. **按需激活监听**：仅对**当前聚焦（`pinned: true`）**或**当前标签正在浏览**的项目 `rootPath` 启动 `chokidar` 文件监听器；其余项目采用“切入时增量对比扫描（对比 `mtimeMs` + `size`）”。
2. **防抖合并**：批量拷贝或解压交付包时，使用 500ms 防抖窗口合并事件，再增量调用 `mergeScannedDiskFiles`。
3. **跨平台路径归一化**：在入库及对比时统一处理 Windows 反斜杠 `\` 与 POSIX 斜杠 `/` 差异，防止跨系统迁移工作区时误报失联。

---

## 6. 路径失联检测与一键修复工作流（Missing-Path Relink）

当用户外部重命名或移动了已被引用的文件后，PM Book 按以下闭环处理，确保**零引用丢失**：

```text
1. 发现失联
   扫描对比时发现 LocalFileRef.absolutePath 在磁盘不存在
   ──► 标记 status = 'missing'，记录 expectedPath，在指挥中心与资料模块亮起红色警示徽章

2. 智能候选匹配（Heuristic Candidate Detection）
   扫描同一 Project.rootPath 下的新文件，按以下优先级计算相似度：
   (a) 大小完全一致 + 扩展名相同 (+60分)
   (b) 文件名公共子串 / 编辑距离接近 (+30分)
   (c) 移动前后时间差接近 (+10分)
   ──► 将最高分文件路径写入 detectedCandidate

3. 人工一键修复（relinkFile）
   用户在「本地资料映射」或右侧 File Inspector 中查看：
   • 原路径 (expectedPath) vs 侦测候选 (detectedCandidate)
   • 点击「一键修复映射」或手动重选本地文件
   ──► 更新 LocalFileRef.name / folder / absolutePath，恢复 status = 'ok'
   ──► 保持 FileID 不变，原关联的 WorkItem、AcceptanceCode 与合同清单完好无损！
```
