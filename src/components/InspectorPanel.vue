<script setup lang="ts">
import { computed, onUnmounted, ref, watch } from 'vue';
import MentionEditor from '@/components/MentionEditor.vue';
import MentionText from '@/components/MentionText.vue';
import RecurringOccurrenceInput from '@/components/RecurringOccurrenceInput.vue';
import { FolderOpen, Paperclip, Pencil, Plus } from 'lucide-vue-next';
import { PM_STATUSES } from '@/data/seed';
import { daysBetween, usePmBookStore } from '@/stores/pmbook';
import { resolveContractNavigation } from '@/utils/contracts';
import { clearFormDraft, loadFormDraft, saveFormDraft, type ItemDraftRecovery } from '@/utils/drafts';
import { isPlannedWorklog } from '@/utils/itemActivity';
import { getRecurringTaskOccurrences, isRecurringTaskEnded } from '@/utils/recurringTasks';
import { formatRecurringCompletion, recurringCompletionParts, recurringCompletionTimestamp } from '@/utils/recurringCompletion';
import {
  canSetWorkItemParent,
  computeExpectedWorkItemRelativeDir,
  flattenHierarchyTree,
  getDirectChildItems,
  normalizeBoundFolderPath,
  resolveItemAttribution,
  type RollupBucket,
} from '@/utils/hierarchyRollup';
import { formatLocalDate, isDateInWeek, parseLocalDate } from '@/utils/week';
import type {
  ActivityEntry,
  AssignmentStatus,
  CanonicalWorkItemType,
  Contract,
  ContractModule,
  ContractScope,
  InspectorState,
  LocalFileRef,
  MentionTodo,
  Person,
  Project,
  SourceRef,
  WorkItem,
  WorkItemAssignment,
  WorkItemStatus,
  Worklog,
} from '@/types/pmbook';

type DesktopFileBridge = NonNullable<Window['desktop']> & {
  openLocalPath?: (targetPath: string) => Promise<string | void> | void;
  revealLocalPath?: (targetPath: string) => Promise<void> | void;
  getPathForFile?: (file: File) => string;
};

interface ProgressComposerDraft {
  text: string;
  hoursInput: string;
  attachmentIds: string[];
  recurringOccurrenceDate?: string;
}

interface RecurringCompletionEdit {
  completedAt: string;
  completedTime: string;
  note: string;
}

interface RecurringEditorDraft {
  rule?: { frequency: 'weekly' | 'monthly'; startDate: string; until: string; showOnCalendar: boolean };
  selectedCompletionDate?: string;
  completions?: Record<string, RecurringCompletionEdit>;
  // A single completion was used by an earlier local draft format.
  completion?: { occurrenceDate: string; completedAt: string; completedTime: string; note: string };
}

const store = usePmBookStore();
const progressDraft = ref('');
const hoursInput = ref<string>('');
const isResizing = ref(false);
const stagedAttachmentIds = ref<string[]>([]);
const fileImportMode = ref<'copy' | 'reference'>('copy');
const isComposerDragOver = ref(false);

const dueDateDraft = ref('');
const riskNoteDraft = ref('');
const childTypeDraft = ref<CanonicalWorkItemType>('任务');
const childTitleDraft = ref('');
const pendingDirMigration = ref<{ itemId: string; oldDir: string; newDir: string } | null>(null);
const dismissedDirMigrationKey = ref<string | null>(null);
const editingManualDir = ref(false);
const manualDirDraft = ref('');
const migratingDir = ref(false);
const recurringFrequencyDraft = ref<'weekly' | 'monthly'>('weekly');
const recurringStartDraft = ref('');
const recurringUntilDraft = ref('');
const recurringShowOnCalendarDraft = ref(false);
const recurringCompletionDate = ref('');
const recurringCompletedAt = ref('');
const recurringCompletedTime = ref('');
const recurringCompletionNote = ref('');
const recurringCompletionDrafts = ref<Record<string, RecurringCompletionEdit>>({});
const progressOccurrenceDate = ref('');
type WorkItemDeletePreview = NonNullable<Awaited<ReturnType<typeof store.prepareWorkItemDeletion>>>;
const deleteItemPreview = ref<WorkItemDeletePreview | null>(null);
const deleteItemChildren = ref(false);
const deleteItemWorklogs = ref(false);
const deletingItem = ref(false);

async function openDeleteItemDialog(): Promise<void> {
  const itemId = activeItem.value?.id;
  if (!itemId || deletingItem.value) return;
  deletingItem.value = true;
  try {
    const preview = await store.prepareWorkItemDeletion(itemId);
    if (!preview || activeItem.value?.id !== itemId) return;
    deleteItemChildren.value = false;
    deleteItemWorklogs.value = false;
    deleteItemPreview.value = preview;
  } finally {
    deletingItem.value = false;
  }
}

async function confirmDeleteItem(): Promise<void> {
  const preview = deleteItemPreview.value;
  if (!preview || deletingItem.value) return;
  deletingItem.value = true;
  try {
    const ok = await store.deleteWorkItem(preview, {
      deleteChildren: deleteItemChildren.value,
      deleteWorklogs: deleteItemWorklogs.value,
    });
    if (ok) deleteItemPreview.value = null;
  } finally {
    deletingItem.value = false;
  }
}

const ASSIGNMENT_STATUSES: AssignmentStatus[] = ['未开始', '进行中', '待反馈', '已阻塞', '已完成'];
const SOURCE_TYPES: SourceRef['type'][] = ['手工记录', '客户反馈', '会议原文', '合同条款', '本地文件'];
const titleDraft = ref('');
const summaryDraft = ref('');
const plannedAtDraft = ref('');
const nextFollowUpAtDraft = ref('');
const fileToLink = ref('');
const itemToLinkForFile = ref('');
const participantToAdd = ref('');
const relatedProjectToAdd = ref('');
const asgPersonId = ref('U-ME');
const asgTaskDraft = ref('');
const asgDueDateDraft = ref('');
const devStageDraft = ref('');
const raisedPrecisionDraft = ref<WorkItem['raisedPrecision']>('day');
const raisedAtDraft = ref('');
const scheduleStartDraft = ref('');
const scheduleEndDraft = ref('');
const waitingOnDraft = ref('');
const nextActionDraft = ref('');
const reviewAtDraft = ref('');
const estimatedHoursDraft = ref('');
const linkedItemToAdd = ref('');
const addingSource = ref(false);
const sourceTypeDraft = ref<SourceRef['type']>('手工记录');
const sourceRefIdDraft = ref('');
const sourceLabelDraft = ref('');
const sourceQuoteDraft = ref('');
const editingSourceIdx = ref<number | null>(null);
const editSourceType = ref<SourceRef['type']>('手工记录');
const editSourceRefId = ref('');
const editSourceLabel = ref('');
const editSourceQuote = ref('');

const desktopBridge = computed(() => window.desktop as DesktopFileBridge | undefined);

const activeItem = computed<WorkItem | null>(() => {
  if (store.inspector?.type !== 'item') return null;
  return store.workItems.find((w) => w.id === store.inspector?.id) ?? null;
});
watch([() => activeItem.value?.id, () => store.isSampleMode], () => {
  deleteItemPreview.value = null;
});
const itemDraftRecoveries = ref<ItemDraftRecovery[]>([]);
watch([() => activeItem.value, () => store.isSampleMode], () => {
  const id = activeItem.value?.id;
  const saved = id ? loadFormDraft<ItemDraftRecovery[]>(`item-draft-recovery:${id}`) : null;
  itemDraftRecoveries.value = Array.isArray(saved) ? saved : [];
}, { immediate: true, flush: 'sync' });

function describeRecoveredItemDraft(entry: ItemDraftRecovery): string {
  if (!entry.payload || typeof entry.payload !== 'object') return String(entry.payload ?? '');
  const value = entry.payload as Record<string, unknown>;
  if (entry.kind === 'progress') {
    const attachmentIds = Array.isArray(value.attachmentIds) ? value.attachmentIds.join('、') : '';
    return [`推进内容：${String(value.text ?? '')}`, `工时：${String(value.hoursInput ?? '')}`,
      ...(attachmentIds ? [`附件：${attachmentIds}`] : [])].join('\n');
  }
  if (entry.kind === 'recurring') {
    const lines: string[] = [];
    if (value.rule && typeof value.rule === 'object') {
      const rule = value.rule as Record<string, unknown>;
      lines.push(`周期：${rule.frequency === 'monthly' ? '每月' : '每周'}，首次 ${String(rule.startDate ?? '')}，结束 ${String(rule.until ?? '未设置')}`);
    }
    const completions = value.completions && typeof value.completions === 'object'
      ? Object.entries(value.completions as Record<string, unknown>) : [];
    if (value.completion && typeof value.completion === 'object') {
      const old = value.completion as Record<string, unknown>;
      completions.push([String(old.occurrenceDate ?? ''), old]);
    }
    for (const [date, raw] of completions) {
      if (!raw || typeof raw !== 'object') continue;
      const completion = raw as Record<string, unknown>;
      lines.push(`${date || '未选期次'}：${String(completion.completedAt ?? '')} ${String(completion.completedTime ?? '')} ${String(completion.note ?? '')}`);
    }
    return lines.join('\n') || '（空草稿）';
  }
  return JSON.stringify(entry.payload, null, 2);
}

let isRestoringRecurringDraft = false;
function recurringDraftKey(itemId: string): string { return `item-recurring-editor:${itemId}`; }
function completionEdit(): RecurringCompletionEdit {
  return { completedAt: recurringCompletedAt.value, completedTime: recurringCompletedTime.value, note: recurringCompletionNote.value };
}
function defaultCompletionEdit(date: string): RecurringCompletionEdit {
  const existing = date ? activeItem.value?.recurringCompletions?.find((entry) => entry.occurrenceDate === date) : undefined;
  const parts = existing ? recurringCompletionParts(existing.completedAt) : { date: store.currentDate, time: '' };
  return { completedAt: parts.date, completedTime: parts.time, note: existing?.note ?? '' };
}
function captureCompletionEdit(date: string): void {
  const current = completionEdit();
  const baseline = defaultCompletionEdit(date);
  const next = { ...recurringCompletionDrafts.value };
  if (current.completedAt === baseline.completedAt && current.completedTime === baseline.completedTime && current.note === baseline.note) {
    delete next[date];
  } else {
    next[date] = current;
  }
  recurringCompletionDrafts.value = next;
}
const recurringCompletionDraftDates = computed(() => Object.keys(recurringCompletionDrafts.value).sort((a, b) => b.localeCompare(a)));

function persistRecurringEditorDraft(): void {
  if (isRestoringRecurringDraft) return;
  const item = activeItem.value;
  if (!item?.recurrence) return;
  const rule = item.recurrence;
  const draft: RecurringEditorDraft = {};
  if (recurringFrequencyDraft.value !== rule.frequency || recurringStartDraft.value !== rule.startDate ||
      recurringUntilDraft.value !== (rule.until ?? '') || recurringShowOnCalendarDraft.value !== Boolean(rule.showOnCalendar)) {
    draft.rule = { frequency: recurringFrequencyDraft.value, startDate: recurringStartDraft.value,
      until: recurringUntilDraft.value, showOnCalendar: recurringShowOnCalendarDraft.value };
  }
  if (recurringCompletionDraftDates.value.length) {
    draft.completions = { ...recurringCompletionDrafts.value };
    draft.selectedCompletionDate = recurringCompletionDate.value;
  }
  const key = recurringDraftKey(item.id);
  if (draft.rule || draft.completions) saveFormDraft(key, draft);
  else if (loadFormDraft(key)) clearFormDraft(key);
}

watch([() => activeItem.value, () => store.isSampleMode], () => {
  isRestoringRecurringDraft = true;
  try {
    const item = activeItem.value;
    const rule = item?.recurrence;
    const draft = item && rule ? loadFormDraft<RecurringEditorDraft>(recurringDraftKey(item.id)) : null;
    recurringFrequencyDraft.value = draft?.rule?.frequency ?? rule?.frequency ?? 'weekly';
    recurringStartDraft.value = draft?.rule?.startDate ?? rule?.startDate ?? '';
    recurringUntilDraft.value = draft?.rule?.until ?? rule?.until ?? '';
    recurringShowOnCalendarDraft.value = draft?.rule?.showOnCalendar ?? Boolean(rule?.showOnCalendar);
    const completions: Record<string, RecurringCompletionEdit> = {};
    for (const [date, value] of Object.entries(draft?.completions ?? {})) {
      if ((date === '' || /^\d{4}-\d{2}-\d{2}$/.test(date)) && value && typeof value.completedAt === 'string' &&
          typeof value.completedTime === 'string' && typeof value.note === 'string') completions[date] = value;
    }
    if (draft?.completion && !completions[draft.completion.occurrenceDate]) {
      completions[draft.completion.occurrenceDate] = { completedAt: draft.completion.completedAt,
        completedTime: draft.completion.completedTime, note: draft.completion.note };
    }
    recurringCompletionDrafts.value = completions;
    recurringCompletionDate.value = draft?.selectedCompletionDate ?? draft?.completion?.occurrenceDate ?? '';
    const completion = completions[recurringCompletionDate.value] ?? defaultCompletionEdit(recurringCompletionDate.value);
    recurringCompletedAt.value = completion.completedAt;
    recurringCompletedTime.value = completion.completedTime;
    recurringCompletionNote.value = completion.note;
  } finally {
    isRestoringRecurringDraft = false;
  }
}, { immediate: true, flush: 'sync' });

// A refresh may replace the same rule while its editor is open. Only update
// fields that have no local draft; never overwrite a user's in-progress edits.
watch(() => activeItem.value?.recurrence, (rule) => {
  const item = activeItem.value;
  if (isRestoringRecurringDraft || !item || !rule || loadFormDraft<RecurringEditorDraft>(recurringDraftKey(item.id))?.rule) return;
  isRestoringRecurringDraft = true;
  try {
    recurringFrequencyDraft.value = rule.frequency;
    recurringStartDraft.value = rule.startDate;
    recurringUntilDraft.value = rule.until ?? '';
    recurringShowOnCalendarDraft.value = Boolean(rule.showOnCalendar);
  } finally { isRestoringRecurringDraft = false; }
}, { deep: true, flush: 'sync' });

watch([recurringFrequencyDraft, recurringStartDraft, recurringUntilDraft, recurringShowOnCalendarDraft],
  persistRecurringEditorDraft, { flush: 'sync' });

watch([recurringCompletedAt, recurringCompletedTime, recurringCompletionNote], () => {
  if (isRestoringRecurringDraft || !activeItem.value?.recurrence) return;
  captureCompletionEdit(recurringCompletionDate.value);
  persistRecurringEditorDraft();
}, { flush: 'sync' });

const recurringRecentOccurrences = computed(() => {
  const item = activeItem.value;
  const rule = item?.recurrence;
  if (!item || !rule) return [];
  const anchor = rule.until && rule.until < store.currentDate ? rule.until : store.currentDate;
  const dt = parseLocalDate(anchor);
  const from = dt ? formatLocalDate(new Date(dt.getFullYear(), dt.getMonth(), dt.getDate() - 120)) : anchor;
  const dates = new Set(getRecurringTaskOccurrences(rule, from, anchor));
  for (const completion of item.recurringCompletions ?? []) dates.add(completion.occurrenceDate);
  for (const log of store.worklogs) if (log.itemId === item.id && log.recurringOccurrenceDate) dates.add(log.recurringOccurrenceDate);
  return [...dates].sort((a, b) => b.localeCompare(a)).slice(0, 8).map((date) => ({
    date, completion: (item.recurringCompletions ?? []).find((entry) => entry.occurrenceDate === date),
  }));
});
const recurringLastCompletion = computed(() => [...(activeItem.value?.recurringCompletions ?? [])]
  .sort((a, b) => recurringCompletionTimestamp(b.completedAt) - recurringCompletionTimestamp(a.completedAt))[0]);

watch(recurringCompletionDate, (date, previousDate) => {
  if (isRestoringRecurringDraft) return;
  captureCompletionEdit(previousDate);
  const next = { ...recurringCompletionDrafts.value };
  // If the user typed before choosing a period, carry that work into the
  // selected period unless it already has a separate draft of its own.
  if (previousDate === '' && date && next[''] && !next[date]) {
    const unselected = next[''];
    const emptyBaseline = defaultCompletionEdit('');
    const selectedBaseline = defaultCompletionEdit(date);
    next[date] = {
      completedAt: unselected.completedAt !== emptyBaseline.completedAt ? unselected.completedAt : selectedBaseline.completedAt,
      completedTime: unselected.completedTime !== emptyBaseline.completedTime ? unselected.completedTime : selectedBaseline.completedTime,
      note: unselected.note !== emptyBaseline.note ? unselected.note : selectedBaseline.note,
    };
    delete next[''];
    recurringCompletionDrafts.value = next;
  }
  const completion = next[date] ?? defaultCompletionEdit(date);
  isRestoringRecurringDraft = true;
  try {
    recurringCompletedAt.value = completion.completedAt;
    recurringCompletedTime.value = completion.completedTime;
    recurringCompletionNote.value = completion.note;
  } finally { isRestoringRecurringDraft = false; }
  persistRecurringEditorDraft();
}, { flush: 'sync' });

function saveRecurringRule(): void {
  const item = activeItem.value;
  if (!item?.recurrence) return;
  const saved = store.updateRecurringTask(item.id, {
    frequency: recurringFrequencyDraft.value, startDate: recurringStartDraft.value,
    until: recurringUntilDraft.value || undefined, showOnCalendar: recurringShowOnCalendarDraft.value,
  });
  if (saved) persistRecurringEditorDraft();
}

function saveRecurringCompletion(): void {
  const item = activeItem.value;
  if (!item?.recurrence || !recurringCompletionDate.value) {
    store.pushToast('请选择要记录的任务期次', 'warn');
    return;
  }
  if (!recurringCompletedAt.value) {
    store.pushToast('请填写实际完成日期', 'warn');
    return;
  }
  const existing = item.recurringCompletions?.find((entry) => entry.occurrenceDate === recurringCompletionDate.value);
  const existingParts = existing ? recurringCompletionParts(existing.completedAt) : null;
  const actual = existing && existingParts?.date === recurringCompletedAt.value && existingParts.time === recurringCompletedTime.value
    ? existing.completedAt
    : `${recurringCompletedAt.value}${recurringCompletedTime.value ? `T${recurringCompletedTime.value}` : ''}`;
  if (store.recordRecurringCompletion(item.id, recurringCompletionDate.value, actual, recurringCompletionNote.value)) {
    const remaining = { ...recurringCompletionDrafts.value };
    delete remaining[recurringCompletionDate.value];
    recurringCompletionDrafts.value = remaining;
    persistRecurringEditorDraft();
    store.pushToast('已保存周期任务完成记录', 'success');
  }
}

const activePerson = computed<Person | null>(() => {
  if (store.inspector?.type !== 'person') return null;
  return store.people.find((p) => p.id === store.inspector?.id) ?? null;
});

const activeFile = computed<LocalFileRef | null>(() => {
  if (store.inspector?.type !== 'file') return null;
  return store.files.find((f) => f.id === store.inspector?.id) ?? null;
});

const itemProject = computed<Project | null>(() =>
  activeItem.value ? store.getProject(activeItem.value.projectId) : null
);

const itemRelatedProjects = computed<Project[]>(() => {
  if (!activeItem.value) return [];
  return activeItem.value.relatedProjectIds
    .map((pid) => store.getProject(pid))
    .filter((p): p is Project => p !== null);
});

const itemOwner = computed<Person | null>(() =>
  activeItem.value ? store.getPerson(activeItem.value.ownerId) : null
);

const itemIsActive = computed<boolean>(() => {
  if (!activeItem.value) return false;
  return activeItem.value.status !== '已完成' && activeItem.value.status !== '已终止';
});

const itemAgeDays = computed<number | null>(() => {
  const item = activeItem.value;
  if (!item || item.raisedPrecision === 'unknown') return null;
  return daysBetween(item.raisedAt, store.currentDate);
});

const itemEffectiveLastMovedAt = computed<string>(() =>
  activeItem.value ? store.getItemEffectiveLastMovedAt(activeItem.value, store.currentDate) : ''
);

const itemStaleDays = computed<number | null>(() =>
  activeItem.value ? store.getItemStaleDays(activeItem.value, store.currentDate) : null
);

const itemDoneActionCount = computed<number>(() =>
  activeItem.value ? activeItem.value.actions.filter((a) => a.done).length : 0
);

const itemLinkedFiles = computed<LocalFileRef[]>(() => {
  const item = activeItem.value;
  if (!item) return [];
  return store.files.filter(
    (f) => item.fileIds.includes(f.id) || f.linkedItems.includes(item.id)
  );
});

const itemWorklogs = computed<Worklog[]>(() => {
  const item = activeItem.value;
  if (!item) return [];
  return store.worklogs.filter((l) => l.itemId === item.id);
});

const itemTotalHours = computed<number>(() =>
  itemWorklogs.value.reduce((sum, l) => sum + (l.hours ?? 0), 0)
);

