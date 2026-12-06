# 02 · 领域模型与数据结构（Domain Model & Schema）

> 返回 [文档总览](./README.md) · 前置阅读：[产品定位与 PRD 规范](./01-product-prd.md) · 延伸阅读：[本地文件系统映射规范](./03-local-filesystem-spec.md)

---

## 1. 三层工作流漏斗（3-Layer Work Flow）

PM Book 严格区分“未经验证的原始信息”、“正式承诺追踪的台账事项”与“事项内部的子动作步骤”，避免把临时口水话直接污染正式台账：

```text
[Layer 1: SignalCapture 信息收件箱]
  来源：⌃Space 全局速记 / 微信截图文字 / 领导口头交代 / 客户临时邮件
  特征：低结构、允许无归属项目、不计入项目健康度与停滞统计
         │
         ├──► 方式 A：一键升格为正式事项（promoteSignalToWorkItem，默认状态「待确认」）
         ├──► 方式 B：追加为已有事项的推进记录 + 来源（appendSignalToExistingItem）
         └──► 方式 C：确认无效后归档丢弃（dropSignal）
         │
         ▼
[Layer 2: WorkItem 滚动工作事项（核心台账）]
  类型：专项 | 需求 | 任务 | 问题 | 风险 | 行动项
  特征：拥有 9 种生命周期状态、4 个独立时间字段、责任人、来源[]、推进时间线
         │
         ├──► 拆解为 0..N 个轻量动作
         ▼
[Layer 3: ActionItem 行动清单]
  结构：{ id, title, ownerId, done }
  特征：依附于单一 WorkItem 存在，支持独立勾选完成，勾选自动刷新所属事项的 lastMovedAt
```

**为什么不用无限层级树形任务？**
多项目并发下，无限父子任务树会导致列表深度过深、筛选失真。PM Book 采用 **“事项（WorkItem） + 扁平行动清单（ActionItem）”** 的两级足够结构，如确有跨模块大型工作，使用 `type: '专项'` 承载并在内部维护多个 `actions[]`。

---

## 2. 九种状态机：严分 `已搁置` 与 `已终止`

状态枚举定义于 [`src/types/pmbook.ts`](../src/types/pmbook.ts) 与 [`src/data/seed.ts`](../src/data/seed.ts) 中的 `PM_STATUSES`：

| 状态 Key | 语义色 (`tone`) | 业务定义 | 是否计入停滞告警 |
| :--- | :--- | :--- | :--- |
| `待梳理` | `slate` | 随手录入，尚待明确分类、归属项目与上下游 | 否（若超过14天未动仅提示关注） |
| `待确认` | `indigo` | 领导或甲方提出想法，尚未正式拍板立项实施 | 是 |
| `未开始` | `slate` | 已确认要做，但尚未实质性启动 | 是 |
| `进行中` | `accent` | 当前正在持续推进中的核心工作 | 是（连续 ≥14 天无推进触发预警） |
| `待反馈` | `warn` | 球在甲方、分管领导、供应商或协作者手中，等待回复 | 是（优先触发跟进提醒） |
| `已阻塞` | `danger` | 存在明确技术/商务/合规卡点，需 PM 协调破局 | 是（最高优先级高亮） |
| `已搁置` | `warn` | **阶段性暂停**（未来可能重启），保留全部历史并设定低频回顾日期（如每月15日） | 低打扰（按 `nextFollowUpAt` 唤醒） |
| `已完成` | `ok` | 已达成交付标准或完成业务收口 | 否（终态） |
| `已终止` | `danger` | **明确决策永久不再实施**；永久保留完整历史、来源与**强制终止原因** | 否（终态，锁定不可静默删除） |

### 关键约束：`已搁置` vs `已终止`
- **禁止静默删除**：在多方协作中，“领导提过但后来不做了”的事情如果直接删除，半年后被问起将无据可查。
- **状态流转拦截规则**（见 `updateWorkItemStatus` 与 `confirmTerminateWorkItem`）：
  1. 当用户将任意事项状态切换为 `已终止` 时，系统**必须弹出终止原因模态框**，不允许空原因提交。
  2. 确认后写入 `terminationReason` 字段，清空 `nextFollowUpAt`（不再提醒跟进），并在 `activities[]` 中追加一条 `kind: 'terminated'` 的记录。
  3. 切换为 `已搁置` 时，保留 `nextFollowUpAt` 用于周期性低打扰复核（如季度/月度例会复盘）。

---

## 3. 四个独立时间字段（Four Independent Time Fields）

传统工具混用“创建时间/截止时间”，导致真实业务中的“模糊提出日期”和“长期不动的僵尸事项”无法量化。PM Book 为每条 `WorkItem` 维护 4 个语义完全独立的时间字段：

| 字段名 | 类型 | 语义说明 | 计算与交互规则 |
| :--- | :--- | :--- | :--- |
| `raisedAt` + `raisedPrecision` | `string` + `'day' \| 'month' \| 'unknown'` | **提出时间与精度** | 真实反映需求/问题何时冒头。记不清具体日期时可选 `month`（如 `2026-07`）或 `unknown`（如“2026年Q3领导口头提及”），在计算存续天数时 `month` 自动按当月 15 日近似估算。 |
| `plannedAt` | `string` | **计划完成时间** | 预期交付或阶段目标日期；允许留空（渐进式披露）。 |
| `lastMovedAt` | `string` | **最后推进时间** | 状态变更、推进记录、行动项等会记录推进；截至今天且非 `planned`/`prefill` 的工作记录计入实际推进，调整或删除后按截至今天的可验证记录重算，缺乏依据时允许为空。**停滞检测基准**：基于当前日期动态计算有效最近推进 `getEffectiveLastMovedAt(item, today)`（支持跨日自动刷新），未来日期或计划工时不掩盖停滞，有效推进满 14 天且非终态即标记停滞。 |
| `nextFollowUpAt` | `string` | **下次跟进时间** | 项目经理主动设定的“闹钟日期”；当 `nextFollowUpAt <= TODAY` 时自动进入指挥中心「重点跟进」列表；`已终止` 时自动清空。 |

