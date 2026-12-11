<script setup lang="ts">
import { computed } from 'vue';
import { usePmBookStore } from '@/stores/pmbook';
import { isStrictYmd } from '@/utils/itemActivity';
import { flattenHierarchyTree, resolveItemAttribution } from '@/utils/hierarchyRollup';
import type { Contract, ContractModule, Project, WorkItem } from '@/types/pmbook';

const props = defineProps<{
  projectScopeId: string;
  selectedScopeProject: Project | null;
  today: string;
  hoursDivisor: number;
  workItemMap: Map<string, WorkItem>;
  rollup: ReturnType<ReturnType<typeof usePmBookStore>['computeScopedRollup']>;
}>();

const store = usePmBookStore();

function rawManDays(hours: number): number {
  return hours / props.hoursDivisor;
}

function formatDays(days: number): string {
  return Number.isFinite(days) ? days.toFixed(2) : '0.00';
}

function formatCny(amount: number): string {
  return `¥${amount.toLocaleString()}`;
}

function formatCnyCompact(amount: number): string {
  if (Math.abs(amount) >= 10000) {
    return `¥${(amount / 10000).toFixed(2).replace(/\.?0+$/, '')}万`;
  }
  return formatCny(amount);
}

function pctOf(part: number, total: number): number {
  if (!Number.isFinite(part) || !Number.isFinite(total) || total <= 0) return 0;
  return Math.min(100, Math.max(0, (part / total) * 100));
}

function resolveProjectName(pid: string): string {
  if (!pid || pid === 'COMMON') return '跨项目日常管理';
  return store.getProject(pid)?.name || pid;
}

const deliveryScopedItems = computed<WorkItem[]>(() => {
  const pid = props.projectScopeId;
  if (pid) {
    return store.workItems.filter((w) => w.projectId === pid || w.relatedProjectIds.includes(pid));
  }
  const archivedIds = new Set(store.archivedProjects.map((p) => p.id));
  return store.workItems.filter(
    (w) => !w.projectId || !archivedIds.has(w.projectId) || w.relatedProjectIds.some((rid) => !archivedIds.has(rid))
  );
});

const deliveryOrdinaryItems = computed<WorkItem[]>(() =>
  deliveryScopedItems.value.filter((w) => !w.recurrence)
);

const deliveryRecurringCount = computed<number>(
  () => deliveryScopedItems.value.length - deliveryOrdinaryItems.value.length
);

const deliveryTerminatedCount = computed<number>(
  () => deliveryOrdinaryItems.value.filter((w) => w.status === '已终止').length
);

const deliveryEffectiveItems = computed<WorkItem[]>(() =>
  deliveryOrdinaryItems.value.filter((w) => w.status !== '已终止')
);

const deliveryDoneItems = computed<WorkItem[]>(() =>
  deliveryEffectiveItems.value.filter((w) => w.status === '已完成')
);

const deliveryActiveItems = computed<WorkItem[]>(() =>
  deliveryEffectiveItems.value.filter((w) => w.status !== '已完成')
);

function isItemOverdue(item: WorkItem): boolean {
  if (item.recurrence || item.status === '已完成' || item.status === '已终止') return false;
  if (!isStrictYmd(item.dueDate)) return false;
  return item.dueDate.trim() < props.today;
}

function itemStaleDays(item: WorkItem): number {
  return store.getItemStaleDays(item, props.today) ?? 0;
}

const deliveryOverdueCount = computed<number>(
  () => deliveryActiveItems.value.filter(isItemOverdue).length
);

const deliveryWaitingCount = computed<number>(
  () => deliveryActiveItems.value.filter((w) => w.status === '待反馈').length
);

const deliveryStalledOver7Count = computed<number>(
  () => deliveryActiveItems.value.filter((w) => itemStaleDays(w) > 7).length
);

const deliveryStalledOrWaitingCount = computed<number>(
  () => deliveryActiveItems.value.filter((w) => itemStaleDays(w) > 7 || w.status === '待反馈').length
);

const deliveryCompletionRate = computed<number | null>(() => {
  const total = deliveryEffectiveItems.value.length;
  if (total === 0) return null;
  return (deliveryDoneItems.value.length / total) * 100;
});