const itemRollupBucket = computed<RollupBucket>(() => {
  const item = activeItem.value;
  if (!item) {
    return { directHours: 0, descendantHours: 0, cumulativeHours: 0, directLogCount: 0 };
  }
  return (
    store.workspaceRollup.byItemId.get(item.id) ?? {
      directHours: itemTotalHours.value,
      descendantHours: 0,
      cumulativeHours: itemTotalHours.value,
      directLogCount: itemWorklogs.value.length,
    }
  );
});

const itemMentionTodos = computed<MentionTodo[]>(() => {
  const item = activeItem.value;
  if (!item) return [];
  return store.mentionTodos.filter((t) => t.targetItemId === item.id);
});

const personMentionTodos = computed<MentionTodo[]>(() => {
  const person = activePerson.value;
  if (!person) return [];
  return store.mentionTodos.filter((t) => t.personId === person.id);
});

const stagedAttachments = computed<LocalFileRef[]>(() =>
  stagedAttachmentIds.value
    .map((id) => store.files.find((f) => f.id === id))
    .filter((f): f is LocalFileRef => Boolean(f))
);

const activeParentItem = computed<WorkItem | null>(() => {
  const pid = activeItem.value?.parentId;
  if (!pid) return null;
  return store.workItems.find((w) => w.id === pid) ?? null;
});

const directChildItems = computed<WorkItem[]>(() => {
  const item = activeItem.value;
  if (!item) return [];
  return getDirectChildItems(store.workItems, item.id);
});

const parentRequirementOptions = computed<Array<{ id: string; label: string }>>(() => {
  const item = activeItem.value;
  if (!item) return [];
  const relatedSet = new Set(item.relatedProjectIds ?? []);
  const eligible = store.workItems.filter((cand) => {
    if (cand.type !== '需求') return false;
    if (!canSetWorkItemParent(store.workItems, item.id, cand.id).ok) return false;
    if (cand.id === item.parentId) return true;
    if (!item.projectId) return true;
    return cand.projectId === item.projectId || relatedSet.has(cand.projectId) || !cand.projectId;
  });
  const flat = flattenHierarchyTree(eligible, (w) => w.title);
  return flat.map((entry) => ({
    id: entry.node.id,
    label: `${'\u00A0\u00A0'.repeat(entry.depth)}${entry.depth > 0 ? '└ ' : ''}${entry.node.id} · ${entry.node.title}`,
  }));
});

const availableProjectContracts = computed<Contract[]>(() => {
  const item = activeItem.value;
  if (!item) return [];
  const relatedSet = new Set(item.relatedProjectIds ?? []);
  return store.contracts.filter((c) => {
    if (c.id === item.contractId) return true;
    if (!item.projectId) return true;
    return c.projectId === item.projectId || relatedSet.has(c.projectId);
  });
});

const contractModuleSelectGroups = computed<
  Array<{
    contractId: string;
    contractLabel: string;
    modules: Array<{ value: string; label: string }>;
  }>
>(() => {
  return availableProjectContracts.value.map((ct) => {
    const flat = flattenHierarchyTree<ContractModule>(
      ct.modules ?? [],
      (m) => (m.code ? `${m.code} ${m.name}` : m.name)
    );
    return {
      contractId: ct.id,
      contractLabel: ct.code ? `${ct.code} · ${ct.name}` : ct.name,
      modules: flat.map((n) => ({
        value: `${ct.id}\u0000${n.node.id}`,
        label: `${'\u00A0\u00A0'.repeat(n.depth)}${n.depth > 0 ? '└ ' : ''}${n.node.code ? `${n.node.code} ` : ''}${n.node.name} (${n.node.scope === 'out' ? '合同外' : '合同内'})`,
      })),
    };
  });
});

const selectedContractModuleKey = computed<string>(() => {
  const item = activeItem.value;
  if (!item) return '';
  if (item.attributionMode === 'unassigned') return '';
  if (!item.contractModuleId && !item.contractId && item.parentId) {
    return '__INHERIT__';
  }
  if (item.contractModuleId) {
    const ctId =
      item.contractId ||
      store.contracts.find((c) => (c.modules ?? []).some((m) => m.id === item.contractModuleId))?.id ||
      '';
    return ctId ? `${ctId}\u0000${item.contractModuleId}` : '';
  }
  if (item.contractId) return `${item.contractId}\u0000`;
  return '';
});

const itemEffectiveContractScope = computed<ContractScope>(() => {
  const item = activeItem.value;
  if (!item) return 'out';
  const itemById = new Map<string, WorkItem>(store.workItems.map((w) => [w.id, w]));
  return resolveItemAttribution(item, itemById, store.contracts).contractScope;
});

const itemExpectedDir = computed<string>(() =>
  activeItem.value ? store.getWorkItemExpectedDir(activeItem.value.id) : ''
);

const itemParticipants = computed<Person[]>(() => {
  const ids = activeItem.value?.participantIds ?? [];
  return ids.map((pid) => store.getPerson(pid));
});

const externalActivePeople = computed<Person[]>(() =>
  store.activePeople.filter((p) => p.external)
);

const availableInternalParticipants = computed<Person[]>(() => {
  const existing = new Set(activeItem.value?.participantIds ?? []);
  return store.internalActivePeople.filter((p) => !existing.has(p.id));
});

const availableExternalParticipants = computed<Person[]>(() => {
  const existing = new Set(activeItem.value?.participantIds ?? []);
  return externalActivePeople.value.filter((p) => !existing.has(p.id));
});

const itemAssignments = computed<WorkItemAssignment[]>(() => activeItem.value?.assignments ?? []);

const availableRelatedProjects = computed<Project[]>(() => {
  const item = activeItem.value;
  if (!item) return [];
  const excluded = new Set([item.projectId, ...item.relatedProjectIds]);
  return store.activeProjects.filter((p) => !excluded.has(p.id));
});

const itemProjectOptions = computed<Project[]>(() => {
  const active = store.activeProjects;
  const cur = itemProject.value;
  if (!cur || active.some((p) => p.id === cur.id)) return active;
  return [cur, ...active];
});

const availableFilesToLinkForItem = computed<LocalFileRef[]>(() => {
  const item = activeItem.value;
  if (!item) return [];
  const linkedSet = new Set(itemLinkedFiles.value.map((f) => f.id));
  return store.files
    .filter((f) => !linkedSet.has(f.id))
    .sort((a, b) => {
      const aSame = a.projectId === item.projectId ? 2 : item.relatedProjectIds.includes(a.projectId) ? 1 : 0;
      const bSame = b.projectId === item.projectId ? 2 : item.relatedProjectIds.includes(b.projectId) ? 1 : 0;
      if (bSame !== aSame) return bSame - aSame;
      return String(a.name || '').localeCompare(String(b.name || ''));
    });
});

watch(
  () => [
    activeItem.value?.id,
    activeItem.value?.title,
    activeItem.value?.titleMentionText,
    activeItem.value?.summary,
    activeItem.value?.plannedAt,
    activeItem.value?.nextFollowUpAt,
  ],
  () => {
    titleDraft.value = activeItem.value?.titleMentionText ?? activeItem.value?.title ?? '';
    summaryDraft.value = activeItem.value?.summary ?? '';
    plannedAtDraft.value = activeItem.value?.plannedAt ?? '';
    nextFollowUpAtDraft.value = activeItem.value?.nextFollowUpAt ?? '';
  },
  { immediate: true }
);

watch(
  () => [activeItem.value?.id, activeItem.value?.devStage, activeItem.value?.ownerId],
  () => {
    devStageDraft.value = activeItem.value?.devStage ?? '';
    const owner = activeItem.value?.ownerId ? store.getPerson(activeItem.value.ownerId) : null;
    asgPersonId.value =
      owner && !owner.archived
        ? owner.id
        : store.internalActivePeople[0]?.id || store.activePeople[0]?.id || 'U-ME';
    participantToAdd.value = '';
    relatedProjectToAdd.value = '';
    fileToLink.value = '';
  },
  { immediate: true }
);

watch(
  () => [activeItem.value?.id, activeItem.value?.raisedAt, activeItem.value?.raisedPrecision],
  () => {
    const prec = activeItem.value?.raisedPrecision ?? 'day';
    const raw = activeItem.value?.raisedAt ?? '';
    raisedPrecisionDraft.value = prec;
    if (prec === 'month') {
      const m = raw.match(/^(\d{4}-\d{2})/);
      raisedAtDraft.value = m ? m[1] : '';
    } else {
      raisedAtDraft.value = raw;
    }
  },
  { immediate: true }
);

watch(
  () => [
    activeItem.value?.id,
    activeItem.value?.startDate,
    activeItem.value?.endDate,
    activeItem.value?.waitingOn,
    activeItem.value?.nextAction,
    activeItem.value?.reviewAt,
    activeItem.value?.estimatedHours,
  ],
  () => {
    scheduleStartDraft.value = activeItem.value?.startDate ?? '';
    scheduleEndDraft.value = activeItem.value?.endDate ?? '';
    waitingOnDraft.value = activeItem.value?.waitingOn ?? '';
    nextActionDraft.value = activeItem.value?.nextAction ?? '';
    reviewAtDraft.value = activeItem.value?.reviewAt ?? '';
    estimatedHoursDraft.value =
      activeItem.value?.estimatedHours !== null && activeItem.value?.estimatedHours !== undefined
        ? String(activeItem.value.estimatedHours)
        : '';
    linkedItemToAdd.value = '';
  },
  { immediate: true }
);

watch(
  () => [activeItem.value?.id, activeItem.value?.dueDate, activeItem.value?.plannedAt, activeItem.value?.riskNote],
  () => {
    dueDateDraft.value = activeItem.value?.dueDate ?? activeItem.value?.plannedAt ?? '';
    riskNoteDraft.value = activeItem.value?.riskNote ?? '';
  },
  { immediate: true }
);

let isRestoringProgressDraft = false;

function persistProgressDraftForItem(itemId: string): void {
  const text = progressDraft.value;
  const hrs = String(hoursInput.value ?? '');
  const attachmentIds = [...stagedAttachmentIds.value];
  const hasHours = hrs.trim() !== '' && hrs.trim() !== '0';
  if (text.length > 0 || hasHours || attachmentIds.length > 0) {
    saveFormDraft<ProgressComposerDraft>(`item-progress:${itemId}`, {
      text,
      hoursInput: hrs,
      attachmentIds,
      recurringOccurrenceDate: progressOccurrenceDate.value,
    });
  } else {
    clearFormDraft(`item-progress:${itemId}`);
  }
}

watch(
  [() => activeItem.value?.id, () => store.isSampleMode],
  ([newId]) => {
    isRestoringProgressDraft = true;
    try {
      if (newId) {
        const draft = loadFormDraft<Partial<ProgressComposerDraft>>(`item-progress:${newId}`);
        if (draft) {
          const validFileIds = new Set(store.files.map((f) => f.id));
          progressDraft.value = typeof draft.text === 'string' ? draft.text : '';
          hoursInput.value =
            draft.hoursInput !== undefined && draft.hoursInput !== null ? String(draft.hoursInput) : '';
          stagedAttachmentIds.value = Array.isArray(draft.attachmentIds)
            ? draft.attachmentIds.filter((id): id is string => typeof id === 'string' && validFileIds.has(id))
            : [];
          progressOccurrenceDate.value = typeof draft.recurringOccurrenceDate === 'string' ? draft.recurringOccurrenceDate : '';
        } else {
          progressDraft.value = '';
          hoursInput.value = '';
          stagedAttachmentIds.value = [];
          progressOccurrenceDate.value = '';
        }
      } else {
        progressDraft.value = '';
        hoursInput.value = '';
        stagedAttachmentIds.value = [];
        progressOccurrenceDate.value = '';
      }
      pendingDirMigration.value = null;
      dismissedDirMigrationKey.value = null;
      childTitleDraft.value = '';
      editingManualDir.value = false;
      manualDirDraft.value = '';
    } finally {
      isRestoringProgressDraft = false;
    }
  },
  { immediate: true, flush: 'sync' }
);

function getAutoDirMigrationCandidate(
  item: WorkItem | null
): { itemId: string; oldDir: string; newDir: string } | null {
  if (!item || !item.boundFolderPath || !item.boundFolderPath.trim()) return null;
  const rawBound = item.boundFolderPath.trim();
  const isAbs = /^(?:[A-Za-z]:[\\/]|\/|\\\\|\/\/)/.test(rawBound);
  const normOld = normalizeBoundFolderPath(rawBound);
  if (!normOld) return null;

  if (isAbs) {
    const projectRoot = store.getProject(item.projectId)?.rootPath?.trim() || '';
    if (!projectRoot || !normOld.includes('/04 工作记录/')) return null;
    const normRoot = normalizeBoundFolderPath(projectRoot);
    if (!normRoot) return null;
    const rootPrefix = normRoot.endsWith('/') ? normRoot : `${normRoot}/`;
    if (normOld === normRoot || normOld.startsWith(rootPrefix)) return null;
  }

  const itemById = new Map<string, WorkItem>(store.workItems.map((w) => [w.id, w]));
  const ruleDir = computeExpectedWorkItemRelativeDir(
    { ...item, boundFolderPath: undefined },
    itemById,
    store.contracts
  );
  if (!ruleDir || ruleDir === normOld) return null;
  return { itemId: item.id, oldDir: normOld, newDir: ruleDir };
}

watch(
  () => getAutoDirMigrationCandidate(activeItem.value),
  (candidate) => {
    if (!candidate) {
      pendingDirMigration.value = null;
      return;
    }
    const key = `${candidate.itemId}::${candidate.oldDir}->${candidate.newDir}`;
    if (dismissedDirMigrationKey.value === key) return;
    pendingDirMigration.value = candidate;
  },
  { immediate: true, flush: 'sync' }
);

watch(
  [progressDraft, hoursInput, stagedAttachmentIds, progressOccurrenceDate],
  () => {
    if (isRestoringProgressDraft) return;
    const itemId = activeItem.value?.id;
    if (!itemId) return;
    persistProgressDraftForItem(itemId);
  },
  { deep: true, flush: 'sync' }
);

const personMemberships = computed(() => {
  const person = activePerson.value;
  if (!person) return [];
  return store.projects
    .map((proj) => {
      const member = proj.members.find((m) => m.personId === person.id);
      return member ? { project: proj, role: member.role, since: member.since } : null;
    })
    .filter((entry): entry is { project: Project; role: string; since: string } => entry !== null);
});

const personOwnedItems = computed<WorkItem[]>(() => {
  const person = activePerson.value;
  if (!person) return [];
  return store.workItems.filter(
    (w) =>
      w.ownerId === person.id ||
      Boolean(w.participantIds?.includes(person.id)) ||
      Boolean(w.assignments?.some((a) => a.personId === person.id)) ||
      w.actions.some((a) => a.ownerId === person.id)
  );
});

function isPersonActivelyInvolved(w: WorkItem, personId: string): boolean {
  if (w.recurrence ? isRecurringTaskEnded(w.recurrence, store.currentDate) : (w.status === '已完成' || w.status === '已终止')) return false;
  return (
    w.ownerId === personId ||
    Boolean(w.participantIds?.includes(personId)) ||
    Boolean(w.assignments?.some((a) => a.personId === personId)) ||
    w.actions.some((a) => a.ownerId === personId && !a.done)
  );
}

const personActiveItemCount = computed<number>(() => {
  const person = activePerson.value;
  if (!person) return 0;
  return personOwnedItems.value.filter((w) => isPersonActivelyInvolved(w, person.id)).length;
});

const personWorklogs = computed<Worklog[]>(() => {
  const person = activePerson.value;
  if (!person) return [];
  return store.worklogs.filter((l) => l.personId === person.id);
});

const personTotalHours = computed<number>(() =>
  personWorklogs.value.filter((l) => !isPlannedWorklog(l)).reduce((sum, l) => sum + (l.hours ?? 0), 0)
);

const personWeekHours = computed<number>(() => {
  const today = store.currentDate;
  return personWorklogs.value
    .filter((l) => isDateInWeek(l.date, today) && !isPlannedWorklog(l))
    .reduce((sum, l) => sum + (l.hours ?? 0), 0);
});

const personWeekPlannedHours = computed<number>(() =>
  personWorklogs.value.filter((l) => isDateInWeek(l.date, store.currentDate) && isPlannedWorklog(l))
    .reduce((sum, l) => sum + (l.hours ?? 0), 0)
);

function isCurrentWeekWorklog(dateStr: string): boolean {
  return isDateInWeek(dateStr, store.currentDate);
}

const fileLinkedWorkItems = computed<WorkItem[]>(() => {
  const file = activeFile.value;
  if (!file) return [];
  return store.workItems.filter(
    (w) => file.linkedItems.includes(w.id) || w.fileIds.includes(file.id)
  );
});

const availableItemsToLinkForFile = computed<WorkItem[]>(() => {
  const file = activeFile.value;
  if (!file) return [];
  const linkedSet = new Set(fileLinkedWorkItems.value.map((w) => w.id));
  return store.workItems
    .filter((w) => !linkedSet.has(w.id))
    .sort((a, b) => {
      const aSame = a.projectId === file.projectId ? 2 : a.relatedProjectIds.includes(file.projectId) ? 1 : 0;
      const bSame = b.projectId === file.projectId ? 2 : b.relatedProjectIds.includes(file.projectId) ? 1 : 0;
      if (bSame !== aSame) return bSame - aSame;
      return String(a.id || '').localeCompare(String(b.id || ''));
    });
});

watch(
  () => activeFile.value?.id,
  () => {
    itemToLinkForFile.value = '';
  }
);

function pillTone(tone: string): string {
  return tone === 'indigo' ? 'violet' : tone;
}

function assignmentStatusTone(status: AssignmentStatus): string {
  switch (status) {
    case '进行中':
      return 'accent';
    case '待反馈':
      return 'warn';
    case '已阻塞':
      return 'danger';
    case '已完成':
      return 'ok';
    default:
      return 'slate';
  }
}

function handleAddParticipant(): void {
  const item = activeItem.value;
  const pid = participantToAdd.value;
  if (!item || !pid) return;
  store.toggleWorkItemParticipant(item.id, pid);
  participantToAdd.value = '';
}

function submitAssignment(): void {
  const item = activeItem.value;
  const task = asgTaskDraft.value.trim();
  if (!item || !task) return;
  store.addWorkItemAssignment(item.id, asgPersonId.value || item.ownerId, task, asgDueDateDraft.value);
  asgTaskDraft.value = '';
  asgDueDateDraft.value = '';
}

function handleAssignmentDueDateChange(assignmentId: string, event: Event): void {
  const item = activeItem.value;
  if (!item) return;
  store.updateWorkItemAssignmentDueDate(item.id, assignmentId, (event.target as HTMLInputElement).value);
}

const availableLinkedItems = computed<WorkItem[]>(() => {
  const item = activeItem.value;
  if (!item) return [];
  const existing = new Set([item.id, ...(item.linkedItemIds ?? [])]);
  return store.workItems.filter((w) => !existing.has(w.id));
});

const contractClauseOptions = computed(() => {
  const item = activeItem.value;
  const list: Array<{
    key: string;
    contractId: string;
    version: string;
    clauseNo: string;
    label: string;
    isSameProject: boolean;
  }> = [];
  for (const ct of store.contracts) {
    const isSameProject = Boolean(
      item && (ct.projectId === item.projectId || item.relatedProjectIds.includes(ct.projectId))
    );
    const ctPrefix = ct.code || ct.name || ct.id;
    for (const cl of ct.clauses ?? []) {
      list.push({
        key: `${ct.id}\u0000${cl.no}`,
        contractId: ct.id,
        version: ct.version || 'v1.0',
        clauseNo: cl.no,
        label: `${ctPrefix} · ${cl.no} ${cl.title}`,
        isSameProject,
      });
    }
  }
  return list.sort((a, b) => Number(b.isSameProject) - Number(a.isSameProject));
});

const selectedContractClauseKey = computed<string>(() => {
  const refVal = activeItem.value?.contractRef;
  if (!refVal) return '';
  return `${refVal.contractId}\u0000${refVal.clause.trim()}`;
});

const activeContractSummary = computed<string>(() => {
  const refVal = activeItem.value?.contractRef;
  if (!refVal) return '';
  const ct = store.contracts.find((c) => c.id === refVal.contractId);
  const cl = ct?.clauses?.find((c) => c.no.trim() === refVal.clause.trim());
  if (ct && cl) {
    return `${ct.code || ct.name} (${refVal.version}) · ${cl.no} ${cl.title}`;
  }
  return `${refVal.version} · ${refVal.clause}`;
});

const sortedMeetingsForSource = computed(() => {
  const item = activeItem.value;
  return [...store.meetings].sort((a, b) => {
    const aSame = item && (a.projectId === item.projectId || item.relatedProjectIds.includes(a.projectId)) ? 1 : 0;
    const bSame = item && (b.projectId === item.projectId || item.relatedProjectIds.includes(b.projectId)) ? 1 : 0;
    if (bSame !== aSame) return bSame - aSame;
    return String(b.date || '').localeCompare(String(a.date || ''));
  });
});

