<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import MentionEditor from '@/components/MentionEditor.vue';
import MentionText from '@/components/MentionText.vue';
import {
  AlertTriangle,
  BarChart3,
  Bookmark,
  Calendar,
  Check,
  ChevronDown,
  ChevronRight,
  Clock,
  Plus,
  RotateCcw,
  Users,
  X,
} from 'lucide-vue-next';
import { PM_STATUSES } from '@/data/seed';
import { usePmBookStore } from '@/stores/pmbook';
import { findContractAndModule, flattenHierarchyTree, resolveItemAttribution } from '@/utils/hierarchyRollup';
import { isPlannedWorklog } from '@/utils/itemActivity';
import { classifyTodoTimeBucket, isStrictYmdStr } from '@/utils/v2Migration';
import { getWeekRange } from '@/utils/week';
import type {
  CanonicalWorkItemType,
  ContractScope,
  MentionTodo,
  Person,
  SavedItemView,
  SemanticTone,
  WorkItem,
  WorkItemAssignment,
  WorkItemStatus,
} from '@/types/pmbook';

type ViewMode = 'items' | 'mentions';
type StatusFilterKey = 'active' | 'waiting' | 'stale' | 'confirm' | 'paused' | 'terminated' | 'done' | 'all';
type TypeFilterValue = '全部' | CanonicalWorkItemType;
type TimeFilterKey = 'all' | 'today' | 'this_week' | 'overdue' | 'unscheduled' | 'custom';
type ScopeFilterKey = 'all' | 'in' | 'out' | 'unassigned';
type MentionStatusFilterKey = 'pending' | 'done' | 'all';

const store = usePmBookStore();
const today = computed(() => store.currentDate);

const viewMode = ref<ViewMode>('items');
const statusFilter = ref<StatusFilterKey>('active');
const typeFilter = ref<TypeFilterValue>('全部');
const personFilter = ref<string>('ALL');
const timeFilter = ref<TimeFilterKey>('all');
const scopeFilter = ref<ScopeFilterKey>('all');
const riskOnly = ref<boolean>(false);
const customStart = ref<string>(`${today.value.slice(0, 7)}-01`);
const customEnd = ref<string>(today.value);
const searchQuery = ref('');

const treeEnabled = ref<boolean>(true);
const collapsedIds = ref<Set<string>>(new Set());
const seenParentIds = new Set<string>();
const parentIds = computed(() => new Set(store.workItems.map((item) => item.parentId).filter((id): id is string => Boolean(id))));
const childProgress = computed(() => {
  const result = new Map<string, { total: number; done: number }>();
  for (const item of store.workItems) {
    if (!item.parentId) continue;
    const count = result.get(item.parentId) ?? { total: 0, done: 0 };
    count.total += 1;
    if (item.status === '已完成') count.done += 1;
    result.set(item.parentId, count);
  }
  return result;
});
watch(parentIds, (ids) => {
  const next = new Set(collapsedIds.value);
  for (const id of ids) {
    if (!seenParentIds.has(id)) next.add(id);
    seenParentIds.add(id);
  }
  collapsedIds.value = next;
}, { immediate: true });

const mentionStatusFilter = ref<MentionStatusFilterKey>('pending');

// Unified quick-create bar state
const newItemTitle = ref('');
const newItemType = ref<CanonicalWorkItemType>('任务');
const newItemModuleId = ref<string>('');
const newItemScope = ref<ContractScope>('out');
const newItemOwnerId = ref<string>('U-ME');
const newItemDueDate = ref<string>('');

// Inline child creation state under any '需求' row
const inlineParentId = ref<string | null>(null);
const inlineChildType = ref<CanonicalWorkItemType>('任务');
const inlineChildOwnerId = ref<string>('U-ME');
const inlineChildDueDate = ref<string>('');
const inlineChildTitle = ref<string>('');

const savingViewOpen = ref(false);
const newViewName = ref('');

const savedViews = computed<SavedItemView[]>(() => store.workspaceConfig.savedItemViews ?? []);

function applySavedView(v: SavedItemView): void {
  viewMode.value = v.viewMode === 'mentions' ? 'mentions' : 'items';
  if (v.status) statusFilter.value = v.status as StatusFilterKey;
  if (v.type === '全部' || v.type === '需求' || v.type === '任务') {
    typeFilter.value = v.type;
  } else {
    typeFilter.value = '全部';
  }
  if (v.personId) {
    personFilter.value = v.personId;
  } else if (v.onlyMine) {
    personFilter.value = 'U-ME';
  } else {
    personFilter.value = 'ALL';
  }
  if (
    v.timeFilter === 'all' ||
    v.timeFilter === 'today' ||
    v.timeFilter === 'this_week' ||
    v.timeFilter === 'overdue' ||
    v.timeFilter === 'unscheduled' ||
    v.timeFilter === 'custom'
  ) {
    timeFilter.value = v.timeFilter;
  } else {
    timeFilter.value = 'all';
  }
  if (v.customStart) customStart.value = v.customStart;
  if (v.customEnd) customEnd.value = v.customEnd;
  if (v.contractScope === 'in' || v.contractScope === 'out' || v.contractScope === 'unassigned') {
    scopeFilter.value = v.contractScope;
  } else {
    scopeFilter.value = 'all';
  }
  riskOnly.value = Boolean(v.riskOnly);
  if (v.query !== undefined) searchQuery.value = v.query;
  if (v.projectId !== undefined) store.navigate('items', v.projectId || null);
}

