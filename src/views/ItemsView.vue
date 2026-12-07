<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { BarChart3, Bookmark, Calendar, Clock, Plus, RotateCcw, Users, X } from 'lucide-vue-next';
import { PM_STATUSES } from '@/data/seed';
import { daysBetween, usePmBookStore } from '@/stores/pmbook';
import { formatLocalDate, getWeekRange, parseLocalDate } from '@/utils/week';
import type { Person, SavedItemView, SemanticTone, WorkItem, WorkItemAssignment, WorkItemStatus, WorkItemType } from '@/types/pmbook';

type StatusFilterKey = 'active' | 'waiting' | 'stale' | 'confirm' | 'paused' | 'terminated' | 'done' | 'all';
type TypeFilterValue = '全部' | WorkItemType;
type TimeFilterKey = 'all' | 'overdue' | 'today' | 'this_week' | 'this_month' | 'unscheduled' | 'custom';

const store = usePmBookStore();
const today = computed(() => store.currentDate);

const statusFilter = ref<StatusFilterKey>('active');
const typeFilter = ref<TypeFilterValue>('全部');
const personFilter = ref<string>('ALL');
const timeFilter = ref<TimeFilterKey>('all');
const customStart = ref<string>(`${today.value.slice(0, 7)}-01`);
const customEnd = ref<string>(today.value);
const searchQuery = ref('');

const newItemTitle = ref('');
const newItemType = ref<WorkItemType>('专项');
const newItemOwnerId = ref<string>('U-ME');
const savingViewOpen = ref(false);
const newViewName = ref('');

const savedViews = computed<SavedItemView[]>(() => store.workspaceConfig.savedItemViews ?? []);

function applySavedView(v: SavedItemView): void {
  if (v.status) statusFilter.value = v.status as StatusFilterKey;
  if (v.type) typeFilter.value = v.type as TypeFilterValue;
  if (v.personId) {
    personFilter.value = v.personId;
  } else if (v.onlyMine) {
    personFilter.value = 'U-ME';
  } else {
    personFilter.value = 'ALL';
  }
  if (v.timeFilter) {
    timeFilter.value = v.timeFilter as TimeFilterKey;
  } else {
    timeFilter.value = 'all';
  }
  if (v.customStart) customStart.value = v.customStart;
  if (v.customEnd) customEnd.value = v.customEnd;
  if (v.query !== undefined) searchQuery.value = v.query;
  if (v.projectId !== undefined) store.navigate('items', v.projectId || null);
}

function submitSaveView(): void {
  const name = newViewName.value.trim();
  if (!name) return;
  store.saveItemView({
    name,
    status: statusFilter.value,
    type: typeFilter.value,
    projectId: store.activeTab.projectId ?? '',
    personId: personFilter.value,
    timeFilter: timeFilter.value,
    ...(timeFilter.value === 'custom'
      ? { customStart: customStart.value, customEnd: customEnd.value }
      : {}),
    query: searchQuery.value.trim(),
  });
  newViewName.value = '';
  savingViewOpen.value = false;
}

function resetAllFilters(): void {
  statusFilter.value = 'active';
  typeFilter.value = '全部';
  personFilter.value = 'ALL';
  timeFilter.value = 'all';
  searchQuery.value = '';
}

const hasActiveExtraFilter = computed<boolean>(
  () =>
    personFilter.value !== 'ALL' ||
    timeFilter.value !== 'all' ||
    typeFilter.value !== '全部' ||
    Boolean(searchQuery.value.trim())
);

// Collapsible "今日集中填报" quick worklog & progress drawer
const showBatchWorklogDrawer = ref(false);
const batchPersonId = ref<string>('U-ME');
const batchProjectId = ref<string>(store.scopedProject?.id ?? store.activeProjects[0]?.id ?? '');
const batchItemId = ref<string>('');
const batchHoursInput = ref<string | number>('');
const batchNote = ref<string>('');
const batchSyncProgress = ref<boolean>(true);

const typeOptions: TypeFilterValue[] = ['全部', '专项', '需求', '任务', '问题', '风险', '行动项'];
const createTypeOptions: WorkItemType[] = ['专项', '需求', '任务', '问题', '风险', '行动项'];

const scopedProj = computed(() => store.scopedProject);
const selectedItemId = computed(() => (store.inspector?.type === 'item' ? store.inspector.id : null));
const scopedAll = computed(() => store.getScopedItems(store.activeTab.projectId));

// Project / context members list (project members + anyone holding items/assignments in scope)
const contextMembers = computed<Person[]>(() => {
  const orderedIds: string[] = [];
  const pushUnique = (id: string | undefined) => {
    if (id && !orderedIds.includes(id) && store.people.some((p) => p.id === id)) {
      orderedIds.push(id);
    }
  };
  pushUnique('U-ME');
  if (scopedProj.value) {
    for (const m of scopedProj.value.members) pushUnique(m.personId);
  } else {
    for (const p of store.activePeople) pushUnique(p.id);
  }
  for (const w of scopedAll.value) {
    pushUnique(w.ownerId);
    for (const a of w.assignments ?? []) pushUnique(a.personId);
    for (const pid of w.participantIds ?? []) pushUnique(pid);
    for (const act of w.actions) {
      if (!act.done) pushUnique(act.ownerId);
    }
  }
  return orderedIds
    .map((id) => store.people.find((p) => p.id === id))
    .filter((p): p is Person => Boolean(p));
});