const sortedFilesForSource = computed(() => {
  const item = activeItem.value;
  return [...store.files].sort((a, b) => {
    const aSame = item && (a.projectId === item.projectId || item.relatedProjectIds.includes(a.projectId)) ? 1 : 0;
    const bSame = item && (b.projectId === item.projectId || item.relatedProjectIds.includes(b.projectId)) ? 1 : 0;
    if (bSame !== aSame) return bSame - aSame;
    return String(a.name || '').localeCompare(String(b.name || ''));
  });
});

watch(
  () => activeItem.value?.id,
  () => {
    addingSource.value = false;
    sourceRefIdDraft.value = '';
    sourceLabelDraft.value = '';
    sourceQuoteDraft.value = '';
    editingSourceIdx.value = null;
  }
);

watch(sourceTypeDraft, () => {
  sourceRefIdDraft.value = '';
});

watch(editSourceType, (nextType) => {
  if (!editSourceRefId.value) return;
  if (nextType === '会议原文' && !store.meetings.some((m) => m.id === editSourceRefId.value)) {
    editSourceRefId.value = '';
  } else if (nextType === '本地文件' && !store.files.some((f) => f.id === editSourceRefId.value)) {
    editSourceRefId.value = '';
  } else if (nextType !== '会议原文' && nextType !== '本地文件' && nextType !== '合同条款') {
    editSourceRefId.value = '';
  }
});

function handleNewSourceObjectPick(): void {
  const refId = sourceRefIdDraft.value;
  if (!refId) return;
  if (sourceTypeDraft.value === '会议原文') {
    const mtg = store.meetings.find((m) => m.id === refId);
    if (mtg && !sourceLabelDraft.value.trim()) {
      sourceLabelDraft.value = `${mtg.title} · ${mtg.date}`;
    }
  } else if (sourceTypeDraft.value === '本地文件') {
    const f = store.files.find((x) => x.id === refId);
    if (f && !sourceLabelDraft.value.trim()) {
      sourceLabelDraft.value = f.relativePath || `${f.folder}/${f.name}`;
    }
  }
}

function startEditSource(idx: number, src: SourceRef): void {
  editingSourceIdx.value = idx;
  editSourceType.value = src.type;
  editSourceRefId.value = src.refId || '';
  editSourceLabel.value = src.label || '';
  editSourceQuote.value = src.quote || '';
}

function cancelEditSource(): void {
  editingSourceIdx.value = null;
  editSourceRefId.value = '';
  editSourceLabel.value = '';
  editSourceQuote.value = '';
}

function handleEditSourceObjectPick(): void {
  const refId = editSourceRefId.value;
  if (!refId) return;
  if (editSourceType.value === '会议原文') {
    const mtg = store.meetings.find((m) => m.id === refId);
    if (mtg && !editSourceLabel.value.trim()) {
      editSourceLabel.value = `${mtg.title} · ${mtg.date}`;
    }
  } else if (editSourceType.value === '本地文件') {
    const f = store.files.find((x) => x.id === refId);
    if (f && !editSourceLabel.value.trim()) {
      editSourceLabel.value = f.relativePath || `${f.folder}/${f.name}`;
    }
  }
}

function saveEditSource(idx: number): void {
  const item = activeItem.value;
  if (!item) return;
  const rawRefId = editSourceRefId.value.trim();
  const refId =
    editSourceType.value === '会议原文'
      ? store.meetings.some((m) => m.id === rawRefId)
        ? rawRefId
        : ''
      : editSourceType.value === '本地文件'
        ? store.files.some((f) => f.id === rawRefId)
          ? rawRefId
          : ''
        : editSourceType.value === '合同条款'
          ? rawRefId
          : '';
  let label = String(editSourceLabel.value ?? '').trim();
  const quote = String(editSourceQuote.value ?? '').trim();
  if (!label && refId) {
    if (editSourceType.value === '会议原文') {
      const mtg = store.meetings.find((m) => m.id === refId);
      if (mtg) label = `${mtg.title} · ${mtg.date}`;
    } else if (editSourceType.value === '本地文件') {
      const f = store.files.find((x) => x.id === refId);
      if (f) label = f.relativePath || `${f.folder}/${f.name}`;
    }
  }
  if (!label && !quote && !refId) return;
  store.updateWorkItemSource(item.id, idx, {
    type: editSourceType.value,
    refId,
    label,
    quote,
  });
  cancelEditSource();
}

function canJumpSource(src: SourceRef): 'meeting' | 'file' | null {
  if (!src.refId) return null;
  if (src.type === '会议原文' && store.meetings.some((m) => m.id === src.refId)) return 'meeting';
  if (src.type === '本地文件' && store.files.some((f) => f.id === src.refId)) return 'file';
  return null;
}

function jumpToSource(src: SourceRef): void {
  const kind = canJumpSource(src);
  if (kind === 'meeting') {
    store.openMeeting(src.refId);
  } else if (kind === 'file') {
    store.openInspector('file', src.refId);
  }
}

function handleRaisedPrecisionChange(): void {
  const nextPrecision = raisedPrecisionDraft.value;
  const cur = String(raisedAtDraft.value ?? '').trim();
  if (nextPrecision === 'day') {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(cur)) {
      raisedAtDraft.value = '';
    }
  } else if (nextPrecision === 'month') {
    if (/^\d{4}-\d{2}/.test(cur)) {
      raisedAtDraft.value = cur.slice(0, 7);
    } else {
      raisedAtDraft.value = '';
    }
  } else if (nextPrecision === 'unknown') {
    if (/^\d{4}-\d{2}(-\d{2})?$/.test(cur)) {
      raisedAtDraft.value = '时间不明';
    }
  }
  commitRaisedMeta();
}

function commitRaisedMeta(): void {
  const item = activeItem.value;
  if (!item) return;
  const nextPrecision = raisedPrecisionDraft.value;
  let nextRaisedAt = String(raisedAtDraft.value ?? '').trim();
  if (nextPrecision === 'month' && /^\d{4}-\d{2}-\d{2}$/.test(nextRaisedAt)) {
    nextRaisedAt = nextRaisedAt.slice(0, 7);
    raisedAtDraft.value = nextRaisedAt;
  }
  if (item.raisedPrecision === nextPrecision && (item.raisedAt ?? '') === nextRaisedAt) return;
  store.updateWorkItem(item.id, {
    raisedPrecision: nextPrecision,
    raisedAt: nextRaisedAt,
  });
}

function handleContractClauseChange(event: Event): void {
  const item = activeItem.value;
  if (!item) return;
  const key = String((event.target as HTMLSelectElement).value ?? '');
  if (!key) {
    store.setWorkItemContractRef(item.id, null);
    return;
  }
  const opt = contractClauseOptions.value.find((o) => o.key === key);
  if (!opt) return;
  store.setWorkItemContractRef(item.id, {
    contractId: opt.contractId,
    version: opt.version,
    clause: opt.clauseNo,
  });
}

function submitWorkItemSource(): void {
  const item = activeItem.value;
  if (!item) return;
  const refId =
    sourceTypeDraft.value === '会议原文' || sourceTypeDraft.value === '本地文件'
      ? sourceRefIdDraft.value.trim()
      : '';
  let label = String(sourceLabelDraft.value ?? '').trim();
  const quote = String(sourceQuoteDraft.value ?? '').trim();
  if (!label && refId) {
    if (sourceTypeDraft.value === '会议原文') {
      const mtg = store.meetings.find((m) => m.id === refId);
      if (mtg) label = `${mtg.title} · ${mtg.date}`;
    } else if (sourceTypeDraft.value === '本地文件') {
      const f = store.files.find((x) => x.id === refId);
      if (f) label = f.relativePath || `${f.folder}/${f.name}`;
    }
  }
  if (!label && !quote && !refId) return;
  store.addWorkItemSource(item.id, {
    type: sourceTypeDraft.value,
    refId,
    label,
    quote,
  });
  sourceRefIdDraft.value = '';
  sourceLabelDraft.value = '';
  sourceQuoteDraft.value = '';
  addingSource.value = false;
}

function commitItemTitle(): void {
  const item = activeItem.value;
  if (!item) return;
  const next = titleDraft.value.trim();
  if (!next) {
    store.pushToast('事项标题不能为空', 'warn');
    titleDraft.value = item.titleMentionText ?? item.title;
    return;
  }
  if (next === (item.titleMentionText ?? item.title)) return;
  store.updateWorkItem(item.id, { title: next });
}

function commitItemSummary(): void {
  const item = activeItem.value;
  if (!item) return;
  const next = summaryDraft.value.trim();
  if (next === (item.summary ?? '')) return;
  store.updateWorkItem(item.id, { summary: next });
}

function handleItemOwnerChange(event: Event): void {
  const item = activeItem.value;
  if (!item) return;
  const nextOwnerId = (event.target as HTMLSelectElement).value;
  if (!nextOwnerId || nextOwnerId === item.ownerId) return;
  store.updateWorkItem(item.id, { ownerId: nextOwnerId });
}

function handleItemProjectChange(event: Event): void {
  const item = activeItem.value;
  if (!item) return;
  const nextProjectId = (event.target as HTMLSelectElement).value;
  if (nextProjectId === (item.projectId ?? '')) return;
  store.updateWorkItem(item.id, { projectId: nextProjectId });
}

function commitPlannedAndFollowUp(): void {
  const item = activeItem.value;
  if (!item) return;
  const nextPlanned = plannedAtDraft.value.trim();
  const nextFollowUp = nextFollowUpAtDraft.value.trim();
  if ((item.plannedAt ?? '') === nextPlanned && (item.nextFollowUpAt ?? '') === nextFollowUp) return;
  store.updateWorkItem(item.id, {
    plannedAt: nextPlanned,
    nextFollowUpAt: nextFollowUp,
  });
}

function handleLinkFileToItem(): void {
  const item = activeItem.value;
  const fid = fileToLink.value;
  if (!item || !fid) return;
  store.toggleWorkItemFileLink(item.id, fid);
  fileToLink.value = '';
}

function handleLinkItemToFile(): void {
  const file = activeFile.value;
  const wid = itemToLinkForFile.value;
  if (!file || !wid) return;
  store.toggleWorkItemFileLink(wid, file.id);
  itemToLinkForFile.value = '';
}

function commitFollowUpFields(): void {
  const item = activeItem.value;
  if (!item) return;
  const rawEst = String(estimatedHoursDraft.value ?? '').trim();
  const est = rawEst === '' ? null : Number(rawEst);
  if (rawEst !== '' && (!Number.isFinite(est) || (est as number) <= 0)) {
    store.pushToast('预计工时请填大于 0 的数字或留空', 'warn');
    waitingOnDraft.value = item.waitingOn ?? '';
    nextActionDraft.value = item.nextAction ?? '';
    reviewAtDraft.value = item.reviewAt ?? '';
    estimatedHoursDraft.value =
      item.estimatedHours !== null && item.estimatedHours !== undefined
        ? String(item.estimatedHours)
        : '';
    return;
  }
  store.updateWorkItem(item.id, {
    waitingOn: String(waitingOnDraft.value ?? ''),
    nextAction: String(nextActionDraft.value ?? ''),
    reviewAt: String(reviewAtDraft.value ?? ''),
    estimatedHours: est,
  });
}

function handleAddLinkedItem(): void {
  const item = activeItem.value;
  const targetId = linkedItemToAdd.value;
  if (!item || !targetId) return;
  const next = [...new Set([...(item.linkedItemIds ?? []), targetId])];
  store.updateWorkItem(item.id, { linkedItemIds: next });
  linkedItemToAdd.value = '';
}

function removeLinkedItem(targetId: string): void {
  const item = activeItem.value;
  if (!item) return;
  const next = (item.linkedItemIds ?? []).filter((id) => id !== targetId);
  store.updateWorkItem(item.id, { linkedItemIds: next });
}

function handleAssignmentStatusChange(assignmentId: string, event: Event): void {
  const item = activeItem.value;
  if (!item) return;
  const nextStatus = (event.target as HTMLSelectElement).value as AssignmentStatus;
  store.updateWorkItemAssignmentStatus(item.id, assignmentId, nextStatus);
}

function commitDevStage(): void {
  const item = activeItem.value;
  if (!item) return;
  const next = devStageDraft.value.trim();
  if (next === (item.devStage ?? '')) return;
  store.updateWorkItemDevStage(item.id, next);
}

function commitScheduleDates(): void {
  const item = activeItem.value;
  if (!item) return;
  const startDate = scheduleStartDraft.value.trim();
  const endDate = scheduleEndDraft.value.trim();
  if (startDate && endDate && startDate > endDate) {
    store.pushToast('排期结束日期不能早于排期开始日期', 'warn');
    scheduleStartDraft.value = item.startDate ?? '';
    scheduleEndDraft.value = item.endDate ?? '';
    return;
  }
  if ((item.startDate ?? '') === startDate && (item.endDate ?? '') === endDate) return;
  store.updateWorkItem(item.id, { startDate, endDate });
}

function clearScheduleDates(): void {
  const item = activeItem.value;
  scheduleStartDraft.value = '';
  scheduleEndDraft.value = '';
  if (!item) return;
  if (item.startDate || item.endDate) {
    store.updateWorkItem(item.id, { startDate: '', endDate: '' });
  }
}

function handleAddRelatedProject(): void {
  const item = activeItem.value;
  const pid = relatedProjectToAdd.value;
  if (!item || !pid) return;
  store.toggleWorkItemRelatedProject(item.id, pid);
  relatedProjectToAdd.value = '';
}

function timelineKindClass(kind: ActivityEntry['kind']): string {
  if (kind === 'terminated') return 'terminate';
  if (kind === 'status') return 'pause';
  return '';
}

function isImageFile(file: LocalFileRef): boolean {
  if (file.isImage || file.preview?.startsWith('data:image')) return true;
  const ext = (file.ext || '').toLowerCase();
  return ['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'svg'].includes(ext);
}

function getFileMediaSrc(file: LocalFileRef): string {
  if (file.absolutePath) return `pmbook-media://local?path=${encodeURIComponent(file.absolutePath)}`;
  if (file.preview?.startsWith('data:image')) return file.preview;
  return '';
}

function getActivityAttachments(act: ActivityEntry): LocalFileRef[] {
  const ids = act.attachmentFileIds ?? [];
  if (ids.length === 0) return [];
  return ids
    .map((id) => store.files.find((f) => f.id === id))
    .filter((f): f is LocalFileRef => Boolean(f));
}

function openAttachmentFile(file: LocalFileRef): void {
  if (file.absolutePath && desktopBridge.value?.openLocalPath) {
    void openLocalPath(file.absolutePath);
  } else {
    store.openInspector('file', file.id);
  }
}

function itemHasBoundOrFilesInDir(item: WorkItem, dir: string): boolean {
  if (item.boundFolderPath && item.boundFolderPath.trim()) return true;
  const cleanDir = normalizeBoundFolderPath(dir);
  if (!cleanDir) return false;
  return itemLinkedFiles.value.some((f) => {
    const workDir = normalizeBoundFolderPath(f.workItemDir || '');
    const rel = normalizeBoundFolderPath(f.relativePath || '');
    return workDir === cleanDir || rel === cleanDir || rel.startsWith(`${cleanDir}/`);
  });
}

function computeRuleExpectedDirIgnoringBound(item: WorkItem, oldDir: string): string {
  const itemById = new Map<string, WorkItem>(store.workItems.map((w) => [w.id, w]));
  const cleanBound = item.boundFolderPath ? normalizeBoundFolderPath(item.boundFolderPath) : '';
  const cleanOldDir = normalizeBoundFolderPath(oldDir);
  const itemForCompute: WorkItem =
    cleanBound && cleanBound === cleanOldDir ? { ...item, boundFolderPath: undefined } : item;
  return computeExpectedWorkItemRelativeDir(itemForCompute, itemById, store.contracts);
}

function checkDirectoryMigrationAfterChange(itemId: string, oldDir: string, hadBoundOrFiles: boolean): void {
  const updated = store.workItems.find((w) => w.id === itemId);
  if (!updated || !oldDir) {
    pendingDirMigration.value = null;
    return;
  }
  const nextDir = computeRuleExpectedDirIgnoringBound(updated, oldDir);
  if (nextDir && nextDir !== oldDir && hadBoundOrFiles) {
    pendingDirMigration.value = { itemId, oldDir, newDir: nextDir };
  } else {
    pendingDirMigration.value = null;
  }
}

function handleParentChange(event: Event): void {
  const item = activeItem.value;
  if (!item) return;
  const nextParentId = (event.target as HTMLSelectElement).value || null;
  if ((item.parentId ?? null) === nextParentId) return;
  const oldDir = store.getWorkItemExpectedDir(item.id);
  const hadBoundOrFiles = itemHasBoundOrFilesInDir(item, oldDir);
  const ok = store.setWorkItemParent(item.id, nextParentId);
  if (ok) {
    checkDirectoryMigrationAfterChange(item.id, oldDir, hadBoundOrFiles);
  }
}

function handleContractModuleChange(event: Event): void {
  const item = activeItem.value;
  if (!item) return;
  const raw = String((event.target as HTMLSelectElement).value ?? '');
  const oldDir = store.getWorkItemExpectedDir(item.id);
  const hadBoundOrFiles = itemHasBoundOrFilesInDir(item, oldDir);

  if (raw === '__INHERIT__') {
    store.updateWorkItem(item.id, { attributionMode: 'inherit', contractId: '', contractModuleId: '' });
  } else if (!raw) {
    store.updateWorkItem(item.id, { attributionMode: 'unassigned', contractId: '', contractModuleId: '' });
  } else {
    const [ctId, modId] = raw.split('\u0000');
    store.updateWorkItem(item.id, {
      attributionMode: 'custom',
      contractId: ctId || '',
      contractModuleId: modId || '',
    });
  }
  checkDirectoryMigrationAfterChange(item.id, oldDir, hadBoundOrFiles);
}

function dismissPendingDirMigration(): void {
  if (pendingDirMigration.value) {
    const p = pendingDirMigration.value;
    dismissedDirMigrationKey.value = `${p.itemId}::${p.oldDir}->${p.newDir}`;
  }
  pendingDirMigration.value = null;
}

function setContractScope(scope: ContractScope): void {
  const item = activeItem.value;
  if (!item || itemEffectiveContractScope.value === scope) return;
  store.updateWorkItem(item.id, { contractScope: scope });
}

async function confirmMigrateDirectory(): Promise<void> {
  const pending = pendingDirMigration.value;
  if (!pending || migratingDir.value) return;
  migratingDir.value = true;
  try {
    const ok = await store.migrateWorkItemDirectory(pending.itemId, pending.oldDir);
    if (ok) {
      pendingDirMigration.value = null;
    }
  } finally {
    migratingDir.value = false;
  }
}

function submitQuickChild(): void {
  const item = activeItem.value;
  if (!item || item.type !== '需求') return;
  const title = childTitleDraft.value.trim();
  if (!title) return;
  const created = store.createWorkItem({
    title,
    type: childTypeDraft.value,
    parentId: item.id,
    projectId: item.projectId,
    openInInspector: false,
  });
  if (created) {
    childTitleDraft.value = '';
  }
}

function commitDueDate(): void {
  const item = activeItem.value;
  if (!item) return;
  const next = dueDateDraft.value.trim();
  if ((item.dueDate ?? '') === next) return;
  store.updateWorkItem(item.id, { dueDate: next });
}

function clearDueDate(): void {
  dueDateDraft.value = '';
  const item = activeItem.value;
  if (!item) return;
  if (item.dueDate || item.plannedAt) {
    store.updateWorkItem(item.id, { dueDate: '', plannedAt: '' });
  }
}

function toggleRiskFlag(): void {
  const item = activeItem.value;
  if (!item) return;
  store.updateWorkItem(item.id, { riskFlag: !item.riskFlag });
}

function commitRiskNote(): void {
  const item = activeItem.value;
  if (!item) return;
  const next = riskNoteDraft.value.trim();
  if ((item.riskNote ?? '') === next) return;
  store.updateWorkItem(item.id, { riskNote: next });
}

async function handleBindWorkItemFolder(): Promise<void> {
  const item = activeItem.value;
  if (!item) return;
  if (desktopBridge.value?.selectDirectory) {
    try {
      const selectedPath = await desktopBridge.value.selectDirectory();
      if (!selectedPath) return;
      let targetPath = selectedPath;
      const rootPath = itemProject.value?.rootPath;
      if (rootPath) {
        const normRoot = rootPath.trim().replace(/\\+/g, '/').replace(/\/+$/, '');
        const normSel = selectedPath.trim().replace(/\\+/g, '/').replace(/\/+$/, '');
        if (normSel.toLowerCase().startsWith(`${normRoot.toLowerCase()}/`)) {
          targetPath = normSel.slice(normRoot.length + 1);
        } else if (normSel.toLowerCase() === normRoot.toLowerCase()) {
          targetPath = '';
        }
      }
      store.bindWorkItemFolder(item.id, targetPath);
    } catch {
      store.pushToast('选择本地文件夹失败，请检查系统权限', 'error');
    }
    return;
  }
  manualDirDraft.value = item.boundFolderPath || itemExpectedDir.value;
  editingManualDir.value = !editingManualDir.value;
}

function submitManualFolderBind(): void {
  const item = activeItem.value;
  if (!item) return;
  store.bindWorkItemFolder(item.id, manualDirDraft.value);
  editingManualDir.value = false;
}

async function handleOpenWorkItemDir(): Promise<void> {
  const item = activeItem.value;
  if (!item) return;
  const relDir = itemExpectedDir.value;
  const isAbs = /^(?:[A-Za-z]:[\\/]|\/|\\\\|\/\/)/.test(relDir);
  const rootPath = itemProject.value?.rootPath?.trim() || '';
  if (!rootPath && !isAbs) {
    store.pushToast('所属项目尚未绑定本地根目录，请先在「本地资料」中绑定根目录', 'warn');
    return;
  }
  const sep = rootPath.includes('\\') ? '\\' : '/';
  const base = rootPath ? rootPath.replace(/[/\\]+$/, '') : '';
  const fullPath = isAbs ? relDir : relDir ? `${base}${sep}${relDir.split('/').join(sep)}` : base;

  if (!desktopBridge.value?.openLocalPath && !desktopBridge.value?.revealLocalPath) {
    store.pushToast(`浏览器预览模式：目标路径 ${fullPath}`, 'info');
    return;
  }
  if (desktopBridge.value.checkPathsExist) {
    const checks = await desktopBridge.value.checkPathsExist([fullPath]);
    if (!checks[fullPath]) {
      if (base) {
        store.pushToast('该事项目录尚未在磁盘创建（首次粘贴截图或添加附件时将按需创建），已定位项目根目录', 'info');
        await revealLocalPath(base);
      } else {
        store.pushToast('所绑定的本地目录尚未在磁盘创建（首次粘贴截图或添加附件时将按需创建）', 'info');
      }
      return;
    }
  }
  if (desktopBridge.value.openLocalPath) {
    const err = await desktopBridge.value.openLocalPath(fullPath);
    if (typeof err === 'string' && err) {
      if (base) {
        await revealLocalPath(base);
      } else {
        store.pushToast(`打开本地目录失败：${err}`, 'warn');
      }
    }
  } else {
    await revealLocalPath(fullPath);
  }
}

function formatDropFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function appendSavedAttachmentForTargetItem(targetId: string, fileId: string): void {
  if (activeItem.value?.id === targetId) {
    if (!stagedAttachmentIds.value.includes(fileId)) {
      stagedAttachmentIds.value.push(fileId);
      persistProgressDraftForItem(targetId);
    }
    return;
  }
  const prev = loadFormDraft<Partial<ProgressComposerDraft>>(`item-progress:${targetId}`);
  const prevIds = Array.isArray(prev?.attachmentIds)
    ? prev.attachmentIds.filter((id): id is string => typeof id === 'string')
    : [];
  const nextIds = Array.from(new Set([...prevIds, fileId]));
  saveFormDraft<ProgressComposerDraft>(`item-progress:${targetId}`, {
    text: typeof prev?.text === 'string' ? prev.text : '',
    hoursInput:
      prev?.hoursInput !== undefined && prev?.hoursInput !== null ? String(prev.hoursInput) : '',
    attachmentIds: nextIds,
    recurringOccurrenceDate: typeof prev?.recurringOccurrenceDate === 'string' ? prev.recurringOccurrenceDate : '',
  });
}

async function handleComposerPaste(event: ClipboardEvent): Promise<void> {
  const item = activeItem.value;
  if (!item) return;
  const targetItemId = item.id;
  const clipItems = event.clipboardData?.items;
  if (!clipItems || clipItems.length === 0) return;

  const imageFiles: File[] = [];
  for (const ci of Array.from(clipItems)) {
    if (ci.kind === 'file' && ci.type.startsWith('image/')) {
      const f = ci.getAsFile();
      if (f) imageFiles.push(f);
    }
  }
  if (imageFiles.length === 0) return;

  event.preventDefault();
  for (const imgFile of imageFiles) {
    const dataUrl = await new Promise<string>((resolve) => {
      const reader = new FileReader();
      reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : '');
      reader.onerror = () => resolve('');
      reader.readAsDataURL(imgFile);
    });
    if (!dataUrl) continue;
    const saved = await store.pasteScreenshotToWorkItem(targetItemId, dataUrl, imgFile.name || undefined);
    if (saved) {
      appendSavedAttachmentForTargetItem(targetItemId, saved.id);
    }
  }
}

