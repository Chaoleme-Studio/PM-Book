<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import {
  Check,
  Copy,
  Flag,
  Paperclip,
  Pencil,
  Plus,
  Search,
  Terminal,
  Trash2,
  X,
} from 'lucide-vue-next';
import { usePmBookStore } from '@/stores/pmbook';
import SearchableSelect, { type SearchableSelectOption } from '@/components/SearchableSelect';
import { flattenHierarchyTree, resolveItemAttribution } from '@core/hierarchyRollup';
import { parseLocalDate } from '@core/week';
import type { Milestone, MilestoneStatus, WorkItem } from '@/types/pmbook';

type StatusFilter = '全部' | MilestoneStatus;

const MILESTONE_STATUSES: MilestoneStatus[] = ['未开始', '进行中', '已完成', '已延期'];
const PHASE_PRESETS = ['立项', '需求评审', '设计评审', '提测', 'UAT', '上线', '初验', '终验', '结项'];

const store = usePmBookStore();

const selectedProjectFilter = ref<string>(store.activeTab.projectId ?? 'ALL');
const statusFilter = ref<StatusFilter>('全部');
const searchQuery = ref('');
const viewMode = ref<'project' | 'contract'>('project');
const selectedContractFilter = ref('ALL');
const selectedModuleFilter = ref('ALL');

// Quick create form state
const newProjectId = ref<string>(store.scopedProject?.id ?? store.activeProjects[0]?.id ?? '');
const newContractId = ref('');
const newModuleId = ref('');
const newPhase = ref<string>('需求评审');
const newTitle = ref<string>('');
const newTargetDate = ref<string>(store.currentDate);
const newOwnerId = ref<string>('U-ME');
const newDeliverables = ref<string>('');
const newNote = ref<string>('');

// Inline edit state
const editingId = ref<string | null>(null);
const editProjectId = ref<string>('');
const editContractId = ref('');
const editModuleId = ref('');
const editPhase = ref<string>('');
const editTitle = ref<string>('');
const editTargetDate = ref<string>('');
const editCompletedDate = ref<string>('');
const editStatus = ref<MilestoneStatus>('未开始');
const editOwnerId = ref<string>('U-ME');
const editDeliverables = ref<string>('');
const editFileIds = ref<string[]>([]);
const editFileToAdd = ref<string>('');
const editNote = ref<string>('');
const highlightedId = ref<string | null>(null);

function focusMilestoneRow(msId: string): void {
  highlightedId.value = highlightedId.value === msId ? null : msId;
  if (highlightedId.value) {
    const el = document.getElementById(`ms-row-${msId}`);
    el?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }
}

// Color rail fill strictly for the contiguous completed prefix from node 0 so out-of-order completion never misleads!
function getGroupProgressPercent(items: Milestone[]): number {
  if (items.length === 0) return 0;
  let contiguousDone = 0;
  for (const m of items) {
    if (m.status === '已完成') contiguousDone += 1;
    else break;
  }
  if (contiguousDone === 0) return 0;
  if (items.length === 1) return 100;
  if (contiguousDone >= items.length) return 100;
  return Math.round(((contiguousDone - 1) / (items.length - 1)) * 100);
}

function getProjectFiles(pid: string) {
  if (!pid) return store.files;
  return store.files.filter((f) => f.projectId === pid);
}

function getUnlinkedProjectFiles(pid: string) {
  const linked = new Set(editFileIds.value);
  return getProjectFiles(pid).filter((f) => !linked.has(f.id));
}

function handleAddEditFile(): void {
  const fid = editFileToAdd.value;
  if (!fid) return;
  if (!editFileIds.value.includes(fid)) {
    editFileIds.value.push(fid);
  }
  editFileToAdd.value = '';
}

function removeEditFile(fileId: string): void {
  editFileIds.value = editFileIds.value.filter((id) => id !== fileId);
}

function modulesForContractOptions(contractId: string): SearchableSelectOption[] {
  return modulesForContract(contractId).map((mod) => ({
    value: mod.id,
    label: mod.label,
    keywords: `${mod.id} ${mod.label}`,
  }));
}

const editUnlinkedFileOptions = computed<SearchableSelectOption[]>(() =>
  getUnlinkedProjectFiles(editProjectId.value).map((f) => ({
    value: f.id,
    label: `${f.folder} / ${f.name}`,
    keywords: `${f.id} ${f.folder} ${f.name}`,
  }))
);

const scopedProj = computed(() => store.scopedProject);
const today = computed(() => store.currentDate);

function contractsForProject(projectId: string) {
  return store.contracts.filter((contract) => !projectId || contract.projectId === projectId);
}

function modulesForContract(contractId: string) {
  const contract = store.contracts.find((entry) => entry.id === contractId);
  return flattenHierarchyTree(contract?.modules ?? [], (module) => module.name).map((entry) => ({
    id: entry.node.id,
    name: entry.node.name,
    ancestorPath: entry.pathNames.slice(0, -1).join(' / '),
    label: entry.pathNames.join(' / '),
  }));
}

function moduleIsWithin(contractId: string, moduleId: string, ancestorId: string): boolean {
  const modules = store.contracts.find((contract) => contract.id === contractId)?.modules ?? [];
  const byId = new Map(modules.map((module) => [module.id, module]));
  const seen = new Set<string>();
  let current: string | null | undefined = moduleId;
  while (current && !seen.has(current)) {
    if (current === ancestorId) return true;
    seen.add(current);
    current = byId.get(current)?.parentId;
  }
  return false;
}

function milestoneModuleLabel(ms: Milestone): string {
  const contract = store.contracts.find((entry) => entry.id === ms.contractId);
  if (!contract) return ms.contractId ? '合同已移除' : '';
  const module = modulesForContract(contract.id).find((entry) => entry.id === ms.contractModuleId);
  return module ? `${contract.name} / ${module.label}` : contract.name;
}

watch(newProjectId, (projectId) => {
  if (!contractsForProject(projectId).some((contract) => contract.id === newContractId.value)) {
    newContractId.value = '';
    newModuleId.value = '';
  }
});
watch(newContractId, () => { newModuleId.value = ''; });
watch(editProjectId, (projectId) => {
  if (!contractsForProject(projectId).some((contract) => contract.id === editContractId.value)) {
    editContractId.value = '';
    editModuleId.value = '';
  }
});
watch(selectedContractFilter, () => { selectedModuleFilter.value = 'ALL'; });
watch(selectedProjectFilter, (projectId) => {
  if (selectedContractFilter.value !== 'ALL' && !contractsForProject(projectId === 'ALL' ? '' : projectId).some((ct) => ct.id === selectedContractFilter.value)) {
    selectedContractFilter.value = 'ALL';
  }
});

const newProjectOptions = computed(() => {
  const active = store.activeProjects;
  if (!newProjectId.value || active.some((p) => p.id === newProjectId.value)) {
    return active;
  }
  const cur = store.projects.find((p) => p.id === newProjectId.value);
  return cur ? [cur, ...active] : active;
});

const editProjectOptions = computed(() => {
  const active = store.activeProjects;
  const origPid = store.milestones.find((m) => m.id === editingId.value)?.projectId;
  const extraIds = [origPid, editProjectId.value].filter(
    (pid): pid is string => Boolean(pid) && !active.some((p) => p.id === pid)
  );
  const extras = [...new Set(extraIds)]
    .map((pid) => store.projects.find((p) => p.id === pid))
    .filter((p): p is NonNullable<typeof p> => Boolean(p));
  return [...extras, ...active];
});