watch(personFilter, (pid) => {
  if (pid !== 'ALL' && store.people.some((p) => p.id === pid && !p.archived)) {
    newItemOwnerId.value = pid;
    batchPersonId.value = pid;
  }
});

watch(
  () => [store.scopedProject?.id, store.activeProjects.map((p) => p.id).join(',')],
  () => {
    if (store.scopedProject) {
      batchProjectId.value = store.scopedProject.id;
    } else if (batchProjectId.value && !store.projects.some((p) => p.id === batchProjectId.value)) {
      batchProjectId.value = store.activeProjects[0]?.id ?? '';
    }
    if (
      personFilter.value !== 'ALL' &&
      !contextMembers.value.some((p) => p.id === personFilter.value)
    ) {
      personFilter.value = 'ALL';
    }
  }
);

const batchSelectableItems = computed<WorkItem[]>(() => {
  if (!batchProjectId.value) return store.workItems;
  return store.workItems.filter(
    (w) => w.projectId === batchProjectId.value || w.relatedProjectIds.includes(batchProjectId.value)
  );
});

const batchActiveSelectableItems = computed<WorkItem[]>(() =>
  batchSelectableItems.value.filter((w) => w.status !== '已完成' && w.status !== '已终止')
);

const batchClosedSelectableItems = computed<WorkItem[]>(() =>
  batchSelectableItems.value.filter((w) => w.status === '已完成' || w.status === '已终止')
);

watch(batchProjectId, () => {
  if (batchItemId.value && !batchSelectableItems.value.some((w) => w.id === batchItemId.value)) {
    batchItemId.value = '';
  }
});

const todaySelectedPersonWorklogStats = computed(() => {
  const targetPid = batchPersonId.value || 'U-ME';
  const logs = store.worklogs.filter((wl) => wl.personId === targetPid && wl.date === today.value);
  const hours = logs.reduce((sum, l) => sum + (l.hours ?? 0), 0);
  return { count: logs.length, hours, personName: store.getPerson(targetPid).name.split(' ')[0] || '本人' };
});

function parseBatchHours(): { valid: boolean; value: number | null } {
  const raw = String(batchHoursInput.value ?? '').trim();
  if (!raw) return { valid: true, value: null };
  const num = Number(raw);
  if (!Number.isFinite(num) || num <= 0 || num > 24) return { valid: false, value: null };
  return { valid: true, value: num };
}

function submitBatchWorklog(): void {
  const cleanNote = batchNote.value.trim();
  if (!cleanNote) {
    store.pushToast('请填写今日推进内容或工作说明', 'warn');
    return;
  }
  const hrsCheck = parseBatchHours();
  if (!hrsCheck.valid) {
    store.pushToast('工时须留空或填写 0 ~ 24 之间的正数', 'warn');
    return;
  }
  const selectedItem = batchItemId.value
    ? store.workItems.find((w) => w.id === batchItemId.value) ?? null
    : null;
  const effectiveProjId = batchProjectId.value || selectedItem?.projectId || '';
  const targetItemId = selectedItem?.id ?? '';
  store.addWorklog(
    effectiveProjId,
    targetItemId,
    hrsCheck.value,
    cleanNote,
    today.value,
    batchPersonId.value || 'U-ME',
    batchSyncProgress.value
  );
  batchNote.value = '';
  batchHoursInput.value = '';
}

function pillTone(tone: SemanticTone): string {
  return tone === 'indigo' ? 'violet' : tone;
}

function isActiveItem(w: WorkItem): boolean {
  return w.status !== '已完成' && w.status !== '已终止';
}

function isYmd(val: string | undefined): val is string {
  return Boolean(val && /^\d{4}-\d{2}-\d{2}$/.test(val.slice(0, 10)));
}

function getStaleDays(w: WorkItem): number | null {
  return store.getItemStaleDays(w, today.value);
}

function getAgeLabel(w: WorkItem): string {
  if (w.raisedPrecision === 'unknown') return '提出时间不明';
  const days = daysBetween(w.raisedAt, today.value);
  if (days === null) return '—';
  return w.raisedPrecision === 'month' ? `已存续 约 ${days} 天` : `已存续 ${days} 天`;
}

function getItemLoggedHours(itemId: string): number {
  return store.worklogs
    .filter((l) => l.itemId === itemId)
    .reduce((sum, l) => sum + (l.hours ?? 0), 0);
}

// Structured involvement check: ownerId + assignments + participantIds + open action items (no @mention guessing)
function itemInvolvesPerson(w: WorkItem, pid: string): boolean {
  if (!pid || pid === 'ALL') return true;
  return (
    w.ownerId === pid ||
    Boolean(w.assignments?.some((a) => a.personId === pid)) ||
    Boolean(w.participantIds?.includes(pid)) ||
    w.actions.some((act) => act.ownerId === pid && !act.done)
  );
}

