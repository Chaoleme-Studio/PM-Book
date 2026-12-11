<script setup lang="ts">
import { computed } from 'vue';
import { usePmBookStore } from '@/stores/pmbook';
import { workItemTypeLabel } from '@/utils/workItemDisplay';
import { resolveWorklogAttribution } from '@/utils/hierarchyRollup';
import type { Contract, ContractModule, Project, WorkItem, Worklog } from '@/types/pmbook';

interface ContractModuleRowView {
  module: ContractModule;
  depth: number;
  directHours: number;
  descendantHours: number;
  cumulativeHours: number;
  sharePct: number;
}

interface ContractModuleGroupView {
  contract: Contract;
  projectName: string;
  totalHours: number;
  unassignedToModuleHours: number;
  rows: ContractModuleRowView[];
}

const props = defineProps<{
  projectScopeId: string;
  selectedScopeProject: Project | null;
  hoursDivisor: number;
  allActualWorklogs: Worklog[];
  workItemMap: Map<string, WorkItem>;
  budgetScopedLogs: Worklog[];
  singleProjectRollup: ReturnType<ReturnType<typeof usePmBookStore>['computeScopedRollup']>;
  contractGroups: ContractModuleGroupView[];
}>();

const emit = defineEmits<{
  (event: 'select-project', projectId: string): void;
}>();

const store = usePmBookStore();

function rawManDays(hours: number): number {
  return hours / props.hoursDivisor;
}

function formatDays(days: number): string {
  return Number.isFinite(days) ? days.toFixed(2) : '0.00';
}

function formatBudgetDays(days: number): string {
  return Number.isInteger(days) ? String(days) : days.toFixed(1);
}

function pctOf(part: number, total: number): number {
  if (!Number.isFinite(part) || !Number.isFinite(total) || total <= 0) return 0;
  return Math.min(100, Math.max(0, (part / total) * 100));
}

function resolveProjectName(pid: string): string {
  if (!pid || pid === 'COMMON') return '跨项目日常管理';
  return store.getProject(pid)?.name || pid;
}

const budgetScopedProjects = computed<Project[]>(() => {
  if (props.projectScopeId) {
    const p = store.getProject(props.projectScopeId);
    return p ? [p] : [];
  }
  const archivedWithLogs = new Set(props.allActualWorklogs.map((wl) => wl.projectId).filter(Boolean));
  return store.projects.filter((p) => !p.archived || archivedWithLogs.has(p.id));
});

interface BudgetProjectRow {
  project: Project | null;
  projectId: string;
  name: string;
  phase: string;
  archived: boolean;
  budgetDays: number | null;
  inHours: number;
  outHours: number;
  unassignedHours: number;
  totalHours: number;
  inDays: number;
  outDays: number;
  unassignedDays: number;
  totalDays: number;
  remainingDays: number | null;
  burnPct: number | null;
  outSharePct: number;
  inBarPct: number;
  outBarPct: number;
  isOverrun: boolean;
  isNearBudget: boolean;
  isHighScopeCreep: boolean;
  isHealthy: boolean;
}

