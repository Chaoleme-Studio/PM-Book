<script setup lang="ts">
import { computed, onUnmounted, ref, watch, type Ref } from 'vue';
import { useInspectorFieldDrafts } from '@/composables/useInspectorFieldDrafts';
import MentionEditor from '@/components/MentionEditor.vue';
import MentionText from '@/components/MentionText.vue';
import RecurringOccurrenceInput from '@/components/RecurringOccurrenceInput.vue';
import SearchableSelect, { type SearchableSelectGroup, type SearchableSelectOption } from '@/components/SearchableSelect';
import RecurringItemEditor from '@/features/inspector/RecurringItemEditor.vue';
import { useMeetingInspector } from '@/composables/useMeetingInspector';
import { usePersonInspector } from '@/composables/usePersonInspector';
import { FolderOpen, Paperclip, Pencil, Plus } from 'lucide-vue-next';
import { PM_STATUSES } from '@/data/seed';
import { daysBetween, usePmBookStore } from '@/stores/pmbook';
import { resolveContractNavigation } from '@/utils/contracts';
import { validateCalendarDateInput } from '@/utils/dateInput';
import { clearFormDraft, getActiveDraftNamespace, loadFormDraft, saveFormDraft, scheduleFormDraftWithStatus, type ItemDraftRecovery } from '@/utils/drafts';
import { isPlannedWorklog } from '@core/itemActivity';
import { linkedMeetingsForItems, meetingItemScope } from '@core/meetingItemLinks';
import {
  createParentValidator,
  computeExpectedWorkItemRelativeDir,
  flattenHierarchyTree,
  getDirectChildItems,
  normalizeBoundFolderPath,
  resolveItemAttribution,
  type RollupBucket,
} from '@core/hierarchyRollup';
import type {
  ActivityEntry,
  AssignmentStatus,
  CanonicalWorkItemType,
  Contract,
  ContractModule,
  ContractScope,
  InspectorState,
  LocalFileRef,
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
  progressDateInput?: string;
}

const store = usePmBookStore();
const progressDraft = ref('');
const hoursInput = ref<string>('');
const progressDateInput = ref(store.currentDate);
const progressDateError = ref('');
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
const SOURCE_TYPES: SourceRef['type'][] = ['手工记录', '客户反馈', '会议原文', '会议关联', '合同条款', '本地文件'];
const titleDraft = ref('');
const summaryDraft = ref('');
const plannedAtDraft = ref('');
const nextFollowUpAtDraft = ref('');
const fileToLink = ref('');
const itemToLinkForFile = ref('');
const participantToAdd = ref('');
const relatedProjectToAdd = ref('');
const asgPersonId = ref('U-ME');
let assignmentPersonManuallySelected = false;
const assignmentPersonNeedsConfirmation = ref(false);
const assignmentPreviousPersonName = ref('');
const assignmentDraftWriteFailed = ref(false);
const rememberedAssignmentPeople = new Map<string, string>();
let assignmentScope = '';
let restoringAssignmentDraft = false;
let assignmentDraftWriteSequence = 0;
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
const includeChildMeetings = ref(true);
const itemMeetingLinks = computed(() => {
  const item = activeItem.value;
  if (!item) return [];
  return linkedMeetingsForItems(store.meetings, store.workItems,
    meetingItemScope(store.workItems, item.id, item.type === '需求' && includeChildMeetings.value));
});
watch([() => activeItem.value?.id, () => store.activeWorkspaceNamespace], () => {
  deleteItemPreview.value = null;
  includeChildMeetings.value = true;
});
const itemDraftRecoveries = ref<ItemDraftRecovery[]>([]);
watch([() => activeItem.value, () => store.activeWorkspaceNamespace, () => store.isSampleMode], () => {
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
  if (entry.kind === 'assignment') {
    return [`分工内容：${String(value.task ?? '')}`, `目标日期：${String(value.dueDate ?? '')}`].join('\n');
  }
  return JSON.stringify(entry.payload, null, 2);
}

const {
  activePerson,
  personMemberships,
  personOwnedItems,
  personActiveItemCount,
  personWorklogs,
  personTotalHours,
  personWeekHours,
  personWeekPlannedHours,
  isCurrentWeekWorklog,
} = usePersonInspector(store);

const {
  activeMeeting,
  meetingProject,
  meetingRelatedProjects,
  meetingAttendeesList,
  meetingSeriesStopped,
  meetingCannotLogReason,
  meetingProjectOptions,
  meetingWorklogs,
  meetingTotalHours,
  meetingNextOccurrence,
  meetingOccurrenceChoices,
  meetingFrequencyLabel,
  meetingContractSearchGroups,
  meetingTitleDraft,
  meetingSummaryDraft,
  meetingNoteDraft,
  meetingHoursInput,
  meetingDateInput,
  meetingDateError,
  meetingPersonId,
  meetingLogOccurrenceDate,
  meetingManualOccurrence,
  meetingContractModuleKey,
  meetingContractScope,
  handleMeetingContractModuleChange,
  commitMeetingTitle,
  commitMeetingSummary,
  handleMeetingProjectChange,
  handleMeetingDateInput,
  handleMeetingDateBlur,
  submitMeetingWorklog,
} = useMeetingInspector(store);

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
  const validParent = createParentValidator(store.workItems, item.id);
  const firstById = new Map<string, WorkItem>();
  for (const candidate of store.workItems) {
    if (!firstById.has(candidate.id)) firstById.set(candidate.id, candidate);
  }
  const eligible = store.workItems.filter((cand) => {
    const first = firstById.get(cand.id);
    if (!first || first.recurrence || cand.recurrence || !validParent(cand.id)) return false;
    if (cand.id === item.parentId) return true;
    if (!item.projectId) return true;
    return cand.projectId === item.projectId || relatedSet.has(cand.projectId) || !cand.projectId;
  });
  const flat = flattenHierarchyTree(eligible, (w) => w.title);
  return flat.map((entry) => ({
    id: entry.node.id,
    label: `${'\u00A0\u00A0'.repeat(entry.depth)}${entry.depth > 0 ? '└ ' : ''}${entry.node.id} · ${entry.node.title} (${entry.node.type})`,
  }));
});

const parentRequirementSelectOptions = computed<SearchableSelectOption[]>(() =>
  parentRequirementOptions.value.map((opt) => ({
    value: opt.id,
    label: opt.label,
  }))
);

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
    modules: Array<{ value: string; label: string; keywords?: string }>;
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
        keywords: `${n.node.id} ${n.node.code ?? ''} ${n.node.name} ${n.node.description ?? ''}`,
      })),
    };
  });
});