const memberWorkloadChips = computed(() =>
  contextMembers.value
    .map((p) => {
      const activeCount = scopedAll.value.filter((w) => isActiveItem(w) && itemInvolvesPerson(w, p.id)).length;
      const totalCount = scopedAll.value.filter((w) => itemInvolvesPerson(w, p.id)).length;
      return {
        person: p,
        shortName: p.name.split(' ')[0] || p.name,
        activeCount,
        totalCount,
      };
    })
    .filter((entry) => !entry.person.archived || entry.totalCount > 0 || entry.person.id === personFilter.value)
);

// Extract actionable dates on an item (respecting selected person's open assignments when filtered)
function getActionableDueDates(w: WorkItem, scopedPersonId: string): string[] {
  const dates: string[] = [];
  if (isYmd(w.nextFollowUpAt)) dates.push(w.nextFollowUpAt.slice(0, 10));
  if (isYmd(w.plannedAt)) dates.push(w.plannedAt.slice(0, 10));
  if (isYmd(w.endDate)) dates.push(w.endDate.slice(0, 10));
  if (w.status === '已搁置' && isYmd(w.reviewAt)) dates.push(w.reviewAt.slice(0, 10));
  for (const asg of w.assignments ?? []) {
    if (asg.status === '已完成') continue;
    if (scopedPersonId !== 'ALL' && asg.personId !== scopedPersonId) continue;
    if (isYmd(asg.dueDate)) dates.push(asg.dueDate.slice(0, 10));
  }
  return dates;
}

function itemOverlapsWindow(w: WorkItem, startYmd: string, endYmd: string, scopedPersonId: string): boolean {
  if (isYmd(w.startDate) && isYmd(w.endDate)) {
    const s = w.startDate.slice(0, 10);
    const e = w.endDate.slice(0, 10);
    if (s <= e && s <= endYmd && e >= startYmd) return true;
  }
  if (isYmd(w.startDate)) {
    const s = w.startDate.slice(0, 10);
    if (s >= startYmd && s <= endYmd) return true;
  }
  const dueDates = getActionableDueDates(w, scopedPersonId);
  return dueDates.some((d) => d >= startYmd && d <= endYmd);
}

const weekBounds = computed(() => {
  const wr = getWeekRange(today.value);
  return { start: wr.start, end: wr.end };
});

const monthBounds = computed(() => {
  const dt = parseLocalDate(today.value) ?? new Date();
  const first = formatLocalDate(new Date(dt.getFullYear(), dt.getMonth(), 1));
  const last = formatLocalDate(new Date(dt.getFullYear(), dt.getMonth() + 1, 0));
  return { start: first, end: last };
});

function matchesTimeFilter(w: WorkItem, key: TimeFilterKey, scopedPersonId = personFilter.value): boolean {
  if (key === 'all') return true;
  const t = today.value;
  const dueDates = getActionableDueDates(w, scopedPersonId);

  if (key === 'overdue') {
    if (!isActiveItem(w)) return false;
    return dueDates.some((d) => d < t);
  }
  if (key === 'today') {
    if (!isActiveItem(w)) return false;
    if (dueDates.some((d) => d === t)) return true;
    if (isYmd(w.startDate) && w.startDate.slice(0, 10) === t) return true;
    if (isYmd(w.startDate) && isYmd(w.endDate)) {
      const s = w.startDate.slice(0, 10);
      const e = w.endDate.slice(0, 10);
      if (s <= t && e >= t) return true;
    }
    return false;
  }
  if (key === 'this_week') {
    return itemOverlapsWindow(w, weekBounds.value.start, weekBounds.value.end, scopedPersonId);
  }
  if (key === 'this_month') {
    return itemOverlapsWindow(w, monthBounds.value.start, monthBounds.value.end, scopedPersonId);
  }
  if (key === 'unscheduled') {
    if (!isActiveItem(w)) return false;
    return dueDates.length === 0 && !isYmd(w.startDate) && !isYmd(w.endDate);
  }
  if (key === 'custom') {
    const rawS = customStart.value || `${t.slice(0, 7)}-01`;
    const rawE = customEnd.value || t;
    const [s, e] = rawS <= rawE ? [rawS, rawE] : [rawE, rawS];
    return itemOverlapsWindow(w, s, e, scopedPersonId);
  }
  return true;
}

const personScopedItems = computed<WorkItem[]>(() =>
  scopedAll.value.filter((w) => itemInvolvesPerson(w, personFilter.value))
);

const timeFilterOptions = computed<Array<{ key: TimeFilterKey; label: string }>>(() => {
  const base = personScopedItems.value;
  const countFor = (k: TimeFilterKey) => base.filter((w) => matchesTimeFilter(w, k, personFilter.value)).length;
  return [
    { key: 'all', label: '全部时间' },
    { key: 'overdue', label: `已超期 (${countFor('overdue')})` },
    { key: 'today', label: `今日待办 (${countFor('today')})` },
    { key: 'this_week', label: `本周 (${countFor('this_week')})` },
    { key: 'this_month', label: `本月 (${countFor('this_month')})` },
    { key: 'unscheduled', label: `未设时间 (${countFor('unscheduled')})` },
    { key: 'custom', label: '自定义区间' },
  ];
});