async function handleComposerDrop(event: DragEvent): Promise<void> {
  isComposerDragOver.value = false;
  const item = activeItem.value;
  if (!item) return;
  const targetItemId = item.id;
  const dropped = event.dataTransfer?.files;
  if (!dropped || dropped.length === 0) return;

  const attachDropped = store.attachDroppedFileToWorkItem as (
    itemId: string,
    fileMeta: { name: string; absolutePath?: string; bytes?: Uint8Array; size?: string; ext?: string },
    mode?: 'copy' | 'reference'
  ) => Promise<LocalFileRef | null>;

  for (const file of Array.from(dropped)) {
    try {
      const absPath = (
        desktopBridge.value?.getPathForFile?.(file) ||
        (file as File & { path?: string }).path ||
        ''
      ).trim();
      const ext = file.name.includes('.') ? file.name.split('.').pop()?.toLowerCase() || 'file' : 'file';
      const size = formatDropFileSize(file.size);
      const importMode = fileImportMode.value;
      let attached: LocalFileRef | null = null;

      if (absPath) {
        attached = await attachDropped(
          targetItemId,
          { name: file.name, absolutePath: absPath, size, ext },
          importMode
        );
      } else if (importMode === 'copy') {
        const bytes = new Uint8Array(await file.arrayBuffer());
        attached = await attachDropped(
          targetItemId,
          { name: file.name, bytes, size, ext },
          'copy'
        );
      } else {
        attached = await attachDropped(
          targetItemId,
          { name: file.name, size, ext },
          'reference'
        );
      }

      if (attached) {
        appendSavedAttachmentForTargetItem(targetItemId, attached.id);
      }
    } catch {
      store.pushToast(`读取拖入文件「${file.name}」失败，请重试`, 'error');
    }
  }
}

async function handlePickComposerFiles(): Promise<void> {
  const item = activeItem.value;
  if (!item) return;
  const targetItemId = item.id;
  if (!desktopBridge.value?.selectFiles) {
    store.pushToast('浏览器预览模式可直接将文件拖入推进输入框，或 Ctrl/Cmd+V 粘贴截图', 'info');
    return;
  }
  try {
    const picked = await desktopBridge.value.selectFiles();
    for (const pf of picked) {
      const attached = await store.attachDroppedFileToWorkItem(
        targetItemId,
        {
          name: pf.name,
          absolutePath: pf.absolutePath,
          size: pf.size,
          ext: pf.ext,
        },
        fileImportMode.value
      );
      if (attached) {
        appendSavedAttachmentForTargetItem(targetItemId, attached.id);
      }
    }
  } catch {
    store.pushToast('选择附件失败，请重试', 'error');
  }
}

function removeStagedAttachment(fileId: string): void {
  stagedAttachmentIds.value = stagedAttachmentIds.value.filter((id) => id !== fileId);
}

function mentionSourceLabel(kind: MentionTodo['sourceKind']): string {
  if (kind === 'activity') return '推进记录';
  if (kind === 'meeting') return '会议纪要';
  if (kind === 'note') return '自由笔记';
  if (kind === 'risk') return '风险与问题';
  return '事项正文';
}

function activityKindLabel(kind: ActivityEntry['kind']): { text: string; tone: string } {
  const map: Record<ActivityEntry['kind'], { text: string; tone: string }> = {
    created: { text: '创建', tone: 'slate' },
    progress: { text: '推进', tone: 'accent' },
    meeting: { text: '会议', tone: 'violet' },
    status: { text: '状态', tone: 'warn' },
    terminated: { text: '终止', tone: 'danger' },
  };
  return map[kind] ?? { text: kind, tone: 'slate' };
}

function setInspectorTab(tab: InspectorState['tab']): void {
  if (store.inspector) {
    store.inspector.tab = tab;
  }
}

function submitProgress(): void {
  const item = activeItem.value;
  if (!item) return;
  const cleanText = progressDraft.value.trim();
  const rawHrs = String(hoursInput.value ?? '').trim();
  const parsedHours = rawHrs === '' ? 0 : Number(rawHrs);
  const hasValidHours = Number.isFinite(parsedHours) && parsedHours > 0;
  const attIds = [...stagedAttachmentIds.value];
  if (!cleanText && !hasValidHours && attIds.length === 0) return;
  if (rawHrs && (!Number.isFinite(parsedHours) || parsedHours < 0 || parsedHours > 24)) {
    store.pushToast('工时须留空或填写 0 至 24 之间的数值', 'warn');
    return;
  }

  if (hasValidHours) {
    if (item.recurrence && !progressOccurrenceDate.value) {
      store.pushToast('请选择周期任务的期次', 'warn');
      return;
    }
    const worklogNote = cleanText || '推进事项并同步登记工时';
    const added = store.addWorklog(
      item.projectId,
      item.id,
      parsedHours,
      worklogNote,
      store.currentDate,
      'U-ME',
      true,
      { attachmentFileIds: attIds, ...(item.recurrence ? { recurringOccurrenceDate: progressOccurrenceDate.value } : {}) }
    );
    if (!added) return;
  } else {
    if (!store.addWorkItemActivity(item.id, cleanText, { attachmentFileIds: attIds })) return;
  }
  clearFormDraft(`item-progress:${item.id}`);
  isRestoringProgressDraft = true;
  progressDraft.value = '';
  hoursInput.value = '';
  stagedAttachmentIds.value = [];
  progressOccurrenceDate.value = '';
  isRestoringProgressDraft = false;
}

function handleStatusChange(event: Event): void {
  if (!activeItem.value) return;
  const select = event.target as HTMLSelectElement;
  const nextStatus = select.value as WorkItemStatus;
  if (nextStatus === activeItem.value.status) return;
  store.updateWorkItemStatus(activeItem.value.id, nextStatus);
  if (nextStatus === '已终止') {
    select.value = activeItem.value.status;
  }
}

function jumpToContract(contractId: string): void {
  const target = resolveContractNavigation(store.contracts, contractId);
  if (!target) {
    store.pushToast('关联的合同不存在，请检查合同条款依据', 'warn');
    return;
  }
  store.selectedContractId = target.contractId;
  store.navigate('contracts', target.projectId);
}

async function openLocalPath(path: string): Promise<void> {
  if (desktopBridge.value?.openLocalPath) {
    const err = await desktopBridge.value.openLocalPath(path);
    if (typeof err === 'string' && err) {
      store.pushToast(`打开本地文件失败：${err}`);
    }
  } else {
    store.pushToast(`浏览器预览模式：需在 Electron 桌面端打开 ${path}`);
  }
}

async function revealLocalPath(path: string): Promise<void> {
  if (desktopBridge.value?.revealLocalPath) {
    await desktopBridge.value.revealLocalPath(path);
  } else {
    store.pushToast(`浏览器预览模式：需在 Electron 桌面端定位 ${path}`);
  }
}

// Drag resize handle
let startX = 0;
let startWidth = 480;

function onMouseMove(event: MouseEvent): void {
  const delta = startX - event.clientX;
  store.inspectorWidth = Math.min(760, Math.max(360, startWidth + delta));
}

function stopResize(): void {
  isResizing.value = false;
  window.removeEventListener('mousemove', onMouseMove);
  window.removeEventListener('mouseup', stopResize);
}

function startResize(event: MouseEvent): void {
  isResizing.value = true;
  startX = event.clientX;
  startWidth = store.inspectorWidth;
  window.addEventListener('mousemove', onMouseMove);
  window.addEventListener('mouseup', stopResize);
}

onUnmounted(() => {
  window.removeEventListener('mousemove', onMouseMove);
  window.removeEventListener('mouseup', stopResize);
});
</script>

