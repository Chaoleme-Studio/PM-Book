# PM Book 使用手册（桌面端与 CLI）

> [返回文档总览](./README.md) · [返回项目首页](../README.md)
>
> 本文档面向日常实际使用，说明如何操作 PM Book 桌面端与本地命令行（CLI）。如果你需要了解数据模型、架构边界或产品设计说明，请查阅 `docs/01` ~ `docs/07` 设计文档。

---

## 一、五步日常上手流程

PM Book 专为**单人统筹多个项目与团队成员**设计：你不需要让组员注册账号，自己一个人即可维护项目、分配事项分工、代记工时并生成周月报。

### 1. 建成员与建项目
1. **维护人员池**：进入左侧 **「共享人员池」**，把常合作的研发、测试、业务或外部顾问加进来（同一个人可以参与多个项目）。
2. **创建项目并绑定本地文件夹**：进入 **「项目矩阵」** 点击「新建项目」，填写名称、客户、你在项目中的角色，并选择电脑上的项目根目录。
   - 勾选自动初始化后，系统会在该文件夹下按 `01-前期对接` ~ `12-结项归档` 模板建好子目录。
   - 在项目卡片中把相关成员加入项目团队。

### 2. 记录信息与拆解事项分工
- **随手速记**：在软件窗口内按 `Ctrl + Space`（或点左上角速记），一句话记下临时想法或口头交代：
  - 按 `Enter` 放入 **「信息收件箱」**，有空时再转成正式事项或并入已有事项；
  - 按 `Cmd/Ctrl + Enter` 直接创建新事项。
- **一句话建事项**：进入 **「事项台账」**，在顶部输入栏选好类型与主责人，输入标题按 `Enter` 即建。
- **添加多人分工与排期**：点击任意事项打开**右侧详情检查器**：
  - 在 **「分工协作」** 中添加具体执行人、子任务与截止日期（例如一个大事项由你统筹，分别给后端、前端、测试安排分工）；
  - 设置 **排期起止日期**（`开始日期 ~ 结束日期`，会自动在日历上显示跨天条）或 **下次跟进日期**；
  - 可选关联 **合同条款**、**会议纪要** 或 **本地资料文件**，方便日后追溯来源。

### 3. 查看项目全员手头上的事与时间筛选
进入 **「事项台账」**（默认展示当前项目或全局下**所有成员**的事项）：
- **看每个人手头上的事**：点击顶部的 **「项目成员手头事项」** 成员标签（如 `全部成员`、`陈志远 (4)`、`李薇 (3)`），即可筛出该成员作为**主责人、分工执行人、参与人或子行动负责人**的全部事项，并在行内直接看到他的具体分工与状态。
- **按待办时间筛选**：点击右侧 **「待办时间」**（`全部时间` / `已超期` / `今日待办` / `本周` / `本月` / `未设时间` / `自定义区间`），快速找出今天要催办或本周到期的事项。
- **保存常用视图**：把常用的「项目 + 成员 + 时间 + 状态」组合点 **「+ 存为视图」**，下次一键切换。

### 4. 登记工作与工时（支持替成员代填）
你可以在三个地方顺手记录推进和工时：
1. **事项台账 → 快速记工时**：展开顶部集中填报栏，选成员、项目、事项，填推进说明与工时（工时可留空，后续再补），勾选后自动同步写入事项时间线。
2. **个人日历**：按月/周/日查看排期、里程碑与法定节假日（系统已自动识别周末与国家法定节假日，无需手动维护），点击某天直接在右侧补录当天工作。
3. **工作与工时**：查看完整流水台账、修改历史记录、补充「工作类别」（如需求沟通、开发实现、测试验收）或按成员代填。

### 5. 看多维统计、出周月报与管本地文件
- **统计看板**：
  - **「工时数据看板」**：查看个人或全员的工时趋势、饱和度与工作类别占比；
  - **「项目多维分析」**：通过投入面积图（矩形树图）一眼看出哪个项目、哪个具体事项消耗工时最多，支持点击下钻。
- **周报与月报**：进入 **「周报与月报」**，按项目或人员生成草稿，一键复制 Markdown 或导出 CSV；汇报定稿后点击 **「冻结快照」** 永久留存当时的数据口径。
- **本地资料映射**：进入 **「本地资料映射」** 扫描项目目录。PM Book **只保存文件路径引用，不把文件复制进数据库**；当你在电脑上移动了整个项目文件夹导致显示「失联」时，点「重新定位根目录」即可批量恢复关联。

---

## 二、常用快捷键与实用技巧

| 操作 | 方式 | 说明 |
| --- | --- | --- |
| 快速捕捉灵感/待办 | `Ctrl + Space` | 应用窗口聚焦时呼出速记框 |
| 全局命令与搜索 | `Cmd + K` / `Ctrl + K` | 搜索项目、事项、人员、会议、本地文件名并一键跳转 |
| 多标签工作区 | 顶部标签栏 `+` | 同时打开多个不同项目的台账或统计页对照查看 |
| 试用演示数据 | 设置 → 隔离示例工作区 | 使用独立 `pmbook-sample.db` 体验完整演示数据，随时切回真实库，互不污染 |

---

## 三、本地 CLI 命令行使用指南

PM Book 内置与桌面端共用同一 SQLite 数据库（`pmbook.db`）的命令行工具，适合终端快捷操作，也适合让 Claude Code / Cursor / Codex 等本地 AI 助手直接帮你查台账、记进展或生成汇报。

### 1. 运行方式

