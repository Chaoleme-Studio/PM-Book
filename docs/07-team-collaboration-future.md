# 07 · 团队协作与中心化服务端演进规划（Team Collaboration & Central Server — Future）

> 返回 [文档总览](./README.md) · 前置阅读：[技术架构与同源 CLI](./04-architecture-and-cli.md) · [分阶段路线图与验收清单](./06-roadmap-and-acceptance.md)

> **重要范围声明**：本文档所述内容属于 **未来远期规划，不属于当前个人版实施范围**。当前版本的 PM Book 严格坚守「单人本地优先 · SQLite 本地同源核心 · 零强制上云」架构；本文档旨在提前划清多人协作的数据边界与技术红线，记录未来演进时需要解决的数据、权限和同步问题。

---

## 1. 设计目标与演进前提

当组织内多名项目经理、研发骨干、实施与财务人员希望围绕同一批项目进行跨角色协作时，PM Book 未来可引入 **可选的中心化协作服务端（Central Collaboration Server）**，形成「**本地桌面工作台（离线优先缓存） + 企业私有/托管中心服务端**」的混合架构：

1. **个人版体验不被破坏**：未接入服务端的用户仍完全以本地 `pmbook.db` 为唯一事实源，离线 100% 可用。
2. **个人私有区与团队共享区物理分层**：草稿速记、未整理录音、私人备忘默认永不自动上传；仅在显式归属或授权共享的实体范围内同步。
3. **服务端主导并发控制与权限校验**：一切跨成员写入、角色鉴权（RBAC）与敏感数据脱敏由中心服务端强制执行，客户端仅持有经授权的本地同步副本。

---

## 2. 团队协作数据边界矩阵（Data Boundary Table）

未来接入中心化服务端后，不同业务数据必须遵循严格的归属与同步边界，禁止“全库无脑同步”：

| 数据类别 | 个人版现状（Implemented） | 团队协同归属（本地 vs 中心服务端） | 同步与权限边界 | 隐私与合规约束 |
| :--- | :--- | :--- | :--- | :--- |
| **1. Projects / Members / Roles**<br>（项目、成员与角色权限） | 存于本地 `pmbook.db` 的 `projects` 与 `people` 表；`members[]` 仅记录项目经理视角的参与关系 | **中心服务端主存**，客户端按成员可见范围拉取增量缓存 | 按组织/项目 RBAC 控制（如项目总监 / 项目经理 / 成员 / 外部只读）；跨项目关联需校验操作者在目标项目中的访问权限 | 归档项目保留只读审计视图；离职成员仅停用登录账号，不销毁历史项目参与记录 |
| **2. WorkItems / Assignments**<br>（滚动事项、状态与多人分工） | 存于本地 `work_items` 表；包含 `ownerId`、`participantIds[]`、`assignments[]` 与 `activities[]` | **中心服务端主存**，客户端离线可写队列 + 服务端基于操作日志合并 | 主责人、参与人及项目经理可更新进展与分工状态；`已终止` 仍强制填写 `terminationReason` 并写入服务端不可变审计流 | 团队版需设计受控的历史记录与审计规则；当前关联工时的活动可随工时修订或删除 |
| **3. Worklogs**<br>（工时记录与人天统计） | 存于本地 `worklogs` 表，支持任意日期、任意 `personId`、可空 `hours` 以及独立的 `recorderId` | **中心服务端主存**，支持成员自报与项目经理代录共存 | 成员可维护本人记录，项目经理可在项目维度查看/核对团队工时并冻结周期快照（`report_snapshots`） | 明确区分「本人填报」与「PM 代录」（`personId ≠ recorderId`），未来可叠加“代录确认/工时锁定”状态机 |
| **4. Meetings vs Local Audio**<br>（会议纪要 vs 本地大体积录音） | 会议纪要与 `candidates[]` 存于 `meetings` 表；`mediaFiles[]` 只保存本地媒体的路径引用 | **结构化纪要与行动项上服务端**；**原始大体积录音默认留在录制者本地磁盘** | 仅同步脱敏/整理后的纪要正文、参会人列表与已确认行动项；如需共享录音，必须由录制者显式上传至受控对象存储并设置过期策略 | 严禁静默扫描上传个人电脑中的原始会议录音，防止涉密口头讨论外泄 |
| **5. Local / Shared / Uploaded Files**<br>（本地文件 / 共享盘 / 受控上传附件） | 全部文件留在用户本地硬盘，仅保存相对路径、只读 `sha256Prefix` 与 `FileID` 映射 | **三层显式分类**：<br>① **Local（仅本机）**：只留本地，不同步<br>② **Shared（共享盘/NAS 规范目录）**：同步逻辑路径规范与校验指纹，不重复存副本<br>③ **Uploaded（受控上传）**：显式上传至服务端对象存储（S3/MinIO）并生成版本化附件 ID | 同一 `FileID` 可挂载至多个事项、会议与 17 类验收清单；对象存储附件遵循项目级下载鉴权与访问水印 | 延续“不修改用户原始文件（不写 EXIF、不建软链接）”原则；禁止客户端在后台静默上传整个项目文件夹 |
| **6. Contracts / Vouchers**<br>（合同台账、金额条款与财务凭证） | 存于本地 `contracts` 表；支持双向收/付款、任意多批次、多份发票文件引用与实付/实收流水 | **中心服务端受限独立存储域（高敏区）** | 默认仅对项目经理、财务与分管负责人可见；普通研发成员仅可见脱敏后的“履约条款编号与交付里程碑”，不可见合同金额、发票与银行回单 | 财务凭证（发票 PDF、银行电子回单）需独立加密存储与严格访问审计日志 |
| **7. Private Captures**<br>（全局速记、信息收件箱与私人草稿） | 存于本地 `signals` 表（`⌃Space` 速记入口），分拣前不污染正式台账 | **严格限定为个人私有空间**（默认仅存本机 SQLite，或仅加密同步至本人多设备私有库） | 永不对其他团队成员可见；仅当用户主动点击「转为正式事项」或「归并至已有事项」后，整理后的内容才进入团队共享 `WorkItem` | 保护项目经理零负担随手记的心理安全感，杜绝“未成熟想法或内部沟通草稿被误曝光” |