<template>
  <!-- Resizable Split Handle -->
  <div
    v-if="store.inspector"
    class="split-resizer"
    :class="{ dragging: isResizing }"
    title="拖拽调整详情面板宽度"
    @mousedown.prevent="startResize"
  />

  <!-- Right Contextual Inspector Drawer (Work Item / Person / File QuickLook) -->
  <aside
    v-if="store.inspector"
    class="inspector-pane"
    :style="{ width: `${store.inspectorWidth}px` }"
    aria-label="详情检查器"
  >
    <!-- ==================================================================
         1. WORK ITEM INSPECTOR
         ================================================================== -->
    <template v-if="activeItem">
      <div class="inspector-head">
        <div class="inspector-top-row">
          <div style="display: flex; align-items: center; gap: 6px; flex-wrap: wrap">
            <span class="mono" style="font-size: 11.5px; color: var(--text-muted)">
              {{ activeItem.id }}
            </span>
            <select
              v-if="!activeItem.recurrence"
              class="inline-status-select pill"
              :class="pillTone(store.getStatusMeta(activeItem.status).tone)"
              :value="activeItem.status"
              aria-label="变更事项状态"
              @change="handleStatusChange"
            >
              <option v-for="st in PM_STATUSES" :key="st.key" :value="st.key">
                {{ st.key }}
              </option>
            </select>
            <span v-else class="pill accent pill-square">周期任务</span>
            <span
              class="pill pill-square"
              :class="activeItem.type === '需求' ? 'violet' : 'accent'"
            >
              {{ activeItem.type }}
            </span>
            <span
              v-if="activeItem.legacyType && activeItem.legacyType !== activeItem.type"
              class="pill slate pill-square"
              style="opacity: 0.85"
              title="历史迁移来源类型"
            >
              原:{{ activeItem.legacyType }}
            </span>
            <span v-if="activeItem.riskFlag" class="pill danger pill-square">⚠ 风险</span>
            <span v-if="activeItem.priority === '高'" class="pill danger pill-square">高优</span>
            <button
              v-if="!activeItem.recurrence"
              type="button"
              class="btn-secondary"
              style="height: 22px; padding: 0 8px; font-size: 11px"
              title="无损转换事项类型（保留全部记录、附件、人员与工时）"
              @click="store.convertWorkItemType(activeItem.id, activeItem.type === '任务' ? '需求' : '任务')"
            >
              {{ activeItem.type === '任务' ? '转为需求（可拆解子项）' : '转为任务' }}
            </button>
          </div>

          <div style="display: flex; align-items: center; gap: 4px; flex-shrink: 0">
            <button
              v-if="itemOwner"
              type="button"
              class="mention-tag"
              style="border: none; font-size: 11px"
              title="点击查看负责人详情"
              @click="store.openInspector('person', itemOwner.id)"
            >
              @{{ itemOwner.name.split(' ')[0] }}
            </button>
            <button
              type="button"
              class="text-btn"
              style="color: var(--danger); font-size: 11px"
              :disabled="deletingItem"
              :aria-label="`删除${activeItem.type}`"
              @click="openDeleteItemDialog"
            >删除</button>
            <button
              type="button"
              class="icon-btn"
              title="关闭详情面板"
              aria-label="关闭详情面板"
              @click="store.closeInspector()"
            >
              ✕
            </button>
          </div>
        </div>

        <h2 class="inspector-title"><MentionText :text="activeItem.titleMentionText || activeItem.title" /></h2>
        <div style="font-size: 12px; color: var(--text-secondary)"><MentionText :text="activeItem.summary" /></div>
      </div>

      <Teleport to="body">
        <div v-if="deleteItemPreview" class="modal-backdrop" role="dialog" aria-modal="true" aria-labelledby="delete-item-title" @keydown.esc.stop.prevent="!deletingItem && (deleteItemPreview = null)">
          <div class="action-modal-card" style="display: flex; flex-direction: column; gap: 12px">
            <h3 id="delete-item-title" style="margin: 0">删除「{{ deleteItemPreview.title }}」？</h3>
            <p style="margin: 0; color: var(--text-secondary); font-size: 12px">
              此事项有 {{ deleteItemPreview.descendantCount }} 个下级、{{ deleteItemPreview.subtreeWorklogCount }} 条相关工作记录、{{ deleteItemPreview.fileCount }} 份关联资料，
              {{ deleteItemPreview.meetingCandidateCount }} 条会议行动和 {{ deleteItemPreview.riskCount }} 条风险关联。
            </p>
            <label v-if="deleteItemPreview.descendantCount" style="display: flex; align-items: flex-start; gap: 8px; font-size: 12px">
              <input v-model="deleteItemChildren" type="checkbox" />
              <span>一并删除全部 {{ deleteItemPreview.descendantCount }} 个下级；不勾选时保留并上提直接子项</span>
            </label>
            <label v-if="deleteItemChildren ? deleteItemPreview.subtreeWorklogCount : deleteItemPreview.itemWorklogCount" style="display: flex; align-items: flex-start; gap: 8px; font-size: 12px">
              <input v-model="deleteItemWorklogs" type="checkbox" />
              <span>一并删除被删除事项的 {{ deleteItemChildren ? deleteItemPreview.subtreeWorklogCount : deleteItemPreview.itemWorklogCount }} 条工作记录；不勾选时保留并固定当前统计归属</span>
            </label>
            <p style="margin: 0; color: var(--text-muted); font-size: 11.5px">会议、风险和文件的事项关联将解除；本地原文件及历史报告保留。其他窗口更新后需要重新确认。</p>
            <div style="display: flex; justify-content: flex-end; gap: 8px">
              <button type="button" class="btn-secondary" :disabled="deletingItem" @click="deleteItemPreview = null">取消</button>
              <button type="button" class="btn-primary" :disabled="deletingItem" @click="confirmDeleteItem">{{ deletingItem ? '正在删除…' : '确认删除' }}</button>
            </div>
          </div>
        </div>
      </Teleport>

      <!-- 4 Inspector Tabs -->
      <div class="inspector-tabs">
        <button
          type="button"
          class="insp-tab"
          :class="{ active: store.inspector.tab === 'overview' }"
          @click="setInspectorTab('overview')"
        >
          全貌与来源({{ (activeItem.sources ?? []).length }})
        </button>
        <button
          type="button"
          class="insp-tab"
          :class="{ active: store.inspector.tab === 'timeline' }"
          @click="setInspectorTab('timeline')"
        >
          推进({{ activeItem.activities.length }})
        </button>
        <button
          type="button"
          class="insp-tab"
          :class="{ active: store.inspector.tab === 'files' }"
          @click="setInspectorTab('files')"
        >
          文件({{ itemLinkedFiles.length }})
        </button>
        <button
          type="button"
          class="insp-tab"
          :class="{ active: store.inspector.tab === 'time' }"
          @click="setInspectorTab('time')"
        >
          工时({{ itemRollupBucket.cumulativeHours.toFixed(1) }}h)
        </button>
      </div>

      <div class="inspector-body">
        <!-- TAB 1: Overview & Structured Sources & Actions -->
        <template v-if="store.inspector.tab === 'overview'">
          <details v-if="itemDraftRecoveries.length" class="section-block" aria-label="保留的冲突草稿">
            <summary style="cursor: pointer; color: var(--warn); font-size: 12px">已保留 {{ itemDraftRecoveries.length }} 份编号冲突前的草稿，点击查看</summary>
            <p style="font-size: 11px; color: var(--text-muted)">这些内容与当前表单分开保存，可选择文字复制后自行整理。</p>
            <div v-for="entry in itemDraftRecoveries" :key="entry.id" style="margin-top: 8px; font-size: 11.5px">
              <strong>{{ entry.kind === 'progress' ? '推进草稿' : entry.kind === 'recurring' ? '周期任务草稿' : '其他草稿' }} · 原编号 {{ entry.originalItemId }}</strong>
              <pre style="white-space: pre-wrap; overflow-wrap: anywhere; margin: 4px 0; color: var(--text-secondary)">{{ describeRecoveredItemDraft(entry) }}</pre>
            </div>
          </details>
          <section v-if="activeItem.recurrence" class="section-block" aria-label="周期任务规则与完成记录">
            <div class="section-block-title"><span>周期与完成记录</span></div>
            <div style="display: flex; flex-direction: column; gap: 8px">
              <div style="display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 7px">
                <label><span class="kv-label">重复频率</span>
                  <select v-model="recurringFrequencyDraft" class="mini-select" style="width: 100%" aria-label="周期重复频率">
                    <option value="weekly">每周</option><option value="monthly">每月</option>
                  </select>
                </label>
                <label><span class="kv-label">首次日期</span><input v-model="recurringStartDraft" type="date" class="mini-input" style="width: 100%" aria-label="周期首次日期" /></label>
                <label><span class="kv-label">结束日期（可选）</span><input v-model="recurringUntilDraft" type="date" class="mini-input" style="width: 100%" aria-label="周期结束日期" /></label>
                <div style="display: flex; align-items: center; gap: 8px; font-size: 11.5px">
                  <button type="button" role="switch" class="pm-switch" :aria-checked="recurringShowOnCalendarDraft" aria-label="在日历显示单日标记" @click="recurringShowOnCalendarDraft = !recurringShowOnCalendarDraft"><span class="pm-switch-thumb" /></button>
                  <span>在日历显示单日标记</span>
                </div>
              </div>
              <div style="display: flex; align-items: center; gap: 8px; flex-wrap: wrap">
                <button type="button" class="btn-secondary" @click="saveRecurringRule">保存周期设置</button>
                <span style="font-size: 11px; color: var(--text-muted)">修改规则不会删除历史记录</span>
              </div>
              <div style="border-top: 1px solid var(--border-hairline); padding-top: 8px; font-size: 11.5px">
                最近完成：<span v-if="recurringLastCompletion" class="mono">{{ formatRecurringCompletion(recurringLastCompletion.completedAt) }}（期次 {{ recurringLastCompletion.occurrenceDate }}）</span><span v-else style="color: var(--text-muted)">暂无完成记录</span>
              </div>
              <div v-if="recurringRecentOccurrences.length" style="display: flex; flex-direction: column; gap: 4px">
                <div v-for="entry in recurringRecentOccurrences" :key="entry.date" class="source-row" style="font-size: 11px; gap: 8px">
                  <span class="mono">{{ entry.date }}</span>
                  <span style="flex: 1; color: var(--text-muted)">{{ entry.completion ? `完成记录 ${formatRecurringCompletion(entry.completion.completedAt)}` : '暂无完成记录' }}</span>
                  <button type="button" class="text-btn" @click="recurringCompletionDate = entry.date">{{ entry.completion ? '修改记录' : '记录完成' }}</button>
                </div>
              </div>
              <div v-if="recurringCompletionDraftDates.length" aria-label="未保存的完成记录草稿" style="display: flex; gap: 5px; align-items: center; flex-wrap: wrap; font-size: 11px; color: var(--text-muted)">
                <span>未保存草稿：</span>
                <button v-for="date in recurringCompletionDraftDates" :key="date || 'unselected'" type="button" class="text-btn mono" @click="recurringCompletionDate = date">{{ date || '未选期次' }}</button>
              </div>
              <div style="display: flex; gap: 6px; align-items: center; flex-wrap: wrap">
                <RecurringOccurrenceInput v-model="recurringCompletionDate" :item="activeItem" :anchor-date="store.currentDate" label="完成期次" />
                <label style="display: inline-flex; align-items: center; gap: 4px; font-size: 11px">实际完成日期 <input v-model="recurringCompletedAt" type="date" class="mini-input mono" aria-label="实际完成日期" /></label>
                <label style="display: inline-flex; align-items: center; gap: 4px; font-size: 11px">时间（可选） <input v-model="recurringCompletedTime" type="time" class="mini-input mono" aria-label="实际完成时间（可选）" /></label>
                <input v-model="recurringCompletionNote" class="mini-input" style="flex: 1; min-width: 110px" placeholder="完成说明（可选）" aria-label="周期任务完成说明" />
                <button type="button" class="btn-secondary" @click="saveRecurringCompletion">保存完成记录</button>
              </div>
            </div>
          </section>
          <div
            v-if="!activeItem.recurrence && activeItem.status === '已终止'"
            style="
              padding: 10px 12px;
              border-radius: var(--radius-md);
              background: var(--danger-soft);
              border: 1px solid rgba(220, 38, 38, 0.25);
              font-size: 12px;
            "
          >
            <div style="font-weight: 650; color: var(--danger); margin-bottom: 3px">
              ⛔ 已终止归档（永久留存全部历史与来源）
            </div>
            <div>原因：{{ activeItem.terminationReason || '明确不再开展' }}</div>
          </div>

          <div class="section-block">
            <div class="section-block-title" style="margin-bottom: 6px">
              <span>事项核心信息与归属</span>
            </div>
            <div style="display: flex; flex-direction: column; gap: 6px">
              <label style="display: flex; flex-direction: column; gap: 2px">
                <span class="kv-label">事项标题</span>
                <MentionEditor
                  v-model="titleDraft"
                  rows="1"
                  class="mini-input"
                  style="width: 100%; height: 27px; font-size: 12px; font-weight: 600"
                  placeholder="输入事项标题..."
                  aria-label="事项标题"
                  @blur="commitItemTitle"
                  @keydown.enter.prevent="commitItemTitle"
                />
              </label>
              <label style="display: flex; flex-direction: column; gap: 2px">
                <span class="kv-label">摘要与背景说明</span>
                <MentionEditor
                  v-model="summaryDraft"
                  rows="2"
                  class="field-textarea"
                  style="min-height: 44px; font-size: 11.5px; padding: 5px 8px"
                  placeholder="补充事项背景、验收口径或说明..."
                  aria-label="事项摘要"
                  @change="commitItemSummary"
                />
              </label>
              <div style="display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px">
                <label style="display: flex; flex-direction: column; gap: 2px">
                  <span class="kv-label">主责人</span>
                  <select
                    :value="activeItem.ownerId"
                    class="mini-select"
                    style="width: 100%; height: 26px; font-size: 11.5px"
                    aria-label="主责人"
                    @change="handleItemOwnerChange"
                  >
                    <option v-if="itemOwner?.archived" :value="itemOwner.id" disabled>
                      @{{ itemOwner.name }}（已停用·仅历史保留）
                    </option>
                    <optgroup v-if="store.internalActivePeople.length > 0" label="内部活跃成员">
                      <option v-for="p in store.internalActivePeople" :key="p.id" :value="p.id">
                        @{{ p.name }}
                      </option>
                    </optgroup>
                    <optgroup v-if="externalActivePeople.length > 0" label="外部协作人员">
                      <option v-for="p in externalActivePeople" :key="p.id" :value="p.id">
                        @{{ p.name }}
                      </option>
                    </optgroup>
                  </select>
                </label>
                <label style="display: flex; flex-direction: column; gap: 2px">
                  <span class="kv-label">归属主项目</span>
                  <select
                    :value="activeItem.projectId"
                    class="mini-select"
                    style="width: 100%; height: 26px; font-size: 11.5px"
                    aria-label="归属主项目"
                    @change="handleItemProjectChange"
                  >
                    <option value="">无归属项目（日常管理）</option>
                    <option v-for="proj in itemProjectOptions" :key="proj.id" :value="proj.id">
                      {{ proj.name }}{{ proj.archived ? ' (已归档)' : '' }}
                    </option>
                  </select>
                </label>
              </div>
            </div>
          </div>

          <!-- Hierarchy (Parent Requirement + Direct Children & Quick Add) -->
          <div class="section-block">
            <div class="section-block-title">
              <span>父子层级关系与子项拆解</span>
              <button
                v-if="activeParentItem"
                type="button"
                class="text-btn"
                @click="store.openInspector('item', activeParentItem.id)"
              >
                跳转上级 {{ activeParentItem.id }} →
              </button>
            </div>
            <div style="display: flex; flex-direction: column; gap: 8px">
              <label style="display: flex; flex-direction: column; gap: 2px">
                <span class="kv-label">上级需求（支持无限父子层级，仅可选需求节点）</span>
                <select
                  :value="activeItem.parentId ?? ''"
                  class="mini-select"
                  style="width: 100%; height: 26px; font-size: 11.5px"
                  aria-label="上级需求"
                  @change="handleParentChange"
                >
                  <option value="">无上级（顶层独立）</option>
                  <option v-for="opt in parentRequirementOptions" :key="opt.id" :value="opt.id">
                    {{ opt.label }}
                  </option>
                </select>
              </label>

              <div
                v-if="activeParentItem"
                class="source-row"
                style="cursor: pointer"
                @click="store.openInspector('item', activeParentItem.id)"
              >
                <div style="display: flex; align-items: center; gap: 6px; min-width: 0; flex: 1">
                  <span class="pill violet pill-square" style="flex-shrink: 0">上级需求</span>
                  <span style="overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-weight: 550">
                    {{ activeParentItem.id }} · {{ activeParentItem.title }}
                  </span>
                </div>
                <span class="text-btn">查看详情 →</span>
              </div>

              <template v-if="activeItem.type === '需求'">
                <div style="display: flex; align-items: center; justify-content: space-between; margin-top: 2px">
                  <span class="kv-label">直接下级子需求与任务 ({{ directChildItems.length }})</span>
                </div>
                <div v-if="directChildItems.length > 0" class="source-chip-list">
                  <div
                    v-for="child in directChildItems"
                    :key="child.id"
                    class="source-row"
                    style="cursor: pointer"
                    @click="store.openInspector('item', child.id)"
                  >
                    <div style="min-width: 0; flex: 1">
                      <div style="display: flex; align-items: center; gap: 5px">
                        <span
                          class="pill pill-square"
                          :class="child.type === '需求' ? 'violet' : 'accent'"
                          style="font-size: 10px; padding: 1px 5px; flex-shrink: 0"
                        >
                          {{ child.type }}
                        </span>
                        <span style="font-weight: 550; overflow: hidden; text-overflow: ellipsis; white-space: nowrap">
                          {{ child.id }} · {{ child.title }}
                        </span>
                      </div>
                      <div style="font-size: 10.5px; color: var(--text-muted); margin-top: 2px">
                        @{{ store.getPerson(child.ownerId).name.split(' ')[0] }}
                        · {{ child.recurrence ? (child.recurrence.frequency === 'weekly' ? '每周' : '每月') : (child.dueDate || '未设截止') }}
                        · 累计 {{ (store.workspaceRollup.byItemId.get(child.id)?.cumulativeHours ?? 0).toFixed(1) }}h
                      </div>
                    </div>
                    <span
                      class="pill"
                      :class="child.recurrence ? 'accent' : pillTone(store.getStatusMeta(child.status).tone)"
                      style="flex-shrink: 0"
                    >
                      {{ child.recurrence ? '周期任务' : child.status }}
                    </span>
                  </div>
                </div>
                <div v-else style="font-size: 11.5px; color: var(--text-muted)">
                  暂无下级子需求或任务，可在下方直接拆解添加。
                </div>

                <form
                  style="display: flex; gap: 6px; align-items: center; flex-wrap: wrap"
                  @submit.prevent="submitQuickChild"
                >
                  <select
                    v-model="childTypeDraft"
                    class="mini-select"
                    style="width: 82px; height: 26px; font-size: 11.5px"
                    aria-label="子项类型"
                  >
                    <option value="任务">任务</option>
                    <option value="需求">子需求</option>
                  </select>
                  <input
                    v-model="childTitleDraft"
                    type="text"
                    class="mini-input"
                    style="flex: 1; min-width: 140px; height: 26px; font-size: 11.5px"
                    placeholder="输入子需求或任务标题（自动继承项目与合同模块）..."
                    aria-label="新建子项标题"
                  />
                  <button
                    type="submit"
                    class="btn-secondary"
                    style="height: 26px; font-size: 11.5px"
                    :disabled="!childTitleDraft.trim()"
                  >
                    <Plus :size="12" />
                    <span>新建子项</span>
                  </button>
                </form>
              </template>
            </div>
          </div>

          <!-- Due Date (Optional), Risk Flag & Deduplicated Hours Rollup -->
          <div class="section-block">
            <div class="section-block-title">
              <span>{{ activeItem.recurrence ? '风险标记与工时汇总' : '截止日期、风险标记与工时汇总' }}</span>
              <span
                v-if="itemRollupBucket.descendantHours > 0"
                class="pill accent tabular"
                style="font-size: 10.5px"
              >
                累计 {{ itemRollupBucket.cumulativeHours.toFixed(1) }}h
              </span>
            </div>
            <div style="display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px; margin-bottom: 8px">
              <div v-if="!activeItem.recurrence" style="display: flex; flex-direction: column; gap: 3px">
                <div style="display: flex; align-items: center; justify-content: space-between">
                  <span class="kv-label">截止日期（可选）</span>
                  <button
                    v-if="dueDateDraft || activeItem.dueDate"
                    type="button"
                    class="text-btn"
                    style="font-size: 10.5px"
                    @click="clearDueDate"
                  >
                    清空
                  </button>
                </div>
                <input
                  v-model="dueDateDraft"
                  type="date"
                  class="mini-input mono"
                  style="width: 100%; height: 26px; font-size: 11.5px"
                  aria-label="截止日期"
                  @change="commitDueDate"
                />
              </div>

              <div style="display: flex; flex-direction: column; gap: 3px">
                <span class="kv-label">风险标记</span>
                <button
                  type="button"
                  class="btn-secondary"
                  style="height: 26px; justify-content: flex-start; font-size: 11.5px"
                  :style="
                    activeItem.riskFlag
                      ? { background: 'var(--danger-soft)', borderColor: 'rgba(220, 38, 38, 0.35)', color: 'var(--danger)' }
                      : undefined
                  "
                  @click="toggleRiskFlag"
                >
                  <span>{{ activeItem.riskFlag ? '⚠ 已标记风险（点击取消）' : '☆ 正常（点击标记风险）' }}</span>
                </button>
              </div>
            </div>

            <label
              v-if="activeItem.riskFlag || activeItem.riskNote"
              style="display: flex; flex-direction: column; gap: 3px; margin-bottom: 8px"
            >
              <span class="kv-label">风险说明</span>
              <input
                v-model="riskNoteDraft"
                type="text"
                class="mini-input"
                style="width: 100%; height: 26px; font-size: 11.5px"
                placeholder="填写风险原因、卡点影响或缓解措施..."
                aria-label="风险说明"
                @change="commitRiskNote"
                @keydown.enter.prevent="commitRiskNote"
              />
            </label>

            <div
              style="
                display: grid;
                grid-template-columns: repeat(2, minmax(0, 1fr));
                gap: 8px;
                padding-top: 8px;
                border-top: 1px solid var(--border-hairline);
              "
            >
              <div class="kv-item">
                <span class="kv-label">本级直接投入</span>
                <span class="kv-val tabular">
                  {{ itemRollupBucket.directHours.toFixed(1) }}h
                  <span style="font-size: 11px; color: var(--text-muted); font-weight: 400">
                    ({{ store.hoursToManDays(itemRollupBucket.directHours).toFixed(2) }} 人天)
                  </span>
                </span>
              </div>
              <div class="kv-item">
                <span class="kv-label">含下级累计投入（已去重）</span>
                <span class="kv-val tabular">
                  {{ itemRollupBucket.cumulativeHours.toFixed(1) }}h
                  <span style="font-size: 11px; color: var(--text-muted); font-weight: 400">
                    ({{ store.hoursToManDays(itemRollupBucket.cumulativeHours).toFixed(2) }} 人天)
                  </span>
                </span>
              </div>
            </div>
          </div>

          <!-- Contract Module, Scope & On-Demand Local Working Directory -->
          <div class="section-block">
            <div class="section-block-title">
              <span>合同功能模块与本地工作目录</span>
              <div class="seg-group">
                <button
                  type="button"
                  class="seg-btn"
                  style="padding: 1px 7px; font-size: 10.5px"
                  :class="{ active: itemEffectiveContractScope === 'in' }"
                  @click="setContractScope('in')"
                >
                  合同内
                </button>
                <button
                  type="button"
                  class="seg-btn"
                  style="padding: 1px 7px; font-size: 10.5px"
                  :class="{ active: itemEffectiveContractScope === 'out' }"
                  @click="setContractScope('out')"
                >
                  合同外
                </button>
              </div>
            </div>

            <div style="display: flex; flex-direction: column; gap: 8px">
              <label style="display: flex; flex-direction: column; gap: 2px">
                <span class="kv-label">合同 / 多级功能模块</span>
                <select
                  :value="selectedContractModuleKey"
                  class="mini-select"
                  style="width: 100%; height: 26px; font-size: 11.5px"
                  aria-label="合同功能模块"
                  @change="handleContractModuleChange"
                >
                  <option value="">未关联合同功能模块</option>
                  <option v-if="activeItem.parentId" value="__INHERIT__">跟随上级需求继承功能模块</option>
                  <optgroup
                    v-for="grp in contractModuleSelectGroups"
                    :key="grp.contractId"
                    :label="grp.contractLabel"
                  >
                    <option :value="`${grp.contractId}\u0000`">
                      仅关联合同（未指定功能模块）
                    </option>
                    <option v-for="mod in grp.modules" :key="mod.value" :value="mod.value">
                      {{ mod.label }}
                    </option>
                  </optgroup>
                </select>
              </label>

              <!-- Module Change Directory Migration Prompt -->
              <div
                v-if="pendingDirMigration && pendingDirMigration.itemId === activeItem.id"
                style="
                  padding: 8px 10px;
                  border-radius: var(--radius-sm);
                  background: var(--warn-soft);
                  border: 1px solid rgba(217, 119, 6, 0.32);
                  display: flex;
                  flex-direction: column;
                  gap: 6px;
                  font-size: 11.5px;
                "
              >
                <div style="font-weight: 650; color: var(--warn)">
                  {{
                    /^(?:[A-Za-z]:[\\/]|\/|\\\\|\/\/)/.test(pendingDirMigration.oldDir)
                      ? '所属项目或目录路径已变更，是否迁移本地工作文件夹至当前项目目录？'
                      : '所属功能模块已变更，是否同步迁移本地工作文件夹？'
                  }}
                </div>
                <div class="mono" style="font-size: 10.5px; color: var(--text-secondary); word-break: break-all">
                  <div>原目录：{{ pendingDirMigration.oldDir }}</div>
                  <div>新目录：{{ pendingDirMigration.newDir }}</div>
                </div>
                <div style="display: flex; gap: 6px; align-items: center">
                  <button
                    type="button"
                    class="btn-primary"
                    style="height: 24px; font-size: 11px; padding: 0 9px"
                    :disabled="migratingDir"
                    @click="confirmMigrateDirectory"
                  >
                    {{ migratingDir ? '迁移中...' : '同步迁移文件夹' }}
                  </button>
                  <button
                    type="button"
                    class="btn-ghost"
                    style="height: 24px; font-size: 11px; padding: 0 7px"
                    @click="dismissPendingDirMigration"
                  >
                    暂不迁移
                  </button>
                </div>
              </div>

              <!-- Local Working Directory (On-Demand Creation) -->
              <div
                style="
                  padding: 8px 9px;
                  border-radius: var(--radius-sm);
                  background: var(--bg-surface-2);
                  border: 1px solid var(--border-hairline);
                  display: flex;
                  flex-direction: column;
                  gap: 6px;
                "
              >
                <div style="display: flex; align-items: center; justify-content: space-between; gap: 6px; flex-wrap: wrap">
                  <span class="kv-label">本地工作目录（首次粘贴截图或添加附件时按需创建目录）</span>
                  <span
                    class="pill pill-square"
                    :class="activeItem.boundFolderPath ? 'ok' : 'slate'"
                    style="font-size: 10px"
                  >
                    {{ activeItem.boundFolderPath ? '已绑定自定义目录' : '按规则自动映射' }}
                  </span>
                </div>
                <div class="mono" style="font-size: 11px; color: var(--text-primary); word-break: break-all">
                  {{ itemExpectedDir || '04 工作记录/未关联合同模块的工作' }}
                </div>
                <div style="display: flex; gap: 6px; align-items: center; flex-wrap: wrap">
                  <button
                    type="button"
                    class="btn-secondary"
                    style="height: 24px; font-size: 11px; padding: 0 8px"
                    @click="handleBindWorkItemFolder"
                  >
                    <FolderOpen :size="12" />
                    <span>绑定已有文件夹</span>
                  </button>
                  <button
                    type="button"
                    class="btn-secondary"
                    style="height: 24px; font-size: 11px; padding: 0 8px"
                    @click="handleOpenWorkItemDir"
                  >
                    <span>打开目录</span>
                  </button>
                  <button
                    v-if="activeItem.boundFolderPath"
                    type="button"
                    class="text-btn"
                    style="font-size: 11px; color: var(--text-muted)"
                    @click="store.bindWorkItemFolder(activeItem.id, '')"
                  >
                    恢复默认规则目录
                  </button>
                </div>
                <form
                  v-if="editingManualDir"
                  style="display: flex; gap: 6px; align-items: center; margin-top: 2px"
                  @submit.prevent="submitManualFolderBind"
                >
                  <input
                    v-model="manualDirDraft"
                    type="text"
                    class="mini-input mono"
                    style="flex: 1; height: 24px; font-size: 11px"
                    placeholder="输入相对项目根目录的文件夹路径..."
                    aria-label="自定义相对工作目录"
                  />
                  <button type="submit" class="btn-primary" style="height: 24px; font-size: 11px; padding: 0 8px">
                    确认绑定
                  </button>
                  <button
                    type="button"
                    class="btn-ghost"
                    style="height: 24px; font-size: 11px; padding: 0 6px"
                    @click="editingManualDir = false"
                  >
                    取消
                  </button>
                </form>
              </div>
            </div>
          </div>

          <!-- Personal @Mention Todos linked to this WorkItem -->
          <div class="section-block">
            <div class="section-block-title">
              <span>事项关联的历史 @待办 ({{ itemMentionTodos.filter((t) => t.status === 'pending').length }} 待处理 / 共 {{ itemMentionTodos.length }})</span>
            </div>
            <div v-if="itemMentionTodos.length > 0" class="source-chip-list">
              <label
                v-for="todo in itemMentionTodos"
                :key="todo.id"
                class="source-row"
                style="cursor: pointer; align-items: flex-start"
              >
                <div style="display: flex; align-items: flex-start; gap: 7px; min-width: 0; flex: 1">
                  <input
                    type="checkbox"
                    style="margin-top: 2px"
                    :checked="todo.status === 'done'"
                    @change="store.toggleMentionTodo(todo.id)"
                  />
                  <div style="min-width: 0; flex: 1">
                    <div style="display: flex; align-items: center; gap: 5px; flex-wrap: wrap">
                      <span
                        class="mention-tag"
                        @click.stop.prevent="store.openInspector('person', todo.personId)"
                      >
                        @{{ store.getPerson(todo.personId).name }}
                      </span>
                      <span class="pill slate pill-square" style="font-size: 10px">
                        {{ mentionSourceLabel(todo.sourceKind) }}
                      </span>
                      <span v-if="todo.dueDate" class="mono" style="font-size: 10.5px; color: var(--text-muted)">
                        {{ todo.dueDate }}
                      </span>
                    </div>
                    <div
                      style="margin-top: 3px; word-break: break-word"
                      :style="{
                        textDecoration: todo.status === 'done' ? 'line-through' : 'none',
                        color: todo.status === 'done' ? 'var(--text-muted)' : 'var(--text-primary)',
                      }"
                    >
                      <MentionText :text="todo.text" />
                    </div>
                  </div>
                </div>
                <span
                  class="pill"
                  :class="todo.status === 'done' ? 'ok' : 'warn'"
                  style="flex-shrink: 0"
                >
                  {{ todo.status === 'done' ? '已处理' : '待处理' }}
                </span>
              </label>
            </div>
            <div v-else style="font-size: 11.5px; color: var(--text-muted)">
              暂无历史 @待办；在推进记录或正文中 @人员 会加入事项参与人
            </div>
          </div>

          <div class="kv-grid">
            <div class="kv-item">
              <span class="kv-label">提出时间 / 已存续</span>
              <span class="kv-val tabular">
                {{ activeItem.raisedAt || '未记录' }}
                <template v-if="itemAgeDays !== null">
                  · <strong>{{ activeItem.raisedPrecision === 'month' ? '约 ' : '' }}{{ itemAgeDays }} 天</strong>
                </template>
              </span>
            </div>
            <div class="kv-item">
              <span class="kv-label">最近有效推进 / 未动天数</span>
              <span class="kv-val tabular">
                {{ itemEffectiveLastMovedAt || '未记录' }}
                <strong
                  v-if="itemStaleDays !== null"
                  :style="{
                    color: itemStaleDays >= 14 && itemIsActive ? 'var(--danger)' : 'inherit',
                  }"
                >
                  · {{ itemStaleDays }} 天
                </strong>
              </span>
            </div>
            <div v-if="!activeItem.recurrence" class="kv-item">
              <span class="kv-label">计划完成时间 (可空)</span>
              <input
                v-model="plannedAtDraft"
                type="date"
                class="mini-input mono"
                style="width: 100%; height: 25px; font-size: 11.5px"
                aria-label="计划完成时间"
                @change="commitPlannedAndFollowUp"
              />
            </div>
            <div v-if="!activeItem.recurrence" class="kv-item">
              <span class="kv-label">下次跟进提醒日期</span>
              <input
                v-model="nextFollowUpAtDraft"
                type="date"
                class="mini-input mono"
                style="width: 100%; height: 25px; font-size: 11.5px"
                aria-label="下次跟进提醒日期"
                @change="commitPlannedAndFollowUp"
              />
            </div>
            <div
              class="kv-item"
              style="grid-column: 1 / -1; border-top: 1px solid var(--border-hairline); padding-top: 8px; margin-top: 2px"
            >
              <div style="display: flex; align-items: center; justify-content: space-between; gap: 8px; margin-bottom: 4px">
                <span class="kv-label">历史提出日期与精度（修改不影响最近推进时间）</span>
              </div>
              <div style="display: grid; grid-template-columns: 112px minmax(0, 1fr); gap: 8px">
                <label style="display: flex; flex-direction: column; gap: 2px">
                  <span class="kv-label">提出时间精度</span>
                  <select
                    v-model="raisedPrecisionDraft"
                    class="mini-select"
                    style="width: 100%; height: 26px; font-size: 11.5px"
                    aria-label="提出时间精度"
                    @change="handleRaisedPrecisionChange"
                  >
                    <option value="day">精确到日</option>
                    <option value="month">精确到月</option>
                    <option value="unknown">时间不明</option>
                  </select>
                </label>
                <label style="display: flex; flex-direction: column; gap: 2px">
                  <span class="kv-label">提出时间</span>
                  <input
                    v-if="raisedPrecisionDraft === 'day'"
                    v-model="raisedAtDraft"
                    type="date"
                    class="mini-input mono"
                    style="width: 100%; height: 26px; font-size: 11.5px"
                    aria-label="提出日期"
                    @change="commitRaisedMeta"
                  />
                  <input
                    v-else-if="raisedPrecisionDraft === 'month'"
                    v-model="raisedAtDraft"
                    type="month"
                    class="mini-input mono"
                    style="width: 100%; height: 26px; font-size: 11.5px"
                    aria-label="提出月份"
                    @change="commitRaisedMeta"
                  />
                  <input
                    v-else
                    v-model="raisedAtDraft"
                    type="text"
                    class="mini-input"
                    style="width: 100%; height: 26px; font-size: 11.5px"
                    placeholder="选填，如：时间不明 / 约去年底"
                    aria-label="模糊提出时间说明"
                    @change="commitRaisedMeta"
                    @keydown.enter.prevent="commitRaisedMeta"
                  />
                </label>
              </div>
            </div>
            <div
              v-if="!activeItem.recurrence"
              class="kv-item"
              style="grid-column: 1 / -1; border-top: 1px solid var(--border-hairline); padding-top: 8px; margin-top: 2px"
            >
              <div style="display: flex; align-items: center; justify-content: space-between; gap: 8px; margin-bottom: 4px">
                <span class="kv-label">日历排期（用于日历跨天条）</span>
                <button
                  v-if="scheduleStartDraft || scheduleEndDraft || activeItem.startDate || activeItem.endDate"
                  type="button"
                  class="text-btn"
                  @click="clearScheduleDates"
                >
                  清除排期
                </button>
              </div>
              <div style="display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px">
                <label style="display: flex; flex-direction: column; gap: 2px">
                  <span class="kv-label">排期开始</span>
                  <input
                    v-model="scheduleStartDraft"
                    type="date"
                    class="mini-input mono"
                    style="width: 100%; height: 26px; font-size: 11.5px"
                    aria-label="排期开始日期"
                    @change="commitScheduleDates"
                  />
                </label>
                <label style="display: flex; flex-direction: column; gap: 2px">
                  <span class="kv-label">排期结束</span>
                  <input
                    v-model="scheduleEndDraft"
                    type="date"
                    class="mini-input mono"
                    style="width: 100%; height: 26px; font-size: 11.5px"
                    aria-label="排期结束日期"
                    @change="commitScheduleDates"
                  />
                </label>
              </div>
            </div>
          </div>

          <!-- Project Scope & Related Projects -->
          <div class="section-block">
            <div class="section-block-title">
              <span>跨项目关联</span>
              <span
                v-if="itemOwner"
                class="mention-tag"
                @click="store.openInspector('person', itemOwner.id)"
              >
                @{{ itemOwner.name }}
              </span>
            </div>
            <div style="display: flex; gap: 5px; flex-wrap: wrap; align-items: center">
              <span
                v-if="itemProject"
                class="pill accent pill-square"
                style="cursor: pointer"
                @click="store.openInNewTab('items', itemProject.id)"
              >
                主项目：{{ itemProject.name }}
              </span>
              <span v-else class="pill slate pill-square">未指定主项目</span>
              <span
                v-for="rp in itemRelatedProjects"
                :key="rp.id"
                class="pill violet pill-square"
                style="gap: 4px"
              >
                <span style="cursor: pointer" @click="store.openInNewTab('items', rp.id)">
                  关联：{{ rp.name }}
                </span>
                <button
                  type="button"
                  title="移除跨项目关联"
                  aria-label="移除跨项目关联"
                  style="border: none; background: transparent; padding: 0 2px; font-size: 12px; line-height: 1; color: inherit; opacity: 0.8"
                  @click.stop="store.toggleWorkItemRelatedProject(activeItem.id, rp.id)"
                >
                  ×
                </button>
              </span>
              <select
                v-if="availableRelatedProjects.length > 0"
                v-model="relatedProjectToAdd"
                class="mini-select"
                style="height: 24px; font-size: 11px; max-width: 170px"
                aria-label="添加关联项目"
                @change="handleAddRelatedProject"
              >
                <option value="">+ 关联其他项目...</option>
                <option v-for="proj in availableRelatedProjects" :key="proj.id" :value="proj.id">
                  {{ proj.name }}
                </option>
              </select>
            </div>
          </div>

          <!-- Participants Section -->
          <div class="section-block">
            <div class="section-block-title">
              <span>参与人员 ({{ itemParticipants.length }})</span>
              <select
                v-if="availableInternalParticipants.length > 0 || availableExternalParticipants.length > 0"
                v-model="participantToAdd"
                class="mini-select"
                style="height: 24px; font-size: 11px; max-width: 150px"
                aria-label="添加参与人员"
                @change="handleAddParticipant"
              >
                <option value="">+ 添加参与人...</option>
                <optgroup v-if="availableInternalParticipants.length > 0" label="内部活跃成员">
                  <option v-for="p in availableInternalParticipants" :key="p.id" :value="p.id">
                    @{{ p.name }}
                  </option>
                </optgroup>
                <optgroup v-if="availableExternalParticipants.length > 0" label="外部协作人员">
                  <option v-for="p in availableExternalParticipants" :key="p.id" :value="p.id">
                    @{{ p.name }}
                  </option>
                </optgroup>
              </select>
            </div>
            <div style="display: flex; gap: 5px; flex-wrap: wrap; align-items: center">
              <template v-if="itemParticipants.length > 0">
                <span
                  v-for="person in itemParticipants"
                  :key="person.id"
                  class="mention-tag"
                  style="gap: 4px"
                >
                  <span @click="store.openInspector('person', person.id)">
                    @{{ person.name }}
                  </span>
                  <button
                    type="button"
                    title="移除参与人员"
                    aria-label="移除参与人员"
                    style="border: none; background: transparent; padding: 0 2px; font-size: 12px; line-height: 1; color: inherit; opacity: 0.8; cursor: pointer"
                    @click.stop="store.toggleWorkItemParticipant(activeItem.id, person.id)"
                  >
                    ×
                  </button>
                </span>
              </template>
              <span v-else style="font-size: 11.5px; color: var(--text-muted)">
                暂未添加协作成员（可按需从右上角选择）
              </span>
            </div>
          </div>

          <!-- Multi-Person Assignments Section -->
          <div class="section-block">
            <div class="section-block-title">
              <span>多人分工（按需添加，不自动通知对方）</span>
              <span class="tabular" style="font-weight: 500; color: var(--text-muted)">
                {{ itemAssignments.length }} 项
              </span>
            </div>
            <div class="source-chip-list" style="margin-bottom: 8px">
              <template v-if="itemAssignments.length > 0">
                <div
                  v-for="asg in itemAssignments"
                  :key="asg.id"
                  class="source-row"
                  style="gap: 6px"
                >
                  <div style="display: flex; align-items: center; gap: 6px; min-width: 0; flex: 1">
                    <span
                      class="mention-tag"
                      style="flex-shrink: 0"
                      @click="store.openInspector('person', asg.personId)"
                    >
                      @{{ store.getPerson(asg.personId).name.split(' ')[0] }}
                    </span>
                    <span style="word-break: break-word; color: var(--text-primary)">
                      {{ asg.task }}
                    </span>
                  </div>
                  <div style="display: flex; align-items: center; gap: 4px; flex-shrink: 0">
                    <input
                      type="date"
                      class="mini-input mono"
                      style="width: 112px; height: 22px; font-size: 10.5px; padding: 0 4px"
                      :value="asg.dueDate ?? ''"
                      title="分工目标日期（可选）"
                      aria-label="分工目标日期"
                      @change="handleAssignmentDueDateChange(asg.id, $event)"
                    />
                    <select
                      class="inline-status-select pill"
                      :class="assignmentStatusTone(asg.status)"
                      :value="asg.status"
                      aria-label="变更分工状态"
                      @change="handleAssignmentStatusChange(asg.id, $event)"
                    >
                      <option v-for="st in ASSIGNMENT_STATUSES" :key="st" :value="st">
                        {{ st }}
                      </option>
                    </select>
                    <button
                      type="button"
                      class="icon-btn"
                      style="width: 20px; height: 20px; font-size: 13px"
                      title="移除该分工"
                      aria-label="移除该分工"
                      @click="store.removeWorkItemAssignment(activeItem.id, asg.id)"
                    >
                      ×
                    </button>
                  </div>
                </div>
              </template>
              <div v-else style="font-size: 11.5px; color: var(--text-muted)">
                暂无多人分工，可在下方快速拆分各角色任务。
              </div>
            </div>
            <form
              style="display: flex; gap: 6px; align-items: center; flex-wrap: wrap"
              @submit.prevent="submitAssignment"
            >
              <select
                v-model="asgPersonId"
                class="mini-select"
                style="width: 115px; height: 26px; font-size: 11.5px"
                aria-label="分工执行人"
              >
                <optgroup v-if="store.internalActivePeople.length > 0" label="内部活跃成员">
                  <option v-for="p in store.internalActivePeople" :key="p.id" :value="p.id">
                    @{{ p.name }}
                  </option>
                </optgroup>
                <optgroup v-if="externalActivePeople.length > 0" label="外部协作人员">
                  <option v-for="p in externalActivePeople" :key="p.id" :value="p.id">
                    @{{ p.name }}
                  </option>
                </optgroup>
              </select>
              <input
                v-model="asgTaskDraft"
                type="text"
                class="mini-input"
                style="flex: 1; min-width: 120px; height: 26px; font-size: 11.5px"
                placeholder="输入具体分工内容..."
              />
              <input
                v-model="asgDueDateDraft"
                type="date"
                class="mini-input mono"
                style="width: 118px; height: 26px; font-size: 11px"
                title="目标日期（可选）"
                aria-label="分工目标日期（可选）"
              />
              <button
                type="submit"
                class="btn-secondary"
                style="height: 26px; font-size: 11.5px"
                :disabled="!asgTaskDraft.trim()"
              >
                添加分工
              </button>
            </form>
          </div>

          <!-- Optional Actionable Follow-up, Estimate & Related Items -->
          <div class="section-block">
            <div class="section-block-title" style="margin-bottom: 6px">
              <span>跟进动作、预计工时与关联事项（选填）</span>
              <span v-if="activeItem.estimatedHours" class="pill slate tabular" style="font-size: 10.5px">
                已录 {{ itemTotalHours.toFixed(1) }}h / 预计 {{ activeItem.estimatedHours }}h
              </span>
            </div>
            <div style="display: grid; grid-template-columns: 1fr 1fr; gap: 6px; margin-bottom: 6px">
              <label style="display: flex; flex-direction: column; gap: 2px">
                <span class="kv-label">在等谁 / 等什么</span>
                <input
                  v-model="waitingOnDraft"
                  type="text"
                  class="mini-input"
                  style="height: 25px; font-size: 11.5px"
                  placeholder="如：等甲方确认报价"
                  @change="commitFollowUpFields"
                />
              </label>
              <label style="display: flex; flex-direction: column; gap: 2px">
                <span class="kv-label">下一步具体动作</span>
                <input
                  v-model="nextActionDraft"
                  type="text"
                  class="mini-input"
                  style="height: 25px; font-size: 11.5px"
                  placeholder="如：周五电话跟进签字"
                  @change="commitFollowUpFields"
                />
              </label>
              <label style="display: flex; flex-direction: column; gap: 2px">
                <span class="kv-label">下次回顾日期</span>
                <input
                  v-model="reviewAtDraft"
                  type="date"
                  class="mini-input mono"
                  style="height: 25px; font-size: 11.5px"
                  @change="commitFollowUpFields"
                />
              </label>
              <label style="display: flex; flex-direction: column; gap: 2px">
                <span class="kv-label">预计投入 (小时)</span>
                <input
                  v-model="estimatedHoursDraft"
                  type="number"
                  min="0.5"
                  step="0.5"
                  class="mini-input tabular"
                  style="height: 25px; font-size: 11.5px"
                  placeholder="留空不设预计"
                  @change="commitFollowUpFields"
                />
              </label>
            </div>
            <div style="display: flex; gap: 5px; flex-wrap: wrap; align-items: center">
              <span
                v-for="lid in activeItem.linkedItemIds ?? []"
                :key="lid"
                class="pill slate pill-square"
                style="gap: 4px"
              >
                <span style="cursor: pointer" @click="store.openInspector('item', lid)">
                  依赖/关联：{{ lid }}
                </span>
                <button
                  type="button"
                  style="border: none; background: transparent; padding: 0; color: inherit; cursor: pointer"
                  @click.stop="removeLinkedItem(lid)"
                >
                  ×
                </button>
              </span>
              <select
                v-if="availableLinkedItems.length > 0"
                v-model="linkedItemToAdd"
                class="mini-select"
                style="height: 24px; font-size: 11px; max-width: 190px"
                aria-label="关联其他事项"
                @change="handleAddLinkedItem"
              >
                <option value="">+ 关联依赖/同源事项...</option>
                <option v-for="w in availableLinkedItems" :key="w.id" :value="w.id">
                  {{ w.id }} · {{ w.title.slice(0, 14) }}
                </option>
              </select>
            </div>
          </div>

          <!-- Optional Dev Stage / Tag -->
          <div class="section-block">
            <div class="section-block-title" style="margin-bottom: 6px">
              <span>研发阶段/标签（可选）</span>
              <span v-if="activeItem.devStage" class="pill slate pill-square">
                {{ activeItem.devStage }}
              </span>
            </div>
            <input
              v-model="devStageDraft"
              type="text"
              class="mini-input"
              style="width: 100%; height: 26px; font-size: 11.5px"
              placeholder="例如：需求评审 / 联调中 / 待提测 / V2.1（回车或失焦自动保存）"
              @blur="commitDevStage"
              @keydown.enter.prevent="commitDevStage"
            />
          </div>

          <!-- Optional Contract Reference -->
          <div class="section-block">
            <div class="section-block-title">
              <span>合同条款依据 (按需关联，非强制)</span>
              <div v-if="activeItem.contractRef" style="display: flex; align-items: center; gap: 8px">
                <button
                  type="button"
                  class="text-btn"
                  @click="jumpToContract(activeItem.contractRef.contractId)"
                >
                  查看合同 →
                </button>
                <button
                  type="button"
                  class="text-btn"
                  style="color: var(--text-muted)"
                  @click="store.setWorkItemContractRef(activeItem.id, null)"
                >
                  解除关联
                </button>
              </div>
            </div>
            <div
              v-if="activeItem.contractRef"
              style="font-size: 12px; color: var(--text-primary); margin-bottom: 6px"
            >
              📄 {{ activeContractSummary }}
            </div>
            <template v-if="contractClauseOptions.length > 0">
              <select
                class="mini-select"
                style="width: 100%; height: 26px; font-size: 11.5px"
                :value="selectedContractClauseKey"
                aria-label="关联合同条款"
                @change="handleContractClauseChange"
              >
                <option value="">
                  {{ activeItem.contractRef ? '不关联合同条款（清除）' : '+ 选择要关联的合同条款...' }}
                </option>
                <option
                  v-if="
                    activeItem.contractRef &&
                    !contractClauseOptions.some((o) => o.key === selectedContractClauseKey)
                  "
                  :value="selectedContractClauseKey"
                >
                  {{ activeContractSummary }}
                </option>
                <option v-for="opt in contractClauseOptions" :key="opt.key" :value="opt.key">
                  {{ opt.label }}
                </option>
              </select>
            </template>
            <div
              v-else
              style="display: flex; align-items: center; justify-content: space-between; gap: 8px; font-size: 11.5px; color: var(--text-muted)"
            >
              <span>暂无可选合同条款，可先在「合同与付款」中创建条款。</span>
              <button
                type="button"
                class="text-btn"
                style="flex-shrink: 0"
                @click="store.navigate('contracts', activeItem.projectId)"
              >
                去创建 →
              </button>
            </div>
          </div>

          <!-- Structured Sources -->
          <div class="section-block">
            <div class="section-block-title">
              <span>结构化来源追溯 ({{ (activeItem.sources ?? []).length }} 条)</span>
              <button
                type="button"
                class="text-btn"
                @click="addingSource = !addingSource"
              >
                {{ addingSource ? '收起' : '+ 添加来源' }}
              </button>
            </div>
            <form
              v-if="addingSource"
              style="
                display: flex;
                flex-direction: column;
                gap: 6px;
                margin-bottom: 8px;
                padding: 8px;
                border-radius: var(--radius-sm);
                background: var(--bg-surface-2);
                border: 1px solid var(--border-hairline);
              "
              @submit.prevent="submitWorkItemSource"
            >
              <div style="display: flex; gap: 6px; align-items: center">
                <select
                  v-model="sourceTypeDraft"
                  class="mini-select"
                  style="width: 102px; height: 25px; font-size: 11.5px; flex-shrink: 0"
                  aria-label="来源类型"
                >
                  <option v-for="st in SOURCE_TYPES" :key="st" :value="st">
                    {{ st }}
                  </option>
                </select>
                <input
                  v-model="sourceLabelDraft"
                  type="text"
                  class="mini-input"
                  style="flex: 1; height: 25px; font-size: 11.5px"
                  placeholder="来源标题/出处（如：甲方群沟通 / 评审邮件）"
                  aria-label="来源标题"
                />
              </div>
              <div
                v-if="sourceTypeDraft === '会议原文' || sourceTypeDraft === '本地文件'"
                style="display: flex; gap: 6px; align-items: center"
              >
                <select
                  v-if="sourceTypeDraft === '会议原文'"
                  v-model="sourceRefIdDraft"
                  class="mini-select"
                  style="width: 100%; height: 25px; font-size: 11.5px"
                  aria-label="关联已有会议"
                  @change="handleNewSourceObjectPick"
                >
                  <option value="">不关联具体会议（仅手工文字来源）</option>
                  <option v-for="m in sortedMeetingsForSource" :key="m.id" :value="m.id">
                    {{ m.date }} · {{ m.title }}
                  </option>
                </select>
                <select
                  v-else
                  v-model="sourceRefIdDraft"
                  class="mini-select"
                  style="width: 100%; height: 25px; font-size: 11.5px"
                  aria-label="关联已有本地文件"
                  @change="handleNewSourceObjectPick"
                >
                  <option value="">不关联具体文件（仅手工文字来源）</option>
                  <option v-for="f in sortedFilesForSource" :key="f.id" :value="f.id">
                    {{ f.folder }}/{{ f.name }}
                  </option>
                </select>
              </div>
              <div style="display: flex; gap: 6px; align-items: center">
                <input
                  v-model="sourceQuoteDraft"
                  type="text"
                  class="mini-input"
                  style="flex: 1; height: 25px; font-size: 11.5px"
                  placeholder="原话摘录或要点依据（可留空）"
                  aria-label="来源摘录"
                />
                <button
                  type="submit"
                  class="btn-secondary"
                  style="height: 25px; font-size: 11.5px; flex-shrink: 0"
                  :disabled="!sourceLabelDraft.trim() && !sourceQuoteDraft.trim() && !sourceRefIdDraft"
                >
                  保存来源
                </button>
              </div>
            </form>
            <div class="source-chip-list">
              <template v-if="(activeItem.sources ?? []).length > 0">
                <div
                  v-for="(src, idx) in activeItem.sources ?? []"
                  :key="idx"
                  class="source-row"
                  style="flex-direction: column; align-items: flex-start; gap: 4px"
                >
                  <template v-if="editingSourceIdx === idx">
                    <div style="display: flex; width: 100%; gap: 6px; align-items: center">
                      <select
                        v-model="editSourceType"
                        class="mini-select"
                        style="width: 98px; height: 24px; font-size: 11px; flex-shrink: 0"
                        aria-label="编辑来源类型"
                      >
                        <option v-for="st in SOURCE_TYPES" :key="st" :value="st">
                          {{ st }}
                        </option>
                      </select>
                      <input
                        v-model="editSourceLabel"
                        type="text"
                        class="mini-input"
                        style="flex: 1; height: 24px; font-size: 11px"
                        placeholder="来源标题/出处"
                        aria-label="编辑来源标题"
                      />
                    </div>
                    <select
                      v-if="editSourceType === '会议原文'"
                      v-model="editSourceRefId"
                      class="mini-select"
                      style="width: 100%; height: 24px; font-size: 11px"
                      aria-label="编辑关联会议"
                      @change="handleEditSourceObjectPick"
                    >
                      <option value="">不关联具体会议</option>
                      <option v-for="m in sortedMeetingsForSource" :key="m.id" :value="m.id">
                        {{ m.date }} · {{ m.title }}
                      </option>
                    </select>
                    <select
                      v-else-if="editSourceType === '本地文件'"
                      v-model="editSourceRefId"
                      class="mini-select"
                      style="width: 100%; height: 24px; font-size: 11px"
                      aria-label="编辑关联文件"
                      @change="handleEditSourceObjectPick"
                    >
                      <option value="">不关联具体文件</option>
                      <option v-for="f in sortedFilesForSource" :key="f.id" :value="f.id">
                        {{ f.folder }}/{{ f.name }}
                      </option>
                    </select>
                    <div style="display: flex; width: 100%; gap: 6px; align-items: center">
                      <input
                        v-model="editSourceQuote"
                        type="text"
                        class="mini-input"
                        style="flex: 1; height: 24px; font-size: 11px"
                        placeholder="原话摘录或要点依据"
                        aria-label="编辑来源摘录"
                      />
                      <button
                        type="button"
                        class="btn-secondary"
                        style="height: 24px; padding: 0 8px; font-size: 11px"
                        @click="saveEditSource(idx)"
                      >
                        保存
                      </button>
                      <button
                        type="button"
                        class="btn-ghost"
                        style="height: 24px; padding: 0 6px; font-size: 11px"
                        @click="cancelEditSource"
                      >
                        取消
                      </button>
                    </div>
                  </template>
                  <template v-else>
                    <div style="display: flex; width: 100%; justify-content: space-between; align-items: center; gap: 6px">
                      <span class="pill violet pill-square" style="flex-shrink: 0">{{ src.type }}</span>
                      <span
                        style="
                          flex: 1;
                          min-width: 0;
                          font-size: 11px;
                          color: var(--text-muted);
                          overflow: hidden;
                          text-overflow: ellipsis;
                          white-space: nowrap;
                        "
                      >
                        {{ src.label }}
                      </span>
                      <button
                        v-if="canJumpSource(src)"
                        type="button"
                        class="text-btn"
                        style="font-size: 11px; flex-shrink: 0"
                        @click="jumpToSource(src)"
                      >
                        {{ canJumpSource(src) === 'meeting' ? '打开会议 →' : '查看文件 →' }}
                      </button>
                      <button
                        type="button"
                        class="icon-btn"
                        style="width: 20px; height: 20px; flex-shrink: 0"
                        title="编辑该条来源"
                        aria-label="编辑该条来源"
                        @click="startEditSource(idx, src)"
                      >
                        <Pencil :size="11" />
                      </button>
                      <button
                        type="button"
                        class="icon-btn"
                        style="width: 20px; height: 20px; font-size: 13px; flex-shrink: 0"
                        title="移除该条来源"
                        aria-label="移除该条来源"
                        @click="
                          if (editingSourceIdx === idx) cancelEditSource();
                          store.removeWorkItemSource(activeItem.id, idx);
                        "
                      >
                        ×
                      </button>
                    </div>
                    <div v-if="src.quote" style="color: var(--text-secondary)">“<MentionText :text="src.quote" />”</div>
                  </template>
                </div>
              </template>
              <div v-else style="font-size: 11.5px; color: var(--text-muted)">
                暂无外部来源记录（可点击右上角「+ 添加来源」手工补录）
              </div>
            </div>
          </div>

          <!-- Sub-Actions Checklist -->
          <div class="section-block">
            <div class="section-block-title">
              <span>具体执行行动项 ({{ itemDoneActionCount }}/{{ activeItem.actions.length }})</span>
            </div>
            <div style="display: flex; flex-direction: column; gap: 6px">
              <template v-if="activeItem.actions.length > 0">
                <label
                  v-for="act in activeItem.actions"
                  :key="act.id"
                  style="display: flex; align-items: flex-start; gap: 7px; font-size: 12px; cursor: pointer"
                >
                  <input
                    type="checkbox"
                    :checked="act.done"
                    @change="store.toggleWorkItemAction(activeItem.id, act.id)"
                  />
                  <span
                    :style="{
                      flex: 1,
                      textDecoration: act.done ? 'line-through' : 'none',
                      color: act.done ? 'var(--text-muted)' : 'var(--text-primary)',
                    }"
                  >
                    {{ act.title }}
                  </span>
                  <span style="font-size: 11px; color: var(--text-muted); flex-shrink: 0">
                    @{{ store.getPerson(act.ownerId).name.split(' ')[0] }}
                  </span>
                </label>
              </template>
              <div v-else style="font-size: 11.5px; color: var(--text-muted)">
                暂无拆分执行任务
              </div>
            </div>
          </div>

          <!-- Quick Progress Composer (Supports Paste Screenshot, Drag-Drop, @Mention & Attachments) -->
          <div
            class="progress-composer"
            :style="
              isComposerDragOver
                ? { borderColor: 'var(--accent)', background: 'var(--accent-soft)' }
                : undefined
            "
            @dragover.prevent="isComposerDragOver = true"
            @dragleave="isComposerDragOver = false"
            @drop.prevent="handleComposerDrop"
          >
            <div style="display: flex; align-items: center; justify-content: space-between; gap: 6px; flex-wrap: wrap">
              <div style="display: flex; align-items: center; gap: 5px; flex-wrap: wrap">
                <button
                  type="button"
                  class="btn-secondary"
                  style="height: 23px; font-size: 11px; padding: 0 7px"
                  title="选择本地文件并关联到本次推进"
                  @click="handlePickComposerFiles"
                >
                  <Paperclip :size="11" />
                  <span>+ 附件</span>
                </button>
              </div>
              <div class="seg-group" title="拖入或选择外部文件时的处理方式">
                <button
                  type="button"
                  class="seg-btn"
                  style="padding: 1px 6px; font-size: 10.5px"
                  :class="{ active: fileImportMode === 'copy' }"
                  @click="fileImportMode = 'copy'"
                >
                  复制到任务目录
                </button>
                <button
                  type="button"
                  class="seg-btn"
                  style="padding: 1px 6px; font-size: 10.5px"
                  :class="{ active: fileImportMode === 'reference' }"
                  @click="fileImportMode = 'reference'"
                >
                  仅关联路径
                </button>
              </div>
            </div>

            <MentionEditor
              v-model="progressDraft"
              placeholder="记录最新推进情况、会议结论或卡点说明（支持 @姓名、Ctrl/Cmd+V 粘贴截图、拖拽文件到此处）..."
              @paste="handleComposerPaste"
              @keydown.meta.enter.prevent="submitProgress"
              @keydown.ctrl.enter.prevent="submitProgress"
            />

            <div
              v-if="stagedAttachments.length > 0"
              style="display: flex; gap: 6px; flex-wrap: wrap; align-items: center"
            >
              <div
                v-for="att in stagedAttachments"
                :key="att.id"
                style="
                  display: inline-flex;
                  align-items: center;
                  gap: 6px;
                  padding: 3px 6px;
                  border-radius: var(--radius-xs);
                  background: var(--bg-surface);
                  border: 1px solid var(--border-hairline);
                  font-size: 11px;
                  max-width: 200px;
                "
              >
                <img
                  v-if="isImageFile(att) && getFileMediaSrc(att)"
                  :src="getFileMediaSrc(att)"
                  :alt="att.name"
                  style="width: 28px; height: 28px; object-fit: cover; border-radius: 3px; flex-shrink: 0"
                />
                <span
                  style="overflow: hidden; text-overflow: ellipsis; white-space: nowrap"
                  :title="att.name"
                >
                  {{ att.name }}
                </span>
                <button
                  type="button"
                  class="icon-btn"
                  style="width: 16px; height: 16px; font-size: 12px; flex-shrink: 0"
                  title="从本次推进移除该附件"
                  aria-label="从本次推进移除该附件"
                  @click="removeStagedAttachment(att.id)"
                >
                  ×
                </button>
              </div>
            </div>

            <RecurringOccurrenceInput v-if="activeItem.recurrence && Number(hoursInput) > 0" v-model="progressOccurrenceDate" :item="activeItem" :anchor-date="store.currentDate" label="工时期次" />
            <div style="display: flex; justify-content: space-between; align-items: center; gap: 8px; flex-wrap: wrap">
              <div style="display: flex; align-items: center; gap: 5px; font-size: 11.5px; color: var(--text-muted)">
                <span>同步记工时:</span>
                <input
                  v-model="hoursInput"
                  type="number"
                  class="mini-input tabular"
                  style="width: 58px; height: 24px"
                  min="0"
                  max="24"
                  step="0.5"
                  placeholder="0"
                />
                <span>h</span>
              </div>
              <button
                type="button"
                class="btn-primary"
                style="height: 26px; font-size: 11.5px"
                :disabled="!progressDraft.trim() && (Number(String(hoursInput ?? '').trim()) || 0) <= 0 && stagedAttachments.length === 0"
                @click="submitProgress"
              >
                追加推进记录 (⌘Enter)
              </button>
            </div>
          </div>
        </template>

        <!-- TAB 2: Immutable Timeline -->
        <template v-else-if="store.inspector.tab === 'timeline'">
          <div
            class="progress-composer"
            :style="
              isComposerDragOver
                ? { borderColor: 'var(--accent)', background: 'var(--accent-soft)' }
                : undefined
            "
            @dragover.prevent="isComposerDragOver = true"
            @dragleave="isComposerDragOver = false"
            @drop.prevent="handleComposerDrop"
          >
            <div style="display: flex; align-items: center; justify-content: space-between; gap: 6px; flex-wrap: wrap">
              <div style="display: flex; align-items: center; gap: 5px; flex-wrap: wrap">
                <button
                  type="button"
                  class="btn-secondary"
                  style="height: 23px; font-size: 11px; padding: 0 7px"
                  title="选择本地文件并关联到本次推进"
                  @click="handlePickComposerFiles"
                >
                  <Paperclip :size="11" />
                  <span>+ 附件</span>
                </button>
              </div>
              <div class="seg-group" title="拖入或选择外部文件时的处理方式">
                <button
                  type="button"
                  class="seg-btn"
                  style="padding: 1px 6px; font-size: 10.5px"
                  :class="{ active: fileImportMode === 'copy' }"
                  @click="fileImportMode = 'copy'"
                >
                  复制到任务目录
                </button>
                <button
                  type="button"
                  class="seg-btn"
                  style="padding: 1px 6px; font-size: 10.5px"
                  :class="{ active: fileImportMode === 'reference' }"
                  @click="fileImportMode = 'reference'"
                >
                  仅关联路径
                </button>
              </div>
            </div>

            <MentionEditor
              v-model="progressDraft"
              placeholder="记录最新推进情况、会议结论或卡点说明（支持 @姓名、Ctrl/Cmd+V 粘贴截图、拖拽文件，⌘Enter 快速提交）..."
              @paste="handleComposerPaste"
              @keydown.meta.enter.prevent="submitProgress"
              @keydown.ctrl.enter.prevent="submitProgress"
            />

            <div
              v-if="stagedAttachments.length > 0"
              style="display: flex; gap: 6px; flex-wrap: wrap; align-items: center"
            >
              <div
                v-for="att in stagedAttachments"
                :key="att.id"
                style="
                  display: inline-flex;
                  align-items: center;
                  gap: 6px;
                  padding: 3px 6px;
                  border-radius: var(--radius-xs);
                  background: var(--bg-surface);
                  border: 1px solid var(--border-hairline);
                  font-size: 11px;
                  max-width: 200px;
                "
              >
                <img
                  v-if="isImageFile(att) && getFileMediaSrc(att)"
                  :src="getFileMediaSrc(att)"
                  :alt="att.name"
                  style="width: 28px; height: 28px; object-fit: cover; border-radius: 3px; flex-shrink: 0"
                />
                <span
                  style="overflow: hidden; text-overflow: ellipsis; white-space: nowrap"
                  :title="att.name"
                >
                  {{ att.name }}
                </span>
                <button
                  type="button"
                  class="icon-btn"
                  style="width: 16px; height: 16px; font-size: 12px; flex-shrink: 0"
                  title="从本次推进移除该附件"
                  aria-label="从本次推进移除该附件"
                  @click="removeStagedAttachment(att.id)"
                >
                  ×
                </button>
              </div>
            </div>

            <RecurringOccurrenceInput v-if="activeItem.recurrence && Number(hoursInput) > 0" v-model="progressOccurrenceDate" :item="activeItem" :anchor-date="store.currentDate" label="工时期次" />
            <div style="display: flex; justify-content: space-between; align-items: center; gap: 8px; flex-wrap: wrap">
              <div style="display: flex; align-items: center; gap: 5px; font-size: 11.5px; color: var(--text-muted)">
                <span>同步记工时:</span>
                <input
                  v-model="hoursInput"
                  type="number"
                  class="mini-input tabular"
                  style="width: 58px; height: 24px"
                  min="0"
                  max="24"
                  step="0.5"
                  placeholder="0"
                />
                <span>h</span>
              </div>
              <button
                type="button"
                class="btn-primary"
                style="height: 26px; font-size: 11.5px"
                :disabled="!progressDraft.trim() && (Number(String(hoursInput ?? '').trim()) || 0) <= 0 && stagedAttachments.length === 0"
                @click="submitProgress"
              >
                追加推进记录 (⌘Enter)
              </button>
            </div>
          </div>

          <div class="section-block">
            <div class="section-block-title">
              <span>不可覆盖的全过程历史时间轴 ({{ activeItem.activities.length }})</span>
            </div>
            <div class="timeline-list">
              <div
                v-for="(act, idx) in activeItem.activities"
                :key="act.id || idx"
                class="timeline-entry"
                :class="timelineKindClass(act.kind)"
              >
                <div class="timeline-head">
                  <span class="mono">{{ act.date }}</span>
                  <span v-if="act.recurringOccurrenceDate" class="mono" style="color: var(--text-muted)">期次 {{ act.recurringOccurrenceDate }}</span>
                  <strong>{{ act.actor }}</strong>
                  <span class="pill pill-square" :class="activityKindLabel(act.kind).tone">
                    {{ activityKindLabel(act.kind).text }}
                  </span>
                </div>
                <div style="margin-top: 2px; white-space: pre-wrap"><MentionText :text="act.text" /></div>
                <div
                  v-if="getActivityAttachments(act).length > 0"
                  style="display: flex; flex-wrap: wrap; gap: 6px; margin-top: 6px"
                >
                  <template v-for="att in getActivityAttachments(act)" :key="att.id">
                    <div
                      v-if="isImageFile(att) && getFileMediaSrc(att)"
                      style="
                        display: flex;
                        flex-direction: column;
                        gap: 2px;
                        cursor: pointer;
                        max-width: 140px;
                      "
                      :title="`点击打开原图：${att.absolutePath || att.name}`"
                      @click="openAttachmentFile(att)"
                    >
                      <img
                        :src="getFileMediaSrc(att)"
                        :alt="att.name"
                        style="
                          max-height: 78px;
                          max-width: 140px;
                          object-fit: cover;
                          border-radius: var(--radius-xs);
                          border: 1px solid var(--border-hairline);
                        "
                      />
                      <span
                        style="font-size: 10.5px; color: var(--text-muted); overflow: hidden; text-overflow: ellipsis; white-space: nowrap"
                      >
                        {{ att.name }}
                      </span>
                    </div>
                    <button
                      v-else
                      type="button"
                      class="btn-secondary"
                      style="height: 24px; font-size: 11px; padding: 0 8px"
                      :title="att.absolutePath || att.relativePath || att.name"
                      @click="openAttachmentFile(att)"
                    >
                      <Paperclip :size="11" />
                      <span>{{ att.name }}</span>
                      <span v-if="att.size" style="color: var(--text-muted)">({{ att.size }})</span>
                    </button>
                  </template>
                </div>
              </div>
            </div>
          </div>
        </template>

        <!-- TAB 3: Linked Local Files -->
        <template v-else-if="store.inspector.tab === 'files'">
          <div class="section-block">
            <div class="section-block-title">
              <span>本地工作目录（Section 4.2 按需建目录）</span>
              <span class="pill pill-square" :class="activeItem.boundFolderPath ? 'ok' : 'slate'">
                {{ activeItem.boundFolderPath ? '已绑定自定义目录' : '按规则自动计算' }}
              </span>
            </div>
            <div class="mono" style="font-size: 11px; color: var(--text-primary); word-break: break-all; margin-bottom: 6px">
              {{ itemExpectedDir || '04 工作记录/未关联合同模块的工作' }}
            </div>
            <div style="font-size: 11px; color: var(--text-muted); margin-bottom: 8px">
              首次粘贴截图或添加附件时按需创建目录，避免无效空文件夹堆积。
            </div>
            <div style="display: flex; gap: 6px; align-items: center; flex-wrap: wrap">
              <button
                type="button"
                class="btn-secondary"
                style="height: 25px; font-size: 11px; padding: 0 8px"
                @click="handleBindWorkItemFolder"
              >
                <FolderOpen :size="12" />
                <span>绑定已有文件夹</span>
              </button>
              <button
                type="button"
                class="btn-secondary"
                style="height: 25px; font-size: 11px; padding: 0 8px"
                @click="handleOpenWorkItemDir"
              >
                <span>打开目录</span>
              </button>
            </div>
          </div>

          <div class="section-block">
            <div class="section-block-title">
              <span>已关联本地资料 ({{ itemLinkedFiles.length }} 份 · 原件不复制)</span>
              <button
                type="button"
                class="text-btn"
                @click="store.navigate('files', activeItem.projectId)"
              >
                去资料库管理 →
              </button>
            </div>
            <div v-if="availableFilesToLinkForItem.length > 0" style="margin-bottom: 8px">
              <select
                v-model="fileToLink"
                class="mini-select"
                style="width: 100%; height: 26px; font-size: 11.5px"
                aria-label="关联本地文件"
                @change="handleLinkFileToItem"
              >
                <option value="">+ 选择要关联的本地资料 ({{ availableFilesToLinkForItem.length }})...</option>
                <option v-for="f in availableFilesToLinkForItem" :key="f.id" :value="f.id">
                  {{
                    f.projectId && f.projectId !== activeItem.projectId
                      ? `[${store.getProject(f.projectId)?.name || f.projectId}] `
                      : ''
                  }}{{ f.relativePath || `${f.folder}/${f.name}` }}
                </option>
              </select>
            </div>
            <div class="source-chip-list">
              <template v-if="itemLinkedFiles.length > 0">
                <div
                  v-for="f in itemLinkedFiles"
                  :key="f.id"
                  class="source-row"
                  style="cursor: pointer"
                  @click="store.openInspector('file', f.id)"
                >
                  <img
                    v-if="isImageFile(f) && getFileMediaSrc(f)"
                    :src="getFileMediaSrc(f)"
                    :alt="f.name"
                    style="width: 32px; height: 32px; object-fit: cover; border-radius: 4px; flex-shrink: 0"
                  />
                  <div style="min-width: 0; flex: 1">
                    <div style="display: flex; align-items: center; gap: 5px">
                      <span style="font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap">
                        {{ f.name }}
                      </span>
                      <span v-if="f.activityId" class="pill violet pill-square" style="font-size: 10px; flex-shrink: 0">
                        推进附件
                      </span>
                    </div>
                    <div
                      class="mono"
                      style="font-size: 10.5px; color: var(--text-muted); overflow: hidden; text-overflow: ellipsis; white-space: nowrap"
                    >
                      {{ f.absolutePath || f.relativePath || `${f.folder}/${f.name}` }}
                    </div>
                  </div>
                  <div style="display: inline-flex; align-items: center; gap: 4px; flex-shrink: 0">
                    <span class="pill" :class="f.status === 'missing' ? 'danger' : 'ok'">
                      {{ f.status === 'missing' ? '路径失效' : f.size }}
                    </span>
                    <button
                      type="button"
                      class="icon-btn"
                      style="width: 20px; height: 20px; font-size: 13px"
                      title="解除该文件关联（不删除文件记录）"
                      aria-label="解除该文件关联"
                      @click.stop="store.toggleWorkItemFileLink(activeItem.id, f.id)"
                    >
                      ×
                    </button>
                  </div>
                </div>
              </template>
              <div v-else style="font-size: 12px; color: var(--text-muted)">
                尚未绑定本地文件或事项目录
              </div>
            </div>
          </div>
        </template>

        <!-- TAB 4: Worklogs / Hours -->
        <template v-else-if="store.inspector.tab === 'time'">
          <div class="kv-grid">
            <div class="kv-item">
              <span class="kv-label">本级直接投入 ({{ itemRollupBucket.directLogCount }} 条)</span>
              <span class="kv-val tabular">
                {{ itemRollupBucket.directHours.toFixed(1) }}h · {{ store.hoursToManDays(itemRollupBucket.directHours).toFixed(2) }} 人天
              </span>
            </div>
            <div class="kv-item">
              <span class="kv-label">含下级累计投入（已去重）</span>
              <span class="kv-val tabular">
                {{ itemRollupBucket.cumulativeHours.toFixed(1) }}h · {{ store.hoursToManDays(itemRollupBucket.cumulativeHours).toFixed(2) }} 人天
              </span>
            </div>
          </div>
          <div class="section-block">
            <div class="section-block-title">
              <span>
                本级工时明细 (直接 {{ itemTotalHours.toFixed(1) }}h / 含下级 {{ itemRollupBucket.cumulativeHours.toFixed(1) }}h · 按 {{ store.hoursPerDay }}h/人天)
              </span>
            </div>
            <div class="source-chip-list">
              <template v-if="itemWorklogs.length > 0">
                <div v-for="wl in itemWorklogs" :key="wl.id" class="source-row">
                  <div style="min-width: 0">
                    <strong>{{ wl.date }}</strong> · {{ store.getPerson(wl.personId).name.split(' ')[0] }}：{{ wl.note }}
                  </div>
                  <span
                    class="mono pill"
                    :class="wl.hours !== null ? 'ok' : 'warn'"
                    style="flex-shrink: 0"
                  >
                    {{ wl.hours !== null ? `${wl.hours.toFixed(1)}h` : '待补工时' }}
                  </span>
                </div>
              </template>
              <div v-else style="font-size: 12px; color: var(--text-muted)">
                暂无工时明细（可在全貌或推进页追加进展时顺带登记工时）
              </div>
            </div>
          </div>
        </template>
      </div>
    </template>

    <!-- ==================================================================
         2. PERSON INSPECTOR
         ================================================================== -->
    <template v-else-if="activePerson">
      <div class="inspector-head">
        <div class="inspector-top-row">
          <div style="display: flex; align-items: center; gap: 6px">
            <span class="pill accent pill-square">{{ activePerson.temporary ? '临时人员' : '人员档案 · 全局共用' }}</span>
            <span v-if="activePerson.external" class="pill warn pill-square">外部干系人</span>
          </div>
          <button
            type="button"
            class="icon-btn"
            title="关闭详情面板"
            aria-label="关闭详情面板"
            @click="store.closeInspector()"
          >
            ✕
          </button>
        </div>
        <h2 class="inspector-title">{{ activePerson.name }}</h2>
        <div style="font-size: 12px; color: var(--text-muted)">
          {{ activePerson.title }} · {{ activePerson.dept }} · 周产能 {{ activePerson.capacityHours }}h
        </div>
        <div v-if="activePerson.company || activePerson.phone || activePerson.email || activePerson.notes" style="display: grid; gap: 5px; margin-top: 10px; font-size: 12px; overflow-wrap: anywhere">
          <span v-if="activePerson.company">单位：{{ activePerson.company }}</span>
          <span v-if="activePerson.phone">电话：{{ activePerson.phone }}</span>
          <span v-if="activePerson.email">邮箱：{{ activePerson.email }}</span>
          <span v-if="activePerson.notes">备注：{{ activePerson.notes }}</span>
        </div>
        <button v-if="activePerson.temporary" type="button" class="btn-secondary" style="margin-top: 10px" @click="store.updatePerson(activePerson.id, { temporary: false })">加入共享人员池</button>
      </div>

      <div class="inspector-body">
        <div class="kv-grid">
          <div class="kv-item">
            <span class="kv-label">参与项目数</span>
            <span class="kv-val tabular">{{ personMemberships.length }} 个项目</span>
          </div>
          <div class="kv-item">
            <span class="kv-label">名下负责事项</span>
            <span class="kv-val tabular">{{ personOwnedItems.length }} 项</span>
          </div>
          <div class="kv-item">
            <span class="kv-label">本周已登记工时</span>
            <span class="kv-val tabular">
              {{ personWeekHours.toFixed(1) }}h ({{ store.hoursToManDays(personWeekHours).toFixed(2) }}人天)
              <span v-if="personWeekPlannedHours > 0" style="font-size: 11px; font-weight: 400; color: var(--text-muted); margin-left: 4px">
                · 计划/预填 {{ personWeekPlannedHours.toFixed(1) }}h
              </span>
              <span
                v-if="personTotalHours > personWeekHours"
                style="font-size: 11px; font-weight: 400; color: var(--text-muted); margin-left: 4px"
              >
                · 累计 {{ personTotalHours.toFixed(1) }}h
              </span>
            </span>
          </div>
          <div class="kv-item">
            <span class="kv-label">专长标签</span>
            <span class="kv-val">{{ activePerson.tags.join(' / ') || '无' }}</span>
          </div>
        </div>

        <div class="section-block">
          <div class="section-block-title">
            <span>跨项目参与关系与职责 ({{ personMemberships.length }})</span>
          </div>
          <div class="source-chip-list">
            <template v-if="personMemberships.length > 0">
              <div
                v-for="m in personMemberships"
                :key="m.project.id"
                class="source-row"
                style="cursor: pointer"
                @click="store.openInNewTab('items', m.project.id)"
              >
                <span style="overflow: hidden; text-overflow: ellipsis; white-space: nowrap">
                  <strong>{{ m.project.name }}</strong>
                  <span style="color: var(--text-muted); margin-left: 6px; font-size: 11px">
                    自 {{ m.since }}
                  </span>
                </span>
                <span class="pill slate pill-square">{{ m.role }}</span>
              </div>
            </template>
            <div v-else style="font-size: 12px; color: var(--text-muted)">暂未关联到任何项目</div>
          </div>
        </div>

        <div class="section-block">
          <div class="section-block-title">
            <span>
              历史 @待办清单 (待处理 {{ personMentionTodos.filter((t) => t.status === 'pending').length }} / 共 {{ personMentionTodos.length }})
            </span>
          </div>
          <div class="source-chip-list">
            <template v-if="personMentionTodos.length > 0">
              <label
                v-for="todo in personMentionTodos"
                :key="todo.id"
                class="source-row"
                style="cursor: pointer; align-items: flex-start"
              >
                <div style="display: flex; align-items: flex-start; gap: 7px; min-width: 0; flex: 1">
                  <input
                    type="checkbox"
                    style="margin-top: 2px"
                    :checked="todo.status === 'done'"
                    @change="store.toggleMentionTodo(todo.id)"
                  />
                  <div style="min-width: 0; flex: 1">
                    <div style="display: flex; align-items: center; gap: 5px; flex-wrap: wrap">
                      <span class="pill slate pill-square" style="font-size: 10px">
                        {{ mentionSourceLabel(todo.sourceKind) }}
                      </span>
                      <button
                        v-if="todo.targetItemId"
                        type="button"
                        class="text-btn"
                        style="font-size: 11px"
                        @click.stop.prevent="store.openInspector('item', todo.targetItemId)"
                      >
                        {{ todo.targetItemId }} →
                      </button>
                      <span v-if="todo.dueDate" class="mono" style="font-size: 10.5px; color: var(--text-muted)">
                        {{ todo.dueDate }}
                      </span>
                    </div>
                    <div
                      style="margin-top: 3px; word-break: break-word"
                      :style="{
                        textDecoration: todo.status === 'done' ? 'line-through' : 'none',
                        color: todo.status === 'done' ? 'var(--text-muted)' : 'var(--text-primary)',
                      }"
                    >
                      <MentionText :text="todo.text" />
                    </div>
                  </div>
                </div>
                <span
                  class="pill"
                  :class="todo.status === 'done' ? 'ok' : 'warn'"
                  style="flex-shrink: 0"
                >
                  {{ todo.status === 'done' ? '已处理' : '待处理' }}
                </span>
              </label>
            </template>
            <div v-else style="font-size: 12px; color: var(--text-muted)">暂无名下历史 @待办记录</div>
          </div>
        </div>

        <div class="section-block">
          <div class="section-block-title">
            <span>
              全部负责/参与/分工事项（活跃 {{ personActiveItemCount }} / 共 {{ personOwnedItems.length }}）
            </span>
          </div>
          <div class="source-chip-list">
            <template v-if="personOwnedItems.length > 0">
              <div
                v-for="w in personOwnedItems"
                :key="w.id"
                class="source-row"
                style="cursor: pointer"
                @click="store.openInspector('item', w.id)"
              >
                <span style="overflow: hidden; text-overflow: ellipsis; white-space: nowrap; flex: 1">
                  {{ w.id }} · {{ w.title }}
                </span>
                <div style="display: inline-flex; align-items: center; gap: 4px; flex-shrink: 0">
                  <span class="pill slate pill-square" style="font-size: 10px">
                    {{
                      w.ownerId === activePerson.id
                        ? '主责'
                        : w.assignments?.some((a) => a.personId === activePerson?.id)
                          ? '分工'
                          : '参与'
                    }}
                  </span>
                  <span class="pill" :class="w.recurrence ? 'accent' : pillTone(store.getStatusMeta(w.status).tone)">
                    {{ w.recurrence ? '周期任务' : w.status }}
                  </span>
                </div>
              </div>
            </template>
            <div v-else style="font-size: 12px; color: var(--text-muted)">暂无负责、参与或分工事项</div>
          </div>
        </div>

        <div class="section-block">
          <div class="section-block-title">
            <span>近期工时记录 ({{ personWorklogs.length }})</span>
            <span class="tabular" style="color: var(--accent)">
              本周 {{ personWeekHours.toFixed(1) }}h
              <span
                v-if="personTotalHours > personWeekHours"
                style="color: var(--text-muted); font-weight: 400"
              >
                / 累计 {{ personTotalHours.toFixed(1) }}h
              </span>
            </span>
          </div>
          <div class="source-chip-list">
            <template v-if="personWorklogs.length > 0">
              <div v-for="log in personWorklogs" :key="log.id" class="source-row">
                <div style="min-width: 0; display: flex; align-items: center; gap: 6px; flex: 1">
                  <span
                    class="pill pill-square"
                    :class="isCurrentWeekWorklog(log.date) ? 'accent' : 'slate'"
                    style="flex-shrink: 0"
                  >
                    {{ isCurrentWeekWorklog(log.date) ? '本周' : '历史' }}
                  </span>
                  <div style="min-width: 0">
                    <strong>{{ log.date }}</strong> · {{ log.projectId ? (store.getProject(log.projectId)?.name || log.projectId) : '日常跨项目协调' }}：{{ log.note }}
                  </div>
                </div>
                <span
                  class="mono pill"
                  :class="log.hours === null ? 'warn' : isCurrentWeekWorklog(log.date) ? 'ok' : 'slate'"
                  style="flex-shrink: 0"
                >
                  {{ log.hours !== null ? `${log.hours.toFixed(1)}h` : '待补工时' }}{{ isPlannedWorklog(log) ? ' · 计划/预填' : '' }}
                </span>
              </div>
            </template>
            <div v-else style="font-size: 12px; color: var(--text-muted)">暂无工时记录</div>
          </div>
        </div>
      </div>
    </template>

    <!-- ==================================================================
         3. FILE QUICKLOOK INSPECTOR
         ================================================================== -->
    <template v-else-if="activeFile">
      <div class="inspector-head">
        <div class="inspector-top-row">
          <div style="display: flex; align-items: center; gap: 6px; flex-wrap: wrap">
            <span class="mono" style="font-size: 11.5px; color: var(--text-muted)">
              {{ activeFile.id }}
            </span>
            <span class="pill" :class="activeFile.status === 'ok' ? 'ok' : 'danger'">
              {{ activeFile.status === 'ok' ? '本地映射正常' : '路径失联' }}
            </span>
            <span v-if="activeFile.acceptanceCode" class="pill violet pill-square">
              验收 #{{ activeFile.acceptanceCode }}
            </span>
          </div>
          <button
            type="button"
            class="icon-btn"
            title="关闭详情面板"
            aria-label="关闭详情面板"
            @click="store.closeInspector()"
          >
            ✕
          </button>
        </div>

        <h2 class="inspector-title" style="word-break: break-all">{{ activeFile.name }}</h2>
        <div style="font-size: 12px; color: var(--text-muted)" class="tabular">
          {{ activeFile.folder }} · {{ activeFile.ext.toUpperCase() }} · {{ activeFile.size }} · {{ activeFile.updatedAt }}
        </div>
      </div>

      <div class="inspector-body">
        <!-- QuickLook Preview -->
        <div class="section-block">
          <div class="section-block-title">
            <span>QuickLook 摘要预览</span>
            <span class="mono" style="font-size: 10.5px; color: var(--text-muted)">
              {{ activeFile.folder }}
            </span>
          </div>
          <div style="font-size: 12.5px; line-height: 1.55; color: var(--text-primary)">
            {{ activeFile.preview }}
          </div>
        </div>

        <!-- Missing Link Repair Alert -->
        <div
          v-if="activeFile.status === 'missing'"
          style="
            padding: 10px 12px;
            border-radius: var(--radius-md);
            background: var(--danger-soft);
            border: 1px solid rgba(220, 38, 38, 0.25);
            display: flex;
            flex-direction: column;
            gap: 8px;
          "
        >
          <div style="font-size: 12px; color: var(--danger)">
            <div style="font-weight: 650">⚠ 检测到原本地路径已移动或重命名</div>
            <div
              v-if="activeFile.detectedCandidate"
              class="mono"
              style="margin-top: 4px; font-size: 11px; word-break: break-all"
            >
              候选新路径：{{ activeFile.detectedCandidate }}
            </div>
          </div>
          <div>
            <button
              type="button"
              class="btn-primary"
              style="height: 26px; font-size: 11.5px"
              @click="store.relinkFile(activeFile.id)"
            >
              一键修复路径映射（保留全部事项引用）
            </button>
          </div>
        </div>

        <!-- Physical Disk Path + Electron Open/Reveal -->
        <div class="section-block">
          <div class="section-block-title">
            <span>物理磁盘路径（原件不复制入库）</span>
          </div>
          <div
            class="mono"
            style="
              padding: 7px 9px;
              border-radius: var(--radius-sm);
              background: var(--bg-code);
              font-size: 11px;
              word-break: break-all;
            "
          >
            {{
              activeFile.absolutePath ||
              activeFile.expectedPath ||
              `${store.getProject(activeFile.projectId)?.rootPath ?? ''}/${activeFile.folder}/${activeFile.name}`
            }}
          </div>
          <div
            v-if="activeFile.absolutePath"
            style="display: flex; flex-wrap: wrap; gap: 7px; margin-top: 9px"
          >
            <button
              type="button"
              class="btn-primary"
              style="height: 27px; font-size: 11.5px"
              @click="openLocalPath(activeFile.absolutePath)"
            >
              用系统默认程序打开
            </button>
            <button
              type="button"
              class="btn-secondary"
              style="height: 27px; font-size: 11.5px"
              @click="revealLocalPath(activeFile.absolutePath)"
            >
              在访达 / 资源管理器中显示
            </button>
          </div>
        </div>

        <!-- Linked Work Items -->
        <div class="section-block">
          <div class="section-block-title">
            <span>关联业务事项 ({{ fileLinkedWorkItems.length }})</span>
          </div>
          <div v-if="availableItemsToLinkForFile.length > 0" style="margin-bottom: 8px">
            <select
              v-model="itemToLinkForFile"
              class="mini-select"
              style="width: 100%; height: 26px; font-size: 11.5px"
              aria-label="关联业务事项"
              @change="handleLinkItemToFile"
            >
              <option value="">+ 选择要关联的事项 ({{ availableItemsToLinkForFile.length }})...</option>
              <option v-for="w in availableItemsToLinkForFile" :key="w.id" :value="w.id">
                {{ w.id }} · {{ w.title }}
              </option>
            </select>
          </div>
          <div class="source-chip-list">
            <template v-if="fileLinkedWorkItems.length > 0">
              <div
                v-for="w in fileLinkedWorkItems"
                :key="w.id"
                class="source-row"
                style="cursor: pointer"
                @click="store.openInspector('item', w.id)"
              >
                <span style="overflow: hidden; text-overflow: ellipsis; white-space: nowrap; flex: 1">
                  {{ w.id }} · {{ w.title }}
                </span>
                <div style="display: inline-flex; align-items: center; gap: 4px; flex-shrink: 0">
                  <span class="pill" :class="w.recurrence ? 'accent' : pillTone(store.getStatusMeta(w.status).tone)">
                    {{ w.recurrence ? '周期任务' : w.status }}
                  </span>
                  <button
                    type="button"
                    class="icon-btn"
                    style="width: 20px; height: 20px; font-size: 13px"
                    title="解除与该事项的关联"
                    aria-label="解除与该事项的关联"
                    @click.stop="store.toggleWorkItemFileLink(w.id, activeFile.id)"
                  >
                    ×
                  </button>
                </div>
              </div>
            </template>
            <div v-else style="font-size: 12px; color: var(--text-muted)">暂未关联到具体事项</div>
          </div>
        </div>
      </div>
    </template>

    <!-- ==================================================================
         4. FALLBACK EMPTY INSPECTOR STATE
         ================================================================== -->
    <div
      v-else
      class="inspector-body"
      style="align-items: center; justify-content: center; text-align: center; gap: 10px"
    >
      <div style="font-size: 13px; font-weight: 600; color: var(--text-secondary)">
        当前查看的对象已被移除或不存在
      </div>
      <button type="button" class="btn-secondary" @click="store.closeInspector()">
        关闭详情面板
      </button>
    </div>
  </aside>
</template>