const budgetProjectRows = computed<BudgetProjectRow[]>(() => {
  const byProject = new Map<
    string,
    { inHours: number; outHours: number; unassignedHours: number }
  >();

  for (const wl of props.budgetScopedLogs) {
    const pid = wl.projectId || 'COMMON';
    const hrs = wl.hours ?? 0;
    const attr = resolveWorklogAttribution(wl, props.workItemMap, store.contracts);
    const cur = byProject.get(pid) ?? { inHours: 0, outHours: 0, unassignedHours: 0 };
    if (attr.contractScope === 'in') cur.inHours += hrs;
    else cur.outHours += hrs;
    if (!attr.contractModuleId) cur.unassignedHours += hrs;
    byProject.set(pid, cur);
  }

  const rows: BudgetProjectRow[] = budgetScopedProjects.value.map((proj) => {
    const stat = byProject.get(proj.id) ?? { inHours: 0, outHours: 0, unassignedHours: 0 };
    const totalHours = stat.inHours + stat.outHours;
    const inDays = rawManDays(stat.inHours);
    const outDays = rawManDays(stat.outHours);
    const unassignedDays = rawManDays(stat.unassignedHours);
    const totalDays = rawManDays(totalHours);
    const budgetDays =
      typeof proj.budgetDays === 'number' && Number.isFinite(proj.budgetDays) && proj.budgetDays > 0
        ? proj.budgetDays
        : null;
    const remainingDays = budgetDays !== null ? budgetDays - totalDays : null;
    const burnPct = budgetDays !== null ? (totalDays / budgetDays) * 100 : null;
    const outSharePct = totalHours > 0 ? (stat.outHours / totalHours) * 100 : 0;

    let inBarPct = 0;
    let outBarPct = 0;
    if (budgetDays !== null) {
      inBarPct = Math.min(100, (inDays / budgetDays) * 100);
      outBarPct = Math.min(Math.max(0, 100 - inBarPct), (outDays / budgetDays) * 100);
    } else if (totalHours > 0) {
      inBarPct = (stat.inHours / totalHours) * 100;
      outBarPct = (stat.outHours / totalHours) * 100;
    }

    const isOverrun = budgetDays !== null && totalDays > budgetDays;
    const isNearBudget = budgetDays !== null && !isOverrun && (burnPct ?? 0) > 85;
    const isHighScopeCreep = totalHours > 0 && outSharePct > 20;
    const isHealthy = budgetDays !== null && !isOverrun && !isNearBudget && !isHighScopeCreep;

    return {
      project: proj,
      projectId: proj.id,
      name: proj.name,
      phase: proj.phase || '进行中',
      archived: Boolean(proj.archived),
      budgetDays,
      inHours: stat.inHours,
      outHours: stat.outHours,
      unassignedHours: stat.unassignedHours,
      totalHours,
      inDays,
      outDays,
      unassignedDays,
      totalDays,
      remainingDays,
      burnPct,
      outSharePct,
      inBarPct,
      outBarPct,
      isOverrun,
      isNearBudget,
      isHighScopeCreep,
      isHealthy,
    };
  });

  if (!props.projectScopeId) {
    const common = byProject.get('COMMON');
    if (common && common.inHours + common.outHours > 0) {
      const totalHours = common.inHours + common.outHours;
      const inDays = rawManDays(common.inHours);
      const outDays = rawManDays(common.outHours);
      const unassignedDays = rawManDays(common.unassignedHours);
      const totalDays = rawManDays(totalHours);
      const outSharePct = (common.outHours / totalHours) * 100;
      rows.push({
        project: null,
        projectId: 'COMMON',
        name: '跨项目日常管理',
        phase: '日常协调',
        archived: false,
        budgetDays: null,
        inHours: common.inHours,
        outHours: common.outHours,
        unassignedHours: common.unassignedHours,
        totalHours,
        inDays,
        outDays,
        unassignedDays,
        totalDays,
        remainingDays: null,
        burnPct: null,
        outSharePct,
        inBarPct: (common.inHours / totalHours) * 100,
        outBarPct: outSharePct,
        isOverrun: false,
        isNearBudget: false,
        isHighScopeCreep: outSharePct > 20,
        isHealthy: false,
      });
    }
  }

  return rows.sort((a, b) => {
    const aAlert = (a.isOverrun ? 4 : 0) + (a.isNearBudget ? 2 : 0) + (a.isHighScopeCreep ? 1 : 0);
    const bAlert = (b.isOverrun ? 4 : 0) + (b.isNearBudget ? 2 : 0) + (b.isHighScopeCreep ? 1 : 0);
    if (bAlert !== aAlert) return bAlert - aAlert;
    return (b.burnPct ?? -1) - (a.burnPct ?? -1) || b.totalHours - a.totalHours;
  });
});