const personAndTimeScopedItems = computed<WorkItem[]>(() =>
  personScopedItems.value.filter((w) => matchesTimeFilter(w, timeFilter.value, personFilter.value))
);

const filterTabs = computed<Array<{ key: StatusFilterKey; label: string }>>(() => {
  const src = personAndTimeScopedItems.value;
  return [
    { key: 'active', label: `进行与活跃 (${src.filter(isActiveItem).length})` },
    {
      key: 'waiting',
      label: `等待反馈 (${src.filter((w) => isActiveItem(w) && (w.status === '待反馈' || Boolean(w.waitingOn))).length})`,
    },
    {
      key: 'stale',
      label: `超14天未动 (${src.filter((w) => isActiveItem(w) && (getStaleDays(w) ?? 0) >= 14).length})`,
    },
    {
      key: 'confirm',
      label: `待确认 (${src.filter((w) => w.status === '待确认' || w.status === '待梳理').length})`,
    },
    { key: 'paused', label: `已搁置 (${src.filter((w) => w.status === '已搁置').length})` },
    { key: 'terminated', label: `已终止 (${src.filter((w) => w.status === '已终止').length})` },
    { key: 'done', label: `已完成 (${src.filter((w) => w.status === '已完成').length})` },
    { key: 'all', label: `全部 (${src.length})` },
  ];
});

const filteredItems = computed(() => {
  const q = searchQuery.value.trim().toLowerCase();
  const f = statusFilter.value;
  return personAndTimeScopedItems.value.filter((w) => {
    if (f === 'active' && !isActiveItem(w)) return false;
    if (f === 'waiting' && !(isActiveItem(w) && (w.status === '待反馈' || Boolean(w.waitingOn)))) return false;
    if (f === 'stale' && !(isActiveItem(w) && (getStaleDays(w) ?? 0) >= 14)) return false;
    if (f === 'confirm' && w.status !== '待确认' && w.status !== '待梳理') return false;
    if (f === 'paused' && w.status !== '已搁置') return false;
    if (f === 'terminated' && w.status !== '已终止') return false;
    if (f === 'done' && w.status !== '已完成') return false;

    if (typeFilter.value !== '全部' && w.type !== typeFilter.value) return false;
    if (q) {
      const assigneesText = (w.assignments ?? [])
        .map((a) => `${store.getPerson(a.personId).name} ${a.task}`)
        .join(' ');
      const haystack = `${w.id} ${w.title} ${w.summary} ${w.waitingOn ?? ''} ${w.nextAction ?? ''} ${store.getPerson(w.ownerId).name} ${assigneesText}`.toLowerCase();
      if (!haystack.includes(q)) return false;
    }
    return true;
  });
});

function getCoworkerSummary(w: WorkItem): string {
  const names: string[] = [];
  const pushName = (pid: string) => {
    if (!pid || pid === w.ownerId) return;
    const shortName = store.getPerson(pid).name.split(' ')[0];
    if (shortName && !names.includes(shortName)) names.push(shortName);
  };
  for (const a of w.assignments ?? []) pushName(a.personId);
  for (const pid of w.participantIds ?? []) pushName(pid);
  if (names.length === 0) return '';
  if (names.length <= 2) return `分工/协作：${names.join('、')}`;
  return `分工/协作：${names.slice(0, 2).join('、')} 等${names.length}人`;
}

function getSelectedPersonAssignment(w: WorkItem): WorkItemAssignment | null {
  if (personFilter.value === 'ALL') return null;
  return (w.assignments ?? []).find((a) => a.personId === personFilter.value) ?? null;
}

function getSchedulePrimaryLine(w: WorkItem): { text: string; tone: 'danger' | 'warn' | 'normal' | 'muted' } {
  const t = today.value;
  const active = isActiveItem(w);
  const dueDates = getActionableDueDates(w, personFilter.value).sort();

  if (isYmd(w.nextFollowUpAt)) {
    const d = w.nextFollowUpAt.slice(0, 10);
    const tone = active && d < t ? 'danger' : active && d === t ? 'warn' : 'normal';
    return { text: `跟进 ${d}`, tone };
  }
  if (isYmd(w.startDate) && isYmd(w.endDate)) {
    const s = w.startDate.slice(0, 10);
    const e = w.endDate.slice(0, 10);
    const tone = active && e < t ? 'danger' : active && s <= t && e >= t ? 'warn' : 'normal';
    return { text: `${s.slice(5)} ~ ${e.slice(5)}`, tone };
  }
  if (isYmd(w.plannedAt)) {
    const d = w.plannedAt.slice(0, 10);
    const tone = active && d < t ? 'danger' : active && d === t ? 'warn' : 'normal';
    return { text: `计划 ${d}`, tone };
  }
  if (dueDates.length > 0) {
    const d = dueDates[0];
    const tone = active && d < t ? 'danger' : active && d === t ? 'warn' : 'normal';
    return { text: `截止 ${d}`, tone };
  }
  return { text: '—', tone: 'muted' };
}

