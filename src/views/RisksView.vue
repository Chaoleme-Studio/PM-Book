<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import MentionEditor from '@/components/MentionEditor.vue';
import MentionText from '@/components/MentionText.vue';
import SearchableSelect, { type SearchableSelectOption } from '@/components/SearchableSelect';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  ExternalLink,
  Gavel,
  Pencil,
  Plus,
  Search,
  ShieldAlert,
  Trash2,
  X,
} from 'lucide-vue-next';
import { usePmBookStore } from '@/stores/pmbook';
import type { PriorityLevel, RiskItem, RiskKind, RiskStatus, WorkItem } from '@/types/pmbook';

type KindFilter = '全部' | RiskKind;
type LevelFilter = '全部' | PriorityLevel;
type StatusFilter = '全部' | RiskStatus;

const RISK_KINDS: RiskKind[] = ['风险', '问题', '决策'];
const PRIORITY_LEVELS: PriorityLevel[] = ['高', '中', '低'];
const RISK_STATUSES: RiskStatus[] = ['开放', '应对中', '已缓解', '已关闭'];

const store = usePmBookStore();

const selectedProjectFilter = ref<string>(store.activeTab.projectId ?? 'ALL');
const kindFilter = ref<KindFilter>('全部');
const levelFilter = ref<LevelFilter>('全部');
const statusFilter = ref<StatusFilter>('全部');
const searchQuery = ref('');

// Quick create form state
const newProjectId = ref<string>(store.scopedProject?.id ?? store.activeProjects[0]?.id ?? '');
const newKind = ref<RiskKind>('风险');
const newLevel = ref<PriorityLevel>('高');
const newProbability = ref<PriorityLevel>('中');
const newOwnerId = ref<string>('U-ME');
const newLinkedItemId = ref<string>('');
const newDueDate = ref<string>('');
const newTitle = ref<string>('');
const newMitigation = ref<string>('');

// Inline edit state
const editingId = ref<string | null>(null);
const editProjectId = ref<string>('');
const editKind = ref<RiskKind>('风险');
const editLevel = ref<PriorityLevel>('中');
const editProbability = ref<PriorityLevel>('中');
const editStatus = ref<RiskStatus>('开放');
const editOwnerId = ref<string>('U-ME');
const editLinkedItemId = ref<string>('');
const editDueDate = ref<string>('');
const editTitle = ref<string>('');
const editMitigation = ref<string>('');

const scopedProj = computed(() => store.scopedProject);
const today = computed(() => store.currentDate);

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
  const origPid = store.risks.find((r) => r.id === editingId.value)?.projectId;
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
  const origOwnerId = store.risks.find((r) => r.id === editingId.value)?.ownerId;
  const extraIds = [origOwnerId, editOwnerId.value].filter(
    (uid): uid is string => Boolean(uid) && !active.some((p) => p.id === uid)
  );
  const extras = [...new Set(extraIds)]
    .map((uid) => store.people.find((p) => p.id === uid))
    .filter((p): p is NonNullable<typeof p> => Boolean(p));
  return [...extras, ...active];
});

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

const selectableWorkItems = computed<WorkItem[]>(() => {
  if (!newProjectId.value) return store.workItems;
  return store.workItems.filter(
    (w) => w.projectId === newProjectId.value || w.relatedProjectIds.includes(newProjectId.value)
  );
});

const editSelectableWorkItems = computed<WorkItem[]>(() => {
  const list = !editProjectId.value
    ? store.workItems
    : store.workItems.filter(
        (w) => w.projectId === editProjectId.value || w.relatedProjectIds.includes(editProjectId.value)
      );
  if (editLinkedItemId.value && !list.some((w) => w.id === editLinkedItemId.value)) {
    const current = store.workItems.find((w) => w.id === editLinkedItemId.value);
    if (current) return [current, ...list];
  }
  return list;
});

const selectableWorkItemOptions = computed<SearchableSelectOption[]>(() =>
  selectableWorkItems.value.map((w) => ({
    value: w.id,
    label: `${w.id} · ${w.title.slice(0, 14)}`,
    keywords: `${w.id} ${w.type} ${w.status} ${w.title}`,
  }))
);