const editOwnerOptions = computed(() => {
  const active = store.activePeople;
  const origOwnerId = store.milestones.find((m) => m.id === editingId.value)?.ownerId;
  const extraIds = [origOwnerId, editOwnerId.value].filter(
    (uid): uid is string => Boolean(uid) && !active.some((p) => p.id === uid)
  );
  const extras = [...new Set(extraIds)]
    .map((uid) => store.people.find((p) => p.id === uid))
    .filter((p): p is NonNullable<typeof p> => Boolean(p));
  return [...extras, ...active];
});

watch(
  () => [editingId.value, editProjectId.value] as const,
  ([curId, nextPid], [prevId, prevPid]) => {
    if (curId && curId === prevId && nextPid !== prevPid) {
      const validIds = new Set(getProjectFiles(nextPid).map((f) => f.id));
      editFileIds.value = editFileIds.value.filter((fid) => validIds.has(fid));
      editFileToAdd.value = '';
    }
  }
);

watch(
  () => [editingId.value, editStatus.value] as const,
  ([curId, nextStatus], [prevId, prevStatus]) => {
    if (curId && curId === prevId && nextStatus !== prevStatus && nextStatus !== '已完成') {
      editCompletedDate.value = '';
    }
  }
);

watch(
  () => store.activeTab.projectId,
  (pid) => {
    selectedProjectFilter.value = pid ?? 'ALL';
  }
);

watch(
  () => [store.scopedProject?.id, selectedProjectFilter.value, store.activeProjects.length, store.projects.length],
  () => {
    if (selectedProjectFilter.value !== 'ALL') {
      newProjectId.value = selectedProjectFilter.value;
    } else if (store.scopedProject) {
      newProjectId.value = store.scopedProject.id;
    } else if (!newProjectId.value || !store.activeProjects.some((p) => p.id === newProjectId.value)) {
      newProjectId.value = store.activeProjects[0]?.id ?? '';
    }
  }
);

function statusTone(status: MilestoneStatus): string {
  if (status === '已完成') return 'ok';
  if (status === '进行中') return 'accent';
  if (status === '已延期') return 'danger';
  return 'slate';
}

function getDaysDelta(targetDate: string): number | null {
  const target = parseLocalDate(targetDate);
  const refDt = parseLocalDate(today.value);
  if (!target || !refDt) return null;
  return Math.round((target.getTime() - refDt.getTime()) / 86400000);
}

function getCountdownBadge(ms: Milestone): { label: string; tone: string } {
  if (ms.status === '已完成') {
    return {
      label: ms.completedDate ? `完成于 ${ms.completedDate}` : '已达成',
      tone: 'ok',
    };
  }
  const delta = getDaysDelta(ms.targetDate);
  if (delta === null) return { label: '日期待定', tone: 'slate' };
  if (delta < 0) return { label: `已逾期 ${Math.abs(delta)} 天`, tone: 'danger' };
  if (delta === 0) return { label: '今日到期', tone: 'warn' };
  if (delta <= 7) return { label: `剩余 ${delta} 天`, tone: 'warn' };
  return { label: `剩余 ${delta} 天`, tone: 'slate' };
}

const projectScopedMilestones = computed<Milestone[]>(() => {
  const list =
    selectedProjectFilter.value === 'ALL'
      ? store.milestones
      : store.milestones.filter((m) => m.projectId === selectedProjectFilter.value);
  const scoped = list.filter((ms) => {
    if (viewMode.value === 'project') return !ms.contractModuleId && (selectedContractFilter.value === 'ALL' || ms.contractId === selectedContractFilter.value);
    if (!ms.contractId || !ms.contractModuleId) return false;
    if (selectedContractFilter.value !== 'ALL' && ms.contractId !== selectedContractFilter.value) return false;
    return selectedModuleFilter.value === 'ALL' || moduleIsWithin(ms.contractId, ms.contractModuleId, selectedModuleFilter.value);
  });
  return [...scoped].sort((a, b) => a.targetDate.localeCompare(b.targetDate));
});

const statusCounts = computed(() => {
  const base = projectScopedMilestones.value;
  return {
    all: base.length,
    未开始: base.filter((m) => m.status === '未开始').length,
    进行中: base.filter((m) => m.status === '进行中').length,
    已完成: base.filter((m) => m.status === '已完成').length,
    已延期: base.filter((m) => m.status === '已延期').length,
  };
});

const overdueCount = computed(
  () =>
    projectScopedMilestones.value.filter(
      (m) => m.status !== '已完成' && (getDaysDelta(m.targetDate) ?? 0) < 0
    ).length
);