const budgetKpiSummary = computed(() => {
  let totalBudgetDays = 0;
  let projectsWithBudgetCount = 0;
  let inHours = 0;
  let outHours = 0;
  let unassignedHours = 0;
  let overrunCount = 0;
  let nearBudgetCount = 0;
  let highCreepCount = 0;

  for (const r of budgetProjectRows.value) {
    if (r.budgetDays !== null) {
      totalBudgetDays += r.budgetDays;
      projectsWithBudgetCount++;
    }
    inHours += r.inHours;
    outHours += r.outHours;
    unassignedHours += r.unassignedHours;
    if (r.isOverrun) overrunCount++;
    if (r.isNearBudget) nearBudgetCount++;
    if (r.isHighScopeCreep) highCreepCount++;
  }

  const totalHours = inHours + outHours;
  const totalDays = rawManDays(totalHours);
  const inDays = rawManDays(inHours);
  const outDays = rawManDays(outHours);
  const burnPct = totalBudgetDays > 0 ? (totalDays / totalBudgetDays) * 100 : null;
  const inSharePct = totalHours > 0 ? (inHours / totalHours) * 100 : 0;
  const scopeCreepPct = totalHours > 0 ? (outHours / totalHours) * 100 : 0;

  return {
    totalBudgetDays,
    projectsWithBudgetCount,
    totalHours,
    totalDays,
    inHours,
    inDays,
    outHours,
    outDays,
    unassignedHours,
    burnPct,
    inSharePct,
    scopeCreepPct,
    overrunCount,
    nearBudgetCount,
    highCreepCount,
  };
});

const selectedScopeBudgetHours = computed<number>(() => {
  const proj = props.selectedScopeProject;
  if (!proj || typeof proj.budgetDays !== 'number' || proj.budgetDays <= 0) return 0;
  return proj.budgetDays * props.hoursDivisor;
});

interface OutOfContractConsumerRow {
  key: string;
  itemId: string;
  hasItem: boolean;
  title: string;
  typeLabel: string;
  projectId: string;
  projectName: string;
  hours: number;
  manDays: number;
  shareOfOutPct: number;
  shareOfTotalPct: number;
}

const outOfContractConsumers = computed<OutOfContractConsumerRow[]>(() => {
  const agg = new Map<string, { itemId: string; projectId: string; hours: number }>();
  for (const wl of props.budgetScopedLogs) {
    const attr = resolveWorklogAttribution(wl, props.workItemMap, store.contracts);
    if (attr.contractScope !== 'out') continue;
    const pid = wl.projectId || attr.projectId || 'COMMON';
    const key = wl.itemId ? `ITEM:${wl.itemId}` : `UNBOUND:${pid}`;
    const cur = agg.get(key) ?? { itemId: wl.itemId || '', projectId: pid, hours: 0 };
    cur.hours += wl.hours ?? 0;
    agg.set(key, cur);
  }

  const outTotal = budgetKpiSummary.value.outHours;
  const allTotal = budgetKpiSummary.value.totalHours;

  return [...agg.entries()]
    .sort((a, b) => b[1].hours - a[1].hours)
    .slice(0, 15)
    .map(([key, entry]) => {
      const item = entry.itemId ? props.workItemMap.get(entry.itemId) ?? null : null;
      const pid = item?.projectId || entry.projectId || 'COMMON';
      return {
        key,
        itemId: entry.itemId,
        hasItem: Boolean(item),
        title: item ? item.title : '未关联事项的合同外工时',
        typeLabel: item ? workItemTypeLabel(item) : '日常',
        projectId: pid,
        projectName: resolveProjectName(pid),
        hours: entry.hours,
        manDays: rawManDays(entry.hours),
        shareOfOutPct: outTotal > 0 ? (entry.hours / outTotal) * 100 : 0,
        shareOfTotalPct: allTotal > 0 ? (entry.hours / allTotal) * 100 : 0,
      };
    });
});
</script>