const editSelectableWorkItemOptions = computed<SearchableSelectOption[]>(() =>
  editSelectableWorkItems.value.map((w) => ({
    value: w.id,
    label: `${w.id} · ${w.title}`,
    keywords: `${w.id} ${w.type} ${w.status} ${w.title}`,
  }))
);

watch(newProjectId, () => {
  if (newLinkedItemId.value && !selectableWorkItems.value.some((w) => w.id === newLinkedItemId.value)) {
    newLinkedItemId.value = '';
  }
});

watch(
  () => [editingId.value, editProjectId.value] as const,
  ([curId, nextPid], [prevId, prevPid]) => {
    if (curId && curId === prevId && nextPid !== prevPid && editLinkedItemId.value) {
      if (nextPid) {
        const linked = store.workItems.find((w) => w.id === editLinkedItemId.value);
        const belongs =
          linked && (linked.projectId === nextPid || linked.relatedProjectIds.includes(nextPid));
        if (!belongs) {
          editLinkedItemId.value = '';
        }
      }
    }
  }
);

function kindTone(kind: RiskKind): string {
  if (kind === '风险') return 'danger';
  if (kind === '问题') return 'warn';
  return 'violet';
}

function levelTone(level: PriorityLevel): string {
  if (level === '高') return 'danger';
  if (level === '中') return 'warn';
  return 'slate';
}

function riskStatusTone(status: RiskStatus): string {
  if (status === '开放') return 'danger';
  if (status === '应对中') return 'warn';
  if (status === '已缓解') return 'accent';
  return 'ok';
}

function isOpenStatus(status: RiskStatus): boolean {
  return status === '开放' || status === '应对中';
}

function isOverdue(r: RiskItem): boolean {
  return Boolean(r.dueDate && isOpenStatus(r.status) && r.dueDate < today.value);
}

const projectScopedRisks = computed<RiskItem[]>(() => {
  if (selectedProjectFilter.value === 'ALL') return store.risks;
  return store.risks.filter((r) => r.projectId === selectedProjectFilter.value);
});

// KPI Metrics
const openHighRiskCount = computed(
  () =>
    projectScopedRisks.value.filter(
      (r) => r.kind === '风险' && r.level === '高' && isOpenStatus(r.status)
    ).length
);

const activeIssueCount = computed(
  () =>
    projectScopedRisks.value.filter(
      (r) => r.kind === '问题' && isOpenStatus(r.status)
    ).length
);

const keyDecisionCount = computed(
  () => projectScopedRisks.value.filter((r) => r.kind === '决策').length
);

const totalRiskCount = computed(() => projectScopedRisks.value.length);