---

## 3. 架构硬红线与中心化服务端演进原则

在向团队协作演进之前，必须明确两条不可妥协的架构工程红线：

### 3.1 红线一：严禁在网络共享盘 / 云同步目录中跨机器共用 SQLite

**严禁将 `pmbook.db` 放在 SMB / NFS / NAS 共享目录、OneDrive、iCloud Drive、Dropbox 或坚果云中供多台机器同时打开读写。**

1. **SQLite WAL 单机共享内存限制（援引 SQLite 官方 WAL 设计规范）**：
   - PM Book 使用 SQLite `WAL` 模式（`pmbook.db` + `pmbook.db-wal` + `pmbook.db-shm`）。其中 `-shm`（WAL-index）依赖**同一操作系统内核内的共享内存映射（`mmap`）与本地字节范围文件锁**。
   - 按照 SQLite WAL 设计规范，WAL 模式明确要求所有读写连接必须运行在**同一台主机（Single-Host）**上，**明确不支持（explicitly does NOT support）**跨机器通过 SMB、NFS 等网络文件系统或云盘同步目录进行并发访问。跨主机环境下 `-shm` 内存页与文件锁无法保持一致性，多端并发写入会直接造成 `SQLITE_CORRUPT`（数据库结构损坏）、WAL 日志被静默截断或生成冲突副本导致丢数据。
2. **无法实施细粒度权限控制与高敏隔离**：
   - 单一 SQLite 文件在打开层面上是全量明文可读的。只要拥有文件系统读权限，任何人都可读取全部合同金额、个人私人速记与非参与项目数据，完全无法满足上表中的 RBAC 与合同高敏隔离要求。
3. **缺少服务端冲突仲裁与不可篡改审计**：
   - 多人离线修改同一事项状态或工时时，需要服务端基于单调版本号与操作日志做字段级冲突检测与合并，纯文件共享无法承担该职责。

### 3.2 红线二：Team Mode 绝非“仅替换一个 DB Adapter”，必须由共享核心与单写入口中心服务统筹

未来的团队协作模式**绝不能仅通过“把本地 SQLite Adapter 替换为直连远程 PostgreSQL/MySQL 客户端”来实现**（即严禁胖客户端直接连库写入）：

1. **业务规则、并发控制与 RBAC 鉴权必须上移至共享业务核心 + 中心服务端**：
   - 领域校验（如事项状态机流转、终止原因必填、工期起止区间校验、引用完整性检查、`Worklog ↔ WorkItem.activities` 联动维护）、乐观并发控制（基于 `revision` / 操作日志的冲突仲裁）以及项目级/字段级 RBAC 权限与合同高敏脱敏，**不能散落并信任由各桌面端或 CLI 客户端自行执行**。
2. **单一宿主中心化 HTTP + WebSocket 服务独占所有写操作**：
   - 必须将核心业务规则与校验逻辑下沉为**共享业务核心（Shared Domain Core）**，部署在**单一宿主中心化 HTTP + WebSocket 服务端（Single-Host Central HTTP + WebSocket Service）**之中，由该中心服务**独占全部团队共享区的数据写入权限**。
   - 桌面端、Web 端与 CLI/AI Agent 统一作为受鉴权客户端：通过 HTTP API 提交结构化变更意图（Command/Mutation），由中心服务端执行 RBAC 鉴权、业务校验、并发合并与落库审计后，再通过 WebSocket 向在线客户端实时广播增量变更事件。

### 3.3 正确演进路线：从“当前已落地的本地并发基座”走向“中心协同服务”