function getScheduleSecondaryLine(w: WorkItem): string {
  if (isYmd(w.nextFollowUpAt) && isYmd(w.startDate) && isYmd(w.endDate)) {
    return `排期 ${w.startDate.slice(5, 10)}~${w.endDate.slice(5, 10)}`;
  }
  if (isYmd(w.nextFollowUpAt) && isYmd(w.plannedAt)) {
    return `计划 ${w.plannedAt.slice(0, 10)}`;
  }
  return '';
}

const defaultProjectPlaceholder = computed(() => {
  if (scopedProj.value) return scopedProj.value.name;
  if (store.activeProjects[0]) return `默认：${store.activeProjects[0].name}`;
  return '暂未绑定项目，可先创建事项';
});

function submitQuickCreate(): void {
  const title = newItemTitle.value.trim();
  if (!title) return;
  store.quickCreateWorkItem(
    title,
    newItemType.value,
    store.activeTab.projectId,
    newItemOwnerId.value || 'U-ME'
  );
  newItemTitle.value = '';
}

function handleStatusChange(item: WorkItem, event: Event): void {
  const select = event.target as HTMLSelectElement;
  const nextStatus = select.value as WorkItemStatus;
  if (nextStatus === '已终止') {
    // Reset select display until termination dialog is confirmed
    select.value = item.status;
  }
  store.updateWorkItemStatus(item.id, nextStatus);
}
</script>