function submitSaveView(): void {
  const name = newViewName.value.trim();
  if (!name) return;
  store.saveItemView({
    name,
    viewMode: viewMode.value,
    status: statusFilter.value,
    type: typeFilter.value,
    projectId: store.activeTab.projectId ?? '',
    personId: personFilter.value,
    timeFilter: timeFilter.value,
    ...(timeFilter.value === 'custom'
      ? { customStart: customStart.value, customEnd: customEnd.value }
      : {}),
    contractScope: scopeFilter.value,
    riskOnly: riskOnly.value,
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
  scopeFilter.value = 'all';
  riskOnly.value = false;
  searchQuery.value = '';
}

const hasActiveExtraFilter = computed<boolean>(
  () =>
    personFilter.value !== 'ALL' ||
    timeFilter.value !== 'all' ||
    typeFilter.value !== '全部' ||
    scopeFilter.value !== 'all' ||
    riskOnly.value ||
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

const typeOptions: TypeFilterValue[] = ['全部', '需求', '任务'];
const createTypeOptions: CanonicalWorkItemType[] = ['任务', '需求'];

const scopedProj = computed(() => store.scopedProject);
const selectedItemId = computed(() => (store.inspector?.type === 'item' ? store.inspector.id : null));
const scopedAll = computed(() => store.getScopedItems(store.activeTab.projectId));

const workItemById = computed<Map<string, WorkItem>>(() => {
  const map = new Map<string, WorkItem>();
  for (const w of store.workItems) map.set(w.id, w);
  return map;
});

const externalActivePeople = computed<Person[]>(() =>
  store.activePeople.filter((p) => Boolean(p.external))
);

// Contract module dropdown options scoped to current project (or all active contracts when cross-project)
interface ModuleOptionEntry {
  id: string;
  label: string;
  scope: ContractScope;
}
interface ContractModuleGroup {
  contractId: string;
  groupLabel: string;
  options: ModuleOptionEntry[];
}

const availableContractGroups = computed<ContractModuleGroup[]>(() => {
  const pid = store.activeTab.projectId;
  const targetContracts = pid
    ? store.contracts.filter((c) => c.projectId === pid)
    : store.contracts.filter((c) => {
        const proj = store.getProject(c.projectId);
        return !proj || !proj.archived;
      });
  return targetContracts
    .filter((c) => (c.modules ?? []).length > 0)
    .map((c) => {
      const proj = store.getProject(c.projectId);
      const flat = flattenHierarchyTree(c.modules ?? [], (m) => m.name);
      return {
        contractId: c.id,
        groupLabel: pid || !proj ? c.name : `${proj.name} · ${c.name}`,
        options: flat.map(({ node, depth }) => ({
          id: node.id,
          label: `${'　'.repeat(depth)}${depth > 0 ? '└ ' : ''}${node.code ? `${node.code} ` : ''}${node.name}（${node.scope === 'out' ? '合同外' : '合同内'}）`,
          scope: node.scope,
        })),
      };
    });
});

watch(newItemModuleId, (modId) => {
  if (!modId) {
    newItemScope.value = 'out';
    return;
  }
  const { module } = findContractAndModule(store.contracts, undefined, modId);
  newItemScope.value = module ? module.scope : 'in';
});

watch(
  () => store.activeTab.projectId,
  () => {
    if (!newItemModuleId.value) return;
    const stillValid = availableContractGroups.value.some((g) =>
      g.options.some((o) => o.id === newItemModuleId.value)
    );
    if (!stillValid) {
      newItemModuleId.value = '';
      newItemScope.value = 'out';
    }
  }
);

// Scoped @mention todos for current project or workspace
const scopedMentionTodos = computed<MentionTodo[]>(() => {
  const pid = store.activeTab.projectId;
  if (!pid) return store.mentionTodos;
  const itemIds = new Set(scopedAll.value.map((w) => w.id));
  return store.mentionTodos.filter(
    (t) => t.projectId === pid || (t.targetItemId ? itemIds.has(t.targetItemId) : false)
  );
});

const pendingMentionCount = computed<number>(
  () => scopedMentionTodos.value.filter((t) => t.status === 'pending').length
);

// Project / context members list: prioritize internal active members, then external/involved people
const contextMembers = computed<Person[]>(() => {
  const orderedIds: string[] = [];
  const pushUnique = (id: string | undefined) => {
    if (id && !orderedIds.includes(id) && store.people.some((p) => p.id === id)) {
      orderedIds.push(id);
    }
  };
  pushUnique('U-ME');
  if (scopedProj.value) {
    for (const m of scopedProj.value.members) {
      const p = store.people.find((person) => person.id === m.personId);
      if (p && !p.archived && !p.external) pushUnique(p.id);
    }
  } else {
    for (const p of store.internalActivePeople) pushUnique(p.id);
  }
  // Additional internal active people who hold items or mentions in scope
  for (const w of scopedAll.value) {
    const owner = store.people.find((p) => p.id === w.ownerId);
    if (owner && !owner.archived && !owner.external) pushUnique(owner.id);
    for (const a of w.assignments ?? []) {
      const ap = store.people.find((p) => p.id === a.personId);
      if (ap && !ap.archived && !ap.external) pushUnique(ap.id);
    }
  }
  for (const t of scopedMentionTodos.value) {
    const mp = store.people.find((p) => p.id === t.personId);
    if (mp && !mp.archived && !mp.external) pushUnique(mp.id);
  }
  // Append external or remaining involved members after internal active members
  if (scopedProj.value) {
    for (const m of scopedProj.value.members) pushUnique(m.personId);
  }
  for (const w of scopedAll.value) {
    pushUnique(w.ownerId);
    for (const a of w.assignments ?? []) pushUnique(a.personId);
    for (const pid of w.participantIds ?? []) pushUnique(pid);
    for (const act of w.actions) {
      if (!act.done) pushUnique(act.ownerId);
    }
  }
  for (const t of scopedMentionTodos.value) {
    pushUnique(t.personId);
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
  const logs = store.worklogs.filter(
    (wl) => !isPlannedWorklog(wl) && wl.personId === targetPid && wl.date === today.value
  );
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
  const added = store.addWorklog(
    effectiveProjId,
    targetItemId,
    hrsCheck.value,
    cleanNote,
    today.value,
    batchPersonId.value || 'U-ME',
    batchSyncProgress.value
  );
  if (!added) return;
  batchNote.value = '';
  batchHoursInput.value = '';
}

function pillTone(tone: SemanticTone): string {
  return tone === 'indigo' ? 'violet' : tone;
}

function isActiveItem(w: WorkItem): boolean {
  return w.status !== '已完成' && w.status !== '已终止';
}

function getStaleDays(w: WorkItem): number | null {
  return store.getItemStaleDays(w, today.value);
}

// Structured involvement check: ownerId + assignments + participantIds + open action items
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
      const pendingMentions = scopedMentionTodos.value.filter(
        (t) => t.personId === p.id && t.status === 'pending'
      ).length;
      return {
        person: p,
        shortName: p.name.split(' ')[0] || p.name,
        activeCount,
        totalCount,
        pendingMentions,
      };
    })
    .filter(
      (entry) =>
        (!entry.person.archived && !entry.person.external) ||
        entry.totalCount > 0 ||
        entry.pendingMentions > 0 ||
        entry.person.id === personFilter.value
    )
);

const weekBounds = computed(() => {
  const wr = getWeekRange(today.value);
  return { start: wr.start, end: wr.end };
});

function matchesTimeFilter(w: WorkItem, key: TimeFilterKey): boolean {
  if (key === 'all') return true;
  const t = today.value;
  const bucket = classifyTodoTimeBucket(w.dueDate, w.status, t, weekBounds.value.start, weekBounds.value.end);

  if (key === 'today') return bucket === 'today';
  if (key === 'this_week') return bucket === 'today' || bucket === 'this_week';
  if (key === 'overdue') return bucket === 'overdue';
  if (key === 'unscheduled') return bucket === 'unscheduled';
  if (key === 'custom') {
    if (!isStrictYmdStr(w.dueDate)) return false;
    const d = w.dueDate.trim().slice(0, 10);
    const rawS = customStart.value || `${t.slice(0, 7)}-01`;
    const rawE = customEnd.value || t;
    const [s, e] = rawS <= rawE ? [rawS, rawE] : [rawE, rawS];
    return d >= s && d <= e;
  }
  return true;
}

const personScopedItems = computed<WorkItem[]>(() =>
  scopedAll.value.filter((w) => itemInvolvesPerson(w, personFilter.value))
);

const timeFilterOptions = computed<Array<{ key: TimeFilterKey; label: string }>>(() => {
  const base = personScopedItems.value;
  const countFor = (k: TimeFilterKey) => base.filter((w) => matchesTimeFilter(w, k)).length;
  return [
    { key: 'all', label: '全部时间' },
    { key: 'today', label: `今日待办 (${countFor('today')})` },
    { key: 'this_week', label: `本周待办 (${countFor('this_week')})` },
    { key: 'overdue', label: `已超期 (${countFor('overdue')})` },
    { key: 'unscheduled', label: `未安排时间 (${countFor('unscheduled')})` },
    { key: 'custom', label: '自定义区间' },
  ];
});

const personAndTimeScopedItems = computed<WorkItem[]>(() =>
  personScopedItems.value.filter((w) => matchesTimeFilter(w, timeFilter.value))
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

function getItemModuleInfo(w: WorkItem): {
  modulePath: string;
  contractScope: ContractScope;
  hasModule: boolean;
} {
  const attr = resolveItemAttribution(w, workItemById.value, store.contracts);
  const { moduleAncestors } = findContractAndModule(store.contracts, attr.contractId, attr.contractModuleId);
  const modulePath =
    moduleAncestors.length > 0
      ? moduleAncestors.map((m) => (m.code ? `${m.code} ${m.name}` : m.name)).join(' / ')
      : '';
  return {
    modulePath,
    contractScope: attr.contractScope,
    hasModule: Boolean(attr.contractModuleId && moduleAncestors.length > 0),
  };
}

const filteredItems = computed<WorkItem[]>(() => {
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
    if (riskOnly.value && !w.riskFlag) return false;

    if (scopeFilter.value !== 'all') {
      const modInfo = getItemModuleInfo(w);
      if (scopeFilter.value === 'in' && modInfo.contractScope !== 'in') return false;
      if (scopeFilter.value === 'out' && modInfo.contractScope !== 'out') return false;
      if (scopeFilter.value === 'unassigned' && modInfo.hasModule) return false;
    }

    if (q) {
      const modInfo = getItemModuleInfo(w);
      const assigneesText = (w.assignments ?? [])
        .map((a) => `${store.getPerson(a.personId).name} ${a.task}`)
        .join(' ');
      const haystack = `${w.id} ${w.title} ${w.summary} ${w.waitingOn ?? ''} ${w.nextAction ?? ''} ${modInfo.modulePath} ${store.getPerson(w.ownerId).name} ${assigneesText}`.toLowerCase();
      if (!haystack.includes(q)) return false;
    }
    return true;
  });
});

// Pending @mention count per WorkItem ID
const pendingMentionCountByItem = computed<Map<string, number>>(() => {
  const map = new Map<string, number>();
  for (const t of store.mentionTodos) {
    if (t.status === 'pending' && t.targetItemId) {
      map.set(t.targetItemId, (map.get(t.targetItemId) ?? 0) + 1);
    }
  }
  return map;
});

function getAncestorChain(item: WorkItem): WorkItem[] {
  const chain: WorkItem[] = [];
  const seen = new Set<string>([item.id]);
  let cursorId = item.parentId ?? null;
  while (cursorId && !seen.has(cursorId)) {
    seen.add(cursorId);
    const parent = workItemById.value.get(cursorId);
    if (!parent) break;
    chain.unshift(parent);
    cursorId = parent.parentId ?? null;
  }
  return chain;
}

const isFlatSearchMode = computed<boolean>(
  () => Boolean(searchQuery.value.trim()) || !treeEnabled.value
);

interface DisplayItemRow {
  item: WorkItem;
  depth: number;
  hasChildren: boolean;
  childCount: number;
  ancestorBreadcrumb: WorkItem[];
}

const displayedRows = computed<DisplayItemRow[]>(() => {
  const items = filteredItems.value;
  if (isFlatSearchMode.value) {
    return items.map((item) => ({
      item,
      depth: 0,
      hasChildren: false,
      childCount: 0,
      ancestorBreadcrumb: item.parentId ? getAncestorChain(item) : [],
    }));
  }
  const visibleIds = new Set(items.map((w) => w.id));
  const flat = flattenHierarchyTree(items, (w) => w.title, collapsedIds.value);
  return flat.map(({ node, depth, hasChildren, childCount }) => {
    const parentMissing = Boolean(node.parentId && !visibleIds.has(node.parentId));
    return {
      item: node,
      depth,
      hasChildren,
      childCount,
      ancestorBreadcrumb: parentMissing ? getAncestorChain(node) : [],
    };
  });
});

function toggleCollapse(itemId: string): void {
  const next = new Set(collapsedIds.value);
  if (next.has(itemId)) next.delete(itemId);
  else next.add(itemId);
  collapsedIds.value = next;
}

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

function getDueDateDisplay(
  dueDate: string | undefined,
  active: boolean
): { text: string; tone: 'danger' | 'warn' | 'normal' | 'muted' } {
  if (!isStrictYmdStr(dueDate)) return { text: '未设置', tone: 'muted' };
  const d = dueDate.trim().slice(0, 10);
  const t = today.value;
  if (active && d < t) return { text: d, tone: 'danger' };
  if (active && d === t) return { text: d, tone: 'warn' };
  return { text: d, tone: 'normal' };
}

function getItemHoursDisplay(itemId: string): {
  primaryText: string;
  secondaryText: string;
  hasHours: boolean;
} {
  const bucket = store.workspaceRollup.byItemId.get(itemId);
  if (!bucket || bucket.cumulativeHours <= 0) {
    return { primaryText: '0.0h', secondaryText: '', hasHours: false };
  }
  if (bucket.descendantHours > 0) {
    return {
      primaryText: `累计 ${bucket.cumulativeHours.toFixed(1)}h`,
      secondaryText: `本级 ${bucket.directHours.toFixed(1)}h`,
      hasHours: true,
    };
  }
  return {
    primaryText: `${bucket.cumulativeHours.toFixed(1)}h`,
    secondaryText: '',
    hasHours: true,
  };
}

const defaultProjectPlaceholder = computed(() => {
  if (scopedProj.value) return scopedProj.value.name;
  if (store.activeProjects[0]) return `默认：${store.activeProjects[0].name}`;
  return '跨项目/未绑定';
});

function submitQuickCreate(): void {
  const title = newItemTitle.value.trim();
  if (!title) return;
  const modLookup = newItemModuleId.value
    ? findContractAndModule(store.contracts, undefined, newItemModuleId.value)
    : { contract: null, module: null };

  store.createWorkItem({
    title,
    type: newItemType.value,
    projectId: store.activeTab.projectId ?? (modLookup.contract?.projectId || undefined),
    contractId: modLookup.contract?.id ?? '',
    contractModuleId: modLookup.module?.id ?? '',
    contractScope:
      modLookup.module && newItemScope.value === modLookup.module.scope
        ? undefined
        : newItemScope.value,
    ownerId: newItemOwnerId.value || 'U-ME',
    dueDate: newItemDueDate.value || '',
    summary: '',
  });
  newItemTitle.value = '';
  newItemDueDate.value = '';
}

function openInlineChildCreate(parent: WorkItem): void {
  if (inlineParentId.value === parent.id) {
    inlineParentId.value = null;
    return;
  }
  inlineParentId.value = parent.id;
  inlineChildType.value = '任务';
  inlineChildOwnerId.value = parent.ownerId || 'U-ME';
  inlineChildDueDate.value = '';
  inlineChildTitle.value = '';
}

function submitInlineChildCreate(parent: WorkItem): void {
  const title = inlineChildTitle.value.trim();
  if (!title) {
    store.pushToast('请输入子需求或任务标题', 'warn');
    return;
  }
  const created = store.createWorkItem({
    title,
    type: inlineChildType.value,
    projectId: parent.projectId,
    parentId: parent.id,
    ownerId: inlineChildOwnerId.value || parent.ownerId || 'U-ME',
    dueDate: inlineChildDueDate.value || '',
    summary: '',
    openInInspector: false,
  });
  if (created) {
    seenParentIds.add(parent.id);
    if (collapsedIds.value.has(parent.id)) {
      const next = new Set(collapsedIds.value);
      next.delete(parent.id);
      collapsedIds.value = next;
    }
    inlineChildTitle.value = '';
    inlineChildDueDate.value = '';
    inlineParentId.value = null;
  }
}

function promoteTaskToRequirement(item: WorkItem): void {
  store.convertWorkItemType(item.id, '需求');
}

function handleStatusChange(item: WorkItem, event: Event): void {
  const select = event.target as HTMLSelectElement;
  const nextStatus = select.value as WorkItemStatus;
  if (nextStatus === '已终止') {
    select.value = item.status;
  }
  store.updateWorkItemStatus(item.id, nextStatus);
}

// @Mention Todos view computations
const mentionCountsByStatus = computed(() => {
  const base =
    personFilter.value === 'ALL'
      ? scopedMentionTodos.value
      : scopedMentionTodos.value.filter((t) => t.personId === personFilter.value);
  return {
    pending: base.filter((t) => t.status === 'pending').length,
    done: base.filter((t) => t.status === 'done').length,
    all: base.length,
  };
});

const filteredMentionTodos = computed<MentionTodo[]>(() => {
  const q = searchQuery.value.trim().toLowerCase();
  return scopedMentionTodos.value.filter((t) => {
    if (personFilter.value !== 'ALL' && t.personId !== personFilter.value) return false;
    if (mentionStatusFilter.value !== 'all' && t.status !== mentionStatusFilter.value) return false;
    if (q) {
      const pName = store.getPerson(t.personId).name;
      const targetItem = t.targetItemId ? workItemById.value.get(t.targetItemId) : undefined;
      const mtg = t.meetingId ? store.meetings.find((m) => m.id === t.meetingId) : undefined;
      const haystack = `${t.id} ${t.text} ${pName} ${targetItem?.id ?? ''} ${targetItem?.title ?? ''} ${mtg?.title ?? ''}`.toLowerCase();
      if (!haystack.includes(q)) return false;
    }
    return true;
  });
});

function getMentionSourceLabel(todo: MentionTodo): { label: string; tone: string } {
  if (todo.sourceKind === 'meeting') return { label: '会议纪要', tone: 'warn' };
  if (todo.sourceKind === 'activity') return { label: '推进记录', tone: 'accent' };
  if (todo.sourceKind === 'note') return { label: '自由笔记', tone: 'violet' };
  if (todo.sourceKind === 'risk') return { label: '风险与问题', tone: 'warn' };
  if (todo.sourceKind === 'signal') return { label: '信息收件箱', tone: 'accent' };
  const target = todo.targetItemId ? workItemById.value.get(todo.targetItemId) : undefined;
  if (target?.type === '需求') return { label: '需求正文', tone: 'violet' };
  return { label: '任务正文', tone: 'slate' };
}

function getMentionTargetItem(todo: MentionTodo): WorkItem | null {
  if (!todo.targetItemId) return null;
  return workItemById.value.get(todo.targetItemId) ?? null;
}

function getMentionMeetingTitle(todo: MentionTodo): string {
  if (!todo.meetingId) return '';
  return store.meetings.find((m) => m.id === todo.meetingId)?.title ?? todo.meetingId;
}
</script>

<template>
  <div>
    <div class="view-header">
      <div>
        <div class="view-title-row">
          <h1 class="view-title">
            {{ scopedProj ? `${scopedProj.name} · 需求与任务台账` : '跨项目需求与任务台账 (RAIL)' }}
          </h1>
          <button
            v-if="scopedProj"
            type="button"
            class="text-btn"
            @click="store.navigate('items', null)"
          >
            切回全部项目
          </button>
          <div class="seg-group" style="margin-left: 4px" role="tablist" aria-label="台账与个人待办视角切换">
            <button
              type="button"
              role="tab"
              :aria-selected="viewMode === 'items'"
              class="seg-btn"
              :class="{ active: viewMode === 'items' }"
              @click="viewMode = 'items'"
            >
              需求与任务台账
            </button>
            <button
              type="button"
              role="tab"
              :aria-selected="viewMode === 'mentions'"
              class="seg-btn tabular"
              :class="{ active: viewMode === 'mentions' }"
              @click="viewMode = 'mentions'"
            >
              历史 @待办 ({{ pendingMentionCount }})
            </button>
          </div>
        </div>
        <p class="view-subtitle">
          复杂工作或专项可以创建多级「需求」拆解；在任务正文或推进记录中 @人员 会将其加入同一事项的参与人。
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
          :placeholder="viewMode === 'items' ? '搜编号 / 标题 / 模块 / 成员...' : '搜 @待办 内容 / 人员 / 事项...'"
        />
        <template v-if="viewMode === 'items'">
          <select v-model="typeFilter" class="mini-select" aria-label="按工作类型筛选">
            <option v-for="t in typeOptions" :key="t" :value="t">类型：{{ t }}</option>
          </select>
          <select v-model="scopeFilter" class="mini-select" aria-label="按合同范围筛选">
            <option value="all">合同范围：全部</option>
            <option value="in">合同内</option>
            <option value="out">合同外</option>
            <option value="unassigned">未关联模块</option>
          </select>
          <button
            type="button"
            class="btn-secondary"
            :style="
              riskOnly
                ? { borderColor: 'var(--danger)', color: 'var(--danger)', background: 'var(--danger-soft)' }
                : {}
            "
            title="仅看标记为风险项的需求或任务"
            @click="riskOnly = !riskOnly"
          >
            <AlertTriangle :size="12" />
            <span>仅风险项</span>
          </button>
          <button
            type="button"
            class="btn-secondary"
            :style="
              treeEnabled && !searchQuery.trim()
                ? { borderColor: 'var(--accent)', color: 'var(--accent)', background: 'var(--accent-soft)' }
                : {}
            "
            :disabled="Boolean(searchQuery.trim())"
            :title="searchQuery.trim() ? '关键字搜索时自动平铺展示并附带上级路径' : '切换树形层级缩进与平铺展示'"
            @click="treeEnabled = !treeEnabled"
          >
            <span>{{ treeEnabled && !searchQuery.trim() ? '层级树' : '平铺列表' }}</span>
          </button>
          <template v-if="treeEnabled && !searchQuery.trim() && parentIds.size">
            <button type="button" class="btn-ghost" title="展开所有层级" @click="collapsedIds = new Set()">全部展开</button>
            <button type="button" class="btn-ghost" title="收起所有子项" @click="collapsedIds = new Set(parentIds)">全部收起</button>
          </template>
        </template>
        <button
          v-if="hasActiveExtraFilter"
          type="button"
          class="btn-ghost"
          style="height: 28px; font-size: 11.5px; padding: 0 8px"
          title="清空成员、时间、类型、范围、风险与搜索筛选"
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
            class="seg-btn tabular"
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
            全部成员 ({{ scopedAll.filter(isActiveItem).length }}<template v-if="pendingMentionCount > 0"> · @{{ pendingMentionCount }}</template>)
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
            :title="`查看 ${m.person.name}${m.person.external ? '（外部）' : ''}：活跃需求/任务 ${m.activeCount} 项（共 ${m.totalCount} 项），待处理 @待办 ${m.pendingMentions} 条`"
            @click="personFilter = personFilter === m.person.id ? 'ALL' : m.person.id"
          >
            {{ m.shortName }}<span v-if="m.person.external" style="color: var(--text-muted)">[外]</span> ({{ m.activeCount }}<template v-if="m.pendingMentions > 0"> · @{{ m.pendingMentions }}</template>)
          </button>
        </div>

        <!-- Time Window Filter (items mode) -->
        <div v-if="viewMode === 'items'" style="display: flex; align-items: center; gap: 6px; flex-wrap: wrap">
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

    <!-- Status Filter Tabs (items) or Mention Status Filter Tabs (mentions) + Saved Views -->
    <div
      style="display: flex; align-items: center; justify-content: space-between; margin-bottom: 10px; gap: 8px; flex-wrap: wrap"
    >
      <div v-if="viewMode === 'items'" class="seg-group">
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
      <div v-else class="seg-group">
        <button
          type="button"
          class="seg-btn tabular"
          :class="{ active: mentionStatusFilter === 'pending' }"
          @click="mentionStatusFilter = 'pending'"
        >
          待处理 ({{ mentionCountsByStatus.pending }})
        </button>
        <button
          type="button"
          class="seg-btn tabular"
          :class="{ active: mentionStatusFilter === 'done' }"
          @click="mentionStatusFilter = 'done'"
        >
          已处理 ({{ mentionCountsByStatus.done }})
        </button>
        <button
          type="button"
          class="seg-btn tabular"
          :class="{ active: mentionStatusFilter === 'all' }"
          @click="mentionStatusFilter = 'all'"
        >
          全部 ({{ mentionCountsByStatus.all }})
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
          title="将当前的视角、成员、时间、状态、类型、合同范围、风险过滤、项目和关键字保存为常用视图"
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
            <option v-for="p in store.internalActivePeople" :key="p.id" :value="p.id">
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
            aria-label="选择关联事项"
          >
            <option value="">请选择需求或任务</option>
            <optgroup v-if="batchActiveSelectableItems.length > 0" label="活跃需求与任务">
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
            :disabled="!batchNote.trim() || !batchItemId"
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

    <!-- View Mode 1: Requirements & Tasks Hierarchy Ledger -->
    <div v-if="viewMode === 'items'" class="panel-card">
      <div class="inline-add-bar" style="flex-wrap: wrap; gap: 6px">
        <span class="pill accent pill-square">一句话快建</span>
        <select v-model="newItemType" class="mini-select" style="height: 26px; font-size: 11.5px" aria-label="新建工作类型">
          <option v-for="t in createTypeOptions" :key="t" :value="t">{{ t }}</option>
        </select>
        <select
          v-model="newItemModuleId"
          class="mini-select"
          style="height: 26px; font-size: 11.5px; max-width: 220px"
          aria-label="所属合同功能模块"
          title="选择所属合同功能模块（可留空，选中后自动带出合同内外标记）"
        >
          <option value="">未关联合同模块（合同外/日常）</option>
          <optgroup
            v-for="grp in availableContractGroups"
            :key="grp.contractId"
            :label="grp.groupLabel"
          >
            <option v-for="opt in grp.options" :key="opt.id" :value="opt.id">
              {{ opt.label }}
            </option>
          </optgroup>
        </select>
        <select
          v-model="newItemScope"
          class="mini-select"
          style="height: 26px; font-size: 11.5px"
          aria-label="合同内外范围"
          title="手动切换合同内或合同外"
        >
          <option value="in">合同内</option>
          <option value="out">合同外</option>
        </select>
        <select
          v-model="newItemOwnerId"
          class="mini-select"
          style="height: 26px; font-size: 11.5px; max-width: 136px"
          aria-label="新建事项负责人"
          title="优先选择内部人员，外部人员亦可作为引用责任人"
        >
          <optgroup label="内部人员">
            <option v-for="p in store.internalActivePeople" :key="p.id" :value="p.id">
              负责人：{{ p.name.split(' ')[0] }}
            </option>
          </optgroup>
          <optgroup v-if="externalActivePeople.length > 0" label="外部 / 甲方人员">
            <option v-for="p in externalActivePeople" :key="p.id" :value="p.id">
              外部：{{ p.name.split(' ')[0] }}
            </option>
          </optgroup>
        </select>
        <input
          v-model="newItemDueDate"
          type="date"
          class="mini-input mono tabular"
          style="height: 26px; width: 130px; font-size: 11.5px"
          aria-label="截止日期（可选，默认留空）"
          title="截止日期（可选，留空仍可正常创建并进入未安排时间待办）"
        />
        <MentionEditor
          v-model="newItemTitle"
          compact
          rows="1"
          class="inline-add-input"
          style="min-width: 220px"
          :placeholder="`在「${defaultProjectPlaceholder}」输入标题（支持 @人名 加入参与人；复杂工作或专项直接建「需求」），Enter 创建…`"
          @keydown.enter.prevent="submitQuickCreate"
        />
        <button
          type="button"
          class="btn-primary"
          style="height: 26px; font-size: 11.5px; padding: 0 10px"
          :disabled="!newItemTitle.trim()"
          @click="submitQuickCreate"
        >
          创建
        </button>
      </div>

      <div class="dense-table-wrap">
        <table class="dense-table">
          <thead>
            <tr>
              <th style="width: 78px; white-space: nowrap">编号</th>
              <th class="cell-wrap">需求 / 任务名称与模块关联</th>
              <th style="white-space: nowrap">类型</th>
              <th style="white-space: nowrap; min-width: 108px">状态</th>
              <th style="white-space: nowrap">负责人 / 分工</th>
              <th style="white-space: nowrap">截止时间</th>
              <th style="white-space: nowrap">停滞天数</th>
              <th style="white-space: nowrap">投入工时</th>
            </tr>
          </thead>
          <tbody>
            <template v-if="displayedRows.length">
              <template v-for="row in displayedRows" :key="row.item.id">
                <tr
                  :class="{ selected: selectedItemId === row.item.id, 'hierarchy-parent': row.hasChildren, 'hierarchy-child': row.depth > 0 }"
                  @click="store.openInspector('item', row.item.id)"
                >
                  <td class="mono" style="font-size: 11.5px; color: var(--text-muted); white-space: nowrap">
                    {{ row.item.id }}
                  </td>
                  <td class="cell-wrap">
                    <div
                      style="display: flex; align-items: flex-start; gap: 4px"
                      :style="{ paddingLeft: row.depth > 0 ? `${row.depth * 18}px` : '0px' }"
                    >
                      <span
                        v-if="row.depth > 0"
                        aria-hidden="true"
                        style="
                          display: inline-block;
                          width: 10px;
                          height: 12px;
                          border-left: 1px solid var(--border-strong);
                          border-bottom: 1px solid var(--border-strong);
                          border-bottom-left-radius: 2px;
                          flex-shrink: 0;
                          margin-top: 2px;
                        "
                      />
                      <button
                        v-if="row.hasChildren"
                        type="button"
                        class="icon-btn"
                        style="width: 18px; height: 18px; flex-shrink: 0; margin-top: 1px"
                        :title="collapsedIds.has(row.item.id) ? `展开 ${row.childCount} 个子项` : `折叠 ${row.childCount} 个子项`"
                        :aria-expanded="!collapsedIds.has(row.item.id)"
                        :aria-label="collapsedIds.has(row.item.id) ? '展开子项' : '收起子项'"
                        @click.stop="toggleCollapse(row.item.id)"
                      >
                        <ChevronRight v-if="collapsedIds.has(row.item.id)" :size="12" />
                        <ChevronDown v-else :size="12" />
                      </button>
                      <div style="flex: 1; min-width: 0">
                        <div style="display: flex; align-items: center; gap: 6px; flex-wrap: wrap; margin-bottom: 3px">
                          <span style="font-weight: 600"><MentionText :text="row.item.titleMentionText || row.item.title" /></span>
                          <span
                            v-if="row.hasChildren"
                            class="pill slate pill-square tabular"
                            style="font-size: 10px; padding: 0 5px"
                          >
                            子项 {{ childProgress.get(row.item.id)?.done ?? 0 }}/{{ childProgress.get(row.item.id)?.total ?? row.childCount }} 完成
                          </span>
                          <button
                            v-if="row.item.type === '需求'"
                            type="button"
                            class="text-btn"
                            style="font-size: 11px; padding: 1px 5px; border-radius: var(--radius-xs); background: var(--accent-soft)"
                            title="在该需求下直接内联新建下级子需求或任务（自动继承项目与合同模块）"
                            @click.stop="openInlineChildCreate(row.item)"
                          >
                            + 子项
                          </button>
                          <button
                            v-else
                            type="button"
                            class="text-btn"
                            style="font-size: 11px; color: var(--text-muted)"
                            title="一键将此任务升级为可继续拆解子项的「需求」"
                            @click.stop="promoteTaskToRequirement(row.item)"
                          >
                            转为需求
                          </button>
                        </div>

                        <div
                          style="display: flex; align-items: center; gap: 5px; flex-wrap: wrap; font-size: 11px; color: var(--text-muted)"
                        >
                          <span
                            v-if="row.ancestorBreadcrumb.length > 0"
                            class="pill accent pill-square"
                            style="cursor: pointer"
                            :title="`上级需求：${row.ancestorBreadcrumb.map((p) => p.title).join(' / ')}（点击查看直接上级）`"
                            @click.stop="store.openInspector('item', row.ancestorBreadcrumb[row.ancestorBreadcrumb.length - 1].id)"
                          >
                            上级：{{ row.ancestorBreadcrumb.map((p) => p.title).join(' / ') }}
                          </span>
                          <span v-if="store.getProject(row.item.projectId)" class="pill slate pill-square">
                            {{ store.getProject(row.item.projectId)?.name }}
                          </span>
                          <span
                            v-if="getItemModuleInfo(row.item).hasModule"
                            class="pill ok pill-square"
                            :title="`合同功能模块：${getItemModuleInfo(row.item).modulePath}`"
                          >
                            {{ getItemModuleInfo(row.item).modulePath }}
                          </span>
                          <span
                            v-if="getItemModuleInfo(row.item).contractScope === 'out'"
                            class="pill warn pill-square"
                          >
                            合同外
                          </span>
                          <span v-if="row.item.riskFlag" class="pill danger pill-square">
                            风险
                          </span>
                          <span
                            v-if="(pendingMentionCountByItem.get(row.item.id) ?? 0) > 0"
                            class="pill violet pill-square tabular"
                            style="cursor: pointer"
                            title="点击查看关联的 @待办"
                            @click.stop="viewMode = 'mentions'; searchQuery = row.item.id"
                          >
                            @待办 ×{{ pendingMentionCountByItem.get(row.item.id) }}
                          </span>
                          <span
                            v-if="store.activeTab.projectId && row.item.projectId !== store.activeTab.projectId"
                            class="pill violet pill-square"
                          >
                            关联引入
                          </span>
                          <span
                            v-if="getSelectedPersonAssignment(row.item)"
                            class="pill accent pill-square"
                            :title="`该成员分工：${getSelectedPersonAssignment(row.item)?.task}`"
                          >
                            分工：{{ getSelectedPersonAssignment(row.item)?.task.slice(0, 14) }} · {{ getSelectedPersonAssignment(row.item)?.status }}
                          </span>
                        </div>
                      </div>
                    </div>
                  </td>
                  <td style="white-space: nowrap">
                    <span
                      class="pill pill-square"
                      :class="row.item.type === '需求' ? 'violet' : 'slate'"
                    >
                      {{ row.item.type }}
                    </span>
                  </td>
                  <td style="white-space: nowrap; min-width: 108px" @click.stop>
                    <select
                      class="inline-status-select pill"
                      :class="pillTone(store.getStatusMeta(row.item.status).tone)"
                      style="white-space: nowrap"
                      :value="row.item.status"
                      @change="handleStatusChange(row.item, $event)"
                    >
                      <option v-for="s in PM_STATUSES" :key="s.key" :value="s.key">
                        {{ s.key }}
                      </option>
                    </select>
                  </td>
                  <td style="font-size: 12px; white-space: nowrap">
                    <div style="font-weight: 500">
                      {{ store.getPerson(row.item.ownerId).name.split(' ')[0] || '—' }}
                    </div>
                    <div
                      v-if="getCoworkerSummary(row.item)"
                      style="font-size: 10.5px; color: var(--text-muted); max-width: 155px; overflow: hidden; text-overflow: ellipsis"
                      :title="getCoworkerSummary(row.item)"
                    >
                      {{ getCoworkerSummary(row.item) }}
                    </div>
                  </td>
                  <td class="tabular mono" style="font-size: 11.5px; white-space: nowrap">
                    <div
                      :style="{
                        color:
                          getDueDateDisplay(row.item.dueDate, isActiveItem(row.item)).tone === 'danger'
                            ? 'var(--danger)'
                            : getDueDateDisplay(row.item.dueDate, isActiveItem(row.item)).tone === 'warn'
                              ? 'var(--warn)'
                              : getDueDateDisplay(row.item.dueDate, isActiveItem(row.item)).tone === 'muted'
                                ? 'var(--text-faint)'
                                : 'var(--text-secondary)',
                        fontWeight:
                          getDueDateDisplay(row.item.dueDate, isActiveItem(row.item)).tone === 'danger' ||
                          getDueDateDisplay(row.item.dueDate, isActiveItem(row.item)).tone === 'warn'
                            ? 600
                            : 400,
                      }"
                    >
                      {{ getDueDateDisplay(row.item.dueDate, isActiveItem(row.item)).text }}
                    </div>
                    <div
                      v-if="isStrictYmdStr(row.item.nextFollowUpAt)"
                      style="font-size: 10.5px; color: var(--text-muted)"
                    >
                      跟进 {{ row.item.nextFollowUpAt.slice(0, 10) }}
                    </div>
                  </td>
                  <td class="tabular" style="font-size: 12px; white-space: nowrap">
                    <span
                      v-if="isActiveItem(row.item) && getStaleDays(row.item) !== null"
                      :style="{
                        color:
                          (getStaleDays(row.item) ?? 0) >= 14
                            ? 'var(--danger)'
                            : (getStaleDays(row.item) ?? 0) >= 5
                              ? 'var(--warn)'
                              : 'var(--text-muted)',
                        fontWeight: (getStaleDays(row.item) ?? 0) >= 14 ? 650 : 400,
                      }"
                    >
                      {{ getStaleDays(row.item) }} 天
                    </span>
                    <span v-else style="color: var(--text-faint)">—</span>
                  </td>
                  <td class="mono tabular" style="font-size: 11.5px; white-space: nowrap">
                    <div
                      :style="{
                        fontWeight: getItemHoursDisplay(row.item.id).secondaryText ? 600 : 400,
                        color: getItemHoursDisplay(row.item.id).hasHours ? 'var(--text-primary)' : 'var(--text-faint)',
                      }"
                    >
                      {{ getItemHoursDisplay(row.item.id).primaryText }}
                    </div>
                    <div
                      v-if="getItemHoursDisplay(row.item.id).secondaryText"
                      style="font-size: 10.5px; color: var(--text-muted)"
                    >
                      {{ getItemHoursDisplay(row.item.id).secondaryText }}
                    </div>
                  </td>
                </tr>

                <!-- Inline Child Creation Row -->
                <tr v-if="inlineParentId === row.item.id" style="background: var(--bg-surface-2); cursor: default" @click.stop>
                  <td colspan="8" style="padding: 8px 12px">
                    <div
                      style="display: flex; align-items: center; gap: 6px; flex-wrap: wrap"
                      :style="{ paddingLeft: `${(row.depth + 1) * 18}px` }"
                    >
                      <span class="pill accent pill-square">挂载至 {{ row.item.id }}</span>
                      <select
                        v-model="inlineChildType"
                        class="mini-select"
                        style="height: 25px; font-size: 11.5px"
                        aria-label="子项类型"
                      >
                        <option value="任务">任务</option>
                        <option value="需求">子需求</option>
                      </select>
                      <select
                        v-model="inlineChildOwnerId"
                        class="mini-select"
                        style="height: 25px; font-size: 11.5px; max-width: 132px"
                        aria-label="子项负责人"
                      >
                        <optgroup label="内部人员">
                          <option v-for="p in store.internalActivePeople" :key="p.id" :value="p.id">
                            负责人：{{ p.name.split(' ')[0] }}
                          </option>
                        </optgroup>
                        <optgroup v-if="externalActivePeople.length > 0" label="外部 / 甲方人员">
                          <option v-for="p in externalActivePeople" :key="p.id" :value="p.id">
                            外部：{{ p.name.split(' ')[0] }}
                          </option>
                        </optgroup>
                      </select>
                      <input
                        v-model="inlineChildDueDate"
                        type="date"
                        class="mini-input mono tabular"
                        style="height: 25px; width: 128px; font-size: 11.5px"
                        aria-label="子项截止日期（可选）"
                      />
                      <MentionEditor
                        v-model="inlineChildTitle"
                        compact
                        rows="1"
                        class="mini-input"
                        style="flex: 1; min-width: 210px; height: 25px; font-size: 12px"
                        :placeholder="`输入「${row.item.title}」的下级子项标题（自动继承项目、合同与功能模块，支持 @人名）...`"
                        @keydown.enter.prevent="submitInlineChildCreate(row.item)"
                        @keydown.esc.prevent="inlineParentId = null"
                      />
                      <button
                        type="button"
                        class="btn-primary"
                        style="height: 25px; font-size: 11.5px; padding: 0 9px"
                        :disabled="!inlineChildTitle.trim()"
                        @click="submitInlineChildCreate(row.item)"
                      >
                        创建子项
                      </button>
                      <button
                        type="button"
                        class="btn-ghost"
                        style="height: 25px; font-size: 11.5px; padding: 0 7px"
                        @click="inlineParentId = null"
                      >
                        取消
                      </button>
                    </div>
                  </td>
                </tr>
              </template>
            </template>
            <tr v-else>
              <td colspan="8" style="text-align: center; padding: 28px; color: var(--text-muted)">
                当前筛选条件下暂无需求或任务
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </div>

    <!-- View Mode 2: Personal @Mention Todos -->
    <div v-else class="panel-card">
      <div
        class="panel-head"
        style="padding: 8px 12px; display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap"
      >
        <div style="font-size: 11.5px; color: var(--text-secondary)">
          个人标记已处理仅完成本人待办，不会消除同任务其他人的待办，也不会自动将整个任务标为已完成。
        </div>
        <span class="pill slate pill-square tabular">
          共 {{ filteredMentionTodos.length }} 条历史 @待办
        </span>
      </div>

      <div class="dense-table-wrap">
        <table class="dense-table">
          <thead>
            <tr>
              <th style="width: 82px; white-space: nowrap">处理状态</th>
              <th style="white-space: nowrap">@人员</th>
              <th style="white-space: nowrap">来源类型</th>
              <th class="cell-wrap">待办内容</th>
              <th style="white-space: nowrap">截止日期</th>
              <th style="white-space: nowrap">关联事项 / 会议与操作</th>
            </tr>
          </thead>
          <tbody>
            <template v-if="filteredMentionTodos.length">
              <tr
                v-for="todo in filteredMentionTodos"
                :key="todo.id"
                style="cursor: default"
                :style="todo.status === 'done' ? { opacity: 0.68 } : {}"
              >
                <td style="white-space: nowrap">
                  <button
                    type="button"
                    class="btn-secondary"
                    style="height: 24px; padding: 0 8px; font-size: 11px"
                    :style="
                      todo.status === 'done'
                        ? { borderColor: 'var(--ok)', color: 'var(--ok)', background: 'var(--ok-soft)' }
                        : {}
                    "
                    @click="store.toggleMentionTodo(todo.id)"
                  >
                    <Check :size="11" />
                    <span>{{ todo.status === 'done' ? '已处理' : '待处理' }}</span>
                  </button>
                </td>
                <td style="white-space: nowrap; font-weight: 550">
                  <span>@{{ store.getPerson(todo.personId).name.split(' ')[0] }}</span>
                  <span
                    v-if="store.getPerson(todo.personId).external"
                    class="pill slate pill-square"
                    style="margin-left: 4px; font-size: 10px"
                  >
                    外部
                  </span>
                </td>
                <td style="white-space: nowrap">
                  <span class="pill pill-square" :class="getMentionSourceLabel(todo).tone">
                    {{ getMentionSourceLabel(todo).label }}
                  </span>
                </td>
                <td class="cell-wrap">
                  <div
                    :style="todo.status === 'done' ? { textDecoration: 'line-through', color: 'var(--text-muted)' } : {}"
                  >
                    <MentionText :text="todo.text" />
                  </div>
                  <div
                    v-if="store.getProject(todo.projectId)"
                    style="margin-top: 3px; display: flex; align-items: center; gap: 5px; font-size: 11px; color: var(--text-muted)"
                  >
                    <span class="pill slate pill-square">
                      {{ store.getProject(todo.projectId)?.name }}
                    </span>
                    <span v-if="todo.completedAt">完成于 {{ todo.completedAt }}</span>
                  </div>
                </td>
                <td class="mono tabular" style="font-size: 11.5px; white-space: nowrap">
                  <span
                    :style="{
                      color:
                        getDueDateDisplay(todo.dueDate, todo.status === 'pending').tone === 'danger'
                          ? 'var(--danger)'
                          : getDueDateDisplay(todo.dueDate, todo.status === 'pending').tone === 'warn'
                            ? 'var(--warn)'
                            : getDueDateDisplay(todo.dueDate, todo.status === 'pending').tone === 'muted'
                              ? 'var(--text-faint)'
                              : 'var(--text-secondary)',
                      fontWeight:
                        getDueDateDisplay(todo.dueDate, todo.status === 'pending').tone === 'danger' ||
                        getDueDateDisplay(todo.dueDate, todo.status === 'pending').tone === 'warn'
                          ? 600
                          : 400,
                    }"
                  >
                    {{ getDueDateDisplay(todo.dueDate, todo.status === 'pending').text }}
                  </span>
                </td>
                <td style="white-space: nowrap">
                  <div style="display: flex; align-items: center; gap: 6px; flex-wrap: wrap">
                    <button
                      v-if="getMentionTargetItem(todo)"
                      type="button"
                      class="text-btn"
                      :title="`打开 ${getMentionTargetItem(todo)?.id} 详情`"
                      @click="store.openInspector('item', todo.targetItemId!)"
                    >
                      {{ getMentionTargetItem(todo)?.id }} · {{ getMentionTargetItem(todo)?.title.slice(0, 18) }}
                    </button>
                    <button
                      v-if="todo.meetingId"
                      type="button"
                      class="text-btn"
                      style="color: var(--text-secondary)"
                      :title="`查看关联会议：${getMentionMeetingTitle(todo)}`"
                      @click="store.openMeeting(todo.meetingId!)"
                    >
                      会议：{{ getMentionMeetingTitle(todo).slice(0, 16) }}
                    </button>
                    <button v-if="todo.sourceKind === 'note'" type="button" class="text-btn" @click="store.openNote(todo.sourceRefId)">查看笔记</button>
                    <button v-if="todo.sourceKind === 'risk'" type="button" class="text-btn" @click="store.navigate('risks', todo.projectId || null)">风险台账 · {{ todo.sourceRefId }}</button>
                    <button v-if="todo.sourceKind === 'signal' && store.signals.some((s) => s.id === todo.sourceRefId)" type="button" class="text-btn" @click="store.navigate('inbox', null)">查看收件箱</button>
                    <button
                      v-if="['meeting', 'note', 'risk', 'signal'].includes(todo.sourceKind) && !todo.targetItemId"
                      type="button"
                      class="btn-primary"
                      style="height: 23px; font-size: 11px; padding: 0 8px"
                      @click="store.promoteMentionTodoToTask(todo.id)"
                    >
                      转为正式任务
                    </button>
                  </div>
                </td>
              </tr>
            </template>
            <tr v-else>
              <td colspan="6" style="text-align: center; padding: 28px; color: var(--text-muted)">
                当前筛选条件下暂无历史 @待办
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </div>
  </div>
</template>

<style scoped>
.hierarchy-parent:not(.selected) { background: var(--bg-surface-2); }
.hierarchy-child:not(.selected) td:first-child { border-left: 2px solid var(--border-hairline); }
</style>