const deliveryScopedContracts = computed<Contract[]>(() => {
  const pid = props.projectScopeId;
  if (pid) return store.contracts.filter((c) => c.projectId === pid);
  const archivedIds = new Set(store.archivedProjects.map((p) => p.id));
  return store.contracts.filter((c) => !archivedIds.has(c.projectId));
});

function resolveContractPaidAmount(c: Contract): number {
  const fromPayments = (c.installments ?? []).reduce(
    (sum, ins) =>
      sum + (ins.payments ?? []).reduce((s, p) => s + (Number.isFinite(Number(p.amount)) ? Number(p.amount) : 0), 0),
    0
  );
  if (fromPayments > 0) return fromPayments;
  return Number.isFinite(Number(c.paidAmount)) ? Number(c.paidAmount) : 0;
}

interface DeliveryContractRow {
  contract: Contract;
  direction: 'receivable' | 'payable';
  projectName: string;
  totalAmount: number;
  paidAmount: number;
  remainingAmount: number;
  fulfillmentPct: number;
  settledCount: number;
  preparingCount: number;
  pendingCount: number;
  totalBatches: number;
}

const deliveryContractRows = computed<DeliveryContractRow[]>(() =>
  deliveryScopedContracts.value.map((c) => {
    const direction = c.direction === 'payable' ? 'payable' : 'receivable';
    const totalAmount = Number.isFinite(Number(c.totalAmount)) ? Number(c.totalAmount) : 0;
    const paidAmount = resolveContractPaidAmount(c);
    const remainingAmount = Math.max(0, totalAmount - paidAmount);
    const fulfillmentPct = totalAmount > 0 ? Math.min(100, (paidAmount / totalAmount) * 100) : 0;

    let settledCount = 0;
    let preparingCount = 0;
    let pendingCount = 0;
    for (const ins of c.installments ?? []) {
      if (ins.status === '已到账' || ins.status === '已结清') settledCount++;
      else if (ins.status === '准备申请中' || ins.status === '部分收付') preparingCount++;
      else pendingCount++;
    }

    return {
      contract: c,
      direction,
      projectName: resolveProjectName(c.projectId),
      totalAmount,
      paidAmount,
      remainingAmount,
      fulfillmentPct,
      settledCount,
      preparingCount,
      pendingCount,
      totalBatches: (c.installments ?? []).length,
    };
  })
);

const deliveryContractKpi = computed(() => {
  let recvTotal = 0;
  let recvPaid = 0;
  let recvCount = 0;
  let payTotal = 0;
  let payPaid = 0;
  let payCount = 0;

  for (const row of deliveryContractRows.value) {
    if (row.direction === 'payable') {
      payTotal += row.totalAmount;
      payPaid += row.paidAmount;
      payCount++;
    } else {
      recvTotal += row.totalAmount;
      recvPaid += row.paidAmount;
      recvCount++;
    }
  }

  return {
    recvTotal,
    recvPaid,
    recvCount,
    recvRate: recvTotal > 0 ? (recvPaid / recvTotal) * 100 : null,
    payTotal,
    payPaid,
    payCount,
    payRate: payTotal > 0 ? (payPaid / payTotal) * 100 : null,
    totalCount: recvCount + payCount,
  };
});

interface DeliveryModuleMatrixRow {
  module: ContractModule;
  depth: number;
  totalItems: number;
  doneItems: number;
  inProgressItems: number;
  overdueItems: number;
  completionPct: number | null;
  actualHours: number;
  actualDays: number;
  isHighEffortLowCompletion: boolean;
}

interface DeliveryModuleMatrixGroup {
  contract: Contract;
  projectName: string;
  totalItems: number;
  doneItems: number;
  inProgressItems: number;
  overdueItems: number;
  completionPct: number | null;
  actualHours: number;
  actualDays: number;
  rows: DeliveryModuleMatrixRow[];
}