- **当前已落地的本地协同基座（Local Concurrent Foundation — Implemented）**：
  - 在单机同宿主（Single-Host）前提下，PM Book 已在 [`electron/db.ts`](../electron/db.ts) 与 [`scripts/pmbook-cli.mjs`](../scripts/pmbook-cli.mjs) 中实现了**桌面端 + CLI 并发处理机制**；仍需对实际写入时序、异常和恢复持续回归：
    1. **基于 `meta.revision` 的三方自动合并（3-Way Revision Merge）**：`meta` 表维护单调递增整数 `revision`；桌面端每次携带 `baseRevision` 与 `baseSnapshot` 执行 `saveWorkspaceSafe()` 时，若检测到数据库 `revision` 已被 CLI 并发推进，则在 `BEGIN IMMEDIATE ... COMMIT` 事务内自动执行字段级三方合并（`mergeWorkspacesThreeWay`），尝试合并 CLI 与桌面端修改；同字段冲突会记录通知。
    2. **CLI 行级精确事务写入（Targeted Row-Level SQLite Transactions）**：`scripts/pmbook-cli.mjs` 的全部写命令通过 `commitSqliteMutation()` 在 `BEGIN IMMEDIATE ... COMMIT` 内**仅针对受影响表的受影响行执行精确 `UPSERT`**（同步原子更新关联行如 `worklogs ↔ work_items.activities`、受影响 `seq:*` 序列、`updated_at` 与 `revision + 1`），减少写入范围，同时执行部分引用/枚举/日期校验与 `--actor` / `--source` 审计溯源。
    3. **单机 WAL + 每日 `VACUUM INTO` 自动快照备份**：为本机多进程读写和恢复提供基础；不保证永不锁库，备份也需实际验证恢复。
- **未来多人协作模式（远期规划）**：
  - 中心化服务端采用 **Shared Domain Core + Single-Host HTTP/WebSocket Service + PostgreSQL（团队主库）+ 受控对象存储（S3/MinIO）**；
  - 桌面端本地 SQLite 退化为「只读/离线增量缓存 + 个人私有区（Private Captures / Local Files）+ 离线写队列」，所有跨成员共享写入统一经由中心服务端仲裁落盘。

---

## 4. 当前设计如何为未来平滑迁移铺路

尽管团队服务端属于远期规划，当前个人版保留了一些可供未来演进参考的字段，但团队版仍需设计数据迁移、身份、授权和同步：

### 4.1 `Person ≠ User`（业务人员池与登录账号解耦）
- 在 [`src/types/pmbook.ts`](../src/types/pmbook.ts) 中，`Person` 代表**项目业务世界中的自然人**（既包含内部研发/测试/领导，也包含外部甲方代表、监理与供应商接口人），它承载 `@person` 标记、事项主责/参与、分工与工时归属。
- 未来引入中心服务端认证体系后，`User` 仅代表**拥有登录凭证与系统角色（RBAC）的账号主体**。两者不是 1:1 强绑定：
  - 内部活跃成员：`Person.linkedUserId -> User.id`；
  - 外部甲方/未注册干系人：`Person.linkedUserId = null`，需要设计账号与已有人员档案的关联和迁移。

### 4.2 `personId ≠ recorderId`（工作归属人与记录录入人分离）
- 当前 `Worklog` 结构已显式区分两个独立字段：
  - `personId`：实际投入工作的人员 ID（可以是 `'U-ME'`，也可以是人员池中的任意成员，支持项目经理统一代录团队投入）；
  - `recorderId`：录入该条记录的操作者 ID（个人版默认 `'U-ME'`）。
- 当未来升级为多人协作版时：
  - 成员本人登录后自报工时：`personId === currentUser.personId && recorderId === currentUser.personId`；
  - 项目经理帮外部或现场人员代录：`personId !== recorderId`，服务端可天然识别“代录记录”，支持审计追溯或增加“本人复核确认”状态，仍需定义代录校验与历史数据迁移规则。

### 4.3 其余平滑演进基石
- **单调不复用内部 ID（`meta` 表 `seq:*`）**：删除或归档记录绝不复用旧编号（`WI-xxx`、`F-xxx`、`WL-xxx`），避免同步后产生主键碰撞或错误引用。
- **单调版本号与审计溯源（`meta.revision`、`createdBy` / `source`）**：当前本地数据库已通过 `meta.revision` 驱动三方合并，并在核心实体上记录 `createdBy` 与 `source`（`manual` / `cli` / `ai` / `import`），未来可直接映射为服务端乐观锁版本号与请求来源审计字段。
- **追加式时间线与冻结周报快照**：`WorkItem.activities[]` 保留推进记录，并支持与 `worklogId` 关联的工时变更同步；当前并非不可变审计日志，`ReportSnapshot` 冻结原始明细与 `hoursPerDay` 口径，天然契合未来的事件溯源（Event Sourcing）与汇报审计。
- **只读指纹与相对路径映射**：本地文件不依赖硬编码盘符，通过相对路径与只读 `sha256Prefix` 识别内容，未来升级至“共享盘 / 受控对象存储”混合模式时，现有 `FileID` 与业务引用可以作为迁移输入，但仍需校验映射与权限。