const filteredRisks = computed<RiskItem[]>(() => {
  const q = searchQuery.value.trim().toLowerCase();
  return projectScopedRisks.value.filter((r) => {
    if (kindFilter.value !== '全部' && r.kind !== kindFilter.value) return false;
    if (levelFilter.value !== '全部' && r.level !== levelFilter.value) return false;
    if (statusFilter.value !== '全部' && r.status !== statusFilter.value) return false;
    if (q) {
      const hay = `${r.id} ${r.title} ${r.mitigation} ${r.linkedItemId ?? ''}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
});

function applyKpiFilter(preset: 'high-risk' | 'open-issue' | 'decision' | 'all'): void {
  if (preset === 'all') {
    kindFilter.value = '全部';
    levelFilter.value = '全部';
    statusFilter.value = '全部';
    return;
  }
  if (preset === 'high-risk') {
    kindFilter.value = '风险';
    levelFilter.value = '高';
    statusFilter.value = '开放';
    return;
  }
  if (preset === 'open-issue') {
    kindFilter.value = '问题';
    levelFilter.value = '全部';
    statusFilter.value = '开放';
    return;
  }
  kindFilter.value = '决策';
  levelFilter.value = '全部';
  statusFilter.value = '全部';
}

const canCreate = computed(
  () => newTitle.value.trim().length > 0 && (newProjectId.value.length > 0 || store.activeProjects.length === 0)
);

function submitCreate(): void {
  const title = newTitle.value.trim();
  if (!title) return;
  store.createRisk({
    projectId: newProjectId.value,
    kind: newKind.value,
    level: newLevel.value,
    probability: newProbability.value,
    ownerId: newOwnerId.value || 'U-ME',
    linkedItemId: newLinkedItemId.value,
    dueDate: newDueDate.value,
    title,
    mitigation: newMitigation.value.trim(),
  });
  newTitle.value = '';
  newMitigation.value = '';
  newLinkedItemId.value = '';
  newDueDate.value = '';
}

function handleStatusChange(risk: RiskItem, event: Event): void {
  const nextStatus = (event.target as HTMLSelectElement).value as RiskStatus;
  store.updateRisk(risk.id, { status: nextStatus });
}

function getLinkedItemTitle(itemId: string | undefined): string {
  if (!itemId) return '';
  return store.workItems.find((w) => w.id === itemId)?.title ?? '';
}

function startEdit(r: RiskItem): void {
  editingId.value = r.id;
  editProjectId.value = r.projectId;
  editKind.value = r.kind;
  editLevel.value = r.level;
  editProbability.value = r.probability;
  editStatus.value = r.status;
  editOwnerId.value = r.ownerId;
  editLinkedItemId.value = r.linkedItemId ?? '';
  editDueDate.value = r.dueDate ?? '';
  editTitle.value = r.title;
  editMitigation.value = r.mitigation;
}

function cancelEdit(): void {
  editingId.value = null;
}

function saveEdit(riskId: string): void {
  const title = editTitle.value.trim();
  if (!title) {
    store.pushToast('标题不能为空', 'warn');
    return;
  }
  store.updateRisk(riskId, {
    projectId: editProjectId.value,
    kind: editKind.value,
    level: editLevel.value,
    probability: editProbability.value,
    status: editStatus.value,
    ownerId: editOwnerId.value || 'U-ME',
    linkedItemId: editLinkedItemId.value,
    dueDate: editDueDate.value,
    title,
    mitigation: editMitigation.value.trim(),
  });
  editingId.value = null;
}

function confirmDelete(r: RiskItem): void {
  store.openConfirmDialog({
    title: `删除${r.kind}记录 ${r.id}`,
    message: `确定要删除「${r.title}」吗？该操作无法撤销。`,
    confirmText: '确认删除',
    danger: true,
    onConfirm: () => {
      if (editingId.value === r.id) editingId.value = null;
      store.deleteRisk(r.id);
    },
  });
}
</script>

<template>
  <div>
    <!-- View Header -->
    <div class="view-header">
      <div>
        <div class="view-title-row">
          <h1 class="view-title">
            {{ scopedProj ? `${scopedProj.name} · 风险、问题与决策台账 (RAID)` : '跨项目风险、问题与决策台账 (RAID)' }}
          </h1>
          <button
            v-if="scopedProj"
            type="button"
            class="text-btn"
            @click="store.navigate('risks', null)"
          >
            切回全部项目
          </button>
        </div>
        <p class="view-subtitle">
          集中登记高风险隐患、待解决阻塞问题与项目关键决策结论，并直接关联滚动事项与应对措施闭环。
        </p>
      </div>

      <div class="view-toolbar" />
    </div>

    <!-- KPI Strip -->
    <div class="signal-strip">
      <div class="signal-card" @click="applyKpiFilter('high-risk')">
        <div class="signal-top">
          <span>开放高风险</span>
          <ShieldAlert :size="14" class="danger-icon" />
        </div>
        <div class="signal-val" :class="{ 'val-danger': openHighRiskCount > 0 }">
          {{ openHighRiskCount }}
        </div>
        <div class="signal-sub">高影响且尚未缓解/关闭 · 点击筛选</div>
      </div>

      <div class="signal-card" @click="applyKpiFilter('open-issue')">
        <div class="signal-top">
          <span>处理中问题</span>
          <AlertTriangle :size="14" class="warn-icon" />
        </div>
        <div class="signal-val" :class="{ 'val-warn': activeIssueCount > 0 }">
          {{ activeIssueCount }}
        </div>
        <div class="signal-sub">当前开放或应对中的待闭环问题</div>
      </div>

      <div class="signal-card" @click="applyKpiFilter('decision')">
        <div class="signal-top">
          <span>关键决策记录</span>
          <Gavel :size="14" class="violet-icon" />
        </div>
        <div class="signal-val val-violet">
          {{ keyDecisionCount }}
        </div>
        <div class="signal-sub">已沉淀的范围调整与重要拍板</div>
      </div>

      <div class="signal-card" @click="applyKpiFilter('all')">
        <div class="signal-top">
          <span>台账总登记数</span>
          <CheckCircle2 :size="14" class="accent-icon" />
        </div>
        <div class="signal-val">{{ totalRiskCount }}</div>
        <div class="signal-sub">当前项目视角下全部 RAID 条目</div>
      </div>
    </div>

    <!-- Multi-Dimension Filter Bar -->
    <div class="view-filter-bar">
      <div class="filter-group raid-filter-group">
        <div class="filter-search-wrap">
          <Search :size="13" class="filter-search-icon" />
          <input
            v-model="searchQuery"
            type="text"
            class="mini-input filter-search-input"
            placeholder="搜索标题 / 应对措施 / 编号..."
          />
        </div>

        <select v-model="selectedProjectFilter" class="mini-select" aria-label="项目筛选">
          <option value="ALL">全部项目 ({{ store.projects.length }})</option>
          <option v-for="p in store.projects" :key="p.id" :value="p.id">
            {{ p.name }}{{ p.archived ? ' (已归档)' : '' }}
          </option>
        </select>

        <select v-model="kindFilter" class="mini-select" aria-label="类型筛选">
          <option value="全部">类型：全部</option>
          <option v-for="k in RISK_KINDS" :key="k" :value="k">类型：{{ k }}</option>
        </select>

        <select v-model="levelFilter" class="mini-select" aria-label="严重度筛选">
          <option value="全部">级别：全部</option>
          <option v-for="lv in PRIORITY_LEVELS" :key="lv" :value="lv">级别：{{ lv }}</option>
        </select>

        <select v-model="statusFilter" class="mini-select" aria-label="状态筛选">
          <option value="全部">状态：全部</option>
          <option v-for="st in RISK_STATUSES" :key="st" :value="st">状态：{{ st }}</option>
        </select>
      </div>

      <button
        v-if="kindFilter !== '全部' || levelFilter !== '全部' || statusFilter !== '全部' || searchQuery"
        type="button"
        class="text-btn"
        @click="
          kindFilter = '全部';
          levelFilter = '全部';
          statusFilter = '全部';
          searchQuery = '';
        "
      >
        重置筛选条件
      </button>
    </div>

    <!-- Quick Create Form -->
    <form class="panel-card" @submit.prevent="submitCreate">
      <div class="panel-head">
        <div class="panel-title">
          <Plus :size="14" class="accent-icon" />
          <span>快速登记风险 / 问题 / 关键决策</span>
        </div>
        <span class="panel-head-hint">
          可关联已有事项，点击台账中的事项标签即可在右侧抽屉查看溯源上下文
        </span>
      </div>
      <div class="panel-body padded raid-create-body">
        <div class="raid-create-meta">
          <div class="field-group">
            <span class="field-label">归属项目</span>
            <select v-model="newProjectId" class="field-select" aria-label="归属项目">
              <option v-if="newProjectOptions.length === 0" value="">暂无项目</option>
              <option v-for="p in newProjectOptions" :key="p.id" :value="p.id">
                {{ p.id }} · {{ p.name }}{{ p.archived ? ' (已归档)' : '' }}
              </option>
            </select>
          </div>

          <div class="field-group">
            <span class="field-label">条目类型</span>
            <select v-model="newKind" class="field-select" aria-label="条目类型">
              <option v-for="k in RISK_KINDS" :key="k" :value="k">{{ k }}</option>
            </select>
          </div>

          <div class="field-group">
            <span class="field-label">严重级别</span>
            <select v-model="newLevel" class="field-select" aria-label="严重级别">
              <option v-for="lv in PRIORITY_LEVELS" :key="lv" :value="lv">级别: {{ lv }}</option>
            </select>
          </div>

          <div class="field-group">
            <span class="field-label">发生概率</span>
            <select v-model="newProbability" class="field-select" aria-label="发生概率">
              <option v-for="lv in PRIORITY_LEVELS" :key="lv" :value="lv">概率: {{ lv }}</option>
            </select>
          </div>

          <div class="field-group">
            <span class="field-label">责任人</span>
            <select v-model="newOwnerId" class="field-select" aria-label="责任人">
              <option v-for="u in store.activePeople" :key="u.id" :value="u.id">{{ u.name }}</option>
            </select>
          </div>

          <div class="field-group">
            <span class="field-label">截止日期</span>
            <input
              v-model="newDueDate"
              type="date"
              class="field-input mono tabular"
              title="预期闭环/复核日期（可选）"
              aria-label="截止日期"
            />
          </div>

          <div class="field-group">
            <span class="field-label">关联事项</span>
            <SearchableSelect
              v-model="newLinkedItemId"
              class="searchable-select--full"
              trigger-class="field-select"
              aria-label="关联事项（可选）"
              placeholder="不关联特定事项"
              search-placeholder="搜索事项编号或标题..."
              :empty-option="{ value: '', label: '不关联特定事项' }"
              :options="selectableWorkItemOptions"
            />
          </div>
        </div>

        <div class="raid-create-main">
          <div class="field-group">
            <span class="field-label">标题描述 *</span>
            <input
              v-model="newTitle"
              type="text"
              class="field-input"
              placeholder="风险 / 问题 / 决策标题描述 *"
              aria-label="标题"
            />
          </div>

          <div class="field-group">
            <span class="field-label">应对措施 / 决策依据</span>
            <MentionEditor
              v-model="newMitigation"
              rows="1"
              class="field-input raid-create-mitigation"
              placeholder="应对措施、兜底方案或决策依据（可选）"
              aria-label="应对措施"
            />
          </div>

          <button type="submit" class="btn-primary raid-create-submit" :disabled="!canCreate">
            <ShieldAlert :size="13" />
            <span>登记{{ newKind }}</span>
          </button>
        </div>
      </div>
    </form>

    <!-- RAID Adaptive Table -->
    <div class="panel-card">
      <div class="panel-head">
        <div class="panel-title">
          <ShieldAlert :size="14" class="danger-icon" />
          <span>RAID 登记明细 ({{ filteredRisks.length }} 条)</span>
        </div>
        <span class="mono panel-head-hint">
          支持行内状态流转 · CLI: pnpm run pmbook -- risks create
        </span>
      </div>

      <div class="dense-table-wrap">
        <table class="dense-table">
          <thead>
            <tr>
              <th>编号</th>
              <th>项目</th>
              <th>类型</th>
              <th>严重 / 概率</th>
              <th class="cell-wrap">标题与关联事项</th>
              <th class="cell-wrap">应对措施 / 决策结论</th>
              <th>状态 (可内联切换)</th>
              <th>责任人与截止日</th>
              <th class="col-right">操作</th>
            </tr>
          </thead>
          <tbody>
            <template v-if="filteredRisks.length > 0">
              <tr
                v-for="r in filteredRisks"
                :key="r.id"
                :class="editingId === r.id ? 'inline-edit-row' : 'raid-ledger-row'"
              >
                <td v-if="editingId === r.id" colspan="9" class="inline-edit-cell">
                  <div class="inline-edit-panel">
                    <div class="inline-edit-head">
                      <div class="inline-edit-title-group">
                        <span class="mono pill slate pill-square">{{ r.id }}</span>
                        <span class="inline-edit-heading">编辑{{ editKind }}记录</span>
                        <select
                          v-model="editStatus"
                          class="inline-status-select pill"
                          :class="riskStatusTone(editStatus)"
                          aria-label="状态"
                        >
                          <option v-for="st in RISK_STATUSES" :key="st" :value="st">{{ st }}</option>
                        </select>
                      </div>
                      <div class="inline-edit-actions">
                        <button
                          type="button"
                          class="btn-primary btn-sm"
                          title="保存"
                          aria-label="保存"
                          @click="saveEdit(r.id)"
                        >
                          <Check :size="13" />
                          <span>保存</span>
                        </button>
                        <button
                          type="button"
                          class="btn-secondary btn-sm"
                          title="取消"
                          aria-label="取消"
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
                        <span class="field-label">条目类型</span>
                        <select v-model="editKind" class="field-select" aria-label="条目类型">
                          <option v-for="k in RISK_KINDS" :key="k" :value="k">{{ k }}</option>
                        </select>
                      </div>

                      <div class="field-group">
                        <span class="field-label">严重级别</span>
                        <select v-model="editLevel" class="field-select" aria-label="严重级别">
                          <option v-for="lv in PRIORITY_LEVELS" :key="lv" :value="lv">级别: {{ lv }}</option>
                        </select>
                      </div>

                      <div class="field-group">
                        <span class="field-label">发生概率</span>
                        <select v-model="editProbability" class="field-select" aria-label="发生概率">
                          <option v-for="lv in PRIORITY_LEVELS" :key="lv" :value="lv">概率: {{ lv }}</option>
                        </select>
                      </div>

                      <div class="field-group">
                        <span class="field-label">责任人</span>
                        <select v-model="editOwnerId" class="field-select" aria-label="责任人">
                          <option v-for="u in editOwnerOptions" :key="u.id" :value="u.id">
                            {{ u.name }}{{ u.archived ? ' (已停用)' : '' }}
                          </option>
                        </select>
                      </div>

                      <div class="field-group">
                        <span class="field-label">截止日期</span>
                        <input
                          v-model="editDueDate"
                          type="date"
                          class="field-input mono tabular"
                          aria-label="截止日期"
                        />
                      </div>
                    </div>

                    <div class="form-grid-2">
                      <div class="field-group">
                        <span class="field-label">标题</span>
                        <input
                          v-model="editTitle"
                          type="text"
                          class="field-input"
                          aria-label="标题"
                        />
                      </div>

                      <div class="field-group">
                        <span class="field-label">关联事项</span>
                        <SearchableSelect
                          v-model="editLinkedItemId"
                          class="searchable-select--full"
                          trigger-class="field-select"
                          aria-label="关联事项"
                          placeholder="不关联事项"
                          search-placeholder="搜索事项编号或标题..."
                          :empty-option="{ value: '', label: '不关联事项' }"
                          :options="editSelectableWorkItemOptions"
                        />
                      </div>
                    </div>

                    <div class="field-group">
                      <span class="field-label">应对措施 / 决策结论</span>
                      <MentionEditor
                        v-model="editMitigation"
                        rows="2"
                        class="field-textarea edit-mitigation-editor"
                        placeholder="应对措施"
                        aria-label="应对措施"
                      />
                    </div>
                  </div>
                </td>

                <template v-else>
                  <td class="mono cell-id-col">{{ r.id }}</td>
                  <td>
                    <div v-if="store.getProject(r.projectId)" class="proj-badge-cell">
                      <span class="tab-proj-dot" :style="{ background: store.getProject(r.projectId)?.color }" />
                      <span class="proj-badge-name">{{ store.getProject(r.projectId)?.name }}</span>
                    </div>
                    <span v-else class="text-muted">跨项目</span>
                  </td>
                  <td>
                    <span class="pill pill-square" :class="kindTone(r.kind)">{{ r.kind }}</span>
                  </td>
                  <td>
                    <div class="raid-level-cell">
                      <span class="pill" :class="levelTone(r.level)">{{ r.level }}</span>
                      <span class="raid-prob-text">/ 概率 {{ r.probability }}</span>
                    </div>
                  </td>
                  <td class="cell-wrap">
                    <div class="raid-row-title">{{ r.title }}</div>
                    <div v-if="r.linkedItemId" class="raid-linked-row">
                      <button
                        type="button"
                        class="item-ref-tag raid-linked-btn"
                        :title="`点击在右侧检视器打开 ${r.linkedItemId}`"
                        @click.stop="store.openInspector('item', r.linkedItemId)"
                      >
                        <span class="mono">{{ r.linkedItemId }}</span>
                        <span v-if="getLinkedItemTitle(r.linkedItemId)">
                          · {{ getLinkedItemTitle(r.linkedItemId).slice(0, 18) }}
                        </span>
                        <ExternalLink :size="10" />
                      </button>
                    </div>
                  </td>
                  <td class="cell-wrap raid-mitigation-cell">
                    <MentionText :text="r.mitigation || '—'" />
                  </td>
                  <td>
                    <select
                      class="inline-status-select pill"
                      :class="riskStatusTone(r.status)"
                      :value="r.status"
                      @change="handleStatusChange(r, $event)"
                    >
                      <option v-for="st in RISK_STATUSES" :key="st" :value="st">{{ st }}</option>
                    </select>
                  </td>
                  <td class="tabular raid-owner-cell">
                    <div>{{ store.getPerson(r.ownerId).name }}</div>
                    <div
                      v-if="r.dueDate"
                      class="mono raid-due-date"
                      :class="{ 'is-overdue': isOverdue(r) }"
                    >
                      {{ r.dueDate }}{{ isOverdue(r) ? ' (已超期)' : '' }}
                    </div>
                  </td>
                  <td class="col-right">
                    <div class="row-icon-actions">
                      <button
                        type="button"
                        class="row-icon-btn"
                        title="编辑记录"
                        aria-label="编辑记录"
                        @click="startEdit(r)"
                      >
                        <Pencil :size="13" />
                      </button>
                      <button
                        type="button"
                        class="row-icon-btn danger"
                        title="删除记录"
                        aria-label="删除记录"
                        @click="confirmDelete(r)"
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
                当前筛选条件下暂无风险、问题或决策记录。可在上方表单直接登记。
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

.danger-icon {
  color: var(--danger);
  flex-shrink: 0;
}

.warn-icon {
  color: var(--warn);
  flex-shrink: 0;
}

.violet-icon {
  color: var(--violet);
  flex-shrink: 0;
}

.val-danger {
  color: var(--danger);
}

.val-warn {
  color: var(--warn);
}

.val-violet {
  color: var(--violet);
}

.text-muted {
  color: var(--text-muted);
}

.col-right {
  text-align: right;
}

.panel-head-hint {
  font-size: 11px;
  color: var(--text-muted);
}

/* Filter Bar */
.raid-filter-group {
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

/* Quick Create 2-Row Grid */
.raid-create-body {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.raid-create-meta {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(135px, 1fr));
  gap: 10px;
}

.raid-create-main {
  display: grid;
  grid-template-columns: minmax(220px, 1.1fr) minmax(240px, 1.4fr) auto;
  align-items: end;
  gap: 10px;
}

.raid-create-mitigation {
  min-height: 30px;
}

.raid-create-submit {
  height: 30px;
}

@container main-canvas (max-width: 720px) {
  .raid-create-main {
    grid-template-columns: 1fr;
  }
}

@media (max-width: 760px) {
  .raid-create-main {
    grid-template-columns: 1fr;
  }
}

/* Table & Inline Edit */
.dense-table tbody tr.raid-ledger-row {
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

.edit-mitigation-editor {
  min-height: 52px;
  font-size: 12px;
  padding: 6px 8px;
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

.raid-level-cell {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}

.raid-prob-text {
  font-size: 11px;
  color: var(--text-muted);
}

.raid-row-title {
  font-weight: 600;
  line-height: 1.4;
}

.raid-linked-row {
  margin-top: 4px;
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}

.raid-linked-btn {
  border: none;
  font-size: 11px;
  padding: 1px 6px;
  gap: 4px;
}

.raid-mitigation-cell {
  font-size: 12px;
  color: var(--text-secondary);
  line-height: 1.45;
}

.raid-owner-cell {
  font-size: 12px;
}

.raid-due-date {
  font-size: 11px;
  margin-top: 2px;
  color: var(--text-muted);
}

.raid-due-date.is-overdue {
  color: var(--danger);
  font-weight: 600;
}

.empty-table-cell {
  text-align: center;
  padding: 32px 16px;
  color: var(--text-muted);
  cursor: default;
}
</style>