const deliveryModuleMatrixGroups = computed<DeliveryModuleMatrixGroup[]>(() => {
  const rollup = props.rollup;

  const itemsByModuleId = new Map<string, WorkItem[]>();
  const itemsByContractNoModule = new Map<string, WorkItem[]>();

  for (const item of deliveryEffectiveItems.value) {
    const attr = resolveItemAttribution(item, props.workItemMap, store.contracts);
    if (attr.contractModuleId) {
      const list = itemsByModuleId.get(attr.contractModuleId) ?? [];
      list.push(item);
      itemsByModuleId.set(attr.contractModuleId, list);
    } else if (attr.contractId) {
      const list = itemsByContractNoModule.get(attr.contractId) ?? [];
      list.push(item);
      itemsByContractNoModule.set(attr.contractId, list);
    }
  }

  const groups: DeliveryModuleMatrixGroup[] = [];

  for (const c of deliveryScopedContracts.value) {
    const sortedModules = [...(c.modules ?? [])].sort(
      (a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0) || a.code.localeCompare(b.code)
    );
    const modById = new Map(sortedModules.map((m) => [m.id, m]));
    const modChildren = new Map<string, string[]>();
    for (const m of sortedModules) {
      if (m.parentId && modById.has(m.parentId)) {
        const arr = modChildren.get(m.parentId) ?? [];
        arr.push(m.id);
        modChildren.set(m.parentId, arr);
      }
    }

    const subtreeItemsCache = new Map<string, WorkItem[]>();
    const visiting = new Set<string>();
    const collectSubtreeItems = (modId: string): WorkItem[] => {
      const cached = subtreeItemsCache.get(modId);
      if (cached) return cached;
      if (visiting.has(modId)) return itemsByModuleId.get(modId) ?? [];
      visiting.add(modId);
      const collected: WorkItem[] = [...(itemsByModuleId.get(modId) ?? [])];
      for (const cid of modChildren.get(modId) ?? []) {
        collected.push(...collectSubtreeItems(cid));
      }
      visiting.delete(modId);
      subtreeItemsCache.set(modId, collected);
      return collected;
    };

    const flat = flattenHierarchyTree(sortedModules, (m) => m.name);
    const rows: DeliveryModuleMatrixRow[] = flat.map(({ node, depth }) => {
      const items = collectSubtreeItems(node.id);
      const totalItems = items.length;
      const doneItems = items.filter((w) => w.status === '已完成').length;
      const inProgressItems = totalItems - doneItems;
      const overdueItems = items.filter(isItemOverdue).length;
      const completionPct = totalItems > 0 ? (doneItems / totalItems) * 100 : null;
      const actualHours = rollup.byModuleId.get(node.id)?.cumulativeHours ?? 0;
      const actualDays = rawManDays(actualHours);
      const isHighEffortLowCompletion =
        totalItems > 0 && (completionPct ?? 0) < 30 && actualHours >= 8;

      return {
        module: node,
        depth,
        totalItems,
        doneItems,
        inProgressItems,
        overdueItems,
        completionPct,
        actualHours,
        actualDays,
        isHighEffortLowCompletion,
      };
    });

    const contractItems: WorkItem[] = [...(itemsByContractNoModule.get(c.id) ?? [])];
    for (const m of sortedModules) {
      contractItems.push(...(itemsByModuleId.get(m.id) ?? []));
    }
    const cTotalItems = contractItems.length;
    const cDoneItems = contractItems.filter((w) => w.status === '已完成').length;
    const cInProgressItems = cTotalItems - cDoneItems;
    const cOverdueItems = contractItems.filter(isItemOverdue).length;
    const cCompletionPct = cTotalItems > 0 ? (cDoneItems / cTotalItems) * 100 : null;
    const cActualHours = rollup.byContractId.get(c.id)?.totalHours ?? 0;

    if (rows.length === 0 && cTotalItems === 0 && cActualHours <= 0) continue;

    groups.push({
      contract: c,
      projectName: resolveProjectName(c.projectId),
      totalItems: cTotalItems,
      doneItems: cDoneItems,
      inProgressItems: cInProgressItems,
      overdueItems: cOverdueItems,
      completionPct: cCompletionPct,
      actualHours: cActualHours,
      actualDays: rawManDays(cActualHours),
      rows,
    });
  }

  return groups;
});

const deliveryAnomalyModuleCount = computed<number>(() =>
  deliveryModuleMatrixGroups.value.reduce(
    (sum, grp) => sum + grp.rows.filter((r) => r.isHighEffortLowCompletion).length,
    0
  )
);

interface AgingBucketRow {
  key: string;
  label: string;
  tone: 'ok' | 'accent' | 'warn' | 'danger';
  count: number;
  sharePct: number;
}