const contractModuleSearchGroups = computed<SearchableSelectGroup[]>(() => {
  const groups: SearchableSelectGroup[] = [];
  if (activeItem.value?.parentId) {
    groups.push({
      label: '',
      options: [{ value: '__INHERIT__', label: '跟随上级需求继承功能模块' }],
    });
  }
  for (const grp of contractModuleSelectGroups.value) {
    groups.push({
      label: grp.contractLabel,
      options: [
        { value: `${grp.contractId}\u0000`, label: '仅关联合同（未指定功能模块）' },
        ...grp.modules.map((mod) => ({ value: mod.value, label: mod.label, keywords: mod.keywords })),
      ],
    });
  }
  return groups;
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

const availableFileSelectOptions = computed<SearchableSelectOption[]>(() => {
  const item = activeItem.value;
  return availableFilesToLinkForItem.value.map((f) => ({
    value: f.id,
    label: `${
      f.projectId && item && f.projectId !== item.projectId
        ? `[${store.getProject(f.projectId)?.name || f.projectId}] `
        : ''
    }${f.relativePath || `${f.folder}/${f.name}`}`,
    keywords: `${f.name} ${f.folder} ${f.relativePath || ''}`,
  }));
});

const availableItemSelectOptionsForFile = computed<SearchableSelectOption[]>(() =>
  availableItemsToLinkForFile.value.map((w) => ({
    value: w.id,
    label: `${w.id} · ${w.title}`,
    keywords: `${w.id} ${w.title} ${w.type} ${store.getProject(w.projectId)?.name ?? ''}`,
  }))
);

// Editor drafts are kept separately from the current database values. A
// refresh can update clean fields without touching an in-progress input.
const inspectorInputs = {
  title: titleDraft, summary: summaryDraft, plannedAt: plannedAtDraft, nextFollowUpAt: nextFollowUpAtDraft,
  devStage: devStageDraft, raisedPrecision: raisedPrecisionDraft as Ref<string>, raisedAt: raisedAtDraft,
  startDate: scheduleStartDraft, endDate: scheduleEndDraft, waitingOn: waitingOnDraft,
  nextAction: nextActionDraft, reviewAt: reviewAtDraft, estimatedHours: estimatedHoursDraft,
  dueDate: dueDateDraft, riskNote: riskNoteDraft,
};
type InspectorField = keyof typeof inspectorInputs;
const inspectorFieldLabels: Record<InspectorField, string> = {
  title: '事项标题', summary: '摘要与背景说明', plannedAt: '计划完成时间', nextFollowUpAt: '下次跟进日期',
  devStage: '开发阶段', raisedPrecision: '提出时间精度', raisedAt: '提出时间', startDate: '排期开始', endDate: '排期结束',
  waitingOn: '等待事项', nextAction: '下一步', reviewAt: '回顾日期', estimatedHours: '预计工时', dueDate: '截止日期', riskNote: '风险说明',
};
const inspectorDatabaseItem = activeItem;
function inspectorValuesForItem(item: WorkItem | null): Record<InspectorField, string> {
  const precision = item?.raisedPrecision ?? 'day';
  const raw = item?.raisedAt ?? '';
  return {
    title: item?.titleMentionText ?? item?.title ?? '', summary: item?.summary ?? '',
    plannedAt: item?.plannedAt ?? '', nextFollowUpAt: item?.nextFollowUpAt ?? '', devStage: item?.devStage ?? '',
    raisedPrecision: precision, raisedAt: precision === 'month' ? raw.match(/^(\d{4}-\d{2})/)?.[1] ?? '' : raw,
    startDate: item?.startDate ?? '', endDate: item?.endDate ?? '', waitingOn: item?.waitingOn ?? '',
    nextAction: item?.nextAction ?? '', reviewAt: item?.reviewAt ?? '',
    estimatedHours: item?.estimatedHours !== null && item?.estimatedHours !== undefined ? String(item.estimatedHours) : '',
    dueDate: item?.dueDate ?? item?.plannedAt ?? '', riskNote: item?.riskNote ?? '',
  };
}
const inspectorFieldValues = computed(() => inspectorValuesForItem(inspectorDatabaseItem.value));
const inspectorDraft = useInspectorFieldDrafts(inspectorDatabaseItem, inspectorFieldValues, inspectorInputs, inspectorValuesForItem);
const inspectorConflicts = computed(() => inspectorDraft.conflicts.value.map((field) => ({
  field, label: inspectorFieldLabels[field], local: inspectorInputs[field].value,
  remote: inspectorFieldValues.value[field], submitted: inspectorDraft.entries.value[field]?.submitted !== undefined,
})));
const unconfirmedMentionFields = computed(() => inspectorDraft.unconfirmedMentions.value.map((field) => inspectorFieldLabels[field]));
const defaultAssignmentPersonId = computed(() => {
  const owner = activeItem.value?.ownerId ? store.getPerson(activeItem.value.ownerId) : null;
  return owner && !owner.archived ? owner.id : store.internalActivePeople[0]?.id || store.activePeople[0]?.id || 'U-ME';
});
function persistAssignmentDraft(): void {
  const item = activeItem.value;
  if (restoringAssignmentDraft || !item || !assignmentScope) return;
  const key = `item-assignment:${item.id}`;
  const sequence = ++assignmentDraftWriteSequence;
  const scope = assignmentScope;
  if (!asgTaskDraft.value && !asgDueDateDraft.value) {
    if (loadFormDraft(key)) clearFormDraft(key);
    assignmentDraftWriteFailed.value = false;
    return;
  }
  void scheduleFormDraftWithStatus(key, {
    task: asgTaskDraft.value, dueDate: asgDueDateDraft.value,
    personWasManuallySelected: assignmentPersonManuallySelected || assignmentPersonNeedsConfirmation.value,
    personName: assignmentPersonManuallySelected ? store.getPerson(asgPersonId.value).name : assignmentPreviousPersonName.value,
  }).then((saved) => {
    if (scope === assignmentScope && sequence === assignmentDraftWriteSequence) assignmentDraftWriteFailed.value = !saved;
  });
}
function confirmAssignmentPerson(): void {
  if (!store.activePeople.some((person) => person.id === asgPersonId.value)) {
    store.pushToast('请选择有效的分工执行人。', 'warn');
    return;
  }
  assignmentPersonManuallySelected = true;
  assignmentPersonNeedsConfirmation.value = false;
  assignmentPreviousPersonName.value = store.getPerson(asgPersonId.value).name;
  rememberedAssignmentPeople.set(assignmentScope, asgPersonId.value);
  persistAssignmentDraft();
}
watch([() => activeItem.value?.id, () => store.activeWorkspaceNamespace], () => {
  if (assignmentScope && assignmentPersonManuallySelected) rememberedAssignmentPeople.set(assignmentScope, asgPersonId.value);
  const id = activeItem.value?.id;
  assignmentScope = id ? `${store.activeWorkspaceNamespace}::${id}` : '';
  const draft = id ? loadFormDraft<{ task?: string; dueDate?: string; personWasManuallySelected?: boolean; personName?: string }>(`item-assignment:${id}`) : null;
  const remembered = rememberedAssignmentPeople.get(assignmentScope);
  const canRestorePerson = Boolean(remembered && store.activePeople.some((person) => person.id === remembered));
  restoringAssignmentDraft = true;
  try {
    assignmentPersonManuallySelected = canRestorePerson;
    assignmentPersonNeedsConfirmation.value = Boolean(draft?.personWasManuallySelected && !canRestorePerson);
    assignmentPreviousPersonName.value = typeof draft?.personName === 'string' ? draft.personName : '';
    asgPersonId.value = canRestorePerson ? remembered! : defaultAssignmentPersonId.value;
    asgTaskDraft.value = typeof draft?.task === 'string' ? draft.task : '';
    asgDueDateDraft.value = typeof draft?.dueDate === 'string' ? draft.dueDate : '';
    assignmentDraftWriteFailed.value = false;
    assignmentDraftWriteSequence += 1;
  } finally { restoringAssignmentDraft = false; }
  participantToAdd.value = '';
  relatedProjectToAdd.value = '';
  fileToLink.value = '';
  linkedItemToAdd.value = '';
}, { immediate: true, flush: 'sync' });
watch(defaultAssignmentPersonId, (personId) => {
  if (!assignmentPersonManuallySelected) asgPersonId.value = personId;
});
watch([asgTaskDraft, asgDueDateDraft], persistAssignmentDraft, { flush: 'sync' });
watch(() => store.inspectorDraftFlushEpoch, () => {
  if (window.desktop?.saveDraftFile) assignmentDraftWriteFailed.value = false;
}, { flush: 'sync' });

type InspectorPatch = Parameters<typeof store.updateWorkItem>[1];
function commitInspectorFields(fields: InspectorField[], apply: () => void): void {
  const item = activeItem.value;
  if (!item || store.workspaceReadBlocked || store.workspaceTransitionLabel) return;
  if (fields.some((field) => inspectorDraft.conflicts.value.includes(field))) {
    store.pushToast('存在字段冲突，请先检查数据库内容与草稿。', 'warn');
    return;
  }
  if (fields.some((field) => inspectorDraft.unconfirmedMentions.value.includes(field))) {
    store.pushToast('人员数据可能已变化，请删除该字段里的 @ 并重新选择人员。', 'warn');
    return;
  }
  const submitted = inspectorDraft.markSubmitted(fields);
  if (!submitted.size) return;
  const id = item.id;
  const namespace = getActiveDraftNamespace();
  apply();
  setTimeout(() => {
    void store.flushPendingPersistence().then((saved) => {
      if (!saved || getActiveDraftNamespace() !== namespace) return;
      if (activeItem.value?.id !== id) inspectorDraft.clearDetached(id, submitted);
      else for (const [field, value] of submitted) inspectorDraft.clearCommitted(field, value);
    });
  }, 150);
}

function chooseInspectorDatabase(field: InspectorField): void {
  if (!inspectorDraft.acceptDatabase(field)) {
    store.pushToast('该字段已有尚未成功保存的修改，请先处理保存错误。', 'warn');
  }
}

function validateProgressDate(
  raw: string,
  maxDate: string
): { ok: true; date: string } | { ok: false; error: string } {
  return validateCalendarDateInput(raw, maxDate, {
    maxDate,
    maxDateError: `推进日期不能晚于当前日期（${maxDate}）`,
  });
}

function handleProgressDateInput(): void {
  if (progressDateError.value) progressDateError.value = '';
}

function handleProgressDateBlur(): void {
  if (!progressDateInput.value.trim()) {
    progressDateInput.value = store.currentDate;
    progressDateError.value = '';
    return;
  }
  const res = validateProgressDate(progressDateInput.value, store.currentDate);
  if (res.ok) {
    progressDateInput.value = res.date;
    progressDateError.value = '';
  } else {
    progressDateError.value = res.error;
  }
}

let isRestoringProgressDraft = false;

function persistProgressDraftForItem(itemId: string): void {
  if (getActiveDraftNamespace() !== store.activeWorkspaceNamespace) return;
  const text = progressDraft.value;
  const hrs = String(hoursInput.value ?? '');
  const attachmentIds = [...stagedAttachmentIds.value];
  const rawDate = progressDateInput.value.trim();
  const hasCustomDate = rawDate !== '' && rawDate !== store.currentDate;
  const hasHours = hrs.trim() !== '' && hrs.trim() !== '0';
  if (text.length > 0 || hasHours || attachmentIds.length > 0 || hasCustomDate) {
    saveFormDraft<ProgressComposerDraft>(`item-progress:${itemId}`, {
      text,
      hoursInput: hrs,
      attachmentIds,
      recurringOccurrenceDate: progressOccurrenceDate.value,
      ...(hasCustomDate ? { progressDateInput: progressDateInput.value } : {}),
    });
  } else {
    clearFormDraft(`item-progress:${itemId}`);
  }
}

watch(
  [() => activeItem.value?.id, () => store.activeWorkspaceNamespace],
  ([newId]) => {
    isRestoringProgressDraft = true;
    try {
      progressDateError.value = '';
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
          progressDateInput.value =
            typeof draft.progressDateInput === 'string' && draft.progressDateInput.trim()
              ? draft.progressDateInput
              : store.currentDate;
        } else {
          progressDraft.value = '';
          hoursInput.value = '';
          stagedAttachmentIds.value = [];
          progressOccurrenceDate.value = '';
          progressDateInput.value = store.currentDate;
        }
      } else {
        progressDraft.value = '';
        hoursInput.value = '';
        stagedAttachmentIds.value = [];
        progressOccurrenceDate.value = '';
        progressDateInput.value = store.currentDate;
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
  [progressDraft, hoursInput, stagedAttachmentIds, progressOccurrenceDate, progressDateInput],
  () => {
    if (isRestoringProgressDraft) return;
    const itemId = activeItem.value?.id;
    if (!itemId) return;
    persistProgressDraftForItem(itemId);
  },
  { deep: true, flush: 'sync' }
);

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
  if (getActiveDraftNamespace() !== store.activeWorkspaceNamespace || store.workspaceTransitionLabel || store.workspaceReadBlocked) {
    store.pushToast('工作区正在切换，请等待完成后再提交分工。', 'warn');
    return;
  }
  if (!store.activePeople.some((person) => person.id === asgPersonId.value)) {
    assignmentPersonNeedsConfirmation.value = true;
    assignmentPersonManuallySelected = false;
    rememberedAssignmentPeople.delete(assignmentScope);
    asgPersonId.value = defaultAssignmentPersonId.value;
    persistAssignmentDraft();
    store.pushToast('原执行人已停用或不存在，请重新选择；分工草稿已保留。', 'warn');
    return;
  }
  if (assignmentPersonNeedsConfirmation.value) {
    store.pushToast('已恢复分工草稿，请确认执行人后再提交。', 'warn');
    return;
  }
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

const availableLinkedItemOptions = computed<SearchableSelectOption[]>(() =>
  availableLinkedItems.value.map((w) => ({
    value: w.id,
    label: `${w.id} · ${w.title.slice(0, 14)}`,
    keywords: `${w.id} ${w.title} ${w.type} ${store.getProject(w.projectId)?.name ?? ''}`,
  }))
);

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

const contractClauseSelectOptions = computed<SearchableSelectOption[]>(() => {
  const list = contractClauseOptions.value.map((opt) => ({
    value: opt.key,
    label: opt.label,
  }));
  if (
    activeItem.value?.contractRef &&
    !contractClauseOptions.value.some((o) => o.key === selectedContractClauseKey.value)
  ) {
    list.unshift({
      value: selectedContractClauseKey.value,
      label: activeContractSummary.value,
    });
  }
  return list;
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

const sourceMeetingOptions = computed<SearchableSelectOption[]>(() =>
  sortedMeetingsForSource.value.map((m) => ({
    value: m.id,
    label: `${m.date} · ${m.title}`,
  }))
);

const sourceFileOptions = computed<SearchableSelectOption[]>(() =>
  sortedFilesForSource.value.map((f) => ({
    value: f.id,
    label: `${f.folder}/${f.name}`,
    keywords: `${f.relativePath || ''} ${f.name} ${f.folder}`,
  }))
);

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

function isMeetingSourceType(type: SourceRef['type']): boolean {
  return type === '会议原文' || type === '会议关联';
}

watch(editSourceType, (nextType) => {
  if (!editSourceRefId.value) return;
  if (isMeetingSourceType(nextType) && !store.meetings.some((m) => m.id === editSourceRefId.value)) {
    editSourceRefId.value = '';
  } else if (nextType === '本地文件' && !store.files.some((f) => f.id === editSourceRefId.value)) {
    editSourceRefId.value = '';
  } else if (!isMeetingSourceType(nextType) && nextType !== '本地文件' && nextType !== '合同条款') {
    editSourceRefId.value = '';
  }
});

function handleNewSourceObjectPick(): void {
  const refId = sourceRefIdDraft.value;
  if (!refId) return;
  if (isMeetingSourceType(sourceTypeDraft.value)) {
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
  if (isMeetingSourceType(editSourceType.value)) {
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
    isMeetingSourceType(editSourceType.value)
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
    if (isMeetingSourceType(editSourceType.value)) {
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
  if (isMeetingSourceType(src.type) && store.meetings.some((m) => m.id === src.refId)) return 'meeting';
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
  if (item.raisedPrecision === nextPrecision && (item.raisedAt ?? '') === nextRaisedAt) {
    inspectorDraft.acceptDatabase('raisedPrecision');
    inspectorDraft.acceptDatabase('raisedAt');
    return;
  }
  if (inspectorDraft.conflicts.value.some((field) => field === 'raisedPrecision' || field === 'raisedAt')) return;
  commitInspectorFields(['raisedPrecision', 'raisedAt'], () => store.updateWorkItem(item.id, {
    raisedPrecision: nextPrecision,
    raisedAt: nextRaisedAt,
  }));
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
    isMeetingSourceType(sourceTypeDraft.value) || sourceTypeDraft.value === '本地文件'
      ? sourceRefIdDraft.value.trim()
      : '';
  let label = String(sourceLabelDraft.value ?? '').trim();
  const quote = String(sourceQuoteDraft.value ?? '').trim();
  if (!label && refId) {
    if (isMeetingSourceType(sourceTypeDraft.value)) {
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
    inspectorDraft.acceptDatabase('title');
    return;
  }
  if (next === (item.titleMentionText ?? item.title)) { inspectorDraft.acceptDatabase('title'); return; }
  commitInspectorFields(['title'], () => store.updateWorkItem(item.id, { title: next }));
}

function commitItemSummary(): void {
  const item = activeItem.value;
  if (!item) return;
  const next = summaryDraft.value.trim();
  if (next === (item.summary ?? '')) { inspectorDraft.acceptDatabase('summary'); return; }
  commitInspectorFields(['summary'], () => store.updateWorkItem(item.id, { summary: next }));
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
  const patch: InspectorPatch = {};
  const fields: InspectorField[] = [];
  if (inspectorDraft.entries.value.plannedAt) { patch.plannedAt = nextPlanned; fields.push('plannedAt'); }
  if (inspectorDraft.entries.value.nextFollowUpAt) { patch.nextFollowUpAt = nextFollowUp; fields.push('nextFollowUpAt'); }
  if (fields.length) commitInspectorFields(fields, () => store.updateWorkItem(item.id, patch));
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
    return;
  }
  const patch: InspectorPatch = {};
  const fields: InspectorField[] = [];
  if (inspectorDraft.entries.value.waitingOn) { patch.waitingOn = waitingOnDraft.value; fields.push('waitingOn'); }
  if (inspectorDraft.entries.value.nextAction) { patch.nextAction = nextActionDraft.value; fields.push('nextAction'); }
  if (inspectorDraft.entries.value.reviewAt) { patch.reviewAt = reviewAtDraft.value; fields.push('reviewAt'); }
  if (inspectorDraft.entries.value.estimatedHours) { patch.estimatedHours = est; fields.push('estimatedHours'); }
  if (fields.length) commitInspectorFields(fields, () => store.updateWorkItem(item.id, patch));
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
  if (next === (item.devStage ?? '')) { inspectorDraft.acceptDatabase('devStage'); return; }
  commitInspectorFields(['devStage'], () => store.updateWorkItemDevStage(item.id, next));
}

function commitScheduleDates(): void {
  const item = activeItem.value;
  if (!item) return;
  const startDate = scheduleStartDraft.value.trim();
  const endDate = scheduleEndDraft.value.trim();
  if (startDate && endDate && startDate > endDate) {
    store.pushToast('排期结束日期不能早于排期开始日期', 'warn');
    return;
  }
  const patch: InspectorPatch = {};
  const fields: InspectorField[] = [];
  if (inspectorDraft.entries.value.startDate) { patch.startDate = startDate; fields.push('startDate'); }
  if (inspectorDraft.entries.value.endDate) { patch.endDate = endDate; fields.push('endDate'); }
  if (fields.length) commitInspectorFields(fields, () => store.updateWorkItem(item.id, patch));
}

function clearScheduleDates(): void {
  const item = activeItem.value;
  scheduleStartDraft.value = '';
  scheduleEndDraft.value = '';
  if (!item) return;
  if (item.startDate || item.endDate) commitScheduleDates();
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
  if (file.isImage) return true;
  const ext = (file.ext || '').toLowerCase();
  return ['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'svg'].includes(ext);
}

function getFileMediaSrc(file: LocalFileRef): string {
  if (file.absolutePath) return `pmbook-media://local?path=${encodeURIComponent(file.absolutePath)}`;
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
  if (!item || item.recurrence) return;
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
  if ((item.dueDate ?? '') === next) { inspectorDraft.acceptDatabase('dueDate'); return; }
  commitInspectorFields(['dueDate'], () => store.updateWorkItem(item.id, {
    dueDate: next,
    ...(inspectorDraft.entries.value.plannedAt ? { plannedAt: item.plannedAt ?? '' } : {}),
  }));
}

function clearDueDate(): void {
  dueDateDraft.value = '';
  const item = activeItem.value;
  if (!item) return;
  if (item.dueDate) commitDueDate();
  else if (item.plannedAt) {
    if (inspectorDraft.entries.value.plannedAt) {
      store.pushToast('截止日期已为空；计划完成时间有未提交草稿，未清除，请先处理该草稿。', 'warn');
    } else {
      store.updateWorkItem(item.id, { dueDate: '', plannedAt: '' });
    }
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
  if ((item.riskNote ?? '') === next) { inspectorDraft.acceptDatabase('riskNote'); return; }
  commitInspectorFields(['riskNote'], () => store.updateWorkItem(item.id, { riskNote: next }));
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

function attachmentOriginIsCurrent(namespace: string): boolean {
  return getActiveDraftNamespace() === namespace && store.activeWorkspaceNamespace === namespace &&
    !store.workspaceTransitionLabel && !store.workspaceReadBlocked;
}

function appendSavedAttachmentForTargetItem(targetId: string, file: LocalFileRef, namespace: string): void {
  if (!attachmentOriginIsCurrent(namespace)) {
    store.pushToast(`附件已保存至 ${file.absolutePath || file.name}，工作区已变化，未加入新工作区的推进记录。`, 'warn');
    return;
  }
  const fileId = file.id;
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
    ...(typeof prev?.progressDateInput === 'string' && prev.progressDateInput.trim()
      ? { progressDateInput: prev.progressDateInput }
      : {}),
  });
}

async function handleComposerPaste(event: ClipboardEvent): Promise<void> {
  const item = activeItem.value;
  if (!item) return;
  const targetItemId = item.id;
  const originNamespace = getActiveDraftNamespace();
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
    if (!attachmentOriginIsCurrent(originNamespace)) {
      store.pushToast('工作区已变化，未向新工作区添加截图，请重新操作。', 'warn');
      return;
    }
    const saved = await store.pasteScreenshotToWorkItem(targetItemId, dataUrl, imgFile.name || undefined);
    if (saved) {
      appendSavedAttachmentForTargetItem(targetItemId, saved, originNamespace);
    }
  }
}

async function handleComposerDrop(event: DragEvent): Promise<void> {
  isComposerDragOver.value = false;
  const item = activeItem.value;
  if (!item) return;
  const targetItemId = item.id;
  const originNamespace = getActiveDraftNamespace();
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

      if (!attachmentOriginIsCurrent(originNamespace)) {
        store.pushToast('工作区已变化，未向新工作区添加附件，请重新操作。', 'warn');
        return;
      }
      if (absPath) {
        attached = await attachDropped(
          targetItemId,
          { name: file.name, absolutePath: absPath, size, ext },
          importMode
        );
      } else if (importMode === 'copy') {
        const bytes = new Uint8Array(await file.arrayBuffer());
        if (!attachmentOriginIsCurrent(originNamespace)) {
          store.pushToast('工作区已变化，未向新工作区添加附件，请重新操作。', 'warn');
          return;
        }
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
        appendSavedAttachmentForTargetItem(targetItemId, attached, originNamespace);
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
  const originNamespace = getActiveDraftNamespace();
  if (!desktopBridge.value?.selectFiles) {
    store.pushToast('浏览器预览模式可直接将文件拖入推进输入框，或 Ctrl/Cmd+V 粘贴截图', 'info');
    return;
  }
  try {
    const picked = await desktopBridge.value.selectFiles();
    for (const pf of picked) {
      if (!attachmentOriginIsCurrent(originNamespace)) {
        store.pushToast('工作区已变化，未向新工作区添加附件，请重新操作。', 'warn');
        return;
      }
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
        appendSavedAttachmentForTargetItem(targetItemId, attached, originNamespace);
      }
    }
  } catch {
    store.pushToast('选择附件失败，请重试', 'error');
  }
}

function removeStagedAttachment(fileId: string): void {
  stagedAttachmentIds.value = stagedAttachmentIds.value.filter((id) => id !== fileId);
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
  if (getActiveDraftNamespace() !== store.activeWorkspaceNamespace) {
    store.pushToast('工作区正在切换，请等待完成后再提交推进。', 'warn');
    return;
  }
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
  const dateCheck = validateProgressDate(progressDateInput.value, store.currentDate);
  if (!dateCheck.ok) {
    progressDateError.value = dateCheck.error;
    store.pushToast(dateCheck.error, 'warn');
    return;
  }
  const effectiveDate = dateCheck.date;
  progressDateInput.value = effectiveDate;
  progressDateError.value = '';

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
      effectiveDate,
      'U-ME',
      true,
      { attachmentFileIds: attIds, ...(item.recurrence ? { recurringOccurrenceDate: progressOccurrenceDate.value } : {}) }
    );
    if (!added) return;
  } else {
    if (!store.addWorkItemActivity(item.id, cleanText, { attachmentFileIds: attIds, date: effectiveDate })) return;
  }
  clearFormDraft(`item-progress:${item.id}`);
  isRestoringProgressDraft = true;
  progressDraft.value = '';
  hoursInput.value = '';
  stagedAttachmentIds.value = [];
  progressOccurrenceDate.value = '';
  progressDateInput.value = store.currentDate;
  progressDateError.value = '';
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
          <div class="insp-head-badges">
            <span class="mono insp-item-id">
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
            <span v-if="activeItem.riskFlag" class="pill danger pill-square">⚠ 风险</span>
            <span v-if="activeItem.priority === '高'" class="pill danger pill-square">高优</span>
            <button
              v-if="!activeItem.recurrence"
              type="button"
              class="btn-secondary insp-convert-btn"
              title="无损转换事项类型（保留全部记录、附件、人员与工时）"
              @click="store.convertWorkItemType(activeItem.id, activeItem.type === '任务' ? '需求' : '任务')"
            >
              {{ activeItem.type === '任务' ? '转为需求（可拆解子项）' : '转为任务' }}
            </button>
          </div>

          <div class="insp-head-actions">
            <button
              v-if="itemOwner"
              type="button"
              class="mention-tag insp-owner-tag"
              title="点击查看负责人详情"
              @click="store.openInspector('person', itemOwner.id)"
            >
              @{{ itemOwner.name.split(' ')[0] }}
            </button>
            <button
              type="button"
              class="text-btn insp-danger-link"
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
        <div class="insp-subtitle"><MentionText :text="activeItem.summary" /></div>
      </div>

      <Teleport to="body">
        <div v-if="deleteItemPreview" class="modal-backdrop" role="dialog" aria-modal="true" aria-labelledby="delete-item-title" @keydown.esc.stop.prevent="!deletingItem && (deleteItemPreview = null)">
          <div class="action-modal-card insp-modal-card">
            <h3 id="delete-item-title" class="insp-modal-title">删除「{{ deleteItemPreview.title }}」？</h3>
            <p class="insp-modal-desc">
              此事项有 {{ deleteItemPreview.descendantCount }} 个下级、{{ deleteItemPreview.subtreeWorklogCount }} 条相关工作记录、{{ deleteItemPreview.fileCount }} 份关联资料，
              {{ deleteItemPreview.meetingCandidateCount }} 条会议行动和 {{ deleteItemPreview.riskCount }} 条风险关联。
            </p>
            <label v-if="deleteItemPreview.descendantCount" class="insp-modal-check">
              <input v-model="deleteItemChildren" type="checkbox" />
              <span>一并删除全部 {{ deleteItemPreview.descendantCount }} 个下级；不勾选时保留并上提直接子项</span>
            </label>
            <label v-if="deleteItemChildren ? deleteItemPreview.subtreeWorklogCount : deleteItemPreview.itemWorklogCount" class="insp-modal-check">
              <input v-model="deleteItemWorklogs" type="checkbox" />
              <span>一并删除被删除事项的 {{ deleteItemChildren ? deleteItemPreview.subtreeWorklogCount : deleteItemPreview.itemWorklogCount }} 条工作记录；不勾选时保留并固定当前统计归属</span>
            </label>
            <p class="insp-modal-hint">会议、风险和文件的事项关联将解除；本地原文件及历史报告保留。其他窗口更新后需要重新确认。</p>
            <div class="insp-modal-actions">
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
          <p v-if="inspectorDraft.draftWriteFailed.value || assignmentDraftWriteFailed" class="insp-alert-warn" role="alert">草稿未能写入持久存储，关闭页面可能丢失未提交内容，请检查存储权限。</p>
          <p v-if="unconfirmedMentionFields.length" class="insp-alert-warn" role="alert">{{ unconfirmedMentionFields.join('、') }}中的人员可能已变化，请删除 @ 后重新选择，再保存。</p>
          <details class="section-block" aria-label="关联会议">
            <summary class="insp-recovery-summary">关联会议（{{ itemMeetingLinks.length }} 场）</summary>
            <label v-if="activeItem.type === '需求'" class="insp-modal-check">
              <input v-model="includeChildMeetings" type="checkbox" />
              <span>包含子需求和任务</span>
            </label>
            <div v-if="!itemMeetingLinks.length" class="insp-empty-hint">暂无关联会议，可在会议页面关联需求或任务。</div>
            <div v-for="entry in itemMeetingLinks" :key="entry.key" class="insp-meeting-link">
              <button type="button" class="text-btn" @click="store.openMeeting(entry.meeting.id)">{{ entry.meeting.title }}</button>
              <span>{{ entry.meeting.date.slice(0, 10) }}</span>
              <span v-if="entry.meeting.cancelledOccurrence" class="pill warn">已取消</span>
              <span v-else-if="entry.meeting.cancelledSeries" class="pill warn">系列已停止</span>
            </div>
          </details>
          <section v-if="inspectorConflicts.length" class="section-block" aria-label="待处理的字段冲突">
            <div class="section-block-title">字段存在不同版本</div>
            <p>其他位置修改了这些字段。自动提交已暂停；如需保留草稿，请先复制内容，再选择数据库内容并重新填写。</p>
            <div v-for="conflict in inspectorConflicts" :key="conflict.field" class="insp-stack-sm">
              <strong>{{ conflict.label }}</strong>
              <div>我的草稿：{{ conflict.local || '（空）' }}</div>
              <div>数据库内容：{{ conflict.remote || '（空）' }}</div>
              <div class="insp-actions">
                <button type="button" class="btn-secondary" :disabled="conflict.submitted" @click="chooseInspectorDatabase(conflict.field)">使用数据库内容</button>
                <span v-if="conflict.submitted">存在未成功保存的修改，请先处理保存错误。</span>
              </div>
            </div>
          </section>
          <details v-if="itemDraftRecoveries.length" class="section-block" aria-label="保留的冲突草稿">
            <summary class="insp-recovery-summary">已保留 {{ itemDraftRecoveries.length }} 份编号冲突前的草稿，点击查看</summary>
            <p class="insp-hint-xs">这些内容与当前表单分开保存，可选择文字复制后自行整理。</p>
            <div v-for="entry in itemDraftRecoveries" :key="entry.id" class="insp-recovery-entry">
              <strong>{{ entry.kind === 'progress' ? '推进草稿' : entry.kind === 'recurring' ? '周期任务草稿' : entry.kind === 'fields' ? '字段草稿' : '其他草稿' }} · 原编号 {{ entry.originalItemId }}</strong>
              <pre class="insp-recovery-pre">{{ describeRecoveredItemDraft(entry) }}</pre>
            </div>
          </details>
          <RecurringItemEditor v-if="activeItem.recurrence" :item="activeItem" />
          <div
            v-if="!activeItem.recurrence && activeItem.status === '已终止'"
            class="insp-alert-danger"
          >
            <div class="insp-alert-danger-title">
              ⛔ 已终止归档（永久留存全部历史与来源）
            </div>
            <div>原因：{{ activeItem.terminationReason || '明确不再开展' }}</div>
          </div>

          <div class="section-block">
            <div class="section-block-title insp-section-title-tight">
              <span>事项核心信息与归属</span>
            </div>
            <div class="insp-stack-sm">
              <label class="insp-field">
                <span class="kv-label">事项标题</span>
                <MentionEditor
                  v-model="titleDraft"
                  rows="1"
                  class="mini-input insp-title-editor"
                  placeholder="输入事项标题..."
                  aria-label="事项标题"
                  @blur="commitItemTitle"
                  @keydown.enter.prevent="commitItemTitle"
                />
              </label>
              <label class="insp-field">
                <span class="kv-label">摘要与背景说明</span>
                <MentionEditor
                  v-model="summaryDraft"
                  rows="2"
                  class="field-textarea insp-summary-editor"
                  placeholder="补充事项背景、验收口径或说明..."
                  aria-label="事项摘要"
                  @change="commitItemSummary"
                />
              </label>
              <div class="insp-grid-2">
                <label class="insp-field">
                  <span class="kv-label">主责人</span>
                  <select
                    :value="activeItem.ownerId"
                    class="mini-select insp-ctrl-sm"
                    aria-label="主责人"
                    @change="handleItemOwnerChange"
                  >
                    <option v-if="itemOwner?.archived" :value="itemOwner.id" disabled>
                      @{{ itemOwner.name }}（已停用·仅历史保留）
                    </option>
                    <optgroup v-if="store.internalActivePeople.length > 0" label="活跃项目成员">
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
                <label class="insp-field">
                  <span class="kv-label">归属主项目</span>
                  <select
                    :value="activeItem.projectId"
                    class="mini-select insp-ctrl-sm"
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
            <div class="insp-stack-md">
              <label class="insp-field">
                <span class="kv-label">上级事项（支持无限父子层级，可选需求或任务）</span>
                <SearchableSelect
                  :model-value="activeItem.parentId ?? ''"
                  class="insp-ctrl-sm"
                  aria-label="上级事项"
                  search-placeholder="输入编号或标题搜索..."
                  :empty-option="{ value: '', label: '无上级（顶层独立）' }"
                  :options="parentRequirementSelectOptions"
                  @change="handleParentChange"
                />
              </label>

              <div
                v-if="activeParentItem"
                class="source-row insp-clickable"
                @click="store.openInspector('item', activeParentItem.id)"
              >
                <div class="insp-row-main">
                  <span class="pill violet pill-square insp-no-shrink">{{ activeParentItem.type === '需求' ? '上级需求' : '上级任务' }}</span>
                  <span class="insp-truncate-bold">
                    {{ activeParentItem.id }} · {{ activeParentItem.title }}
                  </span>
                </div>
                <span class="text-btn">查看详情 →</span>
              </div>

              <template v-if="!activeItem.recurrence">
                <div class="insp-child-section-label">
                  <span class="kv-label">直接下级子需求与任务 ({{ directChildItems.length }})</span>
                </div>
                <div v-if="directChildItems.length > 0" class="source-chip-list">
                  <div
                    v-for="child in directChildItems"
                    :key="child.id"
                    class="source-row insp-clickable"
                    @click="store.openInspector('item', child.id)"
                  >
                    <div class="insp-flex-main">
                      <div class="insp-child-head">
                        <span
                          class="pill pill-square insp-pill-xs"
                          :class="child.type === '需求' ? 'violet' : 'accent'"
                        >
                          {{ child.type }}
                        </span>
                        <span class="insp-truncate-bold">
                          {{ child.id }} · {{ child.title }}
                        </span>
                      </div>
                      <div class="insp-child-meta">
                        @{{ store.getPerson(child.ownerId).name.split(' ')[0] }}
                        · {{ child.recurrence ? (child.recurrence.frequency === 'weekly' ? '每周' : '每月') : (child.dueDate || '未设截止') }}
                        · 累计 {{ (store.workspaceRollup.byItemId.get(child.id)?.cumulativeHours ?? 0).toFixed(1) }}h
                      </div>
                    </div>
                    <span
                      class="pill insp-no-shrink"
                      :class="child.recurrence ? 'accent' : pillTone(store.getStatusMeta(child.status).tone)"
                    >
                      {{ child.recurrence ? '周期任务' : child.status }}
                    </span>
                  </div>
                </div>
                <div v-else class="insp-empty-hint">
                  暂无下级子需求或任务，可在下方直接拆解添加。
                </div>

                <form
                  class="insp-inline-add"
                  @submit.prevent="submitQuickChild"
                >
                  <select
                    v-model="childTypeDraft"
                    class="mini-select insp-child-type-select"
                    aria-label="子项类型"
                  >
                    <option value="任务">任务</option>
                    <option value="需求">子需求</option>
                  </select>
                  <input
                    v-model="childTitleDraft"
                    type="text"
                    class="mini-input insp-inline-add-input"
                    placeholder="输入子需求或任务标题（自动继承项目与合同模块）..."
                    aria-label="新建子项标题"
                  />
                  <button
                    type="submit"
                    class="btn-secondary insp-inline-add-btn"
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
                class="pill accent tabular insp-pill-sm"
              >
                累计 {{ itemRollupBucket.cumulativeHours.toFixed(1) }}h
              </span>
            </div>
            <div class="insp-grid-2-mb">
              <div v-if="!activeItem.recurrence" class="insp-field-tight">
                <div class="insp-label-row">
                  <span class="kv-label">截止日期（可选）</span>
                  <button
                    v-if="dueDateDraft || activeItem.dueDate"
                    type="button"
                    class="text-btn insp-text-btn-xs"
                    @click="clearDueDate"
                  >
                    清空
                  </button>
                </div>
                <input
                  v-model="dueDateDraft"
                  type="date"
                  class="mini-input mono insp-ctrl-sm"
                  aria-label="截止日期"
                  @change="commitDueDate"
                />
              </div>

              <div class="insp-field-tight">
                <span class="kv-label">风险标记</span>
                <button
                  type="button"
                  class="btn-secondary insp-risk-btn"
                  :class="{ 'is-active': activeItem.riskFlag }"
                  @click="toggleRiskFlag"
                >
                  <span>{{ activeItem.riskFlag ? '⚠ 已标记风险（点击取消）' : '☆ 正常（点击标记风险）' }}</span>
                </button>
              </div>
            </div>

            <label
              v-if="activeItem.riskFlag || activeItem.riskNote"
              class="insp-field-tight insp-mb-8"
            >
              <span class="kv-label">风险说明</span>
              <input
                v-model="riskNoteDraft"
                type="text"
                class="mini-input insp-ctrl-sm"
                placeholder="填写风险原因、卡点影响或缓解措施..."
                aria-label="风险说明"
                @change="commitRiskNote"
                @keydown.enter.prevent="commitRiskNote"
              />
            </label>

            <div class="insp-rollup-grid">
              <div class="kv-item">
                <span class="kv-label">本级直接投入</span>
                <span class="kv-val tabular">
                  {{ itemRollupBucket.directHours.toFixed(1) }}h
                  <span class="insp-sub-unit">
                    ({{ store.hoursToManDays(itemRollupBucket.directHours).toFixed(2) }} 人天)
                  </span>
                </span>
              </div>
              <div class="kv-item">
                <span class="kv-label">含下级累计投入（已去重）</span>
                <span class="kv-val tabular">
                  {{ itemRollupBucket.cumulativeHours.toFixed(1) }}h
                  <span class="insp-sub-unit">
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
                  class="seg-btn insp-seg-btn"
                  :class="{ active: itemEffectiveContractScope === 'in' }"
                  @click="setContractScope('in')"
                >
                  合同内
                </button>
                <button
                  type="button"
                  class="seg-btn insp-seg-btn"
                  :class="{ active: itemEffectiveContractScope === 'out' }"
                  @click="setContractScope('out')"
                >
                  合同外
                </button>
              </div>
            </div>

            <div class="insp-stack-md">
              <label class="insp-field">
                <span class="kv-label">合同 / 多级功能模块</span>
                <SearchableSelect
                  :model-value="selectedContractModuleKey"
                  class="insp-ctrl-sm"
                  aria-label="合同功能模块"
                  search-placeholder="搜索合同或模块编码/名称..."
                  :empty-option="{ value: '', label: '未关联合同功能模块' }"
                  :groups="contractModuleSearchGroups"
                  @change="handleContractModuleChange"
                />
              </label>

              <!-- Module Change Directory Migration Prompt -->
              <div
                v-if="pendingDirMigration && pendingDirMigration.itemId === activeItem.id"
                class="insp-alert-warn"
              >
                <div class="insp-alert-warn-title">
                  {{
                    /^(?:[A-Za-z]:[\\/]|\/|\\\\|\/\/)/.test(pendingDirMigration.oldDir)
                      ? '所属项目或目录路径已变更，是否迁移本地工作文件夹至当前项目目录？'
                      : '所属功能模块已变更，是否同步迁移本地工作文件夹？'
                  }}
                </div>
                <div class="mono insp-path-text">
                  <div>原目录：{{ pendingDirMigration.oldDir }}</div>
                  <div>新目录：{{ pendingDirMigration.newDir }}</div>
                </div>
                <div class="insp-form-row">
                  <button
                    type="button"
                    class="btn-primary insp-btn-xs"
                    :disabled="migratingDir"
                    @click="confirmMigrateDirectory"
                  >
                    {{ migratingDir ? '迁移中...' : '同步迁移文件夹' }}
                  </button>
                  <button
                    type="button"
                    class="btn-ghost insp-btn-xs-ghost"
                    @click="dismissPendingDirMigration"
                  >
                    暂不迁移
                  </button>
                </div>
              </div>

              <!-- Local Working Directory (On-Demand Creation) -->
              <div class="insp-dir-box">
                <div class="insp-label-row insp-wrap">
                  <span class="kv-label">本地工作目录（首次粘贴截图或添加附件时按需创建目录）</span>
                  <span
                    class="pill pill-square insp-pill-xxs"
                    :class="activeItem.boundFolderPath ? 'ok' : 'slate'"
                  >
                    {{ activeItem.boundFolderPath ? '已绑定自定义目录' : '按规则自动映射' }}
                  </span>
                </div>
                <div class="mono insp-dir-path">
                  {{ itemExpectedDir || '04 工作记录/未关联合同模块的工作' }}
                </div>
                <div class="insp-form-row">
                  <button
                    type="button"
                    class="btn-secondary insp-btn-xs"
                    @click="handleBindWorkItemFolder"
                  >
                    <FolderOpen :size="12" />
                    <span>绑定已有文件夹</span>
                  </button>
                  <button
                    type="button"
                    class="btn-secondary insp-btn-xs"
                    @click="handleOpenWorkItemDir"
                  >
                    <span>打开目录</span>
                  </button>
                  <button
                    v-if="activeItem.boundFolderPath"
                    type="button"
                    class="text-btn insp-muted-link"
                    @click="store.bindWorkItemFolder(activeItem.id, '')"
                  >
                    恢复默认规则目录
                  </button>
                </div>
                <form
                  v-if="editingManualDir"
                  class="insp-manual-dir-form"
                  @submit.prevent="submitManualFolderBind"
                >
                  <input
                    v-model="manualDirDraft"
                    type="text"
                    class="mini-input mono insp-manual-dir-input"
                    placeholder="输入相对项目根目录的文件夹路径..."
                    aria-label="自定义相对工作目录"
                  />
                  <button type="submit" class="btn-primary insp-btn-xs">
                    确认绑定
                  </button>
                  <button
                    type="button"
                    class="btn-ghost insp-btn-xs-ghost"
                    @click="editingManualDir = false"
                  >
                    取消
                  </button>
                </form>
              </div>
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
                  :class="{ 'insp-stale-danger': itemStaleDays >= 14 && itemIsActive }"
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
                class="mini-input mono insp-ctrl-xs"
                aria-label="计划完成时间"
                @change="commitPlannedAndFollowUp"
              />
            </div>
            <div v-if="!activeItem.recurrence" class="kv-item">
              <span class="kv-label">下次跟进提醒日期</span>
              <input
                v-model="nextFollowUpAtDraft"
                type="date"
                class="mini-input mono insp-ctrl-xs"
                aria-label="下次跟进提醒日期"
                @change="commitPlannedAndFollowUp"
              />
            </div>
            <div class="kv-item insp-kv-span">
              <div class="insp-kv-span-head">
                <span class="kv-label">历史提出日期与精度（修改不影响最近推进时间）</span>
              </div>
              <div class="insp-raised-grid">
                <label class="insp-field">
                  <span class="kv-label">提出时间精度</span>
                  <select
                    v-model="raisedPrecisionDraft"
                    class="mini-select insp-ctrl-sm"
                    aria-label="提出时间精度"
                    @change="handleRaisedPrecisionChange"
                  >
                    <option value="day">精确到日</option>
                    <option value="month">精确到月</option>
                    <option value="unknown">时间不明</option>
                  </select>
                </label>
                <label class="insp-field">
                  <span class="kv-label">提出时间</span>
                  <input
                    v-if="raisedPrecisionDraft === 'day'"
                    v-model="raisedAtDraft"
                    type="date"
                    class="mini-input mono insp-ctrl-sm"
                    aria-label="提出日期"
                    @change="commitRaisedMeta"
                  />
                  <input
                    v-else-if="raisedPrecisionDraft === 'month'"
                    v-model="raisedAtDraft"
                    type="month"
                    class="mini-input mono insp-ctrl-sm"
                    aria-label="提出月份"
                    @change="commitRaisedMeta"
                  />
                  <input
                    v-else
                    v-model="raisedAtDraft"
                    type="text"
                    class="mini-input insp-ctrl-sm"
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
              class="kv-item insp-kv-span"
            >
              <div class="insp-kv-span-head">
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
              <div class="insp-grid-2">
                <label class="insp-field">
                  <span class="kv-label">排期开始</span>
                  <input
                    v-model="scheduleStartDraft"
                    type="date"
                    class="mini-input mono insp-ctrl-sm"
                    aria-label="排期开始日期"
                    @change="commitScheduleDates"
                  />
                </label>
                <label class="insp-field">
                  <span class="kv-label">排期结束</span>
                  <input
                    v-model="scheduleEndDraft"
                    type="date"
                    class="mini-input mono insp-ctrl-sm"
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
            <div class="insp-chip-wrap">
              <span
                v-if="itemProject"
                class="pill accent pill-square insp-clickable"
                @click="store.openInNewTab('items', itemProject.id)"
              >
                主项目：{{ itemProject.name }}
              </span>
              <span v-else class="pill slate pill-square">未指定主项目</span>
              <span
                v-for="rp in itemRelatedProjects"
                :key="rp.id"
                class="pill violet pill-square insp-pill-removable"
              >
                <span class="insp-clickable" @click="store.openInNewTab('items', rp.id)">
                  关联：{{ rp.name }}
                </span>
                <button
                  type="button"
                  title="移除跨项目关联"
                  aria-label="移除跨项目关联"
                  class="insp-chip-close"
                  @click.stop="store.toggleWorkItemRelatedProject(activeItem.id, rp.id)"
                >
                  ×
                </button>
              </span>
              <select
                v-if="availableRelatedProjects.length > 0"
                v-model="relatedProjectToAdd"
                class="mini-select insp-header-select"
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
                class="mini-select insp-header-select"
                aria-label="添加参与人员"
                @change="handleAddParticipant"
              >
                <option value="">+ 添加参与人...</option>
                <optgroup v-if="availableInternalParticipants.length > 0" label="活跃项目成员">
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
            <div class="insp-chip-wrap">
              <template v-if="itemParticipants.length > 0">
                <span
                  v-for="person in itemParticipants"
                  :key="person.id"
                  class="mention-tag insp-pill-removable"
                >
                  <span @click="store.openInspector('person', person.id)">
                    @{{ person.name }}
                  </span>
                  <button
                    type="button"
                    title="移除参与人员"
                    aria-label="移除参与人员"
                    class="insp-chip-close"
                    @click.stop="store.toggleWorkItemParticipant(activeItem.id, person.id)"
                  >
                    ×
                  </button>
                </span>
              </template>
              <span v-else class="insp-empty-hint">
                暂未添加协作成员（可按需从右上角选择）
              </span>
            </div>
          </div>

          <!-- Multi-Person Assignments Section -->
          <div class="section-block">
            <div class="section-block-title">
              <span>多人分工（按需添加，不自动通知对方）</span>
              <span class="tabular insp-count-muted">
                {{ itemAssignments.length }} 项
              </span>
            </div>
            <div class="source-chip-list insp-mb-8">
              <template v-if="itemAssignments.length > 0">
                <div
                  v-for="asg in itemAssignments"
                  :key="asg.id"
                  class="source-row insp-asg-row"
                >
                  <div class="insp-row-main">
                    <span
                      class="mention-tag insp-no-shrink"
                      @click="store.openInspector('person', asg.personId)"
                    >
                      @{{ store.getPerson(asg.personId).name.split(' ')[0] }}
                    </span>
                    <span class="insp-wrap-text">
                      {{ asg.task }}
                    </span>
                  </div>
                  <div class="insp-row-controls">
                    <input
                      type="date"
                      class="mini-input mono insp-asg-date"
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
                      class="icon-btn insp-icon-xs"
                      title="移除该分工"
                      aria-label="移除该分工"
                      @click="store.removeWorkItemAssignment(activeItem.id, asg.id)"
                    >
                      ×
                    </button>
                  </div>
                </div>
              </template>
              <div v-else class="insp-empty-hint">
                暂无多人分工，可在下方快速拆分各角色任务。
              </div>
            </div>
            <form
              class="insp-inline-add"
              @submit.prevent="submitAssignment"
            >
              <select
                v-model="asgPersonId"
                class="mini-select insp-asg-person"
                aria-label="分工执行人"
                @change="confirmAssignmentPerson"
              >
                <optgroup v-if="store.internalActivePeople.length > 0" label="活跃项目成员">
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
              <span v-if="assignmentPersonNeedsConfirmation" class="insp-empty-hint">原执行人：{{ assignmentPreviousPersonName || '未知' }}，请重新选择或确认当前执行人。</span>
              <button v-if="assignmentPersonNeedsConfirmation" type="button" class="text-btn" @click="confirmAssignmentPerson">确认执行人</button>
              <input
                v-model="asgTaskDraft"
                type="text"
                class="mini-input insp-asg-task"
                placeholder="输入具体分工内容..."
              />
              <input
                v-model="asgDueDateDraft"
                type="date"
                class="mini-input mono insp-asg-due"
                title="目标日期（可选）"
                aria-label="分工目标日期（可选）"
              />
              <button
                type="submit"
                class="btn-secondary insp-inline-add-btn"
                :disabled="!asgTaskDraft.trim()"
              >
                添加分工
              </button>
            </form>
          </div>

          <!-- Optional Actionable Follow-up, Estimate & Related Items -->
          <div class="section-block">
            <div class="section-block-title insp-section-title-tight">
              <span>跟进动作、预计工时与关联事项（选填）</span>
              <span v-if="activeItem.estimatedHours" class="pill slate tabular insp-pill-sm">
                已录 {{ itemTotalHours.toFixed(1) }}h / 预计 {{ activeItem.estimatedHours }}h
              </span>
            </div>
            <div class="insp-grid-2-mb">
              <label class="insp-field">
                <span class="kv-label">在等谁 / 等什么</span>
                <input
                  v-model="waitingOnDraft"
                  type="text"
                  class="mini-input insp-ctrl-xs"
                  placeholder="如：等甲方确认报价"
                  @change="commitFollowUpFields"
                />
              </label>
              <label class="insp-field">
                <span class="kv-label">下一步具体动作</span>
                <input
                  v-model="nextActionDraft"
                  type="text"
                  class="mini-input insp-ctrl-xs"
                  placeholder="如：周五电话跟进签字"
                  @change="commitFollowUpFields"
                />
              </label>
              <label class="insp-field">
                <span class="kv-label">下次回顾日期</span>
                <input
                  v-model="reviewAtDraft"
                  type="date"
                  class="mini-input mono insp-ctrl-xs"
                  @change="commitFollowUpFields"
                />
              </label>
              <label class="insp-field">
                <span class="kv-label">预计投入 (小时)</span>
                <input
                  v-model="estimatedHoursDraft"
                  type="number"
                  min="0.5"
                  step="0.5"
                  class="mini-input tabular insp-ctrl-xs"
                  placeholder="留空不设预计"
                  @change="commitFollowUpFields"
                />
              </label>
            </div>
            <div class="insp-chip-wrap">
              <span
                v-for="lid in activeItem.linkedItemIds ?? []"
                :key="lid"
                class="pill slate pill-square insp-pill-removable"
              >
                <span class="insp-clickable" @click="store.openInspector('item', lid)">
                  依赖/关联：{{ lid }}
                </span>
                <button
                  type="button"
                  class="insp-chip-close"
                  @click.stop="removeLinkedItem(lid)"
                >
                  ×
                </button>
              </span>
              <SearchableSelect
                v-if="availableLinkedItems.length > 0"
                v-model="linkedItemToAdd"
                class="insp-header-select-wide"
                aria-label="关联其他事项"
                search-placeholder="搜索编号或标题..."
                :empty-option="{ value: '', label: '+ 关联依赖/同源事项...' }"
                :options="availableLinkedItemOptions"
                @change="handleAddLinkedItem"
              />
            </div>
          </div>

          <!-- Optional Dev Stage / Tag -->
          <div class="section-block">
            <div class="section-block-title insp-section-title-tight">
              <span>研发阶段/标签（可选）</span>
              <span v-if="activeItem.devStage" class="pill slate pill-square">
                {{ activeItem.devStage }}
              </span>
            </div>
            <input
              v-model="devStageDraft"
              type="text"
              class="mini-input insp-ctrl-sm"
              placeholder="例如：需求评审 / 联调中 / 待提测 / V2.1（回车或失焦自动保存）"
              @blur="commitDevStage"
              @keydown.enter.prevent="commitDevStage"
            />
          </div>

          <!-- Optional Contract Reference -->
          <div class="section-block">
            <div class="section-block-title">
              <span>合同条款依据 (按需关联，非强制)</span>
              <div v-if="activeItem.contractRef" class="insp-form-row">
                <button
                  type="button"
                  class="text-btn"
                  @click="jumpToContract(activeItem.contractRef.contractId)"
                >
                  查看合同 →
                </button>
                <button
                  type="button"
                  class="text-btn insp-muted-link"
                  @click="store.setWorkItemContractRef(activeItem.id, null)"
                >
                  解除关联
                </button>
              </div>
            </div>
            <div
              v-if="activeItem.contractRef"
              class="insp-contract-summary"
            >
              📄 {{ activeContractSummary }}
            </div>
            <template v-if="contractClauseOptions.length > 0">
              <SearchableSelect
                :model-value="selectedContractClauseKey"
                class="insp-ctrl-sm"
                aria-label="关联合同条款"
                search-placeholder="搜索条款编号或标题..."
                :empty-option="{
                  value: '',
                  label: activeItem.contractRef ? '不关联合同条款（清除）' : '+ 选择要关联的合同条款...',
                }"
                :options="contractClauseSelectOptions"
                @change="handleContractClauseChange"
              />
            </template>
            <div
              v-else
              class="insp-empty-row"
            >
              <span>暂无可选合同条款，可先在「合同与付款」中创建条款。</span>
              <button
                type="button"
                class="text-btn insp-no-shrink"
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
              class="insp-source-form insp-mb-8"
              @submit.prevent="submitWorkItemSource"
            >
              <div class="insp-source-type-row">
                <select
                  v-model="sourceTypeDraft"
                  class="mini-select insp-source-type-select"
                  aria-label="来源类型"
                >
                  <option v-for="st in SOURCE_TYPES" :key="st" :value="st">
                    {{ st }}
                  </option>
                </select>
                <input
                  v-model="sourceLabelDraft"
                  type="text"
                  class="mini-input insp-ctrl-sm"
                  placeholder="来源标题/出处（如：甲方群沟通 / 评审邮件）"
                  aria-label="来源标题"
                />
              </div>
              <div
                v-if="isMeetingSourceType(sourceTypeDraft) || sourceTypeDraft === '本地文件'"
                class="insp-source-picker-row"
              >
                <SearchableSelect
                  v-if="isMeetingSourceType(sourceTypeDraft)"
                  v-model="sourceRefIdDraft"
                  class="insp-ctrl-sm"
                  aria-label="关联已有会议"
                  search-placeholder="搜索日期或会议标题..."
                  :empty-option="{ value: '', label: '不关联具体会议（仅手工文字来源）' }"
                  :options="sourceMeetingOptions"
                  @change="handleNewSourceObjectPick"
                />
                <SearchableSelect
                  v-else
                  v-model="sourceRefIdDraft"
                  class="insp-ctrl-sm"
                  aria-label="关联已有本地文件"
                  search-placeholder="搜索文件名或目录..."
                  :empty-option="{ value: '', label: '不关联具体文件（仅手工文字来源）' }"
                  :options="sourceFileOptions"
                  @change="handleNewSourceObjectPick"
                />
              </div>
              <div class="insp-source-actions-row">
                <input
                  v-model="sourceQuoteDraft"
                  type="text"
                  class="mini-input insp-source-quote-input"
                  placeholder="原话摘录或要点依据（可留空）"
                  aria-label="来源摘录"
                />
                <button
                  type="submit"
                  class="btn-secondary insp-source-action-btn"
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
                  class="source-row insp-source-card"
                >
                  <template v-if="editingSourceIdx === idx">
                    <div class="insp-source-edit-wrap">
                      <div class="insp-source-type-row">
                        <select
                          v-model="editSourceType"
                          class="mini-select insp-source-type-select"
                          aria-label="编辑来源类型"
                        >
                          <option v-for="st in SOURCE_TYPES" :key="st" :value="st">
                            {{ st }}
                          </option>
                        </select>
                        <input
                          v-model="editSourceLabel"
                          type="text"
                          class="mini-input insp-ctrl-sm"
                          placeholder="来源标题/出处"
                          aria-label="编辑来源标题"
                        />
                      </div>
                      <SearchableSelect
                        v-if="isMeetingSourceType(editSourceType)"
                        v-model="editSourceRefId"
                        class="insp-ctrl-sm"
                        aria-label="编辑关联会议"
                        search-placeholder="搜索日期或会议标题..."
                        :empty-option="{ value: '', label: '不关联具体会议' }"
                        :options="sourceMeetingOptions"
                        @change="handleEditSourceObjectPick"
                      />
                      <SearchableSelect
                        v-else-if="editSourceType === '本地文件'"
                        v-model="editSourceRefId"
                        class="insp-ctrl-sm"
                        aria-label="编辑关联文件"
                        search-placeholder="搜索文件名或目录..."
                        :empty-option="{ value: '', label: '不关联具体文件' }"
                        :options="sourceFileOptions"
                        @change="handleEditSourceObjectPick"
                      />
                      <div class="insp-source-actions-row">
                        <input
                          v-model="editSourceQuote"
                          type="text"
                          class="mini-input insp-source-quote-input"
                          placeholder="原话摘录或要点依据"
                          aria-label="编辑来源摘录"
                        />
                        <button
                          type="button"
                          class="btn-secondary insp-source-action-btn"
                          @click="saveEditSource(idx)"
                        >
                          保存
                        </button>
                        <button
                          type="button"
                          class="btn-ghost insp-btn-xs-ghost"
                          @click="cancelEditSource"
                        >
                          取消
                        </button>
                      </div>
                    </div>
                  </template>
                  <template v-else>
                    <div class="insp-source-head">
                      <span class="pill violet pill-square insp-no-shrink">{{ src.type }}</span>
                      <span class="insp-source-label">
                        {{ src.label }}
                      </span>
                      <span v-if="isMeetingSourceType(src.type) && src.refId && !canJumpSource(src)" class="pill warn">会议已删除</span>
                      <button
                        v-if="canJumpSource(src)"
                        type="button"
                        class="text-btn insp-link-xs insp-no-shrink"
                        @click="jumpToSource(src)"
                      >
                        {{ canJumpSource(src) === 'meeting' ? '打开会议 →' : '查看文件 →' }}
                      </button>
                      <button
                        type="button"
                        class="icon-btn insp-icon-xs"
                        title="编辑该条来源"
                        aria-label="编辑该条来源"
                        @click="startEditSource(idx, src)"
                      >
                        <Pencil :size="11" />
                      </button>
                      <button
                        type="button"
                        class="icon-btn insp-icon-xs"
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
                    <div v-if="src.quote" class="insp-source-quote">“<MentionText :text="src.quote" />”</div>
                  </template>
                </div>
              </template>
              <div v-else class="insp-empty-hint">
                暂无外部来源记录（可点击右上角「+ 添加来源」手工补录）
              </div>
            </div>
          </div>

          <!-- Sub-Actions Checklist -->
          <div class="section-block">
            <div class="section-block-title">
              <span>具体执行待办 ({{ itemDoneActionCount }}/{{ activeItem.actions.length }})</span>
            </div>
            <div class="insp-stack-sm">
              <template v-if="activeItem.actions.length > 0">
                <label
                  v-for="act in activeItem.actions"
                  :key="act.id"
                  class="insp-action-item"
                >
                  <input
                    type="checkbox"
                    :checked="act.done"
                    @change="store.toggleWorkItemAction(activeItem.id, act.id)"
                  />
                  <span
                    class="insp-action-title"
                    :class="{ 'is-done': act.done }"
                  >
                    {{ act.title }}
                  </span>
                  <span class="insp-hint-xs insp-no-shrink">
                    @{{ store.getPerson(act.ownerId).name.split(' ')[0] }}
                  </span>
                </label>
              </template>
              <div v-else class="insp-empty-hint">
                暂无拆分执行任务
              </div>
            </div>
          </div>

          <!-- Quick Progress Composer (Supports Paste Screenshot, Drag-Drop, @Mention & Attachments) -->
          <div
            class="progress-composer"
            :class="{ 'is-dragover': isComposerDragOver }"
            @dragover.prevent="isComposerDragOver = true"
            @dragleave="isComposerDragOver = false"
            @drop.prevent="handleComposerDrop"
          >
            <div class="insp-composer-top">
              <div class="insp-composer-tools">
                <button
                  type="button"
                  class="btn-secondary insp-att-btn"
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
                  class="seg-btn insp-seg-btn-sm"
                  :class="{ active: fileImportMode === 'copy' }"
                  @click="fileImportMode = 'copy'"
                >
                  复制到任务目录
                </button>
                <button
                  type="button"
                  class="seg-btn insp-seg-btn-sm"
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
              class="insp-att-grid"
            >
              <div
                v-for="att in stagedAttachments"
                :key="att.id"
                class="insp-att-chip"
              >
                <img
                  v-if="isImageFile(att) && getFileMediaSrc(att)"
                  :src="getFileMediaSrc(att)"
                  :alt="att.name"
                  class="insp-att-thumb"
                />
                <span
                  class="insp-att-name"
                  :title="att.name"
                >
                  {{ att.name }}
                </span>
                <button
                  type="button"
                  class="icon-btn insp-att-remove"
                  title="从本次推进移除该附件"
                  aria-label="从本次推进移除该附件"
                  @click="removeStagedAttachment(att.id)"
                >
                  ×
                </button>
              </div>
            </div>

            <RecurringOccurrenceInput v-if="activeItem.recurrence && Number(hoursInput) > 0" v-model="progressOccurrenceDate" :item="activeItem" :anchor-date="store.currentDate" label="工时期次" />
            <div class="insp-composer-footer">
              <div class="insp-composer-meta">
                <div class="insp-hours-box">
                  <span>同步记工时:</span>
                  <input
                    v-model="hoursInput"
                    type="number"
                    class="mini-input tabular insp-hours-input"
                    min="0"
                    max="24"
                    step="0.5"
                    placeholder="0"
                  />
                  <span>h</span>
                </div>
                <div class="insp-date-box">
                  <span>日期:</span>
                  <input
                    v-model="progressDateInput"
                    type="text"
                    inputmode="numeric"
                    class="mini-input tabular insp-date-input"
                    :class="{ 'is-invalid': Boolean(progressDateError) }"
                    :placeholder="store.currentDate"
                    aria-label="推进日期"
                    title="可选，YYYY-MM-DD，默认当天；失焦后自动校验"
                    @input="handleProgressDateInput"
                    @blur="handleProgressDateBlur"
                  />
                </div>
              </div>
              <button
                type="button"
                class="btn-primary insp-submit-btn"
                :disabled="!progressDraft.trim() && (Number(String(hoursInput ?? '').trim()) || 0) <= 0 && stagedAttachments.length === 0"
                @click="submitProgress"
              >
                追加推进记录 (⌘Enter)
              </button>
            </div>
            <div v-if="progressDateError" class="insp-date-error">{{ progressDateError }}</div>
          </div>
        </template>

        <!-- TAB 2: Immutable Timeline -->
        <template v-else-if="store.inspector.tab === 'timeline'">
          <div
            class="progress-composer"
            :class="{ 'is-dragover': isComposerDragOver }"
            @dragover.prevent="isComposerDragOver = true"
            @dragleave="isComposerDragOver = false"
            @drop.prevent="handleComposerDrop"
          >
            <div class="insp-composer-top">
              <div class="insp-composer-tools">
                <button
                  type="button"
                  class="btn-secondary insp-att-btn"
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
                  class="seg-btn insp-seg-btn-sm"
                  :class="{ active: fileImportMode === 'copy' }"
                  @click="fileImportMode = 'copy'"
                >
                  复制到任务目录
                </button>
                <button
                  type="button"
                  class="seg-btn insp-seg-btn-sm"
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
              class="insp-att-grid"
            >
              <div
                v-for="att in stagedAttachments"
                :key="att.id"
                class="insp-att-chip"
              >
                <img
                  v-if="isImageFile(att) && getFileMediaSrc(att)"
                  :src="getFileMediaSrc(att)"
                  :alt="att.name"
                  class="insp-att-thumb"
                />
                <span
                  class="insp-att-name"
                  :title="att.name"
                >
                  {{ att.name }}
                </span>
                <button
                  type="button"
                  class="icon-btn insp-att-remove"
                  title="从本次推进移除该附件"
                  aria-label="从本次推进移除该附件"
                  @click="removeStagedAttachment(att.id)"
                >
                  ×
                </button>
              </div>
            </div>

            <RecurringOccurrenceInput v-if="activeItem.recurrence && Number(hoursInput) > 0" v-model="progressOccurrenceDate" :item="activeItem" :anchor-date="store.currentDate" label="工时期次" />
            <div class="insp-composer-footer">
              <div class="insp-composer-meta">
                <div class="insp-hours-box">
                  <span>同步记工时:</span>
                  <input
                    v-model="hoursInput"
                    type="number"
                    class="mini-input tabular insp-hours-input"
                    min="0"
                    max="24"
                    step="0.5"
                    placeholder="0"
                  />
                  <span>h</span>
                </div>
                <div class="insp-date-box">
                  <span>日期:</span>
                  <input
                    v-model="progressDateInput"
                    type="text"
                    inputmode="numeric"
                    class="mini-input tabular insp-date-input"
                    :class="{ 'is-invalid': Boolean(progressDateError) }"
                    :placeholder="store.currentDate"
                    aria-label="推进日期"
                    title="可选，YYYY-MM-DD，默认当天；失焦后自动校验"
                    @input="handleProgressDateInput"
                    @blur="handleProgressDateBlur"
                  />
                </div>
              </div>
              <button
                type="button"
                class="btn-primary insp-submit-btn"
                :disabled="!progressDraft.trim() && (Number(String(hoursInput ?? '').trim()) || 0) <= 0 && stagedAttachments.length === 0"
                @click="submitProgress"
              >
                追加推进记录 (⌘Enter)
              </button>
            </div>
            <div v-if="progressDateError" class="insp-date-error">{{ progressDateError }}</div>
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
                  <span v-if="act.recurringOccurrenceDate" class="mono insp-text-muted">期次 {{ act.recurringOccurrenceDate }}</span>
                  <strong>{{ act.actor }}</strong>
                  <span class="pill pill-square" :class="activityKindLabel(act.kind).tone">
                    {{ activityKindLabel(act.kind).text }}
                  </span>
                </div>
                <div class="insp-timeline-text"><MentionText :text="act.text" /></div>
                <div
                  v-if="getActivityAttachments(act).length > 0"
                  class="insp-timeline-atts"
                >
                  <template v-for="att in getActivityAttachments(act)" :key="att.id">
                    <div
                      v-if="isImageFile(att) && getFileMediaSrc(att)"
                      class="insp-timeline-img-card"
                      :title="`点击打开原图：${att.absolutePath || att.name}`"
                      @click="openAttachmentFile(att)"
                    >
                      <img
                        :src="getFileMediaSrc(att)"
                        :alt="att.name"
                        class="insp-timeline-img"
                      />
                      <span class="insp-timeline-img-name">
                        {{ att.name }}
                      </span>
                    </div>
                    <button
                      v-else
                      type="button"
                      class="btn-secondary insp-btn-xs"
                      :title="att.absolutePath || att.relativePath || att.name"
                      @click="openAttachmentFile(att)"
                    >
                      <Paperclip :size="11" />
                      <span>{{ att.name }}</span>
                      <span v-if="att.size" class="insp-text-muted">({{ att.size }})</span>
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
            <div class="mono insp-dir-path insp-mb-6">
              {{ itemExpectedDir || '04 工作记录/未关联合同模块的工作' }}
            </div>
            <div class="insp-hint-xs insp-mb-8">
              首次粘贴截图或添加附件时按需创建目录，避免无效空文件夹堆积。
            </div>
            <div class="insp-form-row">
              <button
                type="button"
                class="btn-secondary insp-btn-xs"
                @click="handleBindWorkItemFolder"
              >
                <FolderOpen :size="12" />
                <span>绑定已有文件夹</span>
              </button>
              <button
                type="button"
                class="btn-secondary insp-btn-xs"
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
            <div v-if="availableFilesToLinkForItem.length > 0" class="insp-mb-8">
              <SearchableSelect
                v-model="fileToLink"
                class="insp-ctrl-sm"
                aria-label="关联本地文件"
                search-placeholder="搜索文件名或相对路径..."
                :empty-option="{ value: '', label: `+ 选择要关联的本地资料 (${availableFilesToLinkForItem.length})...` }"
                :options="availableFileSelectOptions"
                @change="handleLinkFileToItem"
              />
            </div>
            <div class="source-chip-list">
              <template v-if="itemLinkedFiles.length > 0">
                <div
                  v-for="f in itemLinkedFiles"
                  :key="f.id"
                  class="source-row insp-clickable"
                  @click="store.openInspector('file', f.id)"
                >
                  <img
                    v-if="isImageFile(f) && getFileMediaSrc(f)"
                    :src="getFileMediaSrc(f)"
                    :alt="f.name"
                    class="insp-file-thumb"
                  />
                  <div class="insp-flex-main">
                    <div class="insp-child-head">
                      <span class="insp-file-name">
                        {{ f.name }}
                      </span>
                      <span v-if="f.activityId" class="pill violet pill-square insp-pill-xxs insp-no-shrink">
                        推进附件
                      </span>
                    </div>
                    <div class="mono insp-file-path">
                      {{ f.absolutePath || f.relativePath || `${f.folder}/${f.name}` }}
                    </div>
                  </div>
                  <div class="insp-row-controls">
                    <span class="pill" :class="f.status === 'missing' ? 'danger' : 'ok'">
                      {{ f.status === 'missing' ? '路径失效' : f.size }}
                    </span>
                    <button
                      type="button"
                      class="icon-btn insp-icon-xs"
                      title="解除该文件关联（不删除文件记录）"
                      aria-label="解除该文件关联"
                      @click.stop="store.toggleWorkItemFileLink(activeItem.id, f.id)"
                    >
                      ×
                    </button>
                  </div>
                </div>
              </template>
              <div v-else class="insp-empty-hint">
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
                  <div class="insp-flex-main">
                    <strong>{{ wl.date }}</strong> · {{ store.getPerson(wl.personId).name.split(' ')[0] }}：<MentionText :text="wl.note" />
                  </div>
                  <span
                    class="mono pill insp-no-shrink"
                    :class="wl.hours !== null ? 'ok' : 'warn'"
                  >
                    {{ wl.hours !== null ? `${wl.hours.toFixed(1)}h` : '待补工时' }}
                  </span>
                </div>
              </template>
              <div v-else class="insp-empty-hint">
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
          <div class="insp-head-badges">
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
        <div class="insp-meta-muted">
          {{ activePerson.title }} · {{ activePerson.dept }} · 周产能 {{ activePerson.capacityHours }}h
        </div>
        <div v-if="activePerson.company || activePerson.phone || activePerson.email || activePerson.notes" class="insp-person-extra">
          <span v-if="activePerson.company">单位：{{ activePerson.company }}</span>
          <span v-if="activePerson.phone">电话：{{ activePerson.phone }}</span>
          <span v-if="activePerson.email">邮箱：{{ activePerson.email }}</span>
          <span v-if="activePerson.notes">备注：{{ activePerson.notes }}</span>
        </div>
        <button v-if="activePerson.temporary" type="button" class="btn-secondary insp-person-pool-btn" @click="store.updatePerson(activePerson.id, { temporary: false })">加入共享人员池</button>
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
              <span v-if="personWeekPlannedHours > 0" class="insp-sub-unit-ml">
                · 计划/预填 {{ personWeekPlannedHours.toFixed(1) }}h
              </span>
              <span
                v-if="personTotalHours > personWeekHours"
                class="insp-sub-unit-ml"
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
                class="source-row insp-clickable"
                @click="store.openInNewTab('items', m.project.id)"
              >
                <span class="insp-truncate">
                  <strong>{{ m.project.name }}</strong>
                  <span class="insp-person-since">
                    自 {{ m.since }}
                  </span>
                </span>
                <span class="pill slate pill-square">{{ m.role }}</span>
              </div>
            </template>
            <div v-else class="insp-empty-hint">暂未关联到任何项目</div>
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
                class="source-row insp-clickable"
                @click="store.openInspector('item', w.id)"
              >
                <span class="insp-row-truncate-flex">
                  {{ w.id }} · {{ w.title }}
                </span>
                <div class="insp-row-controls">
                  <span class="pill slate pill-square insp-pill-xxs">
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
            <div v-else class="insp-empty-hint">暂无负责、参与或分工事项</div>
          </div>
        </div>

        <div class="section-block">
          <div class="section-block-title">
            <span>近期工时记录 ({{ personWorklogs.length }})</span>
            <span class="tabular insp-count-accent">
              本周 {{ personWeekHours.toFixed(1) }}h
              <span
                v-if="personTotalHours > personWeekHours"
                class="insp-sub-unit-normal"
              >
                / 累计 {{ personTotalHours.toFixed(1) }}h
              </span>
            </span>
          </div>
          <div class="source-chip-list">
            <template v-if="personWorklogs.length > 0">
              <div v-for="log in personWorklogs" :key="log.id" class="source-row">
                <div class="insp-worklog-main">
                  <span
                    class="pill pill-square insp-no-shrink"
                    :class="isCurrentWeekWorklog(log.date) ? 'accent' : 'slate'"
                  >
                    {{ isCurrentWeekWorklog(log.date) ? '本周' : '历史' }}
                  </span>
                  <div class="insp-min-w-0">
                    <strong>{{ log.date }}</strong> · {{ log.projectId ? (store.getProject(log.projectId)?.name || log.projectId) : '日常跨项目协调' }}：<MentionText :text="log.note" />
                  </div>
                </div>
                <span
                  class="mono pill insp-no-shrink"
                  :class="log.hours === null ? 'warn' : isCurrentWeekWorklog(log.date) ? 'ok' : 'slate'"
                >
                  {{ log.hours !== null ? `${log.hours.toFixed(1)}h` : '待补工时' }}{{ isPlannedWorklog(log) ? ' · 计划/预填' : '' }}
                </span>
              </div>
            </template>
            <div v-else class="insp-empty-hint">暂无工时记录</div>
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
          <div class="insp-head-badges">
            <span class="mono insp-item-id">
              {{ activeFile.id }}
            </span>
            <span class="pill" :class="activeFile.status === 'ok' ? 'ok' : 'danger'">
              {{ activeFile.status === 'ok' ? '本地映射正常' : '路径失联' }}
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

        <h2 class="inspector-title insp-title-break">{{ activeFile.name }}</h2>
        <div class="insp-meta-muted tabular">
          {{ activeFile.folder }} · {{ activeFile.ext.toUpperCase() }} · {{ activeFile.size }} · {{ activeFile.updatedAt }}
        </div>
      </div>

      <div class="inspector-body">
        <!-- QuickLook Preview -->
        <div class="section-block">
          <div class="section-block-title">
            <span>QuickLook 摘要预览</span>
            <span class="mono insp-pill-date">
              {{ activeFile.folder }}
            </span>
          </div>
          <div class="insp-file-preview">
            {{ activeFile.preview }}
          </div>
        </div>

        <!-- Missing Link Repair Alert -->
        <div
          v-if="activeFile.status === 'missing'"
          class="insp-alert-danger insp-alert-stack"
        >
          <div class="insp-alert-danger-head">
            <div class="insp-alert-danger-title-plain">⚠ 检测到原本地路径已移动或重命名</div>
            <div
              v-if="activeFile.detectedCandidate"
              class="mono insp-candidate-path"
            >
              候选新路径：{{ activeFile.detectedCandidate }}
            </div>
          </div>
          <div>
            <button
              type="button"
              class="btn-primary insp-submit-btn"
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
          <div class="mono insp-file-disk-path">
            {{
              activeFile.absolutePath ||
              activeFile.expectedPath ||
              `${store.getProject(activeFile.projectId)?.rootPath ?? ''}/${activeFile.folder}/${activeFile.name}`
            }}
          </div>
          <div
            v-if="activeFile.absolutePath"
            class="insp-file-actions"
          >
            <button
              type="button"
              class="btn-primary insp-btn-file-action"
              @click="openLocalPath(activeFile.absolutePath)"
            >
              用系统默认程序打开
            </button>
            <button
              type="button"
              class="btn-secondary insp-btn-file-action"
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
          <div v-if="availableItemsToLinkForFile.length > 0" class="insp-mb-8">
            <SearchableSelect
              v-model="itemToLinkForFile"
              class="insp-ctrl-sm"
              aria-label="关联业务事项"
              search-placeholder="搜索事项编号、标题或项目..."
              :empty-option="{ value: '', label: `+ 选择要关联的事项 (${availableItemsToLinkForFile.length})...` }"
              :options="availableItemSelectOptionsForFile"
              @change="handleLinkItemToFile"
            />
          </div>
          <div class="source-chip-list">
            <template v-if="fileLinkedWorkItems.length > 0">
              <div
                v-for="w in fileLinkedWorkItems"
                :key="w.id"
                class="source-row insp-clickable"
                @click="store.openInspector('item', w.id)"
              >
                <span class="insp-row-truncate-flex">
                  {{ w.id }} · {{ w.title }}
                </span>
                <div class="insp-row-controls">
                  <span class="pill" :class="w.recurrence ? 'accent' : pillTone(store.getStatusMeta(w.status).tone)">
                    {{ w.recurrence ? '周期任务' : w.status }}
                  </span>
                  <button
                    type="button"
                    class="icon-btn insp-icon-xs"
                    title="解除与该事项的关联"
                    aria-label="解除与该事项的关联"
                    @click.stop="store.toggleWorkItemFileLink(w.id, activeFile.id)"
                  >
                    ×
                  </button>
                </div>
              </div>
            </template>
            <div v-else class="insp-empty-hint">暂未关联到具体事项</div>
          </div>
        </div>
      </div>
    </template>

    <!-- ==================================================================
         3B. MEETING INSPECTOR (Core Info + Worklogs Only; No Minutes/Todos)
         ================================================================== -->
    <template v-else-if="activeMeeting">
      <div class="inspector-head">
        <div class="inspector-top-row">
          <div class="insp-head-badges">
            <span class="mono insp-item-id">{{ activeMeeting.id }}</span>
            <span class="pill violet pill-square">{{ activeMeeting.recurrence ? '周期会议' : '会议' }}</span>
            <span v-if="activeMeeting.cancelledOccurrence" class="pill warn pill-square">已取消</span>
            <span v-else-if="meetingSeriesStopped" class="pill warn pill-square">系列已停止</span>
            <span v-else-if="activeMeeting.recurrence" class="pill accent pill-square">计划中</span>
            <button
              type="button"
              class="btn-secondary insp-convert-btn"
              title="前往会议与纪要管理正文、录音与待办"
              @click="store.openMeeting(activeMeeting.id)"
            >
              前往会议与纪要 →
            </button>
          </div>

          <div class="insp-head-actions">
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

        <h2 class="inspector-title">{{ activeMeeting.title }}</h2>
        <div v-if="activeMeeting.summary" class="insp-subtitle">
          <MentionText :text="activeMeeting.summary" />
        </div>
      </div>

      <div class="inspector-tabs">
        <button
          type="button"
          class="insp-tab"
          :class="{ active: store.inspector.tab !== 'time' }"
          @click="setInspectorTab('overview')"
        >
          全貌与填报
        </button>
        <button
          type="button"
          class="insp-tab"
          :class="{ active: store.inspector.tab === 'time' }"
          @click="setInspectorTab('time')"
        >
          工时({{ meetingTotalHours.toFixed(1) }}h)
        </button>
      </div>

      <div class="inspector-body">
        <template v-if="store.inspector.tab !== 'time'">
          <div class="section-block">
            <div class="section-block-title insp-section-title-tight">
              <span>会议核心信息与归属</span>
              <button
                v-if="activeMeeting.recurrence && !activeMeeting.seriesId && activeMeeting.cancelledSeries"
                type="button"
                class="text-btn"
                @click="store.restoreMeetingSeries(activeMeeting.id)"
              >
                恢复周期系列
              </button>
            </div>
            <div class="insp-stack-sm">
              <label class="insp-field">
                <span class="kv-label">会议主题</span>
                <MentionEditor
                  v-model="meetingTitleDraft"
                  rows="1"
                  class="mini-input insp-title-editor"
                  placeholder="输入会议主题..."
                  aria-label="会议主题"
                  @blur="commitMeetingTitle"
                  @keydown.enter.prevent="commitMeetingTitle"
                />
              </label>
              <label class="insp-field">
                <span class="kv-label">摘要与议题说明</span>
                <MentionEditor
                  v-model="meetingSummaryDraft"
                  rows="2"
                  class="field-textarea insp-summary-editor"
                  placeholder="补充会议议题或说明（纪要与待办请前往「会议与纪要」维护）..."
                  aria-label="会议摘要"
                  @change="commitMeetingSummary"
                />
              </label>
              <div class="insp-grid-2">
                <label class="insp-field">
                  <span class="kv-label">归属主项目</span>
                  <select
                    :value="activeMeeting.projectId"
                    class="mini-select insp-ctrl-sm"
                    aria-label="会议归属主项目"
                    @change="handleMeetingProjectChange"
                  >
                    <option value="">无归属项目（日常跨项目）</option>
                    <option v-for="proj in meetingProjectOptions" :key="proj.id" :value="proj.id">
                      {{ proj.name }}{{ proj.archived ? ' (已归档)' : '' }}
                    </option>
                  </select>
                </label>
                <div class="insp-field">
                  <span class="kv-label">{{ activeMeeting.recurrence ? '周期与下次排期' : '时间与地点' }}</span>
                  <div class="insp-meta-muted">
                    <template v-if="activeMeeting.recurrence">
                      {{ meetingFrequencyLabel }}
                      <span v-if="meetingNextOccurrence"> · 下次 {{ meetingNextOccurrence.date }}</span>
                    </template>
                    <template v-else>
                      {{ activeMeeting.date }}<span v-if="activeMeeting.location"> · {{ activeMeeting.location }}</span>
                    </template>
                  </div>
                </div>
              </div>
              <div v-if="meetingRelatedProjects.length > 0" class="insp-field">
                <span class="kv-label">关联项目</span>
                <div class="insp-actions">
                  <span v-for="rp in meetingRelatedProjects" :key="rp.id" class="pill slate pill-square">
                    {{ rp.name }}
                  </span>
                </div>
              </div>
              <div v-if="meetingAttendeesList.length > 0" class="insp-field">
                <span class="kv-label">参会人员 ({{ meetingAttendeesList.length }})</span>
                <div class="insp-actions">
                  <button
                    v-for="p in meetingAttendeesList"
                    :key="p.id"
                    type="button"
                    class="mention-tag"
                    @click="store.openInspector('person', p.id)"
                  >
                    @{{ p.name.split(' ')[0] }}
                  </button>
                </div>
              </div>
            </div>
          </div>

          <div class="progress-composer">
            <div class="section-block-title insp-section-title-tight">
              <span>登记会议工时</span>
              <span v-if="meetingProject" class="pill slate pill-square">{{ meetingProject.name }}</span>
            </div>

            <p v-if="meetingCannotLogReason" class="insp-alert-warn" role="alert">
              {{ meetingCannotLogReason }}
            </p>

            <MentionEditor
              v-model="meetingNoteDraft"
              placeholder="记录本次参会讨论重点或工时说明（支持 @姓名、⌘/Ctrl+Enter 提交）..."
              aria-label="会议工时说明"
              @keydown.meta.enter.prevent="submitMeetingWorklog"
              @keydown.ctrl.enter.prevent="submitMeetingWorklog"
            />

            <div v-if="activeMeeting.recurrence" class="insp-composer-meta">
              <label class="insp-field">
                <span class="kv-label">会议场次日期</span>
                <select
                  v-if="!meetingManualOccurrence"
                  v-model="meetingLogOccurrenceDate"
                  class="mini-select mono insp-ctrl-sm"
                  aria-label="会议场次日期"
                  @change="meetingLogOccurrenceDate === '__manual__' && ((meetingManualOccurrence = true), (meetingLogOccurrenceDate = store.currentDate))"
                >
                  <option value="">请选择场次</option>
                  <option v-for="occ in meetingOccurrenceChoices" :key="occ.key" :value="occ.key">
                    {{ occ.label }}
                  </option>
                  <option value="__manual__">输入其他日期…</option>
                </select>
                <div v-else class="insp-actions">
                  <input
                    v-model="meetingLogOccurrenceDate"
                    type="date"
                    class="mini-input mono"
                    aria-label="会议场次日期"
                  />
                  <button type="button" class="text-btn" @click="meetingManualOccurrence = false">选择预设场次</button>
                </div>
              </label>
            </div>

            <div v-if="meetingContractSearchGroups.length > 0" class="insp-grid-2">
              <label class="insp-field">
                <span class="kv-label">计入合同 / 功能模块（可选）</span>
                <SearchableSelect
                  :model-value="meetingContractModuleKey"
                  class="insp-ctrl-sm"
                  aria-label="会议工时合同模块"
                  search-placeholder="搜索合同或模块..."
                  :empty-option="{ value: '', label: '不指定合同模块' }"
                  :groups="meetingContractSearchGroups"
                  @update:model-value="handleMeetingContractModuleChange"
                />
              </label>
              <div v-if="meetingContractModuleKey" class="insp-field">
                <span class="kv-label">合同范围</span>
                <div class="seg-group">
                  <button
                    type="button"
                    class="seg-btn insp-seg-btn"
                    :class="{ active: meetingContractScope === 'in' }"
                    @click="meetingContractScope = 'in'"
                  >合同内</button>
                  <button
                    type="button"
                    class="seg-btn insp-seg-btn"
                    :class="{ active: meetingContractScope === 'out' }"
                    @click="meetingContractScope = 'out'"
                  >合同外</button>
                </div>
              </div>
            </div>

            <div class="insp-composer-footer">
              <div class="insp-composer-meta">
                <select v-model="meetingPersonId" class="mini-select" aria-label="会议工时登记人">
                  <option v-for="p in store.internalActivePeople" :key="p.id" :value="p.id">
                    {{ p.name }}
                  </option>
                </select>
                <div class="insp-hours-box">
                  <span>工时:</span>
                  <input
                    v-model="meetingHoursInput"
                    type="number"
                    class="mini-input tabular insp-hours-input"
                    min="0"
                    max="24"
                    step="0.5"
                    placeholder="0"
                    aria-label="会议投入工时"
                  />
                  <span>h</span>
                </div>
                <div class="insp-date-box">
                  <span>日期:</span>
                  <input
                    v-model="meetingDateInput"
                    type="text"
                    inputmode="numeric"
                    class="mini-input tabular insp-date-input"
                    :class="{ 'is-invalid': Boolean(meetingDateError) }"
                    :placeholder="store.currentDate"
                    aria-label="会议工时日期"
                    @input="handleMeetingDateInput"
                    @blur="handleMeetingDateBlur"
                  />
                </div>
              </div>
              <button
                type="button"
                class="btn-primary insp-submit-btn"
                :disabled="Boolean(meetingCannotLogReason) || (!meetingNoteDraft.trim() && (Number(String(meetingHoursInput ?? '').trim()) || 0) <= 0)"
                @click="submitMeetingWorklog"
              >
                记入会议工时 (⌘Enter)
              </button>
            </div>
            <div v-if="meetingDateError" class="insp-date-error">{{ meetingDateError }}</div>
          </div>
        </template>

        <template v-else>
          <div class="kv-grid">
            <div class="kv-item">
              <span class="kv-label">工时记录数</span>
              <span class="kv-val tabular">{{ meetingWorklogs.length }} 条</span>
            </div>
            <div class="kv-item">
              <span class="kv-label">累计投入（按 {{ store.hoursPerDay }}h/人天）</span>
              <span class="kv-val tabular">
                {{ meetingTotalHours.toFixed(1) }}h · {{ store.hoursToManDays(meetingTotalHours).toFixed(2) }} 人天
              </span>
            </div>
          </div>
          <div class="section-block">
            <div class="section-block-title">
              <span>会议工时明细 ({{ meetingWorklogs.length }})</span>
            </div>
            <div class="source-chip-list">
              <template v-if="meetingWorklogs.length > 0">
                <div v-for="wl in meetingWorklogs" :key="wl.id" class="source-row">
                  <div class="insp-flex-main">
                    <strong>{{ wl.date }}</strong> · {{ store.getPerson(wl.personId).name.split(' ')[0] }}
                    <span v-if="wl.meetingOccurrenceDate" class="pill slate pill-square insp-pill-xxs">
                      场次 {{ wl.meetingOccurrenceDate }}
                    </span>
                    ：<MentionText :text="wl.note" />
                  </div>
                  <span
                    class="mono pill insp-no-shrink"
                    :class="wl.hours !== null ? 'ok' : 'warn'"
                  >
                    {{ wl.hours !== null ? `${wl.hours.toFixed(1)}h` : '待补工时' }}
                  </span>
                </div>
              </template>
              <div v-else class="insp-empty-hint">
                暂无会议工时明细，可在「全貌与填报」标签中直接登记
              </div>
            </div>
          </div>
        </template>
      </div>
    </template>

    <!-- ==================================================================
         4. FALLBACK EMPTY INSPECTOR STATE
         ================================================================== -->
    <div
      v-else
      class="inspector-body insp-empty-state"
    >
      <div class="insp-empty-title">
        当前查看的对象已被移除或不存在
      </div>
      <button type="button" class="btn-secondary" @click="store.closeInspector()">
        关闭详情面板
      </button>
    </div>
  </aside>
</template>

<style scoped>
/* ==========================================================================
   Right Inspector Shell, Resizer, Tabs & Timeline
   ========================================================================== */
.split-resizer {
  width: 5px;
  cursor: col-resize;
  background: transparent;
  border-left: 1px solid var(--border-hairline);
  transition: background 0.12s;
  flex-shrink: 0;
}

.split-resizer:hover,
.split-resizer.dragging {
  background: var(--accent-soft);
  border-left-color: var(--accent);
}

.inspector-pane {
  width: var(--inspector-w);
  max-width: 55vw;
  flex-shrink: 0;
  height: 100%;
  overflow-y: auto;
  background: var(--bg-shell);
  border-left: 1px solid var(--border-hairline);
  display: flex;
  flex-direction: column;
}

.inspector-head {
  padding: 12px 15px;
  background: var(--bg-surface);
  border-bottom: 1px solid var(--border-hairline);
  display: flex;
  flex-direction: column;
  gap: 8px;
  flex-shrink: 0;
}

.inspector-top-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.inspector-title {
  margin: 0;
  font-size: 15px;
  font-weight: 650;
  line-height: 1.35;
}

.insp-title-break {
  word-break: break-all;
}

.inspector-tabs {
  display: flex;
  gap: 2px;
  padding: 0 12px;
  background: var(--bg-surface);
  border-bottom: 1px solid var(--border-hairline);
  flex-shrink: 0;
}

.insp-tab {
  border: none;
  background: transparent;
  padding: 7px 10px;
  font-size: 12px;
  font-weight: 500;
  color: var(--text-muted);
  border-bottom: 2px solid transparent;
}

.insp-tab:hover {
  color: var(--text-primary);
}

.insp-tab.active {
  color: var(--accent);
  border-bottom-color: var(--accent);
  font-weight: 600;
}

.inspector-body {
  padding: 13px 15px;
  flex: 1;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 14px;
}

.timeline-list {
  display: flex;
  flex-direction: column;
  gap: 9px;
  position: relative;
  padding-left: 14px;
}

.timeline-list::before {
  content: "";
  position: absolute;
  left: 4px;
  top: 5px;
  bottom: 5px;
  width: 1.5px;
  background: var(--border-hairline);
}

.timeline-entry {
  position: relative;
  font-size: 12px;
}

.timeline-entry::before {
  content: "";
  position: absolute;
  left: -13px;
  top: 5px;
  width: 7px;
  height: 7px;
  border-radius: 99px;
  background: var(--accent);
  border: 2px solid var(--bg-surface);
}

.timeline-entry.pause::before {
  background: var(--warn);
}

.timeline-entry.terminate::before {
  background: var(--danger);
}

.timeline-entry.done::before {
  background: var(--ok);
}

.timeline-head {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 11px;
  color: var(--text-muted);
}

/* ==========================================================================
   Header, Metadata & Modal
   ========================================================================== */
.insp-head-badges {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}

.insp-head-actions {
  display: flex;
  align-items: center;
  gap: 4px;
  flex-shrink: 0;
}

.insp-item-id {
  font-size: 11.5px;
  color: var(--text-muted);
}

.insp-convert-btn {
  height: 22px;
  padding: 0 8px;
  font-size: 11px;
}

.insp-owner-tag {
  border: none;
  font-size: 11px;
}

.insp-danger-link {
  color: var(--danger);
  font-size: 11px;
}

.insp-subtitle {
  font-size: 12px;
  color: var(--text-secondary);
}

.insp-meta-muted {
  font-size: 12px;
  color: var(--text-muted);
}

.insp-person-extra {
  display: grid;
  gap: 5px;
  margin-top: 10px;
  font-size: 12px;
  overflow-wrap: anywhere;
}

.insp-person-pool-btn {
  margin-top: 10px;
}

.insp-modal-card {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.insp-modal-title {
  margin: 0;
}

.insp-modal-desc {
  margin: 0;
  color: var(--text-secondary);
  font-size: 12px;
}

.insp-modal-check {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  font-size: 12px;
}

.insp-modal-hint {
  margin: 0;
  color: var(--text-muted);
  font-size: 11.5px;
}

.insp-modal-actions {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
}

/* ==========================================================================
   Shared Layout & Form Helpers
   ========================================================================== */
.insp-stack-xs {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.insp-stack-sm {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.insp-stack-md {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.insp-grid-2 {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 8px;
}

.insp-grid-2-mb {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 8px;
  margin-bottom: 8px;
}

.insp-field {
  display: flex;
  flex-direction: column;
  gap: 3px;
  min-width: 0;
}

.insp-field-tight {
  display: flex;
  flex-direction: column;
  gap: 3px;
  min-width: 0;
}

.insp-form-row {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.insp-label-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
}

.insp-wrap {
  flex-wrap: wrap;
}

.insp-full-ctrl {
  width: 100%;
}

.insp-ctrl-sm {
  width: 100%;
  height: 27px;
  font-size: 11.5px;
}

.insp-ctrl-sm :deep(.searchable-select__trigger.mini-select) {
  height: 27px;
  font-size: 11.5px;
}

.insp-ctrl-xs {
  width: 100%;
  height: 26px;
  font-size: 11.5px;
}

:deep(.insp-title-editor) {
  width: 100%;
  height: 28px;
  font-size: 12px;
  font-weight: 600;
}

:deep(.insp-summary-editor) {
  min-height: 46px;
  font-size: 11.5px;
  padding: 5px 8px;
}

.insp-section-title-tight {
  margin-bottom: 6px;
}

.insp-mb-6 {
  margin-bottom: 6px;
}

.insp-mb-8 {
  margin-bottom: 8px;
}

.insp-min-w-0 {
  min-width: 0;
}

.insp-flex-main {
  min-width: 0;
  flex: 1;
}

.insp-no-shrink {
  flex-shrink: 0;
}

.insp-clickable {
  cursor: pointer;
}

.insp-text-muted {
  color: var(--text-muted);
}

.insp-hint-xs {
  font-size: 11px;
  color: var(--text-muted);
}

.insp-empty-hint {
  font-size: 11.5px;
  color: var(--text-muted);
}

.insp-empty-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  font-size: 11.5px;
  color: var(--text-muted);
}

.insp-text-btn-xs {
  font-size: 10.5px;
}

.insp-link-xs {
  font-size: 11px;
}

.insp-muted-link {
  font-size: 11px;
  color: var(--text-muted);
}

.insp-pill-sm {
  font-size: 10.5px;
}

.insp-pill-xs {
  font-size: 10px;
  padding: 1px 5px;
  flex-shrink: 0;
}

.insp-pill-xxs {
  font-size: 10px;
}

.insp-pill-date {
  font-size: 10.5px;
  color: var(--text-muted);
}

.insp-icon-xs {
  width: 20px;
  height: 20px;
  font-size: 13px;
  flex-shrink: 0;
}

.insp-btn-xs {
  height: 25px;
  font-size: 11px;
  padding: 0 9px;
}

.insp-btn-xs-ghost {
  height: 25px;
  font-size: 11px;
  padding: 0 7px;
}

.insp-seg-btn {
  padding: 1px 7px;
  font-size: 10.5px;
}

.insp-seg-btn-sm {
  padding: 1px 6px;
  font-size: 10.5px;
}

/* ==========================================================================
   Alerts, Draft Recovery & Recurring Task Sub-Forms
   ========================================================================== */
.insp-recovery-summary {
  cursor: pointer;
  color: var(--warn);
  font-size: 12px;
}

.insp-recovery-entry {
  margin-top: 8px;
  font-size: 11.5px;
}

.insp-recovery-pre {
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  margin: 4px 0;
  color: var(--text-secondary);
}

.insp-alert-danger {
  padding: 10px 12px;
  border-radius: var(--radius-md);
  background: var(--danger-soft);
  border: 1px solid rgba(220, 38, 38, 0.25);
  font-size: 12px;
}

.insp-alert-stack {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.insp-alert-danger-head {
  font-size: 12px;
  color: var(--danger);
}

.insp-alert-danger-title {
  font-weight: 650;
  color: var(--danger);
  margin-bottom: 3px;
}

.insp-alert-danger-title-plain {
  font-weight: 650;
}

.insp-candidate-path {
  margin-top: 4px;
  font-size: 11px;
  word-break: break-all;
}

.insp-alert-warn {
  padding: 9px 10px;
  border-radius: var(--radius-sm);
  background: var(--warn-soft);
  border: 1px solid rgba(217, 119, 6, 0.32);
  display: flex;
  flex-direction: column;
  gap: 6px;
  font-size: 11.5px;
}

.insp-alert-warn-title {
  font-weight: 650;
  color: var(--warn);
}

.insp-path-text {
  font-size: 10.5px;
  color: var(--text-secondary);
  word-break: break-all;
}

/* ==========================================================================
   Hierarchy, Risk, Rollup, Directory & KV Grid
   ========================================================================== */
.insp-row-main {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  flex: 1;
}

.insp-row-controls {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  flex-shrink: 0;
}

.insp-truncate {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.insp-truncate-bold {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-weight: 550;
}

.insp-row-truncate-flex {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  flex: 1;
}

.insp-child-section-label {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-top: 2px;
}

.insp-child-head {
  display: flex;
  align-items: center;
  gap: 5px;
}

.insp-child-meta {
  font-size: 10.5px;
  color: var(--text-muted);
  margin-top: 2px;
}

.insp-inline-add {
  display: flex;
  gap: 6px;
  align-items: center;
  flex-wrap: wrap;
}

.insp-child-type-select {
  min-width: 106px;
  height: 27px;
  font-size: 11.5px;
  flex-shrink: 0;
}

.insp-inline-add-input {
  flex: 1 1 150px;
  min-width: 140px;
  height: 27px;
  font-size: 11.5px;
}

.insp-inline-add-btn {
  height: 27px;
  font-size: 11.5px;
  flex-shrink: 0;
}

.insp-risk-btn {
  height: 27px;
  justify-content: flex-start;
  font-size: 11.5px;
}

.insp-risk-btn.is-active {
  background: var(--danger-soft);
  border-color: rgba(220, 38, 38, 0.35);
  color: var(--danger);
}

.insp-rollup-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 8px;
  padding-top: 8px;
  border-top: 1px solid var(--border-hairline);
}

.insp-sub-unit {
  font-size: 11px;
  color: var(--text-muted);
  font-weight: 400;
}

.insp-sub-unit-ml {
  font-size: 11px;
  font-weight: 400;
  color: var(--text-muted);
  margin-left: 4px;
}

.insp-sub-unit-normal {
  color: var(--text-muted);
  font-weight: 400;
}

.insp-dir-box {
  padding: 9px 10px;
  border-radius: var(--radius-sm);
  background: var(--bg-surface-2);
  border: 1px solid var(--border-hairline);
  display: flex;
  flex-direction: column;
  gap: 7px;
}

.insp-dir-path {
  font-size: 11px;
  color: var(--text-primary);
  word-break: break-all;
}

.insp-manual-dir-form {
  display: flex;
  gap: 6px;
  align-items: center;
  flex-wrap: wrap;
  padding: 8px 9px;
  margin-top: 2px;
  border-radius: var(--radius-sm);
  background: var(--bg-surface);
  border: 1px solid var(--border-hairline);
}

.insp-manual-dir-input {
  flex: 1 1 160px;
  min-width: 140px;
  height: 26px;
  font-size: 11px;
}

.insp-stale-danger {
  color: var(--danger);
}

.insp-kv-span {
  grid-column: 1 / -1;
  border-top: 1px solid var(--border-hairline);
  padding-top: 8px;
  margin-top: 2px;
}

.insp-kv-span-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 4px;
}

.insp-raised-grid {
  display: grid;
  grid-template-columns: 120px minmax(0, 1fr);
  gap: 8px;
}

/* ==========================================================================
   Todos, Chips, Assignments, Sources & Checklist
   ========================================================================== */
.insp-todo-row {
  cursor: pointer;
  align-items: flex-start;
}

.insp-todo-main {
  display: flex;
  align-items: flex-start;
  gap: 7px;
  min-width: 0;
  flex: 1;
}

.insp-todo-check {
  margin-top: 2px;
}

.insp-todo-meta {
  display: flex;
  align-items: center;
  gap: 5px;
  flex-wrap: wrap;
}

.insp-todo-text {
  margin-top: 3px;
  word-break: break-word;
  color: var(--text-primary);
}

.insp-todo-text.is-done {
  text-decoration: line-through;
  color: var(--text-muted);
}

.insp-chip-wrap {
  display: flex;
  gap: 5px;
  flex-wrap: wrap;
  align-items: center;
}

.insp-pill-removable {
  gap: 4px;
}

.insp-chip-close {
  border: none;
  background: transparent;
  padding: 0 2px;
  font-size: 12px;
  line-height: 1;
  color: inherit;
  opacity: 0.8;
  cursor: pointer;
}

.insp-header-select {
  height: 25px;
  font-size: 11px;
  min-width: 128px;
  max-width: 185px;
}

.insp-header-select-wide {
  height: 25px;
  font-size: 11px;
  min-width: 150px;
  max-width: 210px;
}

.insp-header-select-wide :deep(.searchable-select__trigger.mini-select) {
  height: 25px;
  font-size: 11px;
}

.insp-count-muted {
  font-weight: 500;
  color: var(--text-muted);
}

.insp-count-accent {
  color: var(--accent);
}

.insp-asg-row {
  gap: 6px;
}

.insp-wrap-text {
  word-break: break-word;
  color: var(--text-primary);
}

.insp-asg-date {
  min-width: 124px;
  height: 24px;
  font-size: 11px;
  padding: 0 6px;
}

.insp-asg-person {
  min-width: 126px;
  height: 27px;
  font-size: 11.5px;
}

.insp-asg-task {
  flex: 1 1 140px;
  min-width: 130px;
  height: 27px;
  font-size: 11.5px;
}

.insp-asg-due {
  min-width: 128px;
  height: 27px;
  font-size: 11px;
}

.insp-contract-summary {
  font-size: 12px;
  color: var(--text-primary);
  margin-bottom: 6px;
}

.insp-source-form {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 9px 10px;
  border-radius: var(--radius-sm);
  background: var(--bg-surface-2);
  border: 1px solid var(--border-hairline);
}
.insp-meeting-link {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  padding: 6px 0;
  color: var(--text-muted);
  font-size: 12px;
}

.insp-source-edit-wrap {
  display: flex;
  flex-direction: column;
  gap: 8px;
  width: 100%;
  padding: 4px 2px;
}

.insp-source-type-row {
  display: grid;
  grid-template-columns: 120px minmax(0, 1fr);
  gap: 8px;
  align-items: center;
  width: 100%;
}

.insp-source-type-select {
  width: 100%;
  min-width: 120px;
  height: 27px;
  font-size: 11.5px;
}

.insp-source-picker-row {
  display: flex;
  gap: 6px;
  align-items: center;
  width: 100%;
}

.insp-source-actions-row {
  display: flex;
  gap: 6px;
  align-items: center;
  width: 100%;
}

.insp-source-quote-input {
  flex: 1;
  min-width: 0;
  height: 27px;
  font-size: 11.5px;
}

.insp-source-action-btn {
  height: 27px;
  padding: 0 10px;
  font-size: 11.5px;
  flex-shrink: 0;
}

.insp-source-card {
  flex-direction: column;
  align-items: flex-start;
  gap: 5px;
}

.insp-source-head {
  display: flex;
  width: 100%;
  justify-content: space-between;
  align-items: center;
  gap: 6px;
}

.insp-source-label {
  flex: 1;
  min-width: 0;
  font-size: 11px;
  color: var(--text-muted);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.insp-source-quote {
  color: var(--text-secondary);
}

.insp-action-item {
  display: flex;
  align-items: flex-start;
  gap: 7px;
  font-size: 12px;
  cursor: pointer;
}

.insp-action-title {
  flex: 1;
  color: var(--text-primary);
}

.insp-action-title.is-done {
  text-decoration: line-through;
  color: var(--text-muted);
}

/* ==========================================================================
   Progress Composer & Attachments
   ========================================================================== */
.progress-composer {
  display: flex;
  flex-direction: column;
  gap: 7px;
  padding: 9px;
  border-radius: var(--radius-sm);
  background: var(--bg-surface-2);
  border: 1px solid var(--border-hairline);
}

.progress-composer.is-dragover {
  border-color: var(--accent);
  background: var(--accent-soft);
}

.progress-composer :deep(textarea) {
  width: 100%;
  border: none;
  background: transparent;
  resize: vertical;
  min-height: 52px;
  font-size: 12.5px;
  outline: none;
}

.insp-composer-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  flex-wrap: wrap;
}

.insp-composer-tools {
  display: flex;
  align-items: center;
  gap: 5px;
  flex-wrap: wrap;
}

.insp-att-btn {
  height: 24px;
  font-size: 11px;
  padding: 0 8px;
}

.insp-att-grid {
  display: flex;
  gap: 6px;
  flex-wrap: wrap;
  align-items: center;
}

.insp-att-chip {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 3px 7px;
  border-radius: var(--radius-xs);
  background: var(--bg-surface);
  border: 1px solid var(--border-hairline);
  font-size: 11px;
  max-width: 210px;
}

.insp-att-thumb {
  width: 28px;
  height: 28px;
  object-fit: cover;
  border-radius: 3px;
  flex-shrink: 0;
}

.insp-att-name {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.insp-att-remove {
  width: 16px;
  height: 16px;
  font-size: 12px;
  flex-shrink: 0;
}

.insp-composer-footer {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.insp-composer-meta {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
}

.insp-hours-box,
.insp-date-box {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 11.5px;
  color: var(--text-muted);
}

.insp-hours-input {
  width: 78px;
  min-width: 74px;
  height: 26px;
  font-size: 12px;
}

.insp-date-input {
  width: 104px;
  min-width: 98px;
  height: 26px;
  font-size: 12px;
}

.insp-date-input.is-invalid {
  border-color: var(--danger, #dc2626);
  color: var(--danger, #dc2626);
}

.insp-date-error {
  margin-top: 4px;
  font-size: 11px;
  color: var(--danger, #dc2626);
}

.insp-submit-btn {
  height: 27px;
  font-size: 11.5px;
}

/* ==========================================================================
   Timeline Media, Files Tab, Person Inspector & File QuickLook
   ========================================================================== */
.insp-timeline-text {
  margin-top: 2px;
  white-space: pre-wrap;
}

.insp-timeline-atts {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin-top: 6px;
}

.insp-timeline-img-card {
  display: flex;
  flex-direction: column;
  gap: 2px;
  cursor: pointer;
  max-width: 140px;
}

.insp-timeline-img {
  max-height: 78px;
  max-width: 140px;
  object-fit: cover;
  border-radius: var(--radius-xs);
  border: 1px solid var(--border-hairline);
}

.insp-timeline-img-name {
  font-size: 10.5px;
  color: var(--text-muted);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.insp-file-thumb {
  width: 32px;
  height: 32px;
  object-fit: cover;
  border-radius: 4px;
  flex-shrink: 0;
}

.insp-file-name {
  font-weight: 600;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.insp-file-path {
  font-size: 10.5px;
  color: var(--text-muted);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.insp-person-since {
  color: var(--text-muted);
  margin-left: 6px;
  font-size: 11px;
}

.insp-worklog-main {
  min-width: 0;
  display: flex;
  align-items: center;
  gap: 6px;
  flex: 1;
}

.insp-file-preview {
  font-size: 12.5px;
  line-height: 1.55;
  color: var(--text-primary);
}

.insp-file-disk-path {
  padding: 7px 9px;
  border-radius: var(--radius-sm);
  background: var(--bg-code);
  font-size: 11px;
  word-break: break-all;
}

.insp-file-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 7px;
  margin-top: 9px;
}

.insp-btn-file-action {
  height: 27px;
  font-size: 11.5px;
}

.insp-empty-state {
  align-items: center;
  justify-content: center;
  text-align: center;
  gap: 10px;
}

.insp-empty-title {
  font-size: 13px;
  font-weight: 600;
  color: var(--text-secondary);
}
</style>