<template>
  <div
    id="analytics-panel-budget"
    role="tabpanel"
    aria-labelledby="analytics-tab-budget"
  >
    <!-- Top 4 KPI Cards -->
    <div class="metric-strip">
      <div class="metric-tile">
        <div class="metric-label">
          <span>总预算人天</span>
          <span class="pill slate pill-xs">{{ budgetKpiSummary.projectsWithBudgetCount }} 个项目</span>
        </div>
        <div class="metric-value">
          {{ budgetKpiSummary.totalBudgetDays > 0 ? formatBudgetDays(budgetKpiSummary.totalBudgetDays) : '—' }}
          <span v-if="budgetKpiSummary.totalBudgetDays > 0" class="metric-unit">人天</span>
        </div>
        <div class="metric-sub">
          标准折算 {{ hoursDivisor }}h = 1 人天
        </div>
      </div>

      <div class="metric-tile">
        <div class="metric-label">
          <span>累计实际投入</span>
          <span
            v-if="budgetKpiSummary.burnPct !== null"
            class="pill pill-xs"
            :class="budgetKpiSummary.burnPct > 100 ? 'danger' : budgetKpiSummary.burnPct > 85 ? 'warn' : 'ok'"
          >
            已燃尽 {{ budgetKpiSummary.burnPct.toFixed(1) }}%
          </span>
        </div>
        <div
          class="metric-value"
          :class="{
            'metric-value--danger': budgetKpiSummary.burnPct !== null && budgetKpiSummary.burnPct > 100,
            'metric-value--warn': budgetKpiSummary.burnPct !== null && budgetKpiSummary.burnPct > 85 && budgetKpiSummary.burnPct <= 100,
          }"
        >
          {{ formatDays(budgetKpiSummary.totalDays) }}
          <span class="metric-unit">人天</span>
        </div>
        <div class="metric-sub">
          {{ budgetKpiSummary.totalHours.toFixed(1) }}h · 已剔除计划/预填工时
        </div>
      </div>

      <div class="metric-tile">
        <div class="metric-label">
          <span>合同内交付投入</span>
          <span class="pill ok pill-xs">{{ budgetKpiSummary.inSharePct.toFixed(1) }}%</span>
        </div>
        <div class="metric-value">
          {{ formatDays(budgetKpiSummary.inDays) }}
          <span class="metric-unit">人天</span>
        </div>
        <div class="metric-sub">
          {{ budgetKpiSummary.inHours.toFixed(1) }}h · 占实际投入 {{ budgetKpiSummary.inSharePct.toFixed(1) }}%
        </div>
      </div>

      <div class="metric-tile">
        <div class="metric-label">
          <span>合同外范围蔓延</span>
          <span
            class="pill pill-xs"
            :class="budgetKpiSummary.scopeCreepPct > 30 ? 'danger' : budgetKpiSummary.scopeCreepPct > 20 ? 'warn' : 'slate'"
          >
            占比 {{ budgetKpiSummary.scopeCreepPct.toFixed(1) }}%
          </span>
        </div>
        <div
          class="metric-value"
          :class="{
            'metric-value--danger': budgetKpiSummary.scopeCreepPct > 30,
            'metric-value--warn': budgetKpiSummary.scopeCreepPct > 20 && budgetKpiSummary.scopeCreepPct <= 30,
          }"
        >
          {{ formatDays(budgetKpiSummary.outDays) }}
          <span class="metric-unit">人天</span>
        </div>
        <div class="metric-sub">
          {{ budgetKpiSummary.outHours.toFixed(1) }}h ·
          {{ budgetKpiSummary.scopeCreepPct > 20 ? '合同外占比偏高 (>20%)' : '范围蔓延受控 (<=20%)' }}
        </div>
      </div>
    </div>

    <!-- Project Budget Burn & Scope Breakdown Table -->
    <div class="panel-card">
      <div class="panel-head">
        <div class="panel-title">
          <span>{{ selectedScopeProject ? `单项目预算燃尽 · ${selectedScopeProject.name}` : '多项目预算燃尽与合同范围对比' }}</span>
          <span v-if="budgetKpiSummary.overrunCount > 0" class="pill danger pill-xs">
            超预算 {{ budgetKpiSummary.overrunCount }}
          </span>
          <span v-if="budgetKpiSummary.nearBudgetCount > 0" class="pill warn pill-xs">
            接近预算 {{ budgetKpiSummary.nearBudgetCount }}
          </span>
          <span v-if="budgetKpiSummary.highCreepCount > 0" class="pill warn pill-xs">
            范围蔓延偏高 {{ budgetKpiSummary.highCreepCount }}
          </span>
        </div>
        <div class="panel-head-controls">
          <span class="burn-legend">
            <span class="burn-legend-item"><span class="burn-dot is-in" />合同内</span>
            <span class="burn-legend-item"><span class="burn-dot is-out" />合同外</span>
          </span>
          <span class="head-hint">
            {{ selectedScopeProject ? '仅统计已发生工时' : '点击项目行可下钻至单项目合同拆解' }}
          </span>
        </div>
      </div>
      <div class="dense-table-wrap">
        <table class="dense-table">
          <thead>
            <tr>
              <th class="cell-wrap">项目名称与阶段</th>
              <th>预算 (人天)</th>
              <th>合同内投入 (人天)</th>
              <th>合同外投入 (人天)</th>
              <th>未归属模块投入 (人天)</th>
              <th>剩余预算 (人天)</th>
              <th class="col-burn-bar">预算燃尽进度</th>
              <th>健康状态</th>
            </tr>
          </thead>
          <tbody>
            <tr
              v-for="row in budgetProjectRows"
              :key="row.projectId"
              :class="{ 'row-static': row.projectId === 'COMMON' }"
              @click="row.projectId !== 'COMMON' && emit('select-project', row.projectId)"
            >
              <td class="cell-wrap">
                <div class="entity-name-cell">
                  <strong>{{ row.name }}</strong>
                  <span class="pill slate pill-xs">{{ row.phase }}</span>
                  <span v-if="row.archived" class="pill slate pill-xs">已归档</span>
                </div>
              </td>
              <td class="mono tabular">
                {{ row.budgetDays !== null ? formatBudgetDays(row.budgetDays) : '未设预算' }}
              </td>
              <td class="mono tabular">
                {{ formatDays(row.inDays) }}
                <span class="hours-days-sub">({{ row.inHours.toFixed(1) }}h)</span>
              </td>
              <td class="mono tabular" :class="row.isHighScopeCreep ? 'text-warn-cell' : ''">
                {{ formatDays(row.outDays) }}
                <span class="hours-days-sub">({{ row.outHours.toFixed(1) }}h)</span>
              </td>
              <td class="mono tabular text-secondary-cell">
                {{ formatDays(row.unassignedDays) }}
              </td>
              <td class="mono tabular" :class="row.remainingDays !== null && row.remainingDays < 0 ? 'text-danger-cell' : ''">
                <template v-if="row.remainingDays === null">—</template>
                <template v-else-if="row.remainingDays < 0">
                  <strong>超支 {{ formatDays(Math.abs(row.remainingDays)) }} 人天</strong>
                </template>
                <template v-else>{{ formatDays(row.remainingDays) }}</template>
              </td>
              <td>
                <div class="burn-stack-wrap">
                  <div
                    class="burn-stack-track"
                    :title="`合同内 ${formatDays(row.inDays)} 人天 / 合同外 ${formatDays(row.outDays)} 人天`"
                  >
                    <div class="burn-stack-seg is-in" :style="{ width: `${row.inBarPct}%` }" />
                    <div class="burn-stack-seg is-out" :style="{ width: `${row.outBarPct}%` }" />
                  </div>
                  <span
                    class="mono tabular progress-pct"
                    :class="row.isOverrun ? 'text-danger-cell' : row.isNearBudget ? 'text-warn-cell' : ''"
                  >
                    {{ row.burnPct !== null ? `${row.burnPct.toFixed(1)}%` : '—' }}
                  </span>
                </div>
              </td>
              <td>
                <div class="health-badges-cell">
                  <span v-if="row.isOverrun" class="pill danger pill-xs">已超预算</span>
                  <span v-else-if="row.isNearBudget" class="pill warn pill-xs">接近预算 &gt;85%</span>
                  <span v-else-if="row.budgetDays === null" class="pill slate pill-xs">未设预算</span>
                  <span v-if="row.isHighScopeCreep" class="pill warn pill-xs">
                    合同外占比偏高 {{ row.outSharePct.toFixed(0) }}%
                  </span>
                  <span v-if="row.isHealthy" class="pill ok pill-xs">健康</span>
                </div>
              </td>
            </tr>
            <tr v-if="budgetProjectRows.length === 0">
              <td colspan="8" class="table-empty-cell">当前范围内暂无项目预算或工时数据。</td>
            </tr>
          </tbody>
        </table>
      </div>
    </div>

    <!-- Single-Project Deep Per-Contract & Per-Module Burn Breakdown -->
    <div v-if="selectedScopeProject" class="panel-card">
      <div class="panel-head">
        <div class="panel-title">
          <span>单项目合同与功能模块燃尽拆解</span>
          <span class="pill accent pill-xs">{{ selectedScopeProject.name }}</span>
          <span class="pill slate mono">
            累计 {{ formatDays(rawManDays(singleProjectRollup.totalHours)) }} 人天 ({{ singleProjectRollup.totalHours.toFixed(1) }}h)
          </span>
        </div>
        <span class="head-hint">
          {{ selectedScopeBudgetHours > 0 ? `项目预算基线 ${formatBudgetDays(selectedScopeProject.budgetDays ?? 0)} 人天 (${selectedScopeBudgetHours.toFixed(0)}h)` : '未设置项目预算基线' }}
        </span>
      </div>
      <div class="dense-table-wrap">
        <table class="dense-table">
          <thead>
            <tr>
              <th class="cell-wrap">合同 / 功能模块编码与名称</th>
              <th>范围</th>
              <th>累计工时</th>
              <th>折算人天</th>
              <th>占实际总投入</th>
              <th class="col-share-bar">占项目预算</th>
            </tr>
          </thead>
          <tbody>
            <template v-for="grp in contractGroups" :key="grp.contract.id">
              <tr class="group-row">
                <td colspan="2">
                  {{ grp.contract.name }}
                  <span class="mono contract-meta">{{ grp.contract.code }}</span>
                </td>
                <td class="mono tabular"><strong>{{ grp.totalHours.toFixed(1) }}h</strong></td>
                <td class="mono tabular"><strong>{{ formatDays(rawManDays(grp.totalHours)) }} d</strong></td>
                <td class="mono tabular">{{ pctOf(grp.totalHours, singleProjectRollup.totalHours).toFixed(1) }}%</td>
                <td class="mono tabular text-muted-cell">
                  {{ selectedScopeBudgetHours > 0 ? `${((grp.totalHours / selectedScopeBudgetHours) * 100).toFixed(1)}%` : '—' }}
                </td>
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
                <td class="mono tabular">{{ row.cumulativeHours.toFixed(1) }}h</td>
                <td class="mono tabular"><strong>{{ formatDays(rawManDays(row.cumulativeHours)) }} d</strong></td>
                <td class="mono tabular">{{ row.sharePct.toFixed(1) }}%</td>
                <td>
                  <div v-if="selectedScopeBudgetHours > 0" class="progress-mini">
                    <div class="progress-track progress-track-wide">
                      <div
                        class="progress-fill"
                        :class="row.module.scope === 'in' ? 'ok' : 'warn'"
                        :style="{ width: `${Math.min(100, (row.cumulativeHours / selectedScopeBudgetHours) * 100)}%` }"
                      />
                    </div>
                    <span class="mono tabular progress-pct">
                      {{ ((row.cumulativeHours / selectedScopeBudgetHours) * 100).toFixed(1) }}%
                    </span>
                  </div>
                  <span v-else class="text-muted-cell">—</span>
                </td>
              </tr>
            </template>
            <tr v-if="singleProjectRollup.unassignedModuleHours > 0" class="row-static row-unassigned">
              <td class="cell-wrap"><strong>未关联合同模块的工作</strong></td>
              <td><span class="pill slate pill-xs">未关联</span></td>
              <td class="mono tabular">{{ singleProjectRollup.unassignedModuleHours.toFixed(1) }}h</td>
              <td class="mono tabular"><strong>{{ formatDays(rawManDays(singleProjectRollup.unassignedModuleHours)) }} d</strong></td>
              <td class="mono tabular">
                {{ pctOf(singleProjectRollup.unassignedModuleHours, singleProjectRollup.totalHours).toFixed(1) }}%
              </td>
              <td class="mono tabular text-muted-cell">
                {{ selectedScopeBudgetHours > 0 ? `${((singleProjectRollup.unassignedModuleHours / selectedScopeBudgetHours) * 100).toFixed(1)}%` : '—' }}
              </td>
            </tr>
            <tr v-if="contractGroups.length === 0 && singleProjectRollup.unassignedModuleHours === 0">
              <td colspan="6" class="table-empty-cell">该项目暂无合同模块或实际工时记录。</td>
            </tr>
          </tbody>
        </table>
      </div>
    </div>

    <!-- Out-of-Contract Top Consumers Ranking -->
    <div class="panel-card">
      <div class="panel-head">
        <div class="panel-title">
          <span>合同外范围蔓延消耗排行（Top 15）</span>
          <span class="pill warn mono">合计 {{ formatDays(budgetKpiSummary.outDays) }} 人天</span>
        </div>
        <span class="head-hint">用于与甲方复盘合同外新增需求/额外支撑的工作量证据（点击事项可查看详情）</span>
      </div>
      <div class="dense-table-wrap">
        <table class="dense-table">
          <thead>
            <tr>
              <th>编号</th>
              <th>类型</th>
              <th class="cell-wrap">需求 / 任务标题</th>
              <th>所属项目</th>
              <th>累计合同外工时</th>
              <th>折算人天</th>
              <th class="col-share-bar">占合同外投入</th>
            </tr>
          </thead>
          <tbody>
            <tr
              v-for="row in outOfContractConsumers"
              :key="row.key"
              :class="{ 'row-static': !row.hasItem }"
              @click="row.hasItem && store.openInspector('item', row.itemId)"
            >
              <td class="mono text-muted-cell">{{ row.itemId || '—' }}</td>
              <td>
                <span class="pill pill-square pill-sm-type" :class="row.typeLabel === '需求' ? 'accent' : 'slate'">
                  {{ row.typeLabel }}
                </span>
              </td>
              <td class="cell-wrap"><strong>{{ row.title }}</strong></td>
              <td>{{ row.projectName }}</td>
              <td class="mono tabular"><strong>{{ row.hours.toFixed(1) }}h</strong></td>
              <td class="mono tabular">{{ formatDays(row.manDays) }} d</td>
              <td>
                <div class="progress-mini">
                  <div class="progress-track progress-track-wide">
                    <div class="progress-fill warn" :style="{ width: `${row.shareOfOutPct}%` }" />
                  </div>
                  <span class="mono tabular progress-pct">{{ row.shareOfOutPct.toFixed(1) }}%</span>
                </div>
              </td>
            </tr>
            <tr v-if="outOfContractConsumers.length === 0">
              <td colspan="7" class="table-empty-cell">当前范围内暂无合同外工时消耗。</td>
            </tr>
          </tbody>
        </table>
      </div>
    </div>
  </div>