---

## 4. 溯源、跨项目关联与共享人员池

### 4.1 结构化来源数组 `sources[]`（拒绝纯文本备注）
每条 `WorkItem` 可绑定多个异构来源 `SourceRef`：
```ts
export interface SourceRef {
  type: '会议原文' | '合同条款' | '客户反馈' | '本地文件' | '手工记录';
  refId: string;   // 如 'MTG-001' / 'CT-001' / 'F-004' / 'SIG-002'
  label: string;   // 可读定位标签，如 '外部数据采购专题复核会 · 12-03'
  quote: string;   // 原始关键语句摘录，保证若干月后仍可还原语境
}
```

### 4.2 主归属项目 + 跨项目关联（`projectId` + `relatedProjectIds`）
- 一个真实专项往往跨越多个项目（例如 `WI-003 统一用户中心 SSO 改造` 主属于 `P-002 统一用户中心改造`，但同时影响 `P-001 人保 e采商城二期` 的登录）。
- `getScopedItems(projectId)` 的检索规则为：`w.projectId === projectId || w.relatedProjectIds.includes(projectId)`。
- 界面中会在关联项目视图内展示徽章标识其“跨项目协同来源”，避免重复建单两头更新。

### 4.3 全局共享人员池（`Person ≠ Login User`）
- `Person` 不与系统登录账号绑定，不仅包含内部研产测运人员（如 `U-01 李薇`、`U-02 陈志远`），也包含**外部干系人**（标记 `external: true`，如 `U-08 张总 (分管领导)`、`U-09 刘处长 (甲方)`，`capacityHours: 0`）。
- 同一位内部成员可挂载在多个 `Project.members[]` 中担任不同项目角色（如在 `P-001` 任“前端主程”，在 `P-002` 任“登录页联调”），共享人员池视图实时汇总其跨项目活跃事项数与总投入工时。

---

## 5. 合同条款关联与四分区付款追踪（可选增强层）

针对政企/大客户交付场景，PM Book 在不强绑主流程的前提下，提供可选的商务履约模型：

1. **合同条款挂接（`ContractRef`）**：数据模型支持 `{ contractId, version, clause }`；合同页支持手工维护条款，事项详情和合同页均可建立或解除条款关联。
2. **分期付款四分区结构（`PaymentInstallment`）**：每笔里程碑付款（如“初验后 35%”）拆分为四个结构化检查区，杜绝口头报进度：
   - **触发条件（`conditions[]`）**：`{ text, met }`（由用户按实际情况勾选，不因事项完成而自动认定付款条件满足）。
   - **申请材料清单（`applyMaterials[]`）**：`{ name, ready }`（如初验申请表、17 类交付物签收单）。
   - **实付流水（`payments[]`）**：`{ date, amount, channel, note }`（实际回款日期、金额、打款渠道与凭证备注）。
   - **发票与核销（`receipts[]`）**：`{ name, verified, remaining }`（发票/收据核验状态及未开票余额）。

---

## 6. 活动时间线、工作记录与冻结快照

- 事项保留来源、状态变化和推进记录。关联工作记录会生成带 `worklogId` 的推进条目；当工作记录修改、换关联事项或删除时，相应条目会同步调整。因此这不是不可修改的审计日志。
- 工作记录可不关联事项，也可不填写工时；日期可选历史或未来。`personId` 表示实际执行人，`recorderId` 表示录入人；类别及 `actual` / `planned` / `prefill` 性质可选，旧数据不会自动推断性质。
- 周报/月报快照保存当时的记录、类别、性质和人天换算口径。后续更改原始工作记录或系统人天设置，不会自动改写已冻结内容。
- 人员活跃事项以事项为单位去重：主责、参与、分工或未完成行动项均可构成关联；历史已完成行动项可留在人员详情的全部事项中。

## 7. 当前 SQLite 持久化

完整 TypeScript 定义见 [`src/types/pmbook.ts`](../src/types/pmbook.ts)；数据库建表和迁移实现见 [`electron/db.ts`](../electron/db.ts)。桌面端通过 Electron 内置 `node:sqlite` 保存数据，当前未使用 Drizzle ORM。

| 表 | 内容 |
| --- | --- |
| `meta` | 工作区配置、修订号与编号序列 |
| `projects`、`people`、`work_items` | 项目、共享人员、事项 |
| `signals`、`notes`、`meetings` | 收件箱、自由笔记、会议及候选行动 |
| `files`、`contracts` | 文件引用和合同及付款信息 |
| `worklogs`、`report_snapshots` | 工作记录与冻结报表 |
| `milestones`、`risks`、`notifications` | 里程碑、风险问题及通知 |

各业务表包含索引列与实体 JSON `payload`；事项来源、分工和活动等当前保存在实体中，并非已拆成独立关系表。FTS5、向量检索或进一步拆表是可评估的后续方案，不是当前已实现的能力。