const deliveryAgingBuckets = computed<AgingBucketRow[]>(() => {
  let b0 = 0;
  let b1 = 0;
  let b2 = 0;
  let b3 = 0;
  for (const item of deliveryActiveItems.value) {
    const days = itemStaleDays(item);
    if (days <= 3) b0++;
    else if (days <= 7) b1++;
    else if (days <= 14) b2++;
    else b3++;
  }
  const total = deliveryActiveItems.value.length;
  return [
    { key: '0-3d', label: '活跃推进 (0–3 天)', tone: 'ok', count: b0, sharePct: pctOf(b0, total) },
    { key: '4-7d', label: '常规跟进 (4–7 天)', tone: 'accent', count: b1, sharePct: pctOf(b1, total) },
    { key: '8-14d', label: '轻度停滞 (8–14 天)', tone: 'warn', count: b2, sharePct: pctOf(b2, total) },
    { key: '>14d', label: '严重停滞 (>14 天)', tone: 'danger', count: b3, sharePct: pctOf(b3, total) },
  ];
});

interface OwnerBottleneckRow {
  ownerId: string;
  ownerName: string;
  activeCount: number;
  waitingCount: number;
  overdueCount: number;
  severeStaleCount: number;
}

const deliveryOwnerBottlenecks = computed<OwnerBottleneckRow[]>(() => {
  const byOwner = new Map<
    string,
    { activeCount: number; waitingCount: number; overdueCount: number; severeStaleCount: number }
  >();
  for (const item of deliveryActiveItems.value) {
    const oid = item.ownerId || 'UNASSIGNED';
    const cur = byOwner.get(oid) ?? { activeCount: 0, waitingCount: 0, overdueCount: 0, severeStaleCount: 0 };
    cur.activeCount++;
    if (item.status === '待反馈') cur.waitingCount++;
    if (isItemOverdue(item)) cur.overdueCount++;
    if (itemStaleDays(item) > 14) cur.severeStaleCount++;
    byOwner.set(oid, cur);
  }
  return [...byOwner.entries()]
    .map(([ownerId, stat]) => ({
      ownerId,
      ownerName: ownerId === 'UNASSIGNED' ? '未指定' : store.getPerson(ownerId).name,
      ...stat,
    }))
    .sort((a, b) => {
      const aRisk = a.waitingCount + a.overdueCount + a.severeStaleCount;
      const bRisk = b.waitingCount + b.overdueCount + b.severeStaleCount;
      if (bRisk !== aRisk) return bRisk - aRisk;
      return b.activeCount - a.activeCount;
    });
});

interface ProjectBottleneckRow {
  projectId: string;
  projectName: string;
  activeCount: number;
  waitingCount: number;
  overdueCount: number;
  severeStaleCount: number;
}

const deliveryProjectBottlenecks = computed<ProjectBottleneckRow[]>(() => {
  const byProj = new Map<
    string,
    { activeCount: number; waitingCount: number; overdueCount: number; severeStaleCount: number }
  >();
  for (const item of deliveryActiveItems.value) {
    const pid = item.projectId || 'COMMON';
    const cur = byProj.get(pid) ?? { activeCount: 0, waitingCount: 0, overdueCount: 0, severeStaleCount: 0 };
    cur.activeCount++;
    if (item.status === '待反馈') cur.waitingCount++;
    if (isItemOverdue(item)) cur.overdueCount++;
    if (itemStaleDays(item) > 14) cur.severeStaleCount++;
    byProj.set(pid, cur);
  }
  return [...byProj.entries()]
    .map(([projectId, stat]) => ({
      projectId,
      projectName: resolveProjectName(projectId),
      ...stat,
    }))
    .sort((a, b) => {
      const aRisk = a.waitingCount + a.overdueCount + a.severeStaleCount;
      const bRisk = b.waitingCount + b.overdueCount + b.severeStaleCount;
      if (bRisk !== aRisk) return bRisk - aRisk;
      return b.activeCount - a.activeCount;
    });
});
</script>