const filteredMilestones = computed<Milestone[]>(() => {
  const q = searchQuery.value.trim().toLowerCase();
  return projectScopedMilestones.value.filter((m) => {
    if (statusFilter.value !== '全部' && m.status !== statusFilter.value) return false;
    if (q) {
      const hay = `${m.id} ${m.phase} ${m.title} ${m.deliverables} ${m.note}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
});

interface TimelineGroup {
  projectId: string;
  projectName: string;
  projectColor: string;
  projectPhase: string;
  items: Milestone[];
  completedCount: number;
}

const timelineGroups = computed<TimelineGroup[]>(() => {
  const map = new Map<string, Milestone[]>();
  for (const m of filteredMilestones.value) {
    const key = m.projectId || 'UNASSIGNED';
    if (!map.has(key)) map.set(key, []);
    map.get(key)!.push(m);
  }
  const groups: TimelineGroup[] = [];
  for (const [pid, items] of map.entries()) {
    const proj = pid === 'UNASSIGNED' ? null : store.getProject(pid);
    const sorted = [...items].sort((a, b) => a.targetDate.localeCompare(b.targetDate));
    groups.push({
      projectId: pid,
      projectName: proj ? proj.name : '跨项目通用里程碑',
      projectColor: proj ? proj.color : 'var(--accent)',
      projectPhase: proj ? proj.phase : '全局阶段',
      items: sorted,
      completedCount: sorted.filter((x) => x.status === '已完成').length,
    });
  }
  return groups;
});

const ganttRows = computed(() => {
  const rows = new Map<string, {
    key: string;
    label: string;
    moduleName: string;
    ancestorPath: string;
    contractName: string;
    contractCode: string;
    milestones: Milestone[];
    ranges: WorkItem[];
  }>();
  for (const contract of contractsForProject(selectedProjectFilter.value === 'ALL' ? '' : selectedProjectFilter.value)) {
    if (selectedContractFilter.value !== 'ALL' && contract.id !== selectedContractFilter.value) continue;
    for (const module of modulesForContract(contract.id)) {
      if (selectedModuleFilter.value !== 'ALL' && !moduleIsWithin(contract.id, module.id, selectedModuleFilter.value)) continue;
      const key = `${contract.id}:${module.id}`;
      rows.set(key, {
        key,
        label: `${contract.name} / ${module.label}`,
        moduleName: module.name,
        ancestorPath: module.ancestorPath,
        contractName: contract.name,
        contractCode: contract.code || contract.id,
        milestones: [],
        ranges: [],
      });
    }
  }
  for (const ms of filteredMilestones.value) {
    if (ms.contractId && ms.contractModuleId) rows.get(`${ms.contractId}:${ms.contractModuleId}`)?.milestones.push(ms);
  }
  const itemById = new Map(store.workItems.map((item) => [item.id, item]));
  for (const item of store.workItems) {
    if (selectedProjectFilter.value !== 'ALL' && item.projectId !== selectedProjectFilter.value) continue;
    if (!item.startDate || !item.endDate || item.startDate > item.endDate) continue;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(item.startDate) || !/^\d{4}-\d{2}-\d{2}$/.test(item.endDate)) continue;
    if (!Number.isFinite(Date.parse(`${item.startDate}T00:00:00Z`)) || !Number.isFinite(Date.parse(`${item.endDate}T00:00:00Z`))) continue;
    const attr = resolveItemAttribution(item, itemById, store.contracts);
    rows.get(`${attr.contractId}:${attr.contractModuleId}`)?.ranges.push(item);
  }
  return [...rows.values()].map((row) => {
    const grouped = new Map<string, Milestone[]>();
    for (const ms of row.milestones) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(ms.targetDate) || !Number.isFinite(Date.parse(`${ms.targetDate}T00:00:00Z`))) continue;
      const items = grouped.get(ms.targetDate) ?? [];
      items.push(ms);
      grouped.set(ms.targetDate, items);
    }
    return { ...row, points: [...grouped].map(([date, items]) => ({ date, items })) };
  });
});

const ganttScale = computed(() => {
  const allDates = ganttRows.value.flatMap((row) => [
    ...row.points.map((point) => point.date),
    ...row.ranges.flatMap((item) => [item.startDate!, item.endDate!]),
  ]);
  const dates = allDates.map((date) => Date.parse(`${date}T00:00:00Z`)).filter(Number.isFinite);
  if (!dates.length) return null;
  const first = new Date(Math.min(...dates));
  const last = new Date(Math.max(...dates));
  const start = Date.UTC(first.getUTCFullYear(), first.getUTCMonth(), 1);
  const end = Date.UTC(last.getUTCFullYear(), last.getUTCMonth() + 1, 1);
  const monthCount = (last.getUTCFullYear() - first.getUTCFullYear()) * 12 + last.getUTCMonth() - first.getUTCMonth() + 1;
  const step = Math.max(1, Math.ceil(monthCount / 24));
  const ticks: Array<{ label: string; left: number }> = [];
  for (let index = 0; index < monthCount; index += step) {
    const point = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + index, 1));
    ticks.push({ label: `${point.getUTCFullYear()}-${String(point.getUTCMonth() + 1).padStart(2, '0')}`, left: ((point.getTime() - start) / (end - start)) * 100 });
  }
  return { start, end, ticks, width: Math.max(720, Math.min(2600, monthCount * 105)) };
});

function ganttLeft(date: string): number {
  if (!ganttScale.value) return 0;
  const value = Date.parse(`${date}T00:00:00Z`);
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(100, ((value - ganttScale.value.start) / (ganttScale.value.end - ganttScale.value.start)) * 100));
}

const canCreate = computed(
  () => newTitle.value.trim().length > 0 && (newProjectId.value.length > 0 || store.activeProjects.length === 0)
);

function submitCreate(): void {
  const title = newTitle.value.trim();
  if (!title) return;
  store.createMilestone({
    projectId: newProjectId.value,
    contractId: newContractId.value || undefined,
    contractModuleId: newModuleId.value || undefined,
    phase: newPhase.value.trim() || '阶段交付',
    title,
    targetDate: newTargetDate.value || today.value,
    ownerId: newOwnerId.value || 'U-ME',
    deliverables: newDeliverables.value.trim(),
    note: newNote.value.trim(),
  });
  newTitle.value = '';
  newDeliverables.value = '';
  newNote.value = '';
}

function handleStatusChange(ms: Milestone, event: Event): void {
  const nextStatus = (event.target as HTMLSelectElement).value as MilestoneStatus;
  store.updateMilestone(ms.id, {
    status: nextStatus,
    completedDate: nextStatus === '已完成' ? ms.completedDate || today.value : undefined,
  });
}

function quickComplete(ms: Milestone): void {
  if (ms.status === '已完成') return;
  store.updateMilestone(ms.id, {
    status: '已完成',
    completedDate: today.value,
  });
}

function startEdit(ms: Milestone): void {
  editingId.value = ms.id;
  editProjectId.value = ms.projectId;
  editContractId.value = ms.contractId ?? '';
  editModuleId.value = ms.contractModuleId ?? '';
  editPhase.value = ms.phase;
  editTitle.value = ms.title;
  editTargetDate.value = ms.targetDate;
  editCompletedDate.value = ms.completedDate ?? '';
  editStatus.value = ms.status;
  editOwnerId.value = ms.ownerId;
  editDeliverables.value = ms.deliverables;
  editFileIds.value = [...(ms.fileIds ?? [])];
  editFileToAdd.value = '';
  editNote.value = ms.note;
}

function cancelEdit(): void {
  editingId.value = null;
}

function saveEdit(msId: string): void {
  const title = editTitle.value.trim();
  if (!title) {
    store.pushToast('里程碑名称不能为空', 'warn');
    return;
  }
  store.updateMilestone(msId, {
    projectId: editProjectId.value,
    contractId: editContractId.value,
    contractModuleId: editModuleId.value,
    phase: editPhase.value.trim() || '阶段交付',
    title,
    targetDate: editTargetDate.value || today.value,
    status: editStatus.value,
    completedDate: editStatus.value === '已完成' ? editCompletedDate.value || today.value : undefined,
    ownerId: editOwnerId.value || 'U-ME',
    deliverables: editDeliverables.value.trim(),
    fileIds: [...editFileIds.value],
    note: editNote.value.trim(),
  });
  editingId.value = null;
}

function confirmDelete(ms: Milestone): void {
  store.openConfirmDialog({
    title: `删除里程碑 ${ms.id}`,
    message: `确定要删除里程碑「${ms.title}」吗？该操作无法恢复。`,
    confirmText: '确认删除',
    danger: true,
    onConfirm: () => {
      if (editingId.value === ms.id) editingId.value = null;
      store.deleteMilestone(ms.id);
    },
  });
}

const cliExampleCmd = computed(() => {
  const pid = selectedProjectFilter.value !== 'ALL' ? selectedProjectFilter.value : store.projects[0]?.id || 'P-001';
  return `pnpm run pmbook -- milestones create --project ${pid} --title "..." --date 2026-12-30`;
});

async function copyCliCommand(): Promise<void> {
  try {
    await navigator.clipboard.writeText(cliExampleCmd.value);
    store.pushToast('已复制 CLI 批量录入示例命令', 'success');
  } catch {
    store.pushToast('复制失败，请手动选中命令文本复制', 'warn');
  }
}
</script>

<template>
  <div>
    <!-- View Header -->
    <div class="view-header">
      <div>
        <div class="view-title-row">
          <h1 class="view-title">
            {{ scopedProj ? `${scopedProj.name} · 里程碑与阶段时间轴` : '跨项目里程碑与阶段时间轴' }}
          </h1>
          <span class="pill accent tabular">进行/待办 {{ statusCounts['未开始'] + statusCounts['进行中'] + statusCounts['已延期'] }}</span>
          <span v-if="overdueCount > 0" class="pill danger tabular">逾期未闭环 {{ overdueCount }}</span>
          <span class="pill ok tabular">已完成 {{ statusCounts['已完成'] }}</span>
          <button
            v-if="scopedProj"
            type="button"
            class="text-btn"
            @click="store.navigate('milestones', null)"
          >
            切回全部项目
          </button>
        </div>
        <p class="view-subtitle">
          按项目与关键阶段追踪初验、终验、UAT 与上线卡点；支持阶段时间轴可视化预览、行内状态切换与批量导入。
        </p>
      </div>

      <div class="view-toolbar">
        <div class="seg-group" aria-label="里程碑视图">
          <button type="button" class="seg-btn" :class="{ active: viewMode === 'project' }" @click="viewMode = 'project'">项目里程碑</button>
          <button type="button" class="seg-btn" :class="{ active: viewMode === 'contract' }" @click="viewMode = 'contract'">合同功能时间轴</button>
        </div>
      </div>
    </div>

    <!-- Filter Bar -->
    <div class="view-filter-bar">
      <div class="filter-group ms-filter-group">
        <div class="filter-search-wrap">
          <Search :size="13" class="filter-search-icon" />
          <input
            v-model="searchQuery"
            type="text"
            class="mini-input filter-search-input"
            placeholder="检索阶段 / 标题 / 交付物..."
          />
        </div>
        <select v-model="selectedProjectFilter" class="mini-select" aria-label="按项目筛选">
          <option value="ALL">全部项目 ({{ store.projects.length }})</option>
          <option v-for="p in store.projects" :key="p.id" :value="p.id">
            {{ p.name }}{{ p.archived ? ' (已归档)' : '' }}
          </option>
        </select>
        <select v-model="selectedContractFilter" class="mini-select" aria-label="按合同筛选">
          <option value="ALL">全部合同</option>
          <option v-for="contract in contractsForProject(selectedProjectFilter === 'ALL' ? '' : selectedProjectFilter)" :key="contract.id" :value="contract.id">{{ contract.name }}</option>
        </select>
        <SearchableSelect
          v-if="viewMode === 'contract' && selectedContractFilter !== 'ALL'"
          v-model="selectedModuleFilter"
          class="ms-module-filter"
          trigger-class="mini-select"
          aria-label="按功能模块筛选"
          placeholder="全部功能模块"
          search-placeholder="搜索功能模块..."
          :empty-option="{ value: 'ALL', label: '全部功能模块' }"
          :options="modulesForContractOptions(selectedContractFilter)"
        />
      </div>
    </div>

    <!-- Status Filter Strip -->
    <div class="ms-status-strip">
      <div class="seg-group" role="tablist" aria-label="里程碑状态筛选">
        <button
          type="button"
          class="seg-btn"
          :class="{ active: statusFilter === '全部' }"
          @click="statusFilter = '全部'"
        >
          全部 ({{ statusCounts.all }})
        </button>
        <button
          v-for="st in MILESTONE_STATUSES"
          :key="st"
          type="button"
          class="seg-btn"
          :class="{ active: statusFilter === st }"
          @click="statusFilter = st"
        >
          {{ st }} ({{ statusCounts[st] }})
        </button>
      </div>

      <!-- Helpful AI Batch CLI Tip -->
      <div class="cli-tip-box">
        <Terminal :size="13" class="accent-icon" />
        <span>AI 可从 Excel 批量导入：</span>
        <code class="mono cli-tip-code">
          {{ cliExampleCmd }}
        </code>
        <button
          type="button"
          class="row-icon-btn"
          title="复制 CLI 示例命令"
          aria-label="复制 CLI 示例命令"
          @click="copyCliCommand"
        >
          <Copy :size="12" />
        </button>
      </div>
    </div>

    <!-- Quick Create Form -->
    <form class="panel-card" @submit.prevent="submitCreate">
      <div class="panel-head">
        <div class="panel-title">
          <Plus :size="14" class="accent-icon" />
          <span>快速新增里程碑节点</span>
        </div>
        <span class="panel-head-hint">
          创建后自动按目标日期归入对应项目阶段时间轴
        </span>
      </div>
      <div class="panel-body padded ms-create-body">
        <div class="ms-create-meta">
          <select v-model="newProjectId" class="mini-select ms-create-project" aria-label="归属项目">
            <option v-if="newProjectOptions.length === 0" value="">暂无项目</option>
            <option v-for="p in newProjectOptions" :key="p.id" :value="p.id">
              {{ p.id }} · {{ p.name }}{{ p.archived ? ' (已归档)' : '' }}
            </option>
          </select>
          <select v-model="newContractId" class="mini-select ms-create-contract" aria-label="关联合同（可选）">
            <option value="">项目级里程碑</option>
            <option v-for="contract in contractsForProject(newProjectId)" :key="contract.id" :value="contract.id">{{ contract.name }}</option>
          </select>
          <SearchableSelect
            v-if="newContractId"
            v-model="newModuleId"
            class="ms-create-module"
            trigger-class="mini-select"
            aria-label="关联功能模块（可选）"
            placeholder="合同整体"
            search-placeholder="搜索功能模块..."
            :empty-option="{ value: '', label: '合同整体' }"
            :options="modulesForContractOptions(newContractId)"
          />

          <input
            v-model="newPhase"
            type="text"
            list="milestone-phase-presets"
            class="mini-input ms-create-phase"
            placeholder="阶段 (如 UAT)"
            aria-label="项目阶段"
          />
          <datalist id="milestone-phase-presets">
            <option v-for="ph in PHASE_PRESETS" :key="ph" :value="ph" />
          </datalist>

          <input
            v-model="newTargetDate"
            type="date"
            class="mini-input mono tabular ms-create-date"
            aria-label="目标日期"
          />

          <select v-model="newOwnerId" class="mini-select ms-create-owner" aria-label="责任人">
            <option v-for="u in store.activePeople" :key="u.id" :value="u.id">
              {{ u.name }}
            </option>
          </select>
        </div>

        <div class="ms-create-main">
          <input
            v-model="newTitle"
            type="text"
            class="mini-input ms-create-title"
            placeholder="里程碑名称（如：完成全量UAT签字与二期初验）*"
            aria-label="里程碑名称"
          />

          <input
            v-model="newDeliverables"
            type="text"
            class="mini-input ms-create-deliverables"
            placeholder="核心交付物（可选，如：初验报告、测试报告）"
            aria-label="交付物"
          />

          <input
            v-model="newNote"
            type="text"
            class="mini-input ms-create-note"
            placeholder="备注/关联条款（可选）"
            aria-label="备注"
          />

          <button type="submit" class="btn-primary" :disabled="!canCreate">
            <Flag :size="13" />
            <span>创建里程碑</span>
          </button>
        </div>
      </div>
    </form>

    <!-- PPT-Style Executive Horizontal Milestone Roadmap (No Repetitive Boxes) -->
    <div v-if="viewMode === 'project' && timelineGroups.length > 0" class="ms-roadmap-list">
      <div v-for="grp in timelineGroups" :key="grp.projectId" class="panel-card ms-roadmap-card">
        <div class="panel-head">
          <div class="panel-title">
            <span class="tab-proj-dot" :style="{ background: grp.projectColor }" />
            <span>{{ grp.projectName }}</span>
            <span class="pill slate pill-square">{{ grp.projectPhase }}</span>
          </div>
          <div class="ms-roadmap-actions">
            <div class="ppt-progress-wrap">
              <div class="ppt-progress-bar">
                <div
                  class="ppt-progress-fill"
                  :style="{
                    width: `${grp.items.length ? Math.round((grp.completedCount / grp.items.length) * 100) : 0}%`,
                    background: grp.projectColor,
                  }"
                />
              </div>
              <span class="mono tabular ms-progress-text">
                {{ grp.completedCount }}/{{ grp.items.length }} ·
                {{ grp.items.length ? Math.round((grp.completedCount / grp.items.length) * 100) : 0 }}%
              </span>
            </div>
            <button
              v-if="grp.projectId !== 'UNASSIGNED' && selectedProjectFilter === 'ALL'"
              type="button"
              class="text-btn"
              @click="store.openInNewTab('milestones', grp.projectId)"
            >
              聚焦此项目
            </button>
          </div>
        </div>

        <div class="panel-body ms-roadmap-body">
          <div class="ppt-roadmap-scroll">
            <div
              class="ppt-roadmap-stage"
              :style="{ minWidth: `${Math.max(grp.items.length * 176, 560)}px` }"
            >
              <!-- Center Rail -->
              <div class="ppt-rail-base" />
              <div
                class="ppt-rail-done"
                :style="{
                  width: `${getGroupProgressPercent(grp.items)}%`,
                  background: grp.projectColor,
                }"
              />

              <!-- Staggered Milestone Nodes -->
              <div class="ppt-nodes-row">
                <button
                  v-for="(ms, idx) in grp.items"
                  :key="ms.id"
                  type="button"
                  class="ppt-node"
                  :class="[
                    idx % 2 === 0 ? 'pos-top' : 'pos-bottom',
                    `st-${statusTone(ms.status)}`,
                    { 'is-selected': highlightedId === ms.id },
                  ]"
                  :title="`${ms.id} · ${ms.phase} · ${ms.title}（${ms.targetDate}，${ms.status}${ms.deliverables ? ` · 交付物：${ms.deliverables}` : ''}）`"
                  @click="focusMilestoneRow(ms.id)"
                >
                  <!-- Top Slot (visible for even indices) -->
                  <div class="ppt-slot ppt-slot-top">
                    <template v-if="idx % 2 === 0">
                      <div class="ppt-callout">
                        <div class="ppt-date-line">
                          <span class="mono tabular ppt-date">{{ ms.targetDate }}</span>
                          <span class="ppt-mini-tag" :class="`tone-${getCountdownBadge(ms).tone}`">
                            {{ getCountdownBadge(ms).label }}
                          </span>
                        </div>
                        <div class="ppt-title">{{ ms.title }}</div>
                        <div class="ppt-phase-sub">{{ ms.phase || '阶段节点' }} · {{ store.getPerson(ms.ownerId).name }}</div>
                      </div>
                      <span class="ppt-stem" />
                    </template>
                  </div>

                  <!-- Center Axis Medallion -->
                  <div class="ppt-medallion">
                    <Check v-if="ms.status === '已完成'" :size="13" :stroke-width="2.8" />
                    <span v-else-if="ms.status === '已延期'" class="ppt-medallion-bang">!</span>
                    <span v-else-if="ms.status === '进行中'" class="ppt-medallion-dot" />
                    <span v-else class="ppt-medallion-num tabular">{{ idx + 1 }}</span>
                  </div>

                  <!-- Bottom Slot (visible for odd indices) -->
                  <div class="ppt-slot ppt-slot-bottom">
                    <template v-if="idx % 2 === 1">
                      <span class="ppt-stem" />
                      <div class="ppt-callout">
                        <div class="ppt-date-line">
                          <span class="mono tabular ppt-date">{{ ms.targetDate }}</span>
                          <span class="ppt-mini-tag" :class="`tone-${getCountdownBadge(ms).tone}`">
                            {{ getCountdownBadge(ms).label }}
                          </span>
                        </div>
                        <div class="ppt-title">{{ ms.title }}</div>
                        <div class="ppt-phase-sub">{{ ms.phase || '阶段节点' }} · {{ store.getPerson(ms.ownerId).name }}</div>
                      </div>
                    </template>
                  </div>
                </button>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>

    <div v-if="viewMode === 'contract'" class="panel-card module-gantt">
      <div class="panel-head">
        <div class="panel-title"><Flag :size="14" /><span>合同功能时间轴</span></div>
        <span class="module-gantt__hint">菱形是里程碑目标日；横条仅使用事项已填写的开始、结束日期；事项区间不受节点状态筛选影响</span>
      </div>
      <div v-if="ganttScale && ganttRows.length" class="module-gantt__scroll">
        <div class="module-gantt__grid" :style="{ minWidth: `${ganttScale.width + 240}px` }">
          <div class="module-gantt__heading"><strong>合同 / 功能模块</strong><div class="module-gantt__axis">
            <span v-for="tick in ganttScale.ticks" :key="tick.label" :style="{ left: `${tick.left}%` }">{{ tick.label }}</span>
          </div></div>
          <div v-for="row in ganttRows" :key="row.key" class="module-gantt__row" :style="{ minHeight: `${Math.max(44, 30 + row.ranges.length * 22)}px` }">
            <div class="module-gantt__name" :title="row.label">
              <div class="module-gantt__path">
                <span v-if="row.ancestorPath" class="module-gantt__ancestors">{{ row.ancestorPath }} /&nbsp;</span>
                <strong class="module-gantt__module">{{ row.moduleName }}</strong>
              </div>
              <small v-if="selectedContractFilter === 'ALL'" class="module-gantt__contract">{{ row.contractCode }} · {{ row.contractName }}</small>
              <small v-else>{{ row.milestones.length }} 个节点</small>
            </div>
            <div class="module-gantt__track">
              <i v-for="tick in ganttScale.ticks" :key="tick.label" class="module-gantt__line" :style="{ left: `${tick.left}%` }" />
              <button v-for="point in row.points" :key="point.date" type="button" class="module-gantt__point"
                :style="{ left: `${ganttLeft(point.date)}%` }"
                :title="`${point.date}：${point.items.map((ms) => `${ms.title}（${ms.status}）`).join('；')}`"
                :aria-label="`${point.date}：${point.items.map((ms) => ms.title).join('、')}`"
                @click="focusMilestoneRow(point.items[0].id)">
                <span class="module-gantt__diamond" /> <small v-if="point.items.length > 1">{{ point.items.length }}</small>
              </button>
              <button v-for="(item, index) in row.ranges" :key="item.id" type="button" class="module-gantt__range"
                :style="{ left: `${ganttLeft(item.startDate!)}%`, width: `${Math.max(0.5, ganttLeft(item.endDate!) - ganttLeft(item.startDate!))}%`, top: `${28 + index * 22}px` }"
                :title="`${item.id} ${item.title}：${item.startDate} 至 ${item.endDate}`"
                :aria-label="`${item.id} ${item.title}：${item.startDate} 至 ${item.endDate}`"
                @click="store.openInspector('item', item.id)">{{ item.title }}</button>
            </div>
          </div>
        </div>
      </div>
      <div v-else class="module-gantt__empty">当前模块暂无时间点或明确的开始、结束区间。</div>
    </div>

    <!-- Full Adaptive Table -->
    <div class="panel-card">
      <div class="panel-head">
        <div class="panel-title">
          <Flag :size="14" class="accent-icon" />
          <span>里程碑明细台账 ({{ filteredMilestones.length }} 条)</span>
        </div>
        <span class="panel-head-hint">
          支持行内变更状态、快捷完工与全字段编辑
        </span>
      </div>

      <div class="dense-table-wrap">
        <table class="dense-table">
          <thead>
            <tr>
              <th>编号</th>
              <th>归属项目</th>
              <th>阶段</th>
              <th class="cell-wrap">里程碑名称</th>
              <th>目标日期与倒计时</th>
              <th>状态 (可内联切换)</th>
              <th>责任人</th>
              <th class="cell-wrap">交付物与备注</th>
              <th class="col-right">操作</th>
            </tr>
          </thead>
          <tbody>
            <template v-if="filteredMilestones.length > 0">
              <tr
                v-for="ms in filteredMilestones"
                :id="`ms-row-${ms.id}`"
                :key="ms.id"
                :class="{
                  'inline-edit-row': editingId === ms.id,
                  'is-highlighted': highlightedId === ms.id && editingId !== ms.id,
                  'ms-ledger-row': editingId !== ms.id,
                }"
              >
                <td v-if="editingId === ms.id" colspan="9" class="inline-edit-cell">
                  <div class="inline-edit-panel">
                    <div class="inline-edit-head">
                      <div class="inline-edit-title-group">
                        <span class="mono pill slate pill-square">{{ ms.id }}</span>
                        <span class="inline-edit-heading">编辑里程碑</span>
                        <select
                          v-model="editStatus"
                          class="inline-status-select pill"
                          :class="statusTone(editStatus)"
                          aria-label="里程碑状态"
                        >
                          <option v-for="st in MILESTONE_STATUSES" :key="st" :value="st">{{ st }}</option>
                        </select>
                      </div>
                      <div class="inline-edit-actions">
                        <button
                          type="button"
                          class="btn-primary btn-sm"
                          title="保存修改"
                          aria-label="保存修改"
                          @click="saveEdit(ms.id)"
                        >
                          <Check :size="13" />
                          <span>保存</span>
                        </button>
                        <button
                          type="button"
                          class="btn-secondary btn-sm"
                          title="取消编辑"
                          aria-label="取消编辑"
                          @click="cancelEdit"
                        >
                          <X :size="13" />
                          <span>取消</span>
                        </button>
                      </div>
                    </div>

                    <div class="form-grid-3">
                      <div class="field-group">
                        <span class="field-label">归属项目</span>
                        <select v-model="editProjectId" class="field-select" aria-label="归属项目">
                          <option v-for="p in editProjectOptions" :key="p.id" :value="p.id">
                            {{ p.name }}{{ p.archived ? ' (已归档)' : '' }}
                          </option>
                        </select>
                      </div>
                      <div class="field-group">
                        <span class="field-label">阶段</span>
                        <input
                          v-model="editPhase"
                          type="text"
                          list="milestone-phase-presets"
                          class="field-input"
                          aria-label="阶段"
                        />
                      </div>
                      <div class="field-group">
                        <span class="field-label">责任人</span>
                        <select v-model="editOwnerId" class="field-select" aria-label="责任人">
                          <option v-for="u in editOwnerOptions" :key="u.id" :value="u.id">
                            {{ u.name }}{{ u.archived ? ' (已停用)' : '' }}
                          </option>
                        </select>
                      </div>
                    </div>

                    <div class="form-grid-3">
                      <div class="field-group">
                        <span class="field-label">里程碑名称</span>
                        <input
                          v-model="editTitle"
                          type="text"
                          class="field-input"
                          aria-label="里程碑名称"
                        />
                      </div>
                      <div class="field-group">
                        <span class="field-label">关联合同</span>
                        <select v-model="editContractId" class="field-select" aria-label="修改关联合同" @change="editModuleId = ''">
                          <option value="">项目级里程碑</option>
                          <option v-for="contract in contractsForProject(editProjectId)" :key="contract.id" :value="contract.id">{{ contract.name }}</option>
                        </select>
                      </div>
                      <div v-if="editContractId" class="field-group">
                        <span class="field-label">关联功能模块</span>
                        <SearchableSelect
                          v-model="editModuleId"
                          class="searchable-select--full"
                          trigger-class="field-select"
                          aria-label="修改关联功能模块"
                          placeholder="合同整体"
                          search-placeholder="搜索功能模块..."
                          :empty-option="{ value: '', label: '合同整体' }"
                          :options="modulesForContractOptions(editContractId)"
                        />
                      </div>
                    </div>

                    <div class="form-grid-2">
                      <div class="field-group">
                        <span class="field-label">目标日期</span>
                        <input
                          v-model="editTargetDate"
                          type="date"
                          class="field-input mono tabular"
                          title="目标日期"
                          aria-label="目标日期"
                        />
                      </div>
                      <div class="field-group">
                        <span class="field-label">实际完成日期（选填）</span>
                        <div class="inline-date-clear-wrap">
                          <input
                            v-model="editCompletedDate"
                            type="date"
                            class="field-input mono"
                            title="实际完成日期（选填）"
                            aria-label="实际完成日期（选填）"
                          />
                          <button
                            v-if="editCompletedDate"
                            type="button"
                            class="row-icon-btn"
                            title="清空实际完成日期"
                            aria-label="清空实际完成日期"
                            @click="editCompletedDate = ''"
                          >
                            <X :size="12" />
                          </button>
                        </div>
                      </div>
                    </div>

                    <div class="form-grid-2">
                      <div class="field-group">
                        <span class="field-label">交付物</span>
                        <input
                          v-model="editDeliverables"
                          type="text"
                          class="field-input"
                          placeholder="交付物"
                          aria-label="交付物"
                        />
                      </div>
                      <div class="field-group">
                        <span class="field-label">备注</span>
                        <input
                          v-model="editNote"
                          type="text"
                          class="field-input"
                          placeholder="备注"
                          aria-label="备注"
                        />
                      </div>
                    </div>

                    <div
                      v-if="getProjectFiles(editProjectId).length > 0 || editFileIds.length > 0"
                      class="field-group"
                    >
                      <span class="field-label">关联验收文件</span>
                      <div class="edit-files-wrap">
                        <span
                          v-for="fid in editFileIds"
                          :key="fid"
                          class="pill accent pill-square edit-file-chip"
                        >
                          <Paperclip :size="10" />
                          <span>{{ store.files.find((f) => f.id === fid)?.name || `${fid} (已移除)` }}</span>
                          <button
                            type="button"
                            class="edit-file-remove"
                            title="取消关联该文件"
                            aria-label="取消关联该文件"
                            @click="removeEditFile(fid)"
                          >
                            ×
                          </button>
                        </span>
                        <SearchableSelect
                          v-if="editUnlinkedFileOptions.length > 0"
                          v-model="editFileToAdd"
                          action-mode
                          class="edit-file-select"
                          trigger-class="mini-select edit-file-trigger"
                          aria-label="关联验收文件"
                          :placeholder="`+ 关联验收文件 (${editUnlinkedFileOptions.length})...`"
                          search-placeholder="搜索文件目录或文件名..."
                          :empty-option="{ value: '', label: `+ 关联验收文件 (${editUnlinkedFileOptions.length})...` }"
                          :options="editUnlinkedFileOptions"
                          @change="handleAddEditFile"
                        />
                      </div>
                    </div>
                  </div>
                </td>

                <template v-else>
                  <td class="mono cell-id-col">{{ ms.id }}</td>
                  <td>
                    <div v-if="store.getProject(ms.projectId)" class="proj-badge-cell">
                      <span class="tab-proj-dot" :style="{ background: store.getProject(ms.projectId)?.color }" />
                      <span class="proj-badge-name">{{ store.getProject(ms.projectId)?.name }}</span>
                    </div>
                    <span v-else class="text-muted">通用里程碑</span>
                  </td>
                  <td>
                    <span class="pill slate pill-square">{{ ms.phase || '阶段' }}</span>
                  </td>
                  <td class="cell-wrap">
                    <div class="ms-row-title">{{ ms.title }}</div>
                    <div v-if="milestoneModuleLabel(ms)" class="ms-row-module">{{ milestoneModuleLabel(ms) }}</div>
                  </td>
                  <td class="tabular">
                    <div class="mono ms-row-date">{{ ms.targetDate }}</div>
                    <div class="ms-row-countdown">
                      <span class="pill" :class="getCountdownBadge(ms).tone">
                        {{ getCountdownBadge(ms).label }}
                      </span>
                    </div>
                  </td>
                  <td>
                    <select
                      class="inline-status-select pill"
                      :class="statusTone(ms.status)"
                      :value="ms.status"
                      @change="handleStatusChange(ms, $event)"
                    >
                      <option v-for="st in MILESTONE_STATUSES" :key="st" :value="st">{{ st }}</option>
                    </select>
                  </td>
                  <td class="ms-row-owner">{{ store.getPerson(ms.ownerId).name }}</td>
                  <td class="cell-wrap">
                    <div v-if="ms.deliverables" class="ms-row-deliverables">{{ ms.deliverables }}</div>
                    <div v-if="ms.note" class="ms-row-note">{{ ms.note }}</div>
                    <div
                      v-if="(ms.fileIds ?? []).length > 0"
                      class="ms-row-files"
                    >
                      <button
                        v-for="fid in ms.fileIds"
                        :key="fid"
                        type="button"
                        class="pill accent pill-square ms-file-chip"
                        @click="store.openInspector('file', fid)"
                      >
                        <Paperclip :size="10" />
                        <span>{{ store.files.find((f) => f.id === fid)?.name || fid }}</span>
                      </button>
                    </div>
                    <span v-if="!ms.deliverables && !ms.note && !(ms.fileIds ?? []).length" class="text-faint">—</span>
                  </td>
                  <td class="col-right">
                    <div class="row-icon-actions">
                      <button
                        v-if="ms.status !== '已完成'"
                        type="button"
                        class="row-icon-btn"
                        title="标记为已完成"
                        aria-label="标记为已完成"
                        @click="quickComplete(ms)"
                      >
                        <Check :size="13" class="ok-icon" />
                      </button>
                      <button
                        type="button"
                        class="row-icon-btn"
                        title="编辑里程碑"
                        aria-label="编辑里程碑"
                        @click="startEdit(ms)"
                      >
                        <Pencil :size="13" />
                      </button>
                      <button
                        type="button"
                        class="row-icon-btn danger"
                        title="删除里程碑"
                        aria-label="删除里程碑"
                        @click="confirmDelete(ms)"
                      >
                        <Trash2 :size="13" />
                      </button>
                    </div>
                  </td>
                </template>
              </tr>
            </template>

            <tr v-else>
              <td colspan="9" class="empty-table-cell">
                当前筛选条件下暂无里程碑记录。可在上方表单快速创建，或通过 CLI 从 Excel 批量导入。
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </div>
  </div>
</template>

<style scoped>
.accent-icon {
  color: var(--accent);
  flex-shrink: 0;
}

.ok-icon {
  color: var(--ok);
}

.text-muted {
  color: var(--text-muted);
}

.text-faint {
  color: var(--text-faint);
}

.col-right {
  text-align: right;
}

/* Filter Bar & Status Strip */
.ms-filter-group {
  flex: 1 1 auto;
}

.filter-search-wrap {
  position: relative;
  display: inline-flex;
  align-items: center;
  flex: 1 1 220px;
  min-width: 210px;
  max-width: 320px;
}

.filter-search-icon {
  position: absolute;
  left: 9px;
  color: var(--text-muted);
  pointer-events: none;
}

.filter-search-input {
  width: 100%;
  padding-left: 28px;
}

.ms-status-strip {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  margin-bottom: 12px;
  flex-wrap: wrap;
}

.cli-tip-box {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  padding: 4px 9px;
  border-radius: var(--radius-sm);
  background: var(--bg-surface-2);
  border: 1px solid var(--border-hairline);
  font-size: 11.5px;
  color: var(--text-secondary);
  max-width: 100%;
}

.cli-tip-code {
  font-size: 11px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.panel-head-hint {
  font-size: 11px;
  color: var(--text-muted);
}

/* Quick Create Form */
.ms-create-body {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.ms-create-meta {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}

.ms-create-main {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}

.ms-create-project {
  width: 170px;
}

.ms-create-contract,
.ms-create-module {
  min-width: 150px;
  max-width: 220px;
}

.ms-create-phase {
  width: 125px;
}

.ms-create-date {
  width: 138px;
}

.ms-create-owner {
  width: 115px;
}

.ms-create-title {
  flex: 1.4 1 220px;
  min-width: 200px;
}

.ms-create-deliverables {
  flex: 1 1 180px;
  min-width: 170px;
}

.ms-create-note {
  flex: 0.9 1 150px;
  min-width: 140px;
}

/* Roadmap List */
.ms-roadmap-list {
  display: flex;
  flex-direction: column;
  gap: 12px;
  margin-bottom: 14px;
}

.ms-roadmap-card {
  margin-bottom: 0;
}

.ms-roadmap-actions {
  display: flex;
  align-items: center;
  gap: 10px;
}

.ms-progress-text {
  font-size: 11px;
  color: var(--text-muted);
}

.ms-roadmap-body {
  padding: 14px 18px 16px;
}

/* Table & Inline Edit */
.dense-table tbody tr.ms-ledger-row {
  cursor: default;
}

.dense-table tbody tr.is-highlighted {
  background: var(--bg-active);
  cursor: default;
}

.inline-edit-title-group {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.inline-edit-heading {
  font-size: 12.5px;
  font-weight: 650;
  color: var(--text-primary);
}

.inline-date-clear-wrap {
  display: flex;
  align-items: center;
  gap: 4px;
}

.edit-files-wrap {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  align-items: center;
}

.edit-file-chip {
  font-size: 10.5px;
  padding: 2px 7px;
  display: inline-flex;
  align-items: center;
  gap: 4px;
}

.edit-file-remove {
  border: none;
  background: transparent;
  padding: 0;
  color: inherit;
  cursor: pointer;
  line-height: 1;
}

.edit-file-select {
  max-width: 220px;
}

:deep(.edit-file-trigger) {
  height: 26px;
  font-size: 11px;
}

.cell-id-col {
  font-size: 11.5px;
  color: var(--text-muted);
}

.proj-badge-cell {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}

.proj-badge-name {
  font-weight: 550;
}

.ms-row-title {
  font-weight: 600;
}

.ms-row-module {
  font-size: 11px;
  color: var(--text-muted);
}

.ms-row-date {
  font-size: 12px;
}

.ms-row-countdown {
  margin-top: 2px;
}

.ms-row-owner {
  font-size: 12px;
}

.ms-row-deliverables {
  font-size: 12px;
}

.ms-row-note {
  font-size: 11px;
  color: var(--text-muted);
  margin-top: 2px;
}

.ms-row-files {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
  margin-top: 4px;
}

.ms-file-chip {
  cursor: pointer;
  border: none;
  font-size: 10.5px;
  display: inline-flex;
  align-items: center;
  gap: 3px;
}

.empty-table-cell {
  text-align: center;
  padding: 32px 16px;
  color: var(--text-muted);
  cursor: default;
}

.module-gantt { margin-bottom: 14px; }
.module-gantt__hint { font-size: 11px; color: var(--text-muted); }
.module-gantt__scroll { overflow-x: auto; }
.module-gantt__heading, .module-gantt__row { display: grid; grid-template-columns: 240px minmax(0, 1fr); }
.module-gantt__heading { height: 34px; align-items: center; background: var(--bg-surface-2); color: var(--text-secondary); font-size: 11px; }
.module-gantt__heading strong, .module-gantt__name { padding: 8px 12px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.module-gantt__axis, .module-gantt__track { position: relative; height: 100%; }
.module-gantt__axis span { position: absolute; top: 8px; padding-left: 4px; white-space: nowrap; }
.module-gantt__row { min-height: 44px; border-top: 1px solid var(--border-hairline); }
.module-gantt__name { font-size: 12px; align-self: center; }
.module-gantt__name small { display: block; color: var(--text-muted); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.module-gantt__path { display: flex; min-width: 0; overflow: hidden; }
.module-gantt__ancestors { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.module-gantt__module { flex: 0 0 auto; max-width: 100%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.module-gantt__track::after { content: ''; position: absolute; left: 0; right: 0; top: 50%; height: 1px; background: var(--border-hairline); }
.module-gantt__line { position: absolute; top: 0; bottom: 0; border-left: 1px solid var(--border-hairline); }
.module-gantt__point { position: absolute; z-index: 1; top: 15px; transform: translate(-50%, -50%); display: inline-flex; align-items: center; gap: 3px; border: 0; background: var(--bg-surface); color: var(--accent); cursor: pointer; padding: 5px; }
.module-gantt__point:hover, .module-gantt__point:focus-visible { outline: 2px solid var(--accent); border-radius: 4px; }
.module-gantt__range { position: absolute; height: 16px; min-width: 7px; overflow: hidden; border: 0; border-radius: 3px; background: var(--accent-soft); color: var(--accent); font-size: 10px; text-align: left; white-space: nowrap; cursor: pointer; }
.module-gantt__diamond { width: 10px; height: 10px; background: var(--accent); transform: rotate(45deg); }
.module-gantt__empty { padding: 20px; color: var(--text-muted); font-size: 12px; }
.ppt-progress-wrap {
  display: inline-flex;
  align-items: center;
  gap: 8px;
}

.ppt-progress-bar {
  width: 88px;
  height: 5px;
  border-radius: 99px;
  background: var(--bg-surface-3);
  overflow: hidden;
}

.ppt-progress-fill {
  height: 100%;
  border-radius: 99px;
  transition: width 0.25s ease;
}

.ppt-roadmap-scroll {
  overflow-x: auto;
  padding: 2px 2px 4px;
}

.ppt-roadmap-stage {
  position: relative;
  padding: 4px 12px;
}

.ppt-rail-base,
.ppt-rail-done {
  position: absolute;
  left: 44px;
  right: 44px;
  top: 50%;
  height: 2.5px;
  transform: translateY(-50%);
  border-radius: 99px;
  pointer-events: none;
}

.ppt-rail-base {
  background: var(--border-strong);
  opacity: 0.65;
}

.ppt-rail-done {
  right: auto;
  max-width: calc(100% - 88px);
  opacity: 0.9;
  transition: width 0.25s ease;
}

.ppt-nodes-row {
  position: relative;
  z-index: 1;
  display: flex;
  align-items: stretch;
  justify-content: space-between;
  gap: 8px;
}

.ppt-node {
  flex: 1 1 0;
  min-width: 148px;
  display: flex;
  flex-direction: column;
  align-items: center;
  background: transparent;
  border: none;
  padding: 0 4px;
  cursor: pointer;
  color: inherit;
  text-align: center;
  font-family: inherit;
}

.ppt-slot {
  height: 76px;
  width: 100%;
  display: flex;
  flex-direction: column;
  align-items: center;
}

.ppt-slot-top {
  justify-content: flex-end;
}

.ppt-slot-bottom {
  justify-content: flex-start;
}

.ppt-stem {
  width: 1.5px;
  height: 14px;
  background: var(--border-strong);
  flex-shrink: 0;
  transition: background-color 0.15s ease;
}

.ppt-node:hover .ppt-stem,
.ppt-node.is-selected .ppt-stem {
  background: var(--accent);
}

.ppt-callout {
  max-width: 176px;
  padding: 3px 6px;
  border-radius: var(--radius-sm);
  transition: background-color 0.14s ease;
}

.ppt-node:hover .ppt-callout {
  background: var(--bg-surface-2);
}

.ppt-node.is-selected .ppt-callout {
  background: var(--bg-active);
}

.ppt-date-line {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  flex-wrap: wrap;
}

.ppt-date {
  font-size: 11px;
  font-weight: 600;
  color: var(--text-secondary);
}

.ppt-mini-tag {
  font-size: 10px;
  font-weight: 550;
  padding: 0 5px;
  border-radius: 99px;
  line-height: 16px;
}

.ppt-mini-tag.tone-ok {
  color: var(--ok);
  background: var(--ok-soft);
}

.ppt-mini-tag.tone-warn {
  color: var(--warn);
  background: var(--warn-soft);
}

.ppt-mini-tag.tone-danger {
  color: var(--danger);
  background: var(--danger-soft);
}

.ppt-mini-tag.tone-slate {
  color: var(--text-muted);
  background: var(--bg-surface-2);
}

.ppt-title {
  margin-top: 2px;
  font-size: 12px;
  font-weight: 620;
  line-height: 1.3;
  color: var(--text-primary);
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
  word-break: break-word;
}

.ppt-phase-sub {
  margin-top: 2px;
  font-size: 10.5px;
  color: var(--text-muted);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.ppt-medallion {
  width: 26px;
  height: 26px;
  border-radius: 999px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
  background: var(--bg-surface);
  border: 2px solid var(--border-strong);
  color: var(--text-muted);
  box-shadow: 0 0 0 3px var(--bg-surface);
  transition: transform 0.14s ease, box-shadow 0.14s ease, border-color 0.14s ease;
}

.ppt-node:hover .ppt-medallion {
  transform: scale(1.1);
}

.ppt-node.st-ok .ppt-medallion {
  background: var(--ok);
  border-color: var(--ok);
  color: #fff;
}

.ppt-node.st-accent .ppt-medallion {
  background: var(--bg-surface);
  border-color: var(--accent);
  border-width: 2.5px;
  box-shadow: 0 0 0 4px var(--accent-soft);
}

.ppt-node.st-danger .ppt-medallion {
  background: var(--danger);
  border-color: var(--danger);
  color: #fff;
  box-shadow: 0 0 0 4px var(--danger-soft);
}

.ppt-node.is-selected .ppt-medallion {
  transform: scale(1.12);
  box-shadow: 0 0 0 5px var(--accent-soft);
}

.ppt-medallion-dot {
  width: 8px;
  height: 8px;
  border-radius: 999px;
  background: var(--accent);
}

.ppt-medallion-bang {
  font-size: 13px;
  font-weight: 800;
  line-height: 1;
}

.ppt-medallion-num {
  font-size: 11px;
  font-weight: 650;
  line-height: 1;
}
</style>