</template>

<style scoped>
.metric-value--danger {
  color: var(--danger);
}

.metric-value--warn {
  color: var(--warn);
}

.metric-unit {
  font-size: 12px;
  font-weight: 500;
  color: var(--text-muted);
  margin-left: 2px;
}

.pill-xs {
  font-size: 10px;
}

.pill-sm-type {
  font-size: 10.5px;
}

.panel-head-controls {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.head-hint {
  font-size: 11px;
  color: var(--text-muted);
}

.col-share-bar {
  min-width: 140px;
}

.col-burn-bar {
  min-width: 165px;
}

.burn-legend {
  display: inline-flex;
  align-items: center;
  gap: 10px;
  font-size: 11px;
  color: var(--text-secondary);
}

.burn-legend-item {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}

.burn-dot {
  width: 8px;
  height: 8px;
  border-radius: 2px;
  display: inline-block;
}

.burn-dot.is-in,
.burn-stack-seg.is-in {
  background: var(--ok);
}

.burn-dot.is-out,
.burn-stack-seg.is-out {
  background: var(--warn);
}

.burn-stack-wrap {
  display: flex;
  align-items: center;
  gap: 7px;
}

.burn-stack-track {
  display: flex;
  width: 96px;
  height: 7px;
  border-radius: 99px;
  background: var(--bg-code);
  overflow: hidden;
  flex-shrink: 0;
}

.burn-stack-seg {
  height: 100%;
  flex-shrink: 0;
}

.health-badges-cell {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  flex-wrap: wrap;
}

.contract-meta {
  margin-left: 6px;
  font-weight: 400;
  color: var(--text-muted);
}

.row-static {
  cursor: default;
}

.row-unassigned {
  background: var(--bg-surface-2);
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
</style>