<template>
  <div
    id="analytics-panel-delivery"
    role="tabpanel"
    aria-labelledby="analytics-tab-delivery"
  >
    <!-- Top 4 KPI Cards -->
    <div class="metric-strip">
      <div class="metric-tile">
        <div class="metric-label">
          <span>事项总体完成率</span>
          <span class="pill accent pill-xs">{{ deliveryDoneItems.length }} / {{ deliveryEffectiveItems.length }}</span>
        </div>
        <div class="metric-value">
          {{ deliveryCompletionRate !== null ? `${deliveryCompletionRate.toFixed(1)}%` : '—' }}
        </div>
        <div class="metric-sub">
          已剔除终止 {{ deliveryTerminatedCount }} 项 · 周期模板 {{ deliveryRecurringCount }} 项
        </div>
      </div>

      <div class="metric-tile">
        <div class="metric-label"><span>已超期未闭环</span></div>
        <div class="metric-value" :class="{ 'metric-value--danger': deliveryOverdueCount > 0 }">
          {{ deliveryOverdueCount }}
        </div>
        <div class="metric-sub">
          截止日期早于 {{ today }} 的活跃事项
        </div>
      </div>

      <div class="metric-tile">
        <div class="metric-label">
          <span>停滞 &gt;7天 / 待外部反馈</span>
        </div>
        <div class="metric-value" :class="{ 'metric-value--warn': deliveryStalledOrWaitingCount > 0 }">
          {{ deliveryStalledOrWaitingCount }}
        </div>
        <div class="metric-sub">
          停滞 &gt;7天 {{ deliveryStalledOver7Count }} 项 · 待反馈 {{ deliveryWaitingCount }} 项
        </div>
      </div>

      <div class="metric-tile">
        <div class="metric-label">
          <span>合同收款 / 付款履约率</span>
          <span class="pill slate pill-xs">{{ deliveryContractKpi.totalCount }} 份合同</span>
        </div>
        <div class="metric-value">
          <template v-if="deliveryContractKpi.recvRate !== null && deliveryContractKpi.payRate !== null">
            <span class="contract-rate-split">
              收 {{ deliveryContractKpi.recvRate.toFixed(1) }}% / 付 {{ deliveryContractKpi.payRate.toFixed(1) }}%
            </span>
          </template>
          <template v-else-if="deliveryContractKpi.recvRate !== null">
            {{ deliveryContractKpi.recvRate.toFixed(1) }}%
          </template>
          <template v-else-if="deliveryContractKpi.payRate !== null">
            {{ deliveryContractKpi.payRate.toFixed(1) }}%
          </template>
          <template v-else>—</template>
        </div>
        <div class="metric-sub">
          <template v-if="deliveryContractKpi.recvCount > 0 && deliveryContractKpi.payCount > 0">
            收 {{ formatCnyCompact(deliveryContractKpi.recvPaid) }}/{{ formatCnyCompact(deliveryContractKpi.recvTotal) }} ·
            付 {{ formatCnyCompact(deliveryContractKpi.payPaid) }}/{{ formatCnyCompact(deliveryContractKpi.payTotal) }}
          </template>
          <template v-else-if="deliveryContractKpi.recvCount > 0">
            收款已到账 {{ formatCnyCompact(deliveryContractKpi.recvPaid) }} / 总额 {{ formatCnyCompact(deliveryContractKpi.recvTotal) }}
          </template>
          <template v-else-if="deliveryContractKpi.payCount > 0">
            付款已支付 {{ formatCnyCompact(deliveryContractKpi.payPaid) }} / 总额 {{ formatCnyCompact(deliveryContractKpi.payTotal) }}
          </template>
          <template v-else>当前范围暂无合同记录</template>
        </div>
      </div>
    </div>

    <!-- Section A: 合同功能模块「投入 × 完成率」双向矩阵 -->
    <div class="panel-card">
      <div class="panel-head">
        <div class="panel-title">
          <span>合同功能模块「投入 × 完成率」双向矩阵</span>
          <span v-if="deliveryAnomalyModuleCount > 0" class="pill danger pill-xs">
            高投入低完成 {{ deliveryAnomalyModuleCount }} 个模块
          </span>
        </div>
        <span class="head-hint">已完成 / 有效非周期事项数对比累计实际投入人天（&ge;1人天且完成率&lt;30%自动标红提示）</span>
      </div>
      <div class="dense-table-wrap">
        <table class="dense-table">
          <thead>
            <tr>
              <th class="cell-wrap">合同 / 功能模块</th>
              <th>范围</th>
              <th>关联需求与任务</th>
              <th>完成 / 进行中 / 超期</th>
              <th class="col-share-bar">事项完成率</th>
              <th>累计实际投入</th>
              <th>健康标注</th>
            </tr>
          </thead>
          <tbody>
            <template v-for="grp in deliveryModuleMatrixGroups" :key="grp.contract.id">
              <tr class="group-row">
                <td colspan="2">
                  {{ grp.contract.name }}
                  <span class="mono contract-meta">{{ grp.contract.code }} · {{ grp.projectName }}</span>
                </td>
                <td class="mono tabular">{{ grp.totalItems }} 项</td>
                <td class="mono tabular">{{ grp.doneItems }} / {{ grp.inProgressItems }} / {{ grp.overdueItems }}</td>
                <td class="mono tabular">
                  {{ grp.completionPct !== null ? `${grp.completionPct.toFixed(1)}%` : '—' }}
                </td>
                <td class="mono tabular">
                  <strong>{{ formatDays(grp.actualDays) }} 人天</strong>
                  <span class="hours-days-sub">({{ grp.actualHours.toFixed(1) }}h)</span>
                </td>
                <td class="text-muted-cell">合同汇总</td>
              </tr>
              <tr v-for="row in grp.rows" :key="row.module.id" class="row-static">
                <td class="cell-wrap">
                  <div class="module-tree-cell" :style="{ paddingLeft: `${row.depth * 18}px` }">
                    <span v-if="row.depth > 0" class="module-branch-icon">└</span>
                    <span v-if="row.module.code" class="mono module-code">{{ row.module.code }}</span>
                    <span :class="row.depth === 0 ? 'module-name-root' : 'module-name-leaf'">{{ row.module.name }}</span>
                  </div>
                </td>
                <td>
                  <span class="pill pill-xs" :class="row.module.scope === 'in' ? 'ok' : 'warn'">
                    {{ row.module.scope === 'in' ? '合同内' : '合同外' }}
                  </span>
                </td>
                <td class="mono tabular">{{ row.totalItems }} 项</td>
                <td class="mono tabular">
                  <span>{{ row.doneItems }}</span> /
                  <span>{{ row.inProgressItems }}</span> /
                  <span :class="row.overdueItems > 0 ? 'text-danger-cell' : 'text-muted-cell'">{{ row.overdueItems }}</span>
                </td>
                <td>
                  <div v-if="row.completionPct !== null" class="progress-mini">
                    <div class="progress-track progress-track-wide">
                      <div
                        class="progress-fill"
                        :class="row.completionPct >= 80 ? 'ok' : row.completionPct < 30 && row.actualHours >= 8 ? 'danger' : ''"
                        :style="{ width: `${row.completionPct}%` }"
                      />
                    </div>
                    <span class="mono tabular progress-pct">{{ row.completionPct.toFixed(1) }}%</span>
                  </div>
                  <span v-else class="text-muted-cell">—</span>
                </td>
                <td class="mono tabular">
                  <strong>{{ formatDays(row.actualDays) }} 人天</strong>
                  <span class="hours-days-sub">({{ row.actualHours.toFixed(1) }}h)</span>
                </td>
                <td>
                  <span v-if="row.isHighEffortLowCompletion" class="pill danger pill-xs">高投入低完成</span>
                  <span v-else-if="row.completionPct === 100 && row.totalItems > 0" class="pill ok pill-xs">已闭环</span>
                  <span v-else-if="row.overdueItems > 0" class="pill warn pill-xs">含超期项</span>
                  <span v-else class="text-muted-cell">—</span>
                </td>
              </tr>
            </template>
            <tr v-if="deliveryModuleMatrixGroups.length === 0">
              <td colspan="7" class="table-empty-cell">当前范围内暂无合同功能模块或关联交付事项。</td>
            </tr>
          </tbody>
        </table>
      </div>
    </div>

    <!-- Section B: 未闭环事项停滞老化分布 & 外部反馈卡点统计 -->
    <div class="analytics-2col">
      <div class="panel-card">
        <div class="panel-head">
          <div class="panel-title">未闭环事项停滞老化分布</div>
          <span class="pill slate mono">在手活跃 {{ deliveryActiveItems.length }} 项</span>
        </div>
        <div class="panel-body padded">
          <div class="aging-bucket-list">
            <div v-for="b in deliveryAgingBuckets" :key="b.key" class="aging-bucket-row">
              <div class="aging-bucket-meta">
                <span class="pill pill-xs" :class="b.tone">{{ b.label }}</span>
                <span class="mono tabular aging-bucket-count">
                  <strong>{{ b.count }} 项</strong>
                  <span class="hours-days-sub">({{ b.sharePct.toFixed(1) }}%)</span>
                </span>
              </div>
              <div class="progress-track aging-track">
                <div class="progress-fill" :class="b.tone === 'accent' ? '' : b.tone" :style="{ width: `${b.sharePct}%` }" />
              </div>
            </div>
          </div>

          <div v-if="!selectedScopeProject && deliveryProjectBottlenecks.length > 0" class="sub-table-block">
            <div class="sub-table-title">分项目卡点汇总</div>
            <div class="dense-table-wrap">
              <table class="dense-table">
                <thead>
                  <tr>
                    <th class="cell-wrap-sm">项目</th>
                    <th>活跃</th>
                    <th>待反馈</th>
                    <th>超期</th>
                    <th>停滞&gt;14天</th>
                  </tr>
                </thead>
                <tbody>
                  <tr v-for="p in deliveryProjectBottlenecks" :key="p.projectId" class="row-static">
                    <td class="cell-wrap-sm">{{ p.projectName }}</td>
                    <td class="mono tabular">{{ p.activeCount }}</td>
                    <td class="mono tabular" :class="p.waitingCount > 0 ? 'text-warn-cell' : 'text-muted-cell'">{{ p.waitingCount }}</td>
                    <td class="mono tabular" :class="p.overdueCount > 0 ? 'text-danger-cell' : 'text-muted-cell'">{{ p.overdueCount }}</td>
                    <td class="mono tabular" :class="p.severeStaleCount > 0 ? 'text-danger-cell' : 'text-muted-cell'">{{ p.severeStaleCount }}</td>
                  </tr>
                </tbody>
              </table>
            </div>
          </div>
        </div>
      </div>

      <div class="panel-card">
        <div class="panel-head">
          <div class="panel-title">负责人待反馈与停滞卡点统计</div>
          <span class="head-hint">按卡点总数降序</span>
        </div>
        <div class="dense-table-wrap">
          <table class="dense-table">
            <thead>
              <tr>
                <th>负责人</th>
                <th>在手活跃数</th>
                <th>待反馈数</th>
                <th>超期数</th>
                <th>严重停滞(&gt;14天)</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="row in deliveryOwnerBottlenecks" :key="row.ownerId" class="row-static">
                <td><strong>{{ row.ownerName }}</strong></td>
                <td class="mono tabular">{{ row.activeCount }}</td>
                <td class="mono tabular" :class="row.waitingCount > 0 ? 'text-warn-cell' : 'text-muted-cell'">
                  {{ row.waitingCount }}
                </td>
                <td class="mono tabular" :class="row.overdueCount > 0 ? 'text-danger-cell' : 'text-muted-cell'">
                  {{ row.overdueCount }}
                </td>
                <td class="mono tabular" :class="row.severeStaleCount > 0 ? 'text-danger-cell' : 'text-muted-cell'">
                  {{ row.severeStaleCount }}
                </td>
              </tr>
              <tr v-if="deliveryOwnerBottlenecks.length === 0">
                <td colspan="5" class="table-empty-cell">当前范围内暂无未闭环活跃事项。</td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>
    </div>

    <!-- Section C: 合同款项批次履约概览 -->
    <div v-if="deliveryContractRows.length > 0" class="panel-card">
      <div class="panel-head">
        <div class="panel-title">
          <span>合同款项批次履约概览</span>
          <span class="pill slate mono">{{ deliveryContractRows.length }} 份合同</span>
        </div>
        <span class="head-hint">汇总收款/付款合同实际履约进度及各期次当前状态分布</span>
      </div>
      <div class="dense-table-wrap">
        <table class="dense-table">
          <thead>
            <tr>
              <th class="cell-wrap">合同名称 / 方向</th>
              <th>所属项目</th>
              <th>合同总额</th>
              <th>已收 / 已付金额</th>
              <th>待收 / 待付余额</th>
              <th class="col-share-bar">履约进度</th>
              <th>批次状态分布</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="row in deliveryContractRows" :key="row.contract.id" class="row-static">
              <td class="cell-wrap">
                <div class="entity-name-cell">
                  <span class="pill pill-xs" :class="row.direction === 'payable' ? 'warn' : 'ok'">
                    {{ row.direction === 'payable' ? '付款合同' : '收款合同' }}
                  </span>
                  <strong>{{ row.contract.name }}</strong>
                  <span class="mono entity-sub">{{ row.contract.code }}</span>
                </div>
              </td>
              <td>{{ row.projectName }}</td>
              <td class="mono tabular">{{ formatCny(row.totalAmount) }}</td>
              <td class="mono tabular"><strong>{{ formatCny(row.paidAmount) }}</strong></td>
              <td class="mono tabular text-secondary-cell">{{ formatCny(row.remainingAmount) }}</td>
              <td>
                <div class="progress-mini">
                  <div class="progress-track progress-track-wide">
                    <div
                      class="progress-fill"
                      :class="row.fulfillmentPct >= 100 ? 'ok' : row.direction === 'payable' ? 'warn' : ''"
                      :style="{ width: `${row.fulfillmentPct}%` }"
                    />
                  </div>
                  <span class="mono tabular progress-pct">{{ row.fulfillmentPct.toFixed(1) }}%</span>
                </div>
              </td>
              <td>
                <div class="health-badges-cell">
                  <span v-if="row.settledCount > 0" class="pill ok pill-xs">已结清 {{ row.settledCount }}</span>
                  <span v-if="row.preparingCount > 0" class="pill warn pill-xs">准备申请中 {{ row.preparingCount }}</span>
                  <span v-if="row.pendingCount > 0" class="pill slate pill-xs">未触发 {{ row.pendingCount }}</span>
                  <span v-if="row.totalBatches === 0" class="text-muted-cell">暂无批次</span>
                </div>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </div>
  </div>