<template>
  <div>
    <div class="view-header">
      <div>
        <div class="view-title-row">
          <h1 class="view-title">
            {{ scopedProj ? `${scopedProj.name} · 事项台账` : '跨项目滚动事项台账 (RAIL)' }}
          </h1>
          <button
            v-if="scopedProj"
            type="button"
            class="text-btn"
            @click="store.navigate('items', null)"
          >
            切回全部项目
          </button>
        </div>
        <p class="view-subtitle">
          默认展示项目全员事项，支持按成员（主责、分工、参与）与待办时间窗口快速筛选，一眼掌握每个人手头上的事。
        </p>
      </div>
      <div class="view-toolbar">
        <button
          type="button"
          class="btn-secondary"
          :style="
            showBatchWorklogDrawer
              ? { borderColor: 'var(--accent)', color: 'var(--accent)', background: 'var(--accent-soft)' }
              : {}
          "
          @click="showBatchWorklogDrawer = !showBatchWorklogDrawer"
        >
          <Clock :size="13" />
          <span>{{ showBatchWorklogDrawer ? '收起集中填报' : '快速记工时' }}</span>
        </button>
        <button
          type="button"
          class="btn-secondary"
          title="跳转多维分析视图"
          @click="store.navigate('project-analytics', store.activeTab.projectId)"
        >
          <BarChart3 :size="13" />
          <span>快捷跳转分析</span>
        </button>
        <input
          v-model="searchQuery"
          type="text"
          class="mini-input"
          style="width: 190px"
          placeholder="搜编号 / 标题 / 成员 / 分工..."
        />
        <select v-model="typeFilter" class="mini-select" aria-label="按事项类型筛选">
          <option v-for="t in typeOptions" :key="t" :value="t">类型：{{ t }}</option>
        </select>
        <button
          v-if="hasActiveExtraFilter"
          type="button"
          class="btn-ghost"
          style="height: 28px; font-size: 11.5px; padding: 0 8px"
          title="清空成员、时间、类型与搜索筛选"
          @click="resetAllFilters"
        >
          <RotateCcw :size="12" />
          <span>重置筛选</span>
        </button>
      </div>
    </div>

    <!-- Member Workload Strip & Time Window Filter Row -->
    <div
      class="panel-card"
      style="margin-bottom: 10px; padding: 8px 12px; display: flex; flex-direction: column; gap: 8px"
    >
      <!-- Row 1: Project Everyone's Plate (All Members + Individual Member Workload) -->
      <div style="display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap">
        <div style="display: flex; align-items: center; gap: 6px; flex-wrap: wrap">
          <span
            style="
              display: inline-flex;
              align-items: center;
              gap: 4px;
              font-size: 11.5px;
              font-weight: 600;
              color: var(--text-secondary);
              margin-right: 2px;
            "
          >
            <Users :size="13" style="color: var(--accent)" />
            <span>项目成员手头事项：</span>
          </span>
          <button
            type="button"
            class="seg-btn"
            style="
              border: 1px solid var(--border-hairline);
              border-radius: var(--radius-sm);
              height: 25px;
              padding: 0 9px;
              font-size: 11.5px;
            "
            :style="
              personFilter === 'ALL'
                ? { background: 'var(--accent-soft)', color: 'var(--accent)', borderColor: 'var(--accent)', fontWeight: 600 }
                : {}
            "
            @click="personFilter = 'ALL'"
          >
            全部成员 ({{ scopedAll.filter(isActiveItem).length }})
          </button>
          <button
            v-for="m in memberWorkloadChips"
            :key="m.person.id"
            type="button"
            class="seg-btn tabular"
            style="
              border: 1px solid var(--border-hairline);
              border-radius: var(--radius-sm);
              height: 25px;
              padding: 0 8px;
              font-size: 11.5px;
            "
            :style="
              personFilter === m.person.id
                ? { background: 'var(--accent-soft)', color: 'var(--accent)', borderColor: 'var(--accent)', fontWeight: 600 }
                : {}
            "
            :title="`查看 ${m.person.name} 主责、分工或参与的事项（活跃 ${m.activeCount} / 共 ${m.totalCount}）`"
            @click="personFilter = personFilter === m.person.id ? 'ALL' : m.person.id"
          >
            {{ m.shortName }} ({{ m.activeCount }})
          </button>
        </div>

        <!-- Row 1 Right: Time Window Filter -->
        <div style="display: flex; align-items: center; gap: 6px; flex-wrap: wrap">
          <span
            style="
              display: inline-flex;
              align-items: center;
              gap: 4px;
              font-size: 11.5px;
              font-weight: 600;
              color: var(--text-secondary);
            "
          >
            <Calendar :size="13" style="color: var(--accent)" />
            <span>待办时间：</span>
          </span>
          <div class="seg-group">
            <button
              v-for="tf in timeFilterOptions"
              :key="tf.key"
              type="button"
              class="seg-btn tabular"
              :class="{ active: timeFilter === tf.key }"
              @click="timeFilter = tf.key"
            >
              {{ tf.label }}
            </button>
          </div>
          <template v-if="timeFilter === 'custom'">
            <input
              v-model="customStart"
              type="date"
              class="mini-input mono tabular"
              style="width: 132px; height: 26px; font-size: 11.5px"
              aria-label="开始日期"
            />
            <span style="font-size: 11.5px; color: var(--text-muted)">~</span>
            <input
              v-model="customEnd"
              type="date"
              class="mini-input mono tabular"
              style="width: 132px; height: 26px; font-size: 11.5px"
              aria-label="结束日期"
            />
          </template>
        </div>
      </div>
    </div>

    <div
      style="display: flex; align-items: center; justify-content: space-between; margin-bottom: 10px; gap: 8px; flex-wrap: wrap"
    >
      <div class="seg-group">
        <button
          v-for="ft in filterTabs"
          :key="ft.key"
          type="button"
          class="seg-btn"
          :class="{ active: statusFilter === ft.key }"
          @click="statusFilter = ft.key"
        >
          {{ ft.label }}
        </button>
      </div>

      <!-- Saved Custom Filter Views -->
      <div style="display: inline-flex; align-items: center; gap: 6px; flex-wrap: wrap">
        <span
          v-for="sv in savedViews"
          :key="sv.id"
          class="pill accent pill-square"
          style="display: inline-flex; align-items: center; gap: 4px; cursor: pointer"
          :title="`点击切换到已保存视图「${sv.name}」`"
          @click="applySavedView(sv)"
        >
          <Bookmark :size="10" />
          <span>{{ sv.name }}</span>
          <button
            type="button"
            style="border: none; background: transparent; padding: 0; color: inherit; cursor: pointer; line-height: 1"
            title="删除该视图"
            aria-label="删除该视图"
            @click.stop="store.deleteItemView(sv.id)"
          >
            ×
          </button>
        </span>
        <form
          v-if="savingViewOpen"
          style="display: inline-flex; align-items: center; gap: 4px"
          @submit.prevent="submitSaveView"
        >
          <input
            v-model="newViewName"
            type="text"
            class="mini-input"
            style="width: 128px; height: 24px; font-size: 11px"
            placeholder="视图名称..."
          />
          <button type="submit" class="btn-primary" style="height: 24px; font-size: 11px; padding: 0 7px">保存</button>
          <button type="button" class="btn-ghost" style="height: 24px; font-size: 11px; padding: 0 5px" @click="savingViewOpen = false">取消</button>
        </form>
        <button
          v-else
          type="button"
          class="btn-ghost"
          style="height: 24px; font-size: 11px; padding: 0 7px"
          title="将当前的成员、时间、状态、类型、项目和关键字保存为常用视图"
          @click="savingViewOpen = true"
        >
          <Plus :size="11" />
          <span>存为视图</span>
        </button>
      </div>
    </div>

    <!-- Collapsible Quick Batch Worklog Drawer ("今日集中填报") -->
    <form
      v-if="showBatchWorklogDrawer"
      class="panel-card"
      @submit.prevent="submitBatchWorklog"
    >
      <div class="panel-head">
        <div class="panel-title">
          <Clock :size="13" style="color: var(--accent)" />
          <span>今日集中填报（{{ today }}）</span>
          <span class="pill ok tabular">
            {{ todaySelectedPersonWorklogStats.personName }} 今日已填 {{ todaySelectedPersonWorklogStats.count }} 条 · {{ todaySelectedPersonWorklogStats.hours.toFixed(1) }}h
          </span>
        </div>
        <button
          type="button"
          class="icon-btn"
          style="width: 24px; height: 24px"
          title="收起今日集中填报"
          @click="showBatchWorklogDrawer = false"
        >
          <X :size="13" />
        </button>
      </div>
      <div
        class="panel-body padded"
        style="display: flex; flex-direction: column; gap: 8px"
      >
        <div style="display: flex; align-items: center; gap: 8px; flex-wrap: wrap">
          <select
            v-model="batchPersonId"
            class="mini-select"
            style="min-width: 118px"
            aria-label="选择记录人员"
          >
            <option v-for="p in store.activePeople" :key="p.id" :value="p.id">
              {{ p.name }}
            </option>
          </select>

          <select
            v-model="batchProjectId"
            class="mini-select"
            style="min-width: 165px"
            aria-label="选择归属项目"
          >
            <option value="">日常跨项目协调</option>
            <option v-for="p in store.activeProjects" :key="p.id" :value="p.id">
              {{ p.name }}
            </option>
          </select>

          <select
            v-model="batchItemId"
            class="mini-select"
            style="min-width: 210px; max-width: 300px"
            aria-label="选择关联事项（可选）"
          >
            <option value="">不关联具体事项（仅记项目工作日志）</option>
            <optgroup v-if="batchActiveSelectableItems.length > 0" label="活跃事项">
              <option v-for="w in batchActiveSelectableItems" :key="w.id" :value="w.id">
                {{ w.id }} · {{ w.title.slice(0, 20) }}
              </option>
            </optgroup>
            <optgroup
              v-if="batchClosedSelectableItems.length > 0"
              label="已完成 / 已终止（可补录历史工时）"
            >
              <option v-for="w in batchClosedSelectableItems" :key="w.id" :value="w.id">
                {{ w.id }} · [{{ w.status }}] {{ w.title.slice(0, 18) }}
              </option>
            </optgroup>
          </select>

          <div style="display: inline-flex; align-items: center; gap: 4px">
            <input
              v-model="batchHoursInput"
              type="number"
              step="0.5"
              min="0.5"
              max="24"
              class="mini-input tabular"
              style="width: 92px"
              placeholder="工时(可空)"
              aria-label="投入工时（可选）"
            />
            <span style="font-size: 12px; color: var(--text-muted)">h</span>
          </div>

          <input
            v-model="batchNote"
            type="text"
            class="mini-input"
            style="flex: 1; min-width: 220px"
            placeholder="填写今日推进内容（保存至工作日志，可选同步追加到所选事项）..."
          />

          <button
            type="submit"
            class="btn-primary"
            :disabled="!batchNote.trim()"
          >
            {{ String(batchHoursInput ?? '').trim() ? '记入今日工时' : '保存今日推进' }}
          </button>
        </div>

        <div
          v-if="batchItemId"
          style="display: flex; align-items: center; justify-content: space-between; gap: 10px; font-size: 11.5px; color: var(--text-secondary)"
        >
          <label style="display: inline-flex; align-items: center; gap: 6px; cursor: pointer">
            <input v-model="batchSyncProgress" type="checkbox" />
            <span>同步将该条进展追加到事项 {{ batchItemId }} 的推进记录与时间线</span>
          </label>
          <span style="color: var(--text-muted)">提交后输入框自动清空，可连续录入下一条</span>
        </div>
      </div>
    </form>

    <div class="panel-card">
      <div class="inline-add-bar">
        <span class="pill accent pill-square">一句话快建</span>
        <select v-model="newItemType" class="mini-select" style="height: 24px; font-size: 11.5px" aria-label="新建事项类型">
          <option v-for="t in createTypeOptions" :key="t" :value="t">{{ t }}</option>
        </select>
        <select
          v-model="newItemOwnerId"
          class="mini-select"
          style="height: 24px; font-size: 11.5px; max-width: 128px"
          aria-label="新建事项负责人"
          title="选择事项主责人（创建后还可在右侧详情添加多人分工）"
        >
          <option v-for="p in store.activePeople" :key="p.id" :value="p.id">
            负责人：{{ p.name.split(' ')[0] }}
          </option>
        </select>
        <input
          v-model="newItemTitle"
          type="text"
          class="inline-add-input"
          :placeholder="`在当前上下文（${defaultProjectPlaceholder}）直接输入事项标题，按 Enter 立即创建…`"
          @keydown.enter.prevent="submitQuickCreate"
        />
        <span style="font-size: 11px; color: var(--text-muted); white-space: nowrap">
          自动继承项目 · 默认未开始
        </span>
      </div>

      <div class="dense-table-wrap">
        <table class="dense-table">
          <thead>
            <tr>
              <th style="width: 76px; white-space: nowrap">编号</th>
              <th class="cell-wrap">事项名称与跨项目关联</th>
              <th style="white-space: nowrap">类型</th>
              <th style="white-space: nowrap; min-width: 108px">状态 (可内联切换)</th>
              <th style="white-space: nowrap">负责人 / 分工</th>
              <th style="white-space: nowrap">提出 / 存续</th>
              <th style="white-space: nowrap">停滞天数</th>
              <th style="white-space: nowrap">排期 / 跟进</th>
              <th style="white-space: nowrap">工时</th>
            </tr>
          </thead>
          <tbody>
            <template v-if="filteredItems.length">
              <tr
                v-for="w in filteredItems"
                :key="w.id"
                :class="{ selected: selectedItemId === w.id }"
                @click="store.openInspector('item', w.id)"
              >
                <td class="mono" style="font-size: 11.5px; color: var(--text-muted); white-space: nowrap">
                  {{ w.id }}
                </td>
                <td class="cell-wrap">
                  <div style="font-weight: 600; margin-bottom: 2px">{{ w.title }}</div>
                  <div
                    style="display: flex; align-items: center; gap: 5px; flex-wrap: wrap; font-size: 11px; color: var(--text-muted)"
                  >
                    <span v-if="store.getProject(w.projectId)" class="pill slate pill-square">
                      {{ store.getProject(w.projectId)?.name }}
                    </span>
                    <span
                      v-if="store.activeTab.projectId && w.projectId !== store.activeTab.projectId"
                      class="pill violet pill-square"
                    >
                      关联引入
                    </span>
                    <span v-if="w.relatedProjectIds.length">
                      关联 {{ w.relatedProjectIds.length }} 项目
                    </span>
                    <span v-if="w.contractRef" class="pill ok pill-square">合同条款</span>
                    <span v-if="(w.sources ?? []).length">依据×{{ (w.sources ?? []).length }}</span>
                    <span
                      v-if="getSelectedPersonAssignment(w)"
                      class="pill accent pill-square"
                      :title="`该成员分工：${getSelectedPersonAssignment(w)?.task}`"
                    >
                      分工：{{ getSelectedPersonAssignment(w)?.task.slice(0, 14) }} · {{ getSelectedPersonAssignment(w)?.status }}
                    </span>
                  </div>
                </td>
                <td style="white-space: nowrap">
                  <span class="pill slate pill-square">{{ w.type }}</span>
                </td>
                <td style="white-space: nowrap; min-width: 108px" @click.stop>
                  <select
                    class="inline-status-select pill"
                    :class="pillTone(store.getStatusMeta(w.status).tone)"
                    style="white-space: nowrap"
                    :value="w.status"
                    @change="handleStatusChange(w, $event)"
                  >
                    <option v-for="s in PM_STATUSES" :key="s.key" :value="s.key">
                      {{ s.key }}
                    </option>
                  </select>
                </td>
                <td style="font-size: 12px; white-space: nowrap">
                  <div style="font-weight: 500">
                    {{ store.getPerson(w.ownerId).name.split(' ')[0] || '—' }}
                  </div>
                  <div
                    v-if="getCoworkerSummary(w)"
                    style="font-size: 10.5px; color: var(--text-muted); max-width: 155px; overflow: hidden; text-overflow: ellipsis"
                    :title="getCoworkerSummary(w)"
                  >
                    {{ getCoworkerSummary(w) }}
                  </div>
                </td>
                <td class="tabular" style="font-size: 11.5px; white-space: nowrap">
                  <div>{{ w.raisedAt || '—' }}</div>
                  <div style="color: var(--text-muted)">{{ getAgeLabel(w) }}</div>
                </td>
                <td class="tabular" style="font-size: 12px; white-space: nowrap">
                  <span
                    v-if="isActiveItem(w) && getStaleDays(w) !== null"
                    :style="{
                      color:
                        (getStaleDays(w) ?? 0) >= 14
                          ? 'var(--danger)'
                          : (getStaleDays(w) ?? 0) >= 5
                            ? 'var(--warn)'
                            : 'var(--text-muted)',
                      fontWeight: (getStaleDays(w) ?? 0) >= 14 ? 650 : 400,
                    }"
                  >
                    {{ getStaleDays(w) }} 天
                  </span>
                  <span v-else style="color: var(--text-faint)">—</span>
                </td>
                <td class="tabular" style="font-size: 11.5px; white-space: nowrap">
                  <div
                    :style="{
                      color:
                        getSchedulePrimaryLine(w).tone === 'danger'
                          ? 'var(--danger)'
                          : getSchedulePrimaryLine(w).tone === 'warn'
                            ? 'var(--warn)'
                            : getSchedulePrimaryLine(w).tone === 'muted'
                              ? 'var(--text-faint)'
                              : 'var(--text-secondary)',
                      fontWeight: getSchedulePrimaryLine(w).tone === 'danger' ? 600 : 400,
                    }"
                  >
                    {{ getSchedulePrimaryLine(w).text }}
                  </div>
                  <div
                    v-if="getScheduleSecondaryLine(w)"
                    style="font-size: 10.5px; color: var(--text-muted)"
                  >
                    {{ getScheduleSecondaryLine(w) }}
                  </div>
                </td>
                <td class="mono tabular" style="font-size: 11.5px; white-space: nowrap">
                  {{ getItemLoggedHours(w.id).toFixed(1) }}h
                </td>
              </tr>
            </template>
            <tr v-else>
              <td colspan="9" style="text-align: center; padding: 28px; color: var(--text-muted)">
                当前筛选条件下暂无事项
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </div>
  </div>
</template>
