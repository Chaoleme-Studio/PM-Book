<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue';
import MentionEditor from '@/components/MentionEditor.vue';
import MentionText from '@/components/MentionText.vue';
import RecurringOccurrenceInput from '@/components/RecurringOccurrenceInput.vue';
import RecurringTaskModal from '@/components/RecurringTaskModal.vue';
import {
  AlertTriangle,
  BarChart3,
  Bookmark,
  Calendar,
  Check,
  ChevronDown,
  ChevronRight,
  Clock,
  List,
  Pin,
  Plus,
  Repeat,
  RotateCcw,
  Search,
  Users,
  X,
} from 'lucide-vue-next';
import { PM_STATUSES } from '@/data/seed';
import { usePmBookStore } from '@/stores/pmbook';
import { findContractAndModule, flattenHierarchyTree, resolveItemAttribution } from '@/utils/hierarchyRollup';
import { clearFormDraft, getActiveDraftNamespace, loadFormDraft, saveFormDraft } from '@/utils/drafts';
import {
  DEFAULT_QUICK_CREATE_PREFS,
  isQuickCreateDraftBook,
  isQuickCreatePrefsBook,
  QUICK_CREATE_BOOK_KEY,
  QUICK_CREATE_PREFS_KEY,
  remapQuickCreateDraftBook,
  remapQuickCreatePrefsBook,
  type QuickCreatePrefs,
} from '@/utils/quickCreateDraftBook';
import { isPlannedWorklog } from '@/utils/itemActivity';
import { isValidCalendarDate, meetingOccurrences } from '@/utils/meetingSchedule';
import { recurringCompletionParts, recurringCompletionTimestamp } from '@/utils/recurringCompletion';
import { getRecurringTaskOccurrences, isRecurringTaskEnded } from '@/utils/recurringTasks';
import { classifyTodoTimeBucket, isStrictYmdStr } from '@/utils/v2Migration';
import { getWeekRange } from '@/utils/week';
import type {
  CanonicalWorkItemType,
  ContractScope,
  Meeting,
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
type TypeFilterValue = '全部' | CanonicalWorkItemType | '会议';
type CreateTypeValue = CanonicalWorkItemType | '会议';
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
  const result = new Map<string, { total: number; done: number; recurring: number }>();
  for (const item of store.workItems) {
    if (!item.parentId) continue;
    const count = result.get(item.parentId) ?? { total: 0, done: 0, recurring: 0 };
    if (item.recurrence) count.recurring += 1;
    else {
      count.total += 1;
      if (item.status === '已完成') count.done += 1;
    }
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
const newItemType = ref<CreateTypeValue>('需求');
const newItemModuleId = ref<string>('');
const newItemScope = ref<ContractScope>('in');
const newItemOwnerId = ref<string>('U-ME');
const newItemDueDate = ref<string>('');
const newMeetingDate = ref<string>(today.value);
const newMeetingTime = ref<string>('');
const newMeetingSummary = ref<string>('');
const newMeetingProjectId = ref<string>(store.activeTab.projectId ?? '');
const newMeetingFrequency = ref<'' | 'daily' | 'weekly' | 'monthly'>('');
const newMeetingUntil = ref<string>('');
const recurringTaskModalOpen = ref(false);
const recurringGroupOpen = ref(false);

interface QuickCreateForm {
  contextProjectId: string;
  title: string;
  type: CreateTypeValue;
  moduleId: string;
  scope: ContractScope;
  ownerId: string;
  dueDate: string;
  meetingDate: string;
  meetingTime: string;
  meetingSummary: string;
  meetingProjectId: string;
  meetingFrequency: '' | 'daily' | 'weekly' | 'monthly';
  meetingUntil: string;
}
interface PendingQuickCreate {
  token: string;
  kind: 'meeting' | 'item';
  submitted: QuickCreateForm;
}
interface QuickCreateDraft { id: string; form: QuickCreateForm; pending?: PendingQuickCreate }
type QuickCreatedRecord = (Meeting | WorkItem) & { __itemsQuickCreateToken?: string };

const quickCreateSaving = ref(false);
const quickCreatePending = ref<PendingQuickCreate | null>(null);
let quickCreateViewAlive = true;
let quickCreateRestoring = false;
let quickCreateNamespace = getActiveDraftNamespace();
let quickCreateProject = store.activeTab.projectId ?? '';
function readQuickCreateBook(fallback: Record<string, QuickCreateDraft[]> = {}): Record<string, QuickCreateDraft[]> {
  const stored = loadFormDraft<unknown>(QUICK_CREATE_BOOK_KEY);
  return isQuickCreateDraftBook(stored) ? stored as Record<string, QuickCreateDraft[]> : fallback;
}
function prefsProjectKey(projectId: string): string {
  return projectId || '__ALL__';
}
function readQuickCreatePrefsBook(
  fallback: Record<string, QuickCreatePrefs> = {},
): Record<string, QuickCreatePrefs> {
  const stored = loadFormDraft<unknown>(QUICK_CREATE_PREFS_KEY);
  return isQuickCreatePrefsBook(stored) ? stored : fallback;
}
function isAvailableModuleId(modId: string): boolean {
  if (!modId) return false;
  const pid = store.activeTab.projectId;
  const targetContracts = pid
    ? store.contracts.filter((c) => c.projectId === pid)
    : store.contracts.filter((c) => {
        const proj = store.getProject(c.projectId);
        return !proj || !proj.archived;
      });
  return findContractAndModule(targetContracts, undefined, modId).module !== null;
}
const quickCreateBook = ref<Record<string, QuickCreateDraft[]>>(
  readQuickCreateBook(),
);
const quickCreatePrefsBook = ref<Record<string, QuickCreatePrefs>>(
  readQuickCreatePrefsBook(),
);
const activeQuickCreateDraftId = ref('');
const availableQuickCreateDrafts = computed(() => quickCreateBook.value[store.activeTab.projectId ?? ''] ?? []);

function quickCreateForm(): QuickCreateForm {
  return {
    contextProjectId: quickCreateProject,
    title: newItemTitle.value, type: newItemType.value, moduleId: newItemModuleId.value,
    scope: newItemScope.value, ownerId: newItemOwnerId.value, dueDate: newItemDueDate.value,
    meetingDate: newMeetingDate.value, meetingTime: newMeetingTime.value, meetingSummary: newMeetingSummary.value,
    meetingProjectId: newMeetingProjectId.value, meetingFrequency: newMeetingFrequency.value, meetingUntil: newMeetingUntil.value,
  };
}

function currentQuickCreatePrefs(): QuickCreatePrefs {
  return {
    type: newItemType.value,
    moduleId: newItemModuleId.value,
    scope: newItemScope.value,
    ownerId: newItemOwnerId.value || 'U-ME',
  };
}

function persistQuickCreateBook(): void {
  if (Object.values(quickCreateBook.value).some((entries) => entries.length)) {
    saveFormDraft(QUICK_CREATE_BOOK_KEY, quickCreateBook.value);
  } else {
    clearFormDraft(QUICK_CREATE_BOOK_KEY);
  }
}

function writeQuickCreatePrefs(): void {
  if (quickCreateRestoring || getActiveDraftNamespace() !== quickCreateNamespace ||
      (store.activeTab.projectId ?? '') !== quickCreateProject) return;
  const key = prefsProjectKey(quickCreateProject);
  const next = currentQuickCreatePrefs();
  const prev = quickCreatePrefsBook.value[key];
  if (prev && prev.type === next.type && prev.moduleId === next.moduleId &&
      prev.scope === next.scope && prev.ownerId === next.ownerId) return;
  quickCreatePrefsBook.value = { ...quickCreatePrefsBook.value, [key]: next };
  saveFormDraft(QUICK_CREATE_PREFS_KEY, quickCreatePrefsBook.value);
}

function writeQuickCreateDraft(): void {
  if (quickCreateRestoring || getActiveDraftNamespace() !== quickCreateNamespace ||
      (store.activeTab.projectId ?? '') !== quickCreateProject) return;
  const form = quickCreateForm();
  const dirty = Boolean(form.title.trim() || form.dueDate ||
    form.meetingTime || form.meetingSummary.trim() || form.meetingFrequency || form.meetingUntil ||
    form.meetingDate !== today.value || form.meetingProjectId !== quickCreateProject);
  if (dirty || quickCreatePending.value) {
    if (!activeQuickCreateDraftId.value) activeQuickCreateDraftId.value = quickCreateToken();
    const entries = [...(quickCreateBook.value[quickCreateProject] ?? [])];
    const draft: QuickCreateDraft = {
      id: activeQuickCreateDraftId.value,
      form, ...(quickCreatePending.value ? { pending: quickCreatePending.value } : {}),
    };
    const index = entries.findIndex((entry) => entry.id === draft.id);
    if (index < 0) entries.push(draft); else entries[index] = draft;
    quickCreateBook.value = { ...quickCreateBook.value, [quickCreateProject]: entries };
    persistQuickCreateBook();
  } else if (activeQuickCreateDraftId.value) {
    const entries = (quickCreateBook.value[quickCreateProject] ?? []).filter((entry) => entry.id !== activeQuickCreateDraftId.value);
    quickCreateBook.value = { ...quickCreateBook.value, [quickCreateProject]: entries };
    activeQuickCreateDraftId.value = '';
    persistQuickCreateBook();
  }
}

function restoreQuickCreateDraft(preferredId = '', options: { validateModule?: boolean } = {}): void {
  quickCreateRestoring = true;
  try {
    const entries = quickCreateBook.value[quickCreateProject] ?? [];
    const saved = entries.find((entry) => entry.id === preferredId) ?? entries[0];
    activeQuickCreateDraftId.value = saved?.id ?? '';
    const form = saved?.form;
    const prefs = quickCreatePrefsBook.value[prefsProjectKey(quickCreateProject)] ?? DEFAULT_QUICK_CREATE_PREFS;
    const candidateType = form?.type ?? prefs.type;
    newItemTitle.value = typeof form?.title === 'string' ? form.title : '';
    newItemType.value = candidateType === '任务' || candidateType === '会议' ? candidateType : '需求';
    const candidateModuleId = typeof form?.moduleId === 'string' ? form.moduleId : prefs.moduleId;
    const shouldValidateModule = options.validateModule !== false && store.projects.length > 0;
    newItemModuleId.value = candidateModuleId && (!shouldValidateModule || isAvailableModuleId(candidateModuleId))
      ? candidateModuleId
      : '';
    const candidateScope = form?.scope ?? prefs.scope;
    newItemScope.value = candidateScope === 'out' ? 'out' : 'in';
    const candidateOwnerId = typeof form?.ownerId === 'string' ? form.ownerId : prefs.ownerId;
    newItemOwnerId.value = candidateOwnerId || 'U-ME';
    newItemDueDate.value = typeof form?.dueDate === 'string' ? form.dueDate : '';
    newMeetingDate.value = typeof form?.meetingDate === 'string' ? form.meetingDate : today.value;
    newMeetingTime.value = typeof form?.meetingTime === 'string' ? form.meetingTime : '';
    newMeetingSummary.value = typeof form?.meetingSummary === 'string' ? form.meetingSummary : '';
    newMeetingProjectId.value = typeof form?.meetingProjectId === 'string' ? form.meetingProjectId : quickCreateProject;
    newMeetingFrequency.value = form?.meetingFrequency === 'daily' || form?.meetingFrequency === 'weekly' || form?.meetingFrequency === 'monthly'
      ? form.meetingFrequency : '';
    newMeetingUntil.value = typeof form?.meetingUntil === 'string' ? form.meetingUntil : '';
    quickCreatePending.value = saved?.pending?.token && saved.pending.submitted &&
      (saved.pending.kind === 'meeting' || saved.pending.kind === 'item') ? saved.pending : null;
  } finally {
    quickCreateRestoring = false;
  }
}

function switchQuickCreateDraftContext(): void {
  const namespace = getActiveDraftNamespace();
  const project = store.activeTab.projectId ?? '';
  if (namespace === quickCreateNamespace && project === quickCreateProject) return;
  if (namespace !== quickCreateNamespace) {
    quickCreateBook.value = readQuickCreateBook();
    quickCreatePrefsBook.value = readQuickCreatePrefsBook();
  }
  quickCreateNamespace = namespace;
  quickCreateProject = project;
  restoreQuickCreateDraft();
}

function selectQuickCreateDraft(event: Event): void {
  const selected = (event.target as HTMLSelectElement).value;
  restoreQuickCreateDraft(selected);
}

restoreQuickCreateDraft();
watch(newItemModuleId, (modId) => {
  if (quickCreateRestoring) return;
  if (!modId) {
    newItemScope.value = 'out';
    return;
  }
  const { module } = findContractAndModule(store.contracts, undefined, modId);
  newItemScope.value = module ? module.scope : 'in';
}, { flush: 'sync' });
watch([newItemType, newItemModuleId, newItemScope, newItemOwnerId], writeQuickCreatePrefs, { flush: 'sync' });
watch([
  newItemTitle, newItemType, newItemModuleId, newItemScope, newItemOwnerId, newItemDueDate,
  newMeetingDate, newMeetingTime, newMeetingSummary, newMeetingProjectId, newMeetingFrequency, newMeetingUntil,
  quickCreatePending,
], writeQuickCreateDraft, { flush: 'sync' });
watch(() => store.workspaceTransitionLabel, (label, previous) => {
  if (!label && previous) switchQuickCreateDraftContext();
});
const stopProjectRemapListener = store.onQuickCreateIdRemap((remaps) => {
  const currentId = activeQuickCreateDraftId.value;
  quickCreateBook.value = readQuickCreateBook(remapQuickCreateDraftBook(quickCreateBook.value, remaps));
  quickCreatePrefsBook.value = remapQuickCreatePrefsBook(readQuickCreatePrefsBook(quickCreatePrefsBook.value), remaps);
  if (Object.keys(quickCreatePrefsBook.value).length > 0) {
    saveFormDraft(QUICK_CREATE_PREFS_KEY, quickCreatePrefsBook.value);
  }
  quickCreateProject = remaps.projects?.[quickCreateProject] ?? quickCreateProject;
  restoreQuickCreateDraft(currentId, { validateModule: false });
});
onBeforeUnmount(() => { quickCreateViewAlive = false; stopProjectRemapListener(); });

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
  if (v.type === '全部' || v.type === '需求' || v.type === '任务' || v.type === '会议') {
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
const batchOccurrenceDate = ref('');
const batchHoursInput = ref<string | number>('');
const batchNote = ref<string>('');
const batchSyncProgress = ref<boolean>(true);

const typeOptions: TypeFilterValue[] = ['全部', '需求', '任务', '会议'];
const createTypeOptions: CreateTypeValue[] = ['任务', '需求', '会议'];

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

watch(
  () => availableContractGroups.value.map((g) => g.options.map((o) => o.id).join(',')).join('|'),
  () => {
    if (store.projects.length === 0 || !newItemModuleId.value) return;
    if (isAvailableModuleId(newItemModuleId.value)) return;
    quickCreateRestoring = true;
    try {
      newItemModuleId.value = '';
    } finally {
      quickCreateRestoring = false;
    }
    writeQuickCreatePrefs();
    writeQuickCreateDraft();
  },
  { flush: 'sync' },
);

watch(
  () => store.activeTab.projectId,
  () => switchQuickCreateDraftContext(),
  { flush: 'sync' }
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

const batchSelectedItem = computed(() => store.workItems.find((w) => w.id === batchItemId.value) ?? null);

watch(batchItemId, () => { batchOccurrenceDate.value = ''; });

const batchActiveSelectableItems = computed<WorkItem[]>(() =>
  batchSelectableItems.value.filter(isActiveItem)
);

const batchClosedSelectableItems = computed<WorkItem[]>(() =>
  batchSelectableItems.value.filter((w) => !w.recurrence && !isActiveItem(w))
);
const batchEndedRecurringItems = computed<WorkItem[]>(() =>
  batchSelectableItems.value.filter((w) => w.recurrence && !isActiveItem(w))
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
  if (selectedItem?.recurrence && !batchOccurrenceDate.value) {
    store.pushToast('请选择周期任务的具体期次', 'warn');
    return;
  }
  const effectiveProjId = batchProjectId.value || selectedItem?.projectId || '';
  const targetItemId = selectedItem?.id ?? '';
  const added = store.addWorklog(
    effectiveProjId,
    targetItemId,
    hrsCheck.value,
    cleanNote,
    today.value,
    batchPersonId.value || 'U-ME',
    batchSyncProgress.value,
    selectedItem?.recurrence ? { recurringOccurrenceDate: batchOccurrenceDate.value } : undefined
  );
  if (!added) return;
  batchNote.value = '';
  batchHoursInput.value = '';
}

function pillTone(tone: SemanticTone): string {
  return tone === 'indigo' ? 'violet' : tone;
}

function isActiveItem(w: WorkItem): boolean {
  if (w.recurrence) return !isRecurringTaskEnded(w.recurrence, today.value);
  return w.status !== '已完成' && w.status !== '已终止';
}

function getStaleDays(w: WorkItem): number | null {
  if (w.recurrence) return null;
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

function hasRecurringOccurrence(w: WorkItem, from: string, to: string): boolean {
  if (!w.recurrence || !isValidCalendarDate(from) || !isValidCalendarDate(to)) return false;
  const first = from > w.recurrence.startDate ? from : w.recurrence.startDate;
  if (first > to) return false;
  // Weekly and monthly rules always have their next occurrence within 35 days.
  // Bound custom queries, including ranges spanning many years, to that window.
  const firstTime = Date.parse(`${first}T00:00:00Z`);
  const lastTime = Math.min(Date.parse(`${to}T00:00:00Z`), firstTime + 35 * 86400000);
  const last = new Date(lastTime).toISOString().slice(0, 10);
  return getRecurringTaskOccurrences(w.recurrence, first, last).length > 0;
}

function matchesTimeFilter(w: WorkItem, key: TimeFilterKey): boolean {
  if (key === 'all') return true;
  const t = today.value;
  if (w.recurrence) {
    if (key === 'today') return hasRecurringOccurrence(w, t, t);
    if (key === 'this_week') return hasRecurringOccurrence(w, weekBounds.value.start, weekBounds.value.end);
    if (key === 'custom') {
      const rawS = customStart.value || `${t.slice(0, 7)}-01`;
      const rawE = customEnd.value || t;
      const [s, e] = rawS <= rawE ? [rawS, rawE] : [rawE, rawS];
      return hasRecurringOccurrence(w, s, e);
    }
    return false;
  }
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
  const base = personScopedItems.value.filter((item) => itemMatchesContext(item));
  const meetings = store.meetings.filter((meeting) =>
    !meeting.seriesId && meetingMatchesContext(meeting) &&
    (statusFilter.value === 'all' || isActiveMeeting(meeting))
  );
  const countFor = (key: TimeFilterKey) =>
    base.filter((item) => matchesTimeFilter(item, key)).length +
    meetings.filter((meeting) => meetingMatchesTimeFilter(meeting, key)).length;
  return [
    { key: 'all', label: '全部时间' },
    { key: 'today', label: `今日 (${countFor('today')})` },
    { key: 'this_week', label: `本周 (${countFor('this_week')})` },
    { key: 'overdue', label: `已超期 (${countFor('overdue')})` },
    { key: 'unscheduled', label: `未安排时间 (${countFor('unscheduled')})` },
    { key: 'custom', label: '自定义区间' },
  ];
});

const personAndTimeScopedItems = computed<WorkItem[]>(() =>
  personScopedItems.value.filter((w) => matchesTimeFilter(w, timeFilter.value))
);

const filterTabs = computed<Array<{ key: StatusFilterKey; label: string }>>(() => {
  const src = personAndTimeScopedItems.value.filter((item) => itemMatchesContext(item, true));
  const meetingBase = store.meetings.filter((meeting) =>
    !meeting.seriesId && meetingMatchesContext(meeting, true) && meetingMatchesTimeFilter(meeting)
  );
  const activeMeetingCount = meetingBase.filter(isActiveMeeting).length;
  return [
    { key: 'active', label: `进行与活跃 (${src.filter(isActiveItem).length + activeMeetingCount})` },
    {
      key: 'waiting',
      label: `等待反馈 (${src.filter((w) => !w.recurrence && isActiveItem(w) && (w.status === '待反馈' || Boolean(w.waitingOn))).length})`,
    },
    {
      key: 'stale',
      label: `超14天未动 (${src.filter((w) => isActiveItem(w) && (getStaleDays(w) ?? 0) >= 14).length})`,
    },
    {
      key: 'confirm',
      label: `待确认 (${src.filter((w) => !w.recurrence && (w.status === '待确认' || w.status === '待梳理')).length})`,
    },
    { key: 'paused', label: `已搁置 (${src.filter((w) => !w.recurrence && w.status === '已搁置').length})` },
    { key: 'terminated', label: `已终止 (${src.filter((w) => !w.recurrence && w.status === '已终止').length})` },
    { key: 'done', label: `已完成 (${src.filter((w) => !w.recurrence && w.status === '已完成').length})` },
    { key: 'all', label: `全部 (${src.length + meetingBase.length})` },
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

function itemMatchesContext(w: WorkItem, ignoreStatus = false): boolean {
  const q = searchQuery.value.trim().toLowerCase();
  const f = statusFilter.value;
  if (!ignoreStatus) {
    if (f === 'active' && !isActiveItem(w)) return false;
    if (w.recurrence && f !== 'active' && f !== 'all') return false;
    if (f === 'waiting' && !(isActiveItem(w) && (w.status === '待反馈' || Boolean(w.waitingOn)))) return false;
    if (f === 'stale' && !(isActiveItem(w) && (getStaleDays(w) ?? 0) >= 14)) return false;
    if (f === 'confirm' && w.status !== '待确认' && w.status !== '待梳理') return false;
    if (f === 'paused' && w.status !== '已搁置') return false;
    if (f === 'terminated' && w.status !== '已终止') return false;
    if (f === 'done' && w.status !== '已完成') return false;
  }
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
}

const filteredItems = computed<WorkItem[]>(() =>
  personAndTimeScopedItems.value.filter((item) => itemMatchesContext(item))
);

// Recurring tasks and meeting series are displayed together, without changing
// either object's identity or repeating an unbounded number of occurrences.
const recurringItems = computed(() => filteredItems.value.filter((item) => Boolean(item.recurrence)));

function addCalendarDays(ymd: string, days: number): string {
  const date = new Date(`${ymd}T00:00:00Z`);
  if (!Number.isFinite(date.getTime())) return ymd;
  date.setUTCDate(date.getUTCDate() + days);
  if (date.getUTCFullYear() > 9999) return '9999-12-31';
  return date.toISOString().slice(0, 10);
}

function meetingMatchesContext(meeting: Meeting, ignoreStatus = false): boolean {
  if (typeFilter.value !== '全部' && typeFilter.value !== '会议') return false;
  if (scopeFilter.value !== 'all' || riskOnly.value) return false;
  if (!ignoreStatus && statusFilter.value !== 'active' && statusFilter.value !== 'all') return false;
  const projectId = store.activeTab.projectId;
  if (projectId && meeting.projectId !== projectId && !(meeting.relatedProjectIds ?? []).includes(projectId)) return false;
  if (personFilter.value !== 'ALL' && !(meeting.attendees ?? []).includes(personFilter.value)) return false;
  const query = searchQuery.value.trim().toLowerCase();
  if (query) {
    const people = (meeting.attendees ?? []).map((id) => store.getPerson(id).name).join(' ');
    const haystack = `${meeting.id} ${meeting.title} ${meeting.summary ?? ''} ${store.getProject(meeting.projectId)?.name ?? ''} ${people}`.toLowerCase();
    if (!haystack.includes(query)) return false;
  }
  return true;
}

function isActiveMeeting(meeting: Meeting): boolean {
  return meeting.recurrence
    ? !meeting.cancelledSeries && (!meeting.recurrence.until || meeting.recurrence.until >= today.value)
    : meeting.date.slice(0, 10) >= today.value;
}

function meetingMatchesTimeFilter(meeting: Meeting, key: TimeFilterKey = timeFilter.value): boolean {
  if (key === 'all') return true;
  if (key === 'overdue' || key === 'unscheduled') return false;
  let start = today.value;
  let end = today.value;
  if (key === 'this_week') {
    start = weekBounds.value.start;
    end = weekBounds.value.end;
  } else if (key === 'custom') {
    const first = customStart.value || `${today.value.slice(0, 7)}-01`;
    const last = customEnd.value || today.value;
    [start, end] = first <= last ? [first, last] : [last, first];
  }
  if (!isValidCalendarDate(start) || !isValidCalendarDate(end)) return false;
  if (meeting.recurrence) return meetingOccurrences(meeting, start, end).length > 0;
  const date = meeting.date.slice(0, 10);
  return date >= start && date <= end;
}

function nextMeetingOccurrence(meeting: Meeting): { key: string; date: string } | null {
  if (!meeting.recurrence || meeting.cancelledSeries) return null;
  const first = meeting.date.slice(0, 10);
  const start = first > today.value ? first : today.value;
  if (!isValidCalendarDate(start)) return null;
  // Each supported rule repeats at least monthly. The bounded window also
  // includes moved occurrences, without expanding the whole series.
  return meetingOccurrences(meeting, start, addCalendarDays(start, 366))[0] ?? null;
}

function nextTaskOccurrence(item: WorkItem): string {
  if (!item.recurrence) return '';
  const start = item.recurrence.startDate > today.value ? item.recurrence.startDate : today.value;
  if (!isValidCalendarDate(start)) return '';
  return getRecurringTaskOccurrences(item.recurrence, start, addCalendarDays(start, 35))[0] ?? '';
}

const recurringMeetings = computed(() => store.meetings
  .filter((meeting) => Boolean(meeting.recurrence) && !meeting.seriesId && meetingMatchesContext(meeting))
  .filter((meeting) => statusFilter.value === 'all' || isActiveMeeting(meeting))
  .filter((meeting) => meetingMatchesTimeFilter(meeting))
  .map((meeting) => ({ meeting, next: nextMeetingOccurrence(meeting) }))
  .sort((a, b) => (a.next?.date ?? '9999-12-31').localeCompare(b.next?.date ?? '9999-12-31') || a.meeting.title.localeCompare(b.meeting.title)));

const singleMeetings = computed(() => store.meetings
  .filter((meeting) => !meeting.recurrence && !meeting.seriesId && meetingMatchesContext(meeting))
  .filter((meeting) => statusFilter.value === 'all' || isActiveMeeting(meeting))
  .filter((meeting) => meetingMatchesTimeFilter(meeting))
  .sort((a, b) => a.date.localeCompare(b.date) || a.title.localeCompare(b.title)));

const recurringGroupCount = computed(() => recurringItems.value.length + recurringMeetings.value.length);

function openRecurringMeeting(meeting: Meeting, next: { key: string; date: string } | null): void {
  if (next) store.openMeetingOccurrence(meeting.id, next.key, next.date);
  else store.openMeeting(meeting.id);
}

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
  const items = filteredItems.value.filter((item) => !item.recurrence);
  const pinned = items.filter((item) => item.pinned);
  const rest = items.filter((item) => !item.pinned);
  const pinnedIds = new Set(pinned.map((item) => item.id));
  const pinnedRows: DisplayItemRow[] = pinned.map((item) => ({
    item,
    depth: 0,
    hasChildren: !isFlatSearchMode.value && rest.some((child) => child.parentId === item.id),
    childCount: rest.filter((child) => child.parentId === item.id).length,
    ancestorBreadcrumb: item.parentId ? getAncestorChain(item) : [],
  }));
  if (isFlatSearchMode.value) {
    return [...pinnedRows, ...rest.map((item) => ({
      item,
      depth: 0,
      hasChildren: false,
      childCount: 0,
      ancestorBreadcrumb: item.parentId ? getAncestorChain(item) : [],
    }))];
  }
  // A pinned node is displayed separately above the remaining forest. Keep
  // its collapse state for unpinned descendants, while independently pinned
  // descendants remain visible and control their own subtree.
  const visibleRest = rest.filter((item) => {
    let ancestorId = item.parentId ?? null;
    const seen = new Set<string>();
    while (ancestorId && !seen.has(ancestorId)) {
      seen.add(ancestorId);
      if (pinnedIds.has(ancestorId)) return !collapsedIds.value.has(ancestorId);
      ancestorId = workItemById.value.get(ancestorId)?.parentId ?? null;
    }
    return true;
  });
  const visibleIds = new Set(visibleRest.map((w) => w.id));
  const flat = flattenHierarchyTree(visibleRest, (w) => w.title, collapsedIds.value);
  return [...pinnedRows, ...flat.map(({ node, depth, hasChildren, childCount }) => {
    const parentMissing = Boolean(node.parentId && !visibleIds.has(node.parentId));
    return {
      item: node,
      depth,
      hasChildren,
      childCount,
      ancestorBreadcrumb: parentMissing ? getAncestorChain(node) : [],
    };
  })];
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

function latestRecurringCompletion(w: WorkItem): string {
  const sorted = [...(w.recurringCompletions ?? [])].sort((a, b) => recurringCompletionTimestamp(b.completedAt) - recurringCompletionTimestamp(a.completedAt));
  return sorted[0] ? recurringCompletionParts(sorted[0].completedAt).date : '';
}

function onRecurringCreated(itemId: string): void {
  recurringTaskModalOpen.value = false;
  store.openInspector('item', itemId);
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

function quickCreateToken(): string {
  const bytes = new Uint8Array(16);
  globalThis.crypto.getRandomValues(bytes);
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

function pendingQuickCreateExists(pending: PendingQuickCreate): boolean {
  const records: Array<Meeting | WorkItem> = pending.kind === 'meeting' ? store.meetings : store.workItems;
  return records.some((record) => (record as QuickCreatedRecord).__itemsQuickCreateToken === pending.token);
}

async function finishQuickCreate(pending: PendingQuickCreate, namespace: string, draftId: string): Promise<void> {
  quickCreateSaving.value = true;
  try {
    const saved = await store.flushPendingPersistence();
    if (!saved) {
      store.pushToast('保存未成功，快建内容已保留；请检查存储后重试', 'error');
      return;
    }
    if (!quickCreateViewAlive || getActiveDraftNamespace() !== namespace || quickCreateNamespace !== namespace ||
        activeQuickCreateDraftId.value !== draftId ||
        quickCreatePending.value?.token !== pending.token) return;
    if (JSON.stringify(quickCreateForm()) !== JSON.stringify(quickCreatePending.value.submitted)) {
      quickCreatePending.value = null;
      store.pushToast('上一条已保存，继续编辑的快建内容已保留', 'info');
      return;
    }
    quickCreateRestoring = true;
    try {
      const entries = (quickCreateBook.value[quickCreateProject] ?? []).filter((entry) => entry.id !== draftId);
      quickCreateBook.value = { ...quickCreateBook.value, [quickCreateProject]: entries };
      activeQuickCreateDraftId.value = '';
      persistQuickCreateBook();
      quickCreatePending.value = null;
      newItemTitle.value = '';
      if (pending.kind === 'meeting') {
        newMeetingDate.value = today.value;
        newMeetingTime.value = '';
        newMeetingSummary.value = '';
        newMeetingFrequency.value = '';
        newMeetingUntil.value = '';
      } else {
        newItemDueDate.value = '';
      }
    } finally {
      quickCreateRestoring = false;
    }
  } catch {
    store.pushToast('保存未成功，快建内容已保留；请检查存储后重试', 'error');
  } finally {
    quickCreateSaving.value = false;
  }
}

function submitQuickCreate(): void {
  if (quickCreateSaving.value) return;
  switchQuickCreateDraftContext();
  const namespace = quickCreateNamespace;
  const pending = quickCreatePending.value;
  if (pending && pendingQuickCreateExists(pending)) {
    void finishQuickCreate(pending, namespace, activeQuickCreateDraftId.value);
    return;
  }
  if (store.workspaceReadBlocked || store.workspaceTransitionLabel) {
    store.pushToast('当前工作区暂不可写，快建内容已保留', 'warn');
    return;
  }
  // If the previous attempt never reached SQLite and the application was
  // restarted, its draft is still available and a new submission is safe.
  if (pending) quickCreatePending.value = null;
  const title = newItemTitle.value.trim();
  if (!title) return;
  writeQuickCreatePrefs();
  const submitted = quickCreateForm();
  const token = quickCreateToken();
  if (newItemType.value === '会议') {
    if (!isValidCalendarDate(newMeetingDate.value)) {
      store.pushToast('请选择有效的会议日期', 'warn');
      return;
    }
    if (newMeetingUntil.value && (!isValidCalendarDate(newMeetingUntil.value) || newMeetingUntil.value < newMeetingDate.value)) {
      store.pushToast('会议重复结束日期不能早于会议日期', 'warn');
      return;
    }
    const date = newMeetingTime.value ? `${newMeetingDate.value} ${newMeetingTime.value}` : newMeetingDate.value;
    const attendees = Array.from(new Set(['U-ME', newItemOwnerId.value].filter(Boolean)));
    const created = store.createMeeting({
      title,
      projectId: newMeetingProjectId.value,
      date,
      summary: newMeetingSummary.value.trim(),
      attendees,
      ...(newMeetingFrequency.value ? {
        recurrence: {
          frequency: newMeetingFrequency.value,
          ...(newMeetingUntil.value ? { until: newMeetingUntil.value } : {}),
        },
      } : {}),
    });
    if (!created) return;
    // Record the token synchronously before the first persistence await, so
    // retries can identify this meeting even if its visible ID was remapped.
    (created as QuickCreatedRecord).__itemsQuickCreateToken = token;
    quickCreatePending.value = { token, kind: 'meeting', submitted };
    void finishQuickCreate(quickCreatePending.value, namespace, activeQuickCreateDraftId.value);
    return;
  }
  const modLookup = newItemModuleId.value
    ? findContractAndModule(store.contracts, undefined, newItemModuleId.value)
    : { contract: null, module: null };

  const created = store.createWorkItem({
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
  if (!created) return;
  (created as QuickCreatedRecord).__itemsQuickCreateToken = token;
  quickCreatePending.value = { token, kind: 'item', submitted };
  void finishQuickCreate(quickCreatePending.value, namespace, activeQuickCreateDraftId.value);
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
          <div class="seg-group items-view-tabs" role="tablist" aria-label="台账与个人待办视角切换">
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
          :class="{ 'is-active': showBatchWorklogDrawer }"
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
      </div>
    </div>

    <!-- Filter Bar -->
    <div class="view-filter-bar">
      <div class="filter-group items-filter-group">
        <div class="filter-search-wrap">
          <Search :size="13" class="filter-search-icon" />
          <input
            v-model="searchQuery"
            type="text"
            class="mini-input filter-search-input"
            :placeholder="viewMode === 'items' ? '搜编号 / 标题 / 模块 / 成员...' : '搜 @待办 内容 / 人员 / 事项...'"
          />
        </div>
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
            :class="{ 'is-danger-active': riskOnly }"
            title="仅看标记为风险项的需求或任务"
            @click="riskOnly = !riskOnly"
          >
            <AlertTriangle :size="12" />
            <span>仅风险项</span>
          </button>
        </template>
      </div>

      <button
        v-if="hasActiveExtraFilter"
        type="button"
        class="btn-ghost btn-sm"
        title="清空成员、时间、类型、范围、风险与搜索筛选"
        @click="resetAllFilters"
      >
        <RotateCcw :size="12" />
        <span>重置筛选</span>
      </button>
    </div>

    <!-- Member Workload Strip & Time Window Filter Row -->
    <div class="panel-card items-context-strip">
      <div class="items-context-row">
        <div class="items-context-group">
          <span class="items-context-label">
            <Users :size="13" class="accent-icon" />
            <span>项目成员手头事项：</span>
          </span>
          <button
            type="button"
            class="seg-btn tabular member-chip"
            :class="{ 'is-active': personFilter === 'ALL' }"
            @click="personFilter = 'ALL'"
          >
            全部成员 ({{ scopedAll.filter(isActiveItem).length }}<template v-if="pendingMentionCount > 0"> · @{{ pendingMentionCount }}</template>)
          </button>
          <button
            v-for="m in memberWorkloadChips"
            :key="m.person.id"
            type="button"
            class="seg-btn tabular member-chip"
            :class="{ 'is-active': personFilter === m.person.id }"
            :title="`查看 ${m.person.name}${m.person.external ? '（外部）' : ''}：活跃需求/任务 ${m.activeCount} 项（共 ${m.totalCount} 项），待处理 @待办 ${m.pendingMentions} 条`"
            @click="personFilter = personFilter === m.person.id ? 'ALL' : m.person.id"
          >
            {{ m.shortName }}<span v-if="m.person.external" class="member-ext-tag">[外]</span> ({{ m.activeCount }}<template v-if="m.pendingMentions > 0"> · @{{ m.pendingMentions }}</template>)
          </button>
        </div>

        <!-- Time Window Filter (items mode) -->
        <div v-if="viewMode === 'items'" class="items-context-group">
          <span class="items-context-label">
            <Calendar :size="13" class="accent-icon" />
            <span>时间范围：</span>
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
              class="mini-input mono tabular items-date-input"
              aria-label="开始日期"
            />
            <span class="items-custom-tilde">~</span>
            <input
              v-model="customEnd"
              type="date"
              class="mini-input mono tabular items-date-input"
              aria-label="结束日期"
            />
          </template>
        </div>
      </div>
    </div>

    <!-- Status Filter Tabs (items) or Mention Status Filter Tabs (mentions) + Saved Views -->
    <div class="items-status-row">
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
      <div class="saved-views-group">
        <span
          v-for="sv in savedViews"
          :key="sv.id"
          class="pill accent pill-square saved-view-pill"
          :title="`点击切换到已保存视图「${sv.name}」`"
          @click="applySavedView(sv)"
        >
          <Bookmark :size="10" />
          <span>{{ sv.name }}</span>
          <button
            type="button"
            class="saved-view-remove"
            title="删除该视图"
            aria-label="删除该视图"
            @click.stop="store.deleteItemView(sv.id)"
          >
            ×
          </button>
        </span>
        <form
          v-if="savingViewOpen"
          class="saved-view-form"
          @submit.prevent="submitSaveView"
        >
          <input
            v-model="newViewName"
            type="text"
            class="mini-input saved-view-input"
            placeholder="视图名称..."
          />
          <button type="submit" class="btn-primary btn-xs">保存</button>
          <button type="button" class="btn-ghost btn-xs" @click="savingViewOpen = false">取消</button>
        </form>
        <button
          v-else
          type="button"
          class="btn-ghost btn-xs"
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
          <Clock :size="13" class="accent-icon" />
          <span>今日集中填报（{{ today }}）</span>
          <span class="pill ok tabular">
            {{ todaySelectedPersonWorklogStats.personName }} 今日已填 {{ todaySelectedPersonWorklogStats.count }} 条 · {{ todaySelectedPersonWorklogStats.hours.toFixed(1) }}h
          </span>
        </div>
        <button
          type="button"
          class="icon-btn batch-drawer-close"
          title="收起今日集中填报"
          @click="showBatchWorklogDrawer = false"
        >
          <X :size="13" />
        </button>
      </div>
      <div class="panel-body padded batch-drawer-body">
        <div class="batch-drawer-row">
          <select
            v-model="batchPersonId"
            class="mini-select batch-person-select"
            aria-label="选择记录人员"
          >
            <option v-for="p in store.internalActivePeople" :key="p.id" :value="p.id">
              {{ p.name }}
            </option>
          </select>

          <select
            v-model="batchProjectId"
            class="mini-select batch-project-select"
            aria-label="选择归属项目"
          >
            <option value="">日常跨项目协调</option>
            <option v-for="p in store.activeProjects" :key="p.id" :value="p.id">
              {{ p.name }}
            </option>
          </select>

          <select
            v-model="batchItemId"
            class="mini-select batch-item-select"
            aria-label="选择关联事项"
          >
            <option value="">请选择需求或任务</option>
            <optgroup v-if="batchActiveSelectableItems.length > 0" label="活跃需求与任务">
              <option v-for="w in batchActiveSelectableItems" :key="w.id" :value="w.id">
                {{ w.id }} · {{ w.recurrence ? '[周期任务] ' : '' }}{{ w.title.slice(0, 20) }}
              </option>
            </optgroup>
            <optgroup v-if="batchEndedRecurringItems.length > 0" label="周期已结束（可补录历史工时）">
              <option v-for="w in batchEndedRecurringItems" :key="w.id" :value="w.id">
                {{ w.id }} · [周期任务] {{ w.title.slice(0, 20) }}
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

          <RecurringOccurrenceInput
            v-if="batchSelectedItem?.recurrence"
            v-model="batchOccurrenceDate"
            :item="batchSelectedItem"
            :anchor-date="today"
            label="任务期次"
          />

          <div class="batch-hours-wrap">
            <input
              v-model="batchHoursInput"
              type="number"
              step="0.5"
              min="0.5"
              max="24"
              class="mini-input tabular batch-hours-input"
              placeholder="工时(可空)"
              aria-label="投入工时（可选）"
            />
            <span class="batch-hours-unit">h</span>
          </div>

          <input
            v-model="batchNote"
            type="text"
            class="mini-input batch-note-input"
            placeholder="填写今日推进内容（保存至工作日志，可选同步追加到所选事项）..."
          />

          <button
            type="submit"
            class="btn-primary"
            :disabled="!batchNote.trim() || !batchItemId || Boolean(batchSelectedItem?.recurrence && !batchOccurrenceDate)"
          >
            {{ String(batchHoursInput ?? '').trim() ? '记入今日工时' : '保存今日推进' }}
          </button>
        </div>

        <div v-if="batchItemId" class="batch-sync-row">
          <label class="batch-sync-check">
            <input v-model="batchSyncProgress" type="checkbox" />
            <span>同步将该条进展追加到事项 {{ batchItemId }} 的推进记录与时间线</span>
          </label>
          <span class="batch-sync-hint">提交后输入框自动清空，可连续录入下一条</span>
        </div>
      </div>
    </form>

    <!-- View Mode 1: Requirements & Tasks Hierarchy Ledger -->
    <div v-if="viewMode === 'items'" class="panel-card">
      <div class="panel-head items-ledger-head">
        <div class="panel-title">
          <List :size="14" class="accent-icon" />
          <span>需求与任务明细</span>
          <span class="pill slate pill-square tabular">
            共 {{ displayedRows.length + recurringGroupCount + singleMeetings.length }} 项
          </span>
        </div>
        <div class="panel-head-actions">
          <button
            type="button"
            class="btn-secondary btn-sm"
            :class="{ 'is-active': treeEnabled && !searchQuery.trim() }"
            :disabled="Boolean(searchQuery.trim())"
            :title="searchQuery.trim() ? '关键字搜索时自动平铺展示并附带上级路径' : '切换树形层级缩进与平铺展示'"
            @click="treeEnabled = !treeEnabled"
          >
            <span>{{ treeEnabled && !searchQuery.trim() ? '层级树' : '平铺列表' }}</span>
          </button>
          <template v-if="treeEnabled && !searchQuery.trim() && parentIds.size">
            <button type="button" class="btn-ghost btn-sm" title="展开所有层级" @click="collapsedIds = new Set()">全部展开</button>
            <button type="button" class="btn-ghost btn-sm" title="收起所有子项" @click="collapsedIds = new Set(parentIds)">全部收起</button>
          </template>
          <button type="button" class="btn-secondary btn-sm" @click="recurringTaskModalOpen = true">
            <Repeat :size="12" /> 新建周期任务
          </button>
        </div>
      </div>

      <div class="inline-add-bar quick-create-bar">
        <div class="quick-create-meta">
          <span class="pill accent pill-square">一句话快建</span>
          <select v-model="newItemType" class="mini-select quick-create-ctrl" aria-label="新建工作类型">
            <option v-for="t in createTypeOptions" :key="t" :value="t">{{ t }}</option>
          </select>
          <template v-if="newItemType !== '会议'">
            <select
              v-model="newItemModuleId"
              class="mini-select quick-create-ctrl quick-create-module"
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
              class="mini-select quick-create-ctrl"
              aria-label="合同内外范围"
              title="手动切换合同内或合同外"
            >
              <option value="in">合同内</option>
              <option value="out">合同外</option>
            </select>
          </template>
          <select
            v-else
            v-model="newMeetingProjectId"
            class="mini-select quick-create-ctrl quick-create-project"
            aria-label="会议归属项目"
          >
            <option value="">未归属项目</option>
            <option v-for="project in store.activeProjects" :key="project.id" :value="project.id">{{ project.name }}</option>
          </select>
          <select
            v-model="newItemOwnerId"
            class="mini-select quick-create-ctrl quick-create-owner"
            :aria-label="newItemType === '会议' ? '会议参会人' : '新建事项负责人'"
            :title="newItemType === '会议' ? '自己与所选人员将加入参会人' : '优先选择内部人员，外部人员亦可作为引用责任人'"
          >
            <optgroup label="内部人员">
              <option v-for="p in store.internalActivePeople" :key="p.id" :value="p.id">
                {{ newItemType === '会议' ? '参会人' : '负责人' }}：{{ p.name.split(' ')[0] }}
              </option>
            </optgroup>
            <optgroup v-if="externalActivePeople.length > 0" label="外部 / 甲方人员">
              <option v-for="p in externalActivePeople" :key="p.id" :value="p.id">
                外部：{{ p.name.split(' ')[0] }}
              </option>
            </optgroup>
          </select>
          <input
            v-if="newItemType !== '会议'"
            v-model="newItemDueDate"
            type="date"
            class="mini-input mono tabular quick-create-ctrl quick-create-date"
            aria-label="截止日期（可选，默认留空）"
            title="截止日期（可选，留空仍可正常创建并进入未安排时间待办）"
          />
          <template v-else>
            <input v-model="newMeetingDate" type="date" class="mini-input mono quick-create-ctrl quick-create-date" aria-label="会议日期" />
            <input v-model="newMeetingTime" type="time" class="mini-input mono quick-create-ctrl quick-create-time" aria-label="会议时间（可选）" />
            <select v-model="newMeetingFrequency" class="mini-select quick-create-ctrl" aria-label="会议重复频率">
              <option value="">不重复</option><option value="daily">每天</option><option value="weekly">每周</option><option value="monthly">每月</option>
            </select>
            <input v-if="newMeetingFrequency" v-model="newMeetingUntil" type="date" class="mini-input mono quick-create-ctrl quick-create-date" aria-label="会议重复结束日期（可选）" :min="newMeetingDate" />
            <input v-model="newMeetingSummary" class="mini-input quick-create-ctrl quick-create-summary" aria-label="会议摘要（可选）" placeholder="会议摘要（可选）" />
          </template>
        </div>
        <div class="quick-create-main">
          <div class="quick-create-editor-wrap">
            <MentionEditor
              v-model="newItemTitle"
              compact
              rows="1"
              class="mini-input inline-add-input"
              :placeholder="newItemType === '会议' ? '输入会议主题，Enter 创建…' : `在「${defaultProjectPlaceholder}」输入标题（支持 @人名 加入参与人；复杂工作或专项直接建「需求」），Enter 创建…`"
              @keydown.enter.prevent="submitQuickCreate"
            />
          </div>
          <select v-if="availableQuickCreateDrafts.length > 1" :value="activeQuickCreateDraftId" class="mini-select quick-create-ctrl" aria-label="选择未提交草稿" @change="selectQuickCreateDraft">
            <option v-for="(draft, index) in availableQuickCreateDrafts" :key="draft.id" :value="draft.id">{{ draft.form.title || `草稿 ${index + 1}` }}</option>
          </select>
          <button
            type="button"
            class="btn-primary quick-create-submit"
            :disabled="quickCreateSaving || (!newItemTitle.trim() && !quickCreatePending)"
            @click="submitQuickCreate"
          >
            {{ quickCreateSaving ? '保存中…' : '创建' }}
          </button>
        </div>
      </div>

      <div class="dense-table-wrap">
        <table class="dense-table">
          <thead>
            <tr>
              <th class="col-id">编号</th>
              <th class="cell-wrap">需求 / 任务名称与模块关联</th>
              <th class="col-nowrap">类型</th>
              <th class="col-status">状态 / 周期</th>
              <th class="col-nowrap">负责人 / 分工</th>
              <th class="col-nowrap">截止时间 / 频率</th>
              <th class="col-nowrap">停滞天数</th>
              <th class="col-nowrap">投入工时</th>
            </tr>
          </thead>
          <tbody>
            <tr v-if="recurringGroupCount" class="recurring-group-heading">
              <td colspan="8">
                <button
                  type="button"
                  class="text-btn"
                  :aria-expanded="recurringGroupOpen"
                  aria-label="周期事项"
                  @click="recurringGroupOpen = !recurringGroupOpen"
                >
                  <ChevronDown v-if="recurringGroupOpen" :size="13" />
                  <ChevronRight v-else :size="13" />
                  <Repeat :size="13" /> 周期事项（{{ recurringGroupCount }}）
                </button>
              </td>
            </tr>
            <template v-if="recurringGroupOpen">
              <tr
                v-for="item in recurringItems"
                :key="`recurring-item-${item.id}`"
                class="recurring-group-row"
                @click="store.openInspector('item', item.id)"
              >
                <td class="mono">{{ item.id }}</td>
                <td class="cell-wrap">
                  <strong><MentionText :text="item.titleMentionText || item.title" /></strong>
                  <div v-if="store.getProject(item.projectId)" class="row-subtext">{{ store.getProject(item.projectId)?.name }}</div>
                </td>
                <td><span class="pill accent pill-square">周期任务</span></td>
                <td class="cell-meta-sm">{{ latestRecurringCompletion(item) ? `最近完成 ${latestRecurringCompletion(item)}` : '暂无完成记录' }}</td>
                <td>{{ store.getPerson(item.ownerId).name.split(' ')[0] }}</td>
                <td class="mono cell-meta-sm">
                  {{ item.recurrence?.frequency === 'weekly' ? '每周' : '每月' }} · {{ nextTaskOccurrence(item) || '已结束' }}
                </td>
                <td>—</td>
                <td class="mono">{{ getItemHoursDisplay(item.id).primaryText }}</td>
              </tr>
              <tr
                v-for="entry in recurringMeetings"
                :key="`recurring-meeting-${entry.meeting.id}`"
                class="recurring-group-row"
                @click="openRecurringMeeting(entry.meeting, entry.next)"
              >
                <td class="mono">{{ entry.meeting.id }}</td>
                <td class="cell-wrap">
                  <strong>{{ entry.meeting.title }}</strong>
                  <div v-if="entry.meeting.summary" class="row-subtext">{{ entry.meeting.summary }}</div>
                </td>
                <td><span class="pill violet pill-square">周期会议</span></td>
                <td class="cell-meta-sm">{{ entry.meeting.cancelledSeries ? '已结束' : '计划中' }}</td>
                <td>{{ (entry.meeting.attendees ?? []).map((id) => store.getPerson(id).name).join('、') || '—' }}</td>
                <td class="mono cell-meta-sm">{{ entry.next ? `下次 ${entry.next.date}` : '暂无后续安排' }}</td>
                <td>—</td><td>—</td>
              </tr>
            </template>
            <template v-if="displayedRows.length || singleMeetings.length">
              <template v-for="row in displayedRows" :key="row.item.id">
                <tr
                  :class="{ selected: selectedItemId === row.item.id, 'hierarchy-parent': row.hasChildren, 'hierarchy-child': row.depth > 0 }"
                  @click="store.openInspector('item', row.item.id)"
                >
                  <td class="mono cell-id-col">
                    <button
                      type="button"
                      class="icon-btn item-pin"
                      :class="{ 'is-pinned': row.item.pinned }"
                      :aria-label="`${row.item.pinned ? '取消置顶' : '置顶'} ${row.item.id}`"
                      :title="row.item.pinned ? '取消置顶' : '置顶'"
                      @click.stop="store.togglePinWorkItem(row.item.id)"
                    ><Pin :size="13" :fill="row.item.pinned ? 'currentColor' : 'none'" /></button>
                    {{ row.item.id }}
                  </td>
                  <td class="cell-wrap">
                    <div
                      class="tree-title-cell"
                      :style="{ paddingLeft: row.depth > 0 ? `${row.depth * 18}px` : '0px' }"
                    >
                      <span
                        v-if="row.depth > 0"
                        aria-hidden="true"
                        class="tree-connector"
                      />
                      <button
                        v-if="row.hasChildren"
                        type="button"
                        class="icon-btn tree-toggle-btn"
                        :title="collapsedIds.has(row.item.id) ? `展开 ${row.childCount} 个子项` : `折叠 ${row.childCount} 个子项`"
                        :aria-expanded="!collapsedIds.has(row.item.id)"
                        :aria-label="collapsedIds.has(row.item.id) ? '展开子项' : '收起子项'"
                        @click.stop="toggleCollapse(row.item.id)"
                      >
                        <ChevronRight v-if="collapsedIds.has(row.item.id)" :size="12" />
                        <ChevronDown v-else :size="12" />
                      </button>
                      <div class="tree-content">
                        <div class="item-title-line">
                          <span class="item-title-text"><MentionText :text="row.item.titleMentionText || row.item.title" /></span>
                          <span
                            v-if="childProgress.get(row.item.id)"
                            class="pill slate pill-square tabular child-progress-pill"
                          >
                            子项 {{ (childProgress.get(row.item.id)?.total ?? 0) + (childProgress.get(row.item.id)?.recurring ?? 0) }}
                            <template v-if="childProgress.get(row.item.id)?.total"> · 普通项 {{ childProgress.get(row.item.id)?.done }}/{{ childProgress.get(row.item.id)?.total }} 完成</template>
                          </span>
                          <button
                            v-if="row.item.type === '需求'"
                            type="button"
                            class="text-btn add-child-btn"
                            title="在该需求下直接内联新建下级子需求或任务（自动继承项目与合同模块）"
                            @click.stop="openInlineChildCreate(row.item)"
                          >
                            + 子项
                          </button>
                          <button
                            v-else-if="!row.item.recurrence"
                            type="button"
                            class="text-btn promote-req-btn"
                            title="一键将此任务升级为可继续拆解子项的「需求」"
                            @click.stop="promoteTaskToRequirement(row.item)"
                          >
                            转为需求
                          </button>
                        </div>

                        <div class="item-badges-line">
                          <span
                            v-if="row.ancestorBreadcrumb.length > 0"
                            class="pill accent pill-square clickable-pill"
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
                            class="pill violet pill-square tabular clickable-pill"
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
                  <td class="col-nowrap">
                    <span
                      class="pill pill-square"
                      :class="row.item.type === '需求' ? 'violet' : 'slate'"
                    >
                      {{ row.item.recurrence ? '周期任务' : row.item.type }}
                    </span>
                  </td>
                  <td class="col-status" @click.stop>
                    <div v-if="row.item.recurrence" class="cell-muted-sm">
                      {{ latestRecurringCompletion(row.item) ? `最近完成 ${latestRecurringCompletion(row.item)}` : '暂无完成记录' }}
                    </div>
                    <select
                      v-else
                      class="inline-status-select pill"
                      :class="pillTone(store.getStatusMeta(row.item.status).tone)"
                      :value="row.item.status"
                      @change="handleStatusChange(row.item, $event)"
                    >
                      <option v-for="s in PM_STATUSES" :key="s.key" :value="s.key">
                        {{ s.key }}
                      </option>
                    </select>
                  </td>
                  <td class="cell-owner-col">
                    <div class="owner-primary">
                      {{ store.getPerson(row.item.ownerId).name.split(' ')[0] || '—' }}
                    </div>
                    <div
                      v-if="getCoworkerSummary(row.item)"
                      class="owner-coworkers"
                      :title="getCoworkerSummary(row.item)"
                    >
                      {{ getCoworkerSummary(row.item) }}
                    </div>
                  </td>
                  <td class="tabular mono cell-meta-col">
                    <div v-if="row.item.recurrence">
                      {{ row.item.recurrence.frequency === 'weekly' ? '每周' : '每月' }} · 从 {{ row.item.recurrence.startDate }} 开始
                      <div v-if="row.item.recurrence.until" class="row-subtext">截止 {{ row.item.recurrence.until }}</div>
                    </div>
                    <div
                      v-else
                      :class="`tone-${getDueDateDisplay(row.item.dueDate, isActiveItem(row.item)).tone}`"
                    >
                      {{ getDueDateDisplay(row.item.dueDate, isActiveItem(row.item)).text }}
                    </div>
                    <div
                      v-if="!row.item.recurrence && isStrictYmdStr(row.item.nextFollowUpAt)"
                      class="row-subtext"
                    >
                      跟进 {{ row.item.nextFollowUpAt.slice(0, 10) }}
                    </div>
                  </td>
                  <td class="tabular cell-stale-col">
                    <span
                      v-if="isActiveItem(row.item) && getStaleDays(row.item) !== null"
                      :class="{
                        'stale-danger': (getStaleDays(row.item) ?? 0) >= 14,
                        'stale-warn': (getStaleDays(row.item) ?? 0) >= 5 && (getStaleDays(row.item) ?? 0) < 14,
                        'stale-normal': (getStaleDays(row.item) ?? 0) < 5,
                      }"
                    >
                      {{ getStaleDays(row.item) }} 天
                    </span>
                    <span v-else class="text-faint">—</span>
                  </td>
                  <td class="mono tabular cell-meta-col">
                    <div
                      :class="{
                        'hours-bold': Boolean(getItemHoursDisplay(row.item.id).secondaryText),
                        'hours-active': getItemHoursDisplay(row.item.id).hasHours,
                        'text-faint': !getItemHoursDisplay(row.item.id).hasHours,
                      }"
                    >
                      {{ getItemHoursDisplay(row.item.id).primaryText }}
                    </div>
                    <div
                      v-if="getItemHoursDisplay(row.item.id).secondaryText"
                      class="row-subtext"
                    >
                      {{ getItemHoursDisplay(row.item.id).secondaryText }}
                    </div>
                  </td>
                </tr>

                <!-- Inline Child Creation Row -->
                <tr v-if="inlineParentId === row.item.id" class="inline-child-row" @click.stop>
                  <td colspan="8" class="inline-child-cell">
                    <div
                      class="inline-child-form"
                      :style="{ paddingLeft: `${(row.depth + 1) * 18}px` }"
                    >
                      <span class="pill accent pill-square">挂载至 {{ row.item.id }}</span>
                      <select
                        v-model="inlineChildType"
                        class="mini-select inline-child-ctrl"
                        aria-label="子项类型"
                      >
                        <option value="任务">任务</option>
                        <option value="需求">子需求</option>
                      </select>
                      <select
                        v-model="inlineChildOwnerId"
                        class="mini-select inline-child-ctrl inline-child-owner"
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
                        class="mini-input mono tabular inline-child-ctrl inline-child-date"
                        aria-label="子项截止日期（可选）"
                      />
                      <div class="inline-child-editor-wrap">
                        <MentionEditor
                          v-model="inlineChildTitle"
                          compact
                          rows="1"
                          class="mini-input inline-child-editor"
                          :placeholder="`输入「${row.item.title}」的下级子项标题（自动继承项目、合同与功能模块，支持 @人名）...`"
                          @keydown.enter.prevent="submitInlineChildCreate(row.item)"
                          @keydown.esc.prevent="inlineParentId = null"
                        />
                      </div>
                      <button
                        type="button"
                        class="btn-primary btn-sm"
                        :disabled="!inlineChildTitle.trim()"
                        @click="submitInlineChildCreate(row.item)"
                      >
                        创建子项
                      </button>
                      <button
                        type="button"
                        class="btn-ghost btn-sm"
                        @click="inlineParentId = null"
                      >
                        取消
                      </button>
                    </div>
                  </td>
                </tr>
              </template>
              <tr
                v-for="meeting in singleMeetings"
                :key="`meeting-${meeting.id}`"
                class="single-meeting-row"
                @click="store.openMeeting(meeting.id)"
              >
                <td class="mono">{{ meeting.id }}</td>
                <td class="cell-wrap">
                  <strong>{{ meeting.title }}</strong>
                  <div v-if="meeting.summary" class="row-subtext">{{ meeting.summary }}</div>
                  <span v-if="store.getProject(meeting.projectId)" class="pill slate pill-square">{{ store.getProject(meeting.projectId)?.name }}</span>
                </td>
                <td><span class="pill violet pill-square">会议</span></td>
                <td class="cell-meta-sm">
                  {{ !(meeting.candidates ?? []).length ? '暂无行动项' : `${(meeting.candidates ?? []).filter(store.isMeetingCandidateUnresolved).length} 项未关闭` }}
                </td>
                <td>{{ (meeting.attendees ?? []).map((id) => store.getPerson(id).name).join('、') || '—' }}</td>
                <td class="mono cell-meta-sm">{{ meeting.date }}</td>
                <td>—</td><td>—</td>
              </tr>
            </template>
            <tr v-else-if="!recurringGroupCount">
              <td colspan="8" class="empty-table-cell">
                当前筛选条件下暂无需求、任务或会议
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </div>

    <!-- View Mode 2: Personal @Mention Todos -->
    <div v-else class="panel-card">
      <div class="panel-head">
        <div class="mentions-head-hint">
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
              <th class="col-mention-status">处理状态</th>
              <th class="col-nowrap">@人员</th>
              <th class="col-nowrap">来源类型</th>
              <th class="cell-wrap">待办内容</th>
              <th class="col-nowrap">截止日期</th>
              <th class="col-nowrap">关联事项 / 会议与操作</th>
            </tr>
          </thead>
          <tbody>
            <template v-if="filteredMentionTodos.length">
              <tr
                v-for="todo in filteredMentionTodos"
                :key="todo.id"
                class="mention-row"
                :class="{ 'is-done': todo.status === 'done' }"
              >
                <td class="col-nowrap">
                  <button
                    type="button"
                    class="btn-secondary btn-xs"
                    :class="{ 'is-done-btn': todo.status === 'done' }"
                    @click="store.toggleMentionTodo(todo.id)"
                  >
                    <Check :size="11" />
                    <span>{{ todo.status === 'done' ? '已处理' : '待处理' }}</span>
                  </button>
                </td>
                <td class="col-nowrap mention-person-cell">
                  <span>@{{ store.getPerson(todo.personId).name.split(' ')[0] }}</span>
                  <span
                    v-if="store.getPerson(todo.personId).external"
                    class="pill slate pill-square mention-ext-pill"
                  >
                    外部
                  </span>
                </td>
                <td class="col-nowrap">
                  <span class="pill pill-square" :class="getMentionSourceLabel(todo).tone">
                    {{ getMentionSourceLabel(todo).label }}
                  </span>
                </td>
                <td class="cell-wrap">
                  <div :class="{ 'mention-done-text': todo.status === 'done' }">
                    <MentionText :text="todo.text" />
                  </div>
                  <div
                    v-if="store.getProject(todo.projectId)"
                    class="mention-project-row"
                  >
                    <span class="pill slate pill-square">
                      {{ store.getProject(todo.projectId)?.name }}
                    </span>
                    <span v-if="todo.completedAt">完成于 {{ todo.completedAt }}</span>
                  </div>
                </td>
                <td class="mono tabular cell-meta-col">
                  <span
                    :class="`tone-${getDueDateDisplay(todo.dueDate, todo.status === 'pending').tone}`"
                  >
                    {{ getDueDateDisplay(todo.dueDate, todo.status === 'pending').text }}
                  </span>
                </td>
                <td class="col-nowrap">
                  <div class="mention-links-row">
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
                      class="text-btn mention-meeting-btn"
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
                      class="btn-primary btn-xs"
                      @click="store.promoteMentionTodoToTask(todo.id)"
                    >
                      转为正式任务
                    </button>
                  </div>
                </td>
              </tr>
            </template>
            <tr v-else>
              <td colspan="6" class="empty-table-cell">
                当前筛选条件下暂无历史 @待办
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </div>
    <RecurringTaskModal
      v-if="recurringTaskModalOpen"
      :default-project-id="store.activeTab.projectId ?? undefined"
      @close="recurringTaskModalOpen = false"
      @created="onRecurringCreated"
    />
  </div>
</template>

<style scoped>
.accent-icon {
  color: var(--accent);
  flex-shrink: 0;
}

.items-view-tabs {
  margin-left: 4px;
}

.btn-secondary.is-active {
  border-color: var(--accent);
  color: var(--accent);
  background: var(--accent-soft);
}

.btn-secondary.is-danger-active {
  border-color: var(--danger);
  color: var(--danger);
  background: var(--danger-soft);
}

.btn-xs {
  height: 24px;
  padding: 0 8px;
  font-size: 11px;
}

/* Filter bar */
.items-filter-group {
  flex: 1 1 auto;
}

.filter-search-wrap {
  position: relative;
  display: inline-flex;
  align-items: center;
  flex: 1 1 220px;
  min-width: 220px;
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

/* Context Strip (members & time window) */
.items-context-strip {
  margin-bottom: 10px;
  padding: 8px 12px;
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.items-context-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
}

.items-context-group {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}

.items-context-label {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-size: 11.5px;
  font-weight: 600;
  color: var(--text-secondary);
  margin-right: 2px;
}

.member-chip {
  border: 1px solid var(--border-hairline);
  border-radius: var(--radius-sm);
  height: 25px;
  padding: 0 8px;
  font-size: 11.5px;
}

.member-chip.is-active {
  background: var(--accent-soft);
  color: var(--accent);
  border-color: var(--accent);
  font-weight: 600;
}

.member-ext-tag {
  color: var(--text-muted);
}

.items-date-input {
  width: 134px;
  height: 26px;
  font-size: 11.5px;
}

.items-custom-tilde {
  font-size: 11.5px;
  color: var(--text-muted);
}

/* Status & Saved Views Row */
.items-status-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 10px;
  gap: 8px;
  flex-wrap: wrap;
}

.saved-views-group {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}

.saved-view-pill {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  cursor: pointer;
}

.saved-view-remove {
  border: none;
  background: transparent;
  padding: 0;
  color: inherit;
  cursor: pointer;
  line-height: 1;
}

.saved-view-form {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}

.saved-view-input {
  width: 128px;
  height: 24px;
  font-size: 11px;
}

/* Batch Worklog Drawer */
.batch-drawer-close {
  width: 24px;
  height: 24px;
}

.batch-drawer-body {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.batch-drawer-row {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.batch-person-select {
  min-width: 118px;
}

.batch-project-select {
  min-width: 165px;
}

.batch-item-select {
  min-width: 210px;
  max-width: 300px;
}

.batch-hours-wrap {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}

.batch-hours-input {
  width: 92px;
}

.batch-hours-unit {
  font-size: 12px;
  color: var(--text-muted);
}

.batch-note-input {
  flex: 1 1 220px;
  min-width: 220px;
}

.batch-sync-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  font-size: 11.5px;
  color: var(--text-secondary);
}

.batch-sync-check {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  cursor: pointer;
}

.batch-sync-hint {
  color: var(--text-muted);
}

/* Ledger Head & Quick-Create Bar */
.items-ledger-head {
  padding: 9px 12px;
}

.quick-create-bar {
  display: flex;
  flex-direction: column;
  align-items: stretch;
  gap: 8px;
  padding: 10px 12px;
}

.quick-create-meta {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px 8px;
}

.quick-create-main {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
}

.quick-create-ctrl {
  height: 28px;
  font-size: 12px;
}

.quick-create-module {
  min-width: 190px;
  max-width: 260px;
}

.quick-create-project {
  min-width: 140px;
  max-width: 190px;
}

.quick-create-owner {
  min-width: 124px;
  max-width: 160px;
}

.quick-create-date {
  width: 138px;
}

.quick-create-time {
  width: 122px;
}

.quick-create-summary {
  flex: 1 1 200px;
  min-width: 180px;
}

.quick-create-editor-wrap {
  flex: 1 1 280px;
  min-width: 220px;
}

.quick-create-editor-wrap :deep(.inline-add-input) {
  width: 100%;
  min-height: 30px;
  padding: 5px 8px;
  font-size: 12.5px;
  border: 1px solid var(--border-hairline);
  border-radius: var(--radius-sm);
}

.quick-create-editor-wrap :deep(.inline-add-input:focus) {
  border-color: var(--border-focus);
}

.quick-create-submit {
  height: 30px;
  padding: 0 14px;
}

/* Table Columns & Hierarchy Cells */
.col-id {
  width: 78px;
  white-space: nowrap;
}

.col-nowrap {
  white-space: nowrap;
}

.col-status {
  white-space: nowrap;
  min-width: 108px;
}

.col-mention-status {
  width: 82px;
  white-space: nowrap;
}

.cell-id-col {
  font-size: 11.5px;
  color: var(--text-muted);
  white-space: nowrap;
}

.cell-meta-sm {
  font-size: 11.5px;
}

.cell-muted-sm {
  font-size: 11.5px;
  color: var(--text-muted);
}

.row-subtext {
  font-size: 10.5px;
  color: var(--text-muted);
}

.tree-title-cell {
  display: flex;
  align-items: flex-start;
  gap: 4px;
}

.tree-connector {
  display: inline-block;
  width: 10px;
  height: 12px;
  border-left: 1px solid var(--border-strong);
  border-bottom: 1px solid var(--border-strong);
  border-bottom-left-radius: 2px;
  flex-shrink: 0;
  margin-top: 2px;
}

.tree-toggle-btn {
  width: 18px;
  height: 18px;
  flex-shrink: 0;
  margin-top: 1px;
}

.tree-content {
  flex: 1;
  min-width: 0;
}

.item-title-line {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
  margin-bottom: 3px;
}

.item-title-text {
  font-weight: 600;
}

.child-progress-pill {
  font-size: 10px;
  padding: 0 5px;
}

.add-child-btn {
  font-size: 11px;
  padding: 1px 5px;
  border-radius: var(--radius-xs);
  background: var(--accent-soft);
}

.promote-req-btn {
  font-size: 11px;
  color: var(--text-muted);
}

.item-badges-line {
  display: flex;
  align-items: center;
  gap: 5px;
  flex-wrap: wrap;
  font-size: 11px;
  color: var(--text-muted);
}

.clickable-pill {
  cursor: pointer;
}

.cell-owner-col {
  font-size: 12px;
  white-space: nowrap;
}

.owner-primary {
  font-weight: 500;
}

.owner-coworkers {
  font-size: 10.5px;
  color: var(--text-muted);
  max-width: 155px;
  overflow: hidden;
  text-overflow: ellipsis;
}

.cell-meta-col {
  font-size: 11.5px;
  white-space: nowrap;
}

.cell-stale-col {
  font-size: 12px;
  white-space: nowrap;
}

.tone-danger {
  color: var(--danger);
  font-weight: 600;
}

.tone-warn {
  color: var(--warn);
  font-weight: 600;
}

.tone-normal {
  color: var(--text-secondary);
}

.tone-muted,
.text-faint {
  color: var(--text-faint);
}

.stale-danger {
  color: var(--danger);
  font-weight: 650;
}

.stale-warn {
  color: var(--warn);
}

.stale-normal {
  color: var(--text-muted);
}

.hours-bold {
  font-weight: 600;
}

.hours-active {
  color: var(--text-primary);
}

/* Inline Child Row */
.inline-child-row,
.inline-child-row:hover {
  background: var(--bg-surface-2);
  cursor: default;
}

.inline-child-cell {
  padding: 8px 12px;
}

.inline-child-form {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}

.inline-child-ctrl {
  height: 25px;
  font-size: 11.5px;
}

.inline-child-owner {
  max-width: 132px;
}

.inline-child-date {
  width: 128px;
}

.inline-child-editor-wrap {
  flex: 1 1 210px;
  min-width: 210px;
}

.inline-child-editor {
  height: 25px;
  min-height: 25px;
  padding-top: 2px;
  padding-bottom: 2px;
  font-size: 12px;
}

/* Mentions View */
.mentions-head-hint {
  font-size: 11.5px;
  color: var(--text-secondary);
}

.mention-row {
  cursor: default;
}

.mention-row.is-done {
  opacity: 0.68;
}

.btn-secondary.is-done-btn {
  border-color: var(--ok);
  color: var(--ok);
  background: var(--ok-soft);
}

.mention-person-cell {
  font-weight: 550;
}

.mention-ext-pill {
  margin-left: 4px;
  font-size: 10px;
}

.mention-done-text {
  text-decoration: line-through;
  color: var(--text-muted);
}

.mention-project-row {
  margin-top: 3px;
  display: flex;
  align-items: center;
  gap: 5px;
  font-size: 11px;
  color: var(--text-muted);
}

.mention-links-row {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}

.mention-meeting-btn {
  color: var(--text-secondary);
}

.empty-table-cell {
  text-align: center;
  padding: 28px;
  color: var(--text-muted);
}

.recurring-group-heading td {
  background: var(--bg-shell);
  padding: 6px 10px;
}

.recurring-group-heading .text-btn {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-weight: 600;
  color: var(--text-primary);
}

.recurring-group-row td {
  background: var(--bg-surface-2);
}

.single-meeting-row td:first-child {
  border-left: 2px solid var(--violet);
}

.hierarchy-parent:not(.selected) { background: var(--bg-surface-2); }
.hierarchy-child:not(.selected) td:first-child { border-left: 2px solid var(--border-hairline); }
.item-pin { width: 19px; height: 19px; vertical-align: middle; color: var(--text-muted); opacity: .45; }
.item-pin.is-pinned { opacity: 1; color: var(--accent); }
.item-pin:hover, .item-pin:focus-visible { opacity: 1; }
</style>