</template>

<style scoped>
.analytics-2col {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 14px;
  align-items: start;
}

@container main-canvas (max-width: 980px) {
  .analytics-2col {
    grid-template-columns: 1fr;
  }
}

.metric-value--danger {
  color: var(--danger);
}

.metric-value--warn {
  color: var(--warn);
}

.pill-xs {
  font-size: 10px;
}

.head-hint {
  font-size: 11px;
  color: var(--text-muted);
}

.col-share-bar {
  min-width: 140px;
}

.contract-meta {
  margin-left: 6px;
  font-weight: 400;
  color: var(--text-muted);
}

.contract-rate-split {
  font-size: 17px;
}

.row-static {
  cursor: default;
}

.module-tree-cell {
  display: flex;
  align-items: center;
  gap: 6px;
}

.module-branch-icon {
  color: var(--text-faint);
  font-size: 11px;
}

.module-code {
  font-size: 11px;
  color: var(--text-muted);
}

.module-name-root {
  font-weight: 600;
}

.module-name-leaf {
  font-weight: 500;
}

.hours-days-sub {
  font-size: 10.5px;
  color: var(--text-muted);
}

.text-muted-cell {
  color: var(--text-muted);
}

.text-secondary-cell {
  color: var(--text-secondary);
}

.text-warn-cell {
  color: var(--warn);
}

.text-danger-cell {
  color: var(--danger);
}

.progress-track-wide {
  width: 72px;
}

.progress-pct {
  font-size: 11px;
}

.table-empty-cell {
  text-align: center;
  padding: 24px;
  color: var(--text-muted);
}

.entity-name-cell {
  display: flex;
  align-items: center;
  gap: 7px;
  flex-wrap: wrap;
}

.entity-sub {
  font-size: 11px;
  color: var(--text-muted);
}

.health-badges-cell {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  flex-wrap: wrap;
}

.aging-bucket-list {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.aging-bucket-row {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.aging-bucket-meta {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.aging-bucket-count {
  font-size: 12px;
}

.aging-track {
  width: 100%;
  height: 7px;
}

.sub-table-block {
  margin-top: 14px;
  padding-top: 12px;
  border-top: 1px solid var(--border-hairline);
}

.sub-table-title {
  font-size: 11.5px;
  font-weight: 650;
  color: var(--text-secondary);
  margin-bottom: 8px;
}
</style>