- **源码 / 开发环境**（在仓库根目录执行）：
  ```bash
  pnpm run pmbook -- help
  ```
- **打包安装版**（直接运行发布包内的可执行脚本）：
  ```bash
  # macOS / Linux
  ./pmbook help

  # Windows (PowerShell / CMD)
  .\pmbook.cmd help
  ```

> **提示**：加上 `--json` 参数即可输出标准结构化 JSON，方便脚本解析或交给 AI Agent 处理。桌面端打开时在终端执行 CLI 写入，桌面界面会自动感知并刷新合并。

### 2. 数据库自动定位规则
1. 默认无需传路径，CLI 会自动读取桌面端设置的数据目录（`pmbook.db`）。
2. 若你同时运行过正式版（`PM Book`）与开发版（`PM Book Dev`）且指向不同目录，为防写错库，**写入命令**会要求通过 `--data` 或环境变量 `PMBOOK_DATA` 明确指定目标文件：
   ```bash
   pnpm run pmbook -- db path --json
   pnpm run pmbook -- items list --data "/path/to/pmbook.db" --json
   ```

### 3. 常用查询命令速查

```bash
# 查看当前连接的 SQLite 数据库路径与状态
pnpm run pmbook -- db path

# 查看活跃项目（加 --all 包含已归档项目）
pnpm run pmbook -- projects list
pnpm run pmbook -- projects list --all --json

# 查看人员池与本周工时负荷（加 --all 统计全部历史工时）
pnpm run pmbook -- people list
pnpm run pmbook -- people load

# 查看事项台账与超过 14 天未推进的停滞事项
pnpm run pmbook -- items list --project P-001
pnpm run pmbook -- items stale --days 14

# 查看里程碑、风险问题(RAID)、会议纪要与自由笔记
pnpm run pmbook -- milestones list --project P-001
pnpm run pmbook -- risks list --project P-001
pnpm run pmbook -- meetings list --project P-001
pnpm run pmbook -- notes list --project P-001

# 按日期区间查询工作与工时记录
pnpm run pmbook -- worklogs list --from 2026-12-01 --to 2026-12-07

# 汇总工时、人天与各项目投入分布（day | week | month | year | all）
pnpm run pmbook -- analytics summary --range month

# 盘点本地资料文件与失联状态、生成本周周报草稿、全局搜索关键字
pnpm run pmbook -- resources inventory --project P-001
pnpm run pmbook -- reports preview
pnpm run pmbook -- search "合同验收"
```

### 4. 常用写入与更新命令示例

```bash
# 1) 新建项目与新增人员
pnpm run pmbook -- projects create --name "二期商城改版" --client "某集团" --root "/Users/you/Projects/MallV2"
pnpm run pmbook -- people create --name "张工" --dept "研发部"

# 2) 新建事项（可指定项目、类型、优先级、负责人与排期起止日）
pnpm run pmbook -- items create \
  --title "完成支付网关对账接口联调" \
  --project P-001 \
  --type 任务 \
  --priority 高 \
  --owner U-01 \
  --start 2026-12-07 \
  --end 2026-12-12

# 3) 追加事项推进记录、修改事项信息或变更状态（终止事项必须附带 --reason）
pnpm run pmbook -- items progress --id WI-001 --text "已完成沙箱环境签名联调，待压测"
pnpm run pmbook -- items update --id WI-001 --owner U-02 --end 2026-12-15
pnpm run pmbook -- items status --id WI-001 --status 已完成
pnpm run pmbook -- items status --id WI-002 --status 已终止 --reason "客户二期范围调整取消该模块"

# 4) 登记、修改或删除工作与工时记录
pnpm run pmbook -- worklogs add \
  --project P-001 \
  --item WI-001 \
  --person U-01 \
  --date 2026-12-06 \
  --hours 3.5 \
  --note "排查对账回调超时并修复重试幂等逻辑"

pnpm run pmbook -- worklogs update --id WL-001 --hours 4
pnpm run pmbook -- worklogs delete --id WL-001

# 5) 新增里程碑、风险问题、会议纪要与笔记
pnpm run pmbook -- milestones create --project P-001 --title "UAT 验收签字" --phase "验收阶段" --date 2026-12-25
pnpm run pmbook -- risks create --project P-001 --kind 风险 --level 高 --title "第三方专线审批周期拉长" --mitigation "提前启用公网加密备选链路"
pnpm run pmbook -- meetings create --project P-001 --title "周例会对齐交付排期" --note "确认下周三前冻结测试包"
pnpm run pmbook -- notes create --project P-001 --title "客户接口人沟通备忘" --content "验收材料一式三份需加盖骑缝章"
```

---

## 四、数据备份、迁移与检查更新

1. **自动与手动备份**：桌面端每天首次打开生产库时，会自动在数据目录 `backups/` 下保留最近 **14 份**按日快照；也可在 **「系统设置 → 导出数据库备份 (.db)」** 随时手动导出。
2. **重要提醒**：
   - 数据库备份只包含系统内的台账、工时与路径记录，**不包含你项目文件夹里的 Word / Excel / PDF 等原始文件**，原始资料请独立备份。
   - SQLite 数据库仅供本机使用，**请勿将 `pmbook.db` 放在网盘同步盘或 NAS 共享目录中多台电脑同时打开**，以免损坏 WAL 日志。
3. **免认证检查更新**：在 **「系统设置 → 应用版本与检查更新」** 点击「检查更新」，应用直接拉取 GitHub Releases 公开的 `update.json` 清单与 SHA-256 校验值，无需登录 GitHub 或配置任何 Token。
