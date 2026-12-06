<script setup lang="ts">
import { computed, onUnmounted, ref, watch } from 'vue';
import { Pencil } from 'lucide-vue-next';
import { PM_STATUSES } from '@/data/seed';
import { daysBetween, usePmBookStore } from '@/stores/pmbook';
import { resolveContractNavigation } from '@/utils/contracts';
import { isDateInWeek } from '@/utils/week';
import type {
  ActivityEntry,
  AssignmentStatus,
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
};

const store = usePmBookStore();
const progressDraft = ref('');
const progressHours = ref<string | number>(0);
const isResizing = ref(false);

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

const itemParticipants = computed<Person[]>(() => {
  const ids = activeItem.value?.participantIds ?? [];
  return ids.map((pid) => store.getPerson(pid));
});

const availableParticipants = computed<Person[]>(() => {
  const existing = new Set(activeItem.value?.participantIds ?? []);
  return store.activePeople.filter((p) => !existing.has(p.id));
});

const itemAssignments = computed<WorkItemAssignment[]>(() => activeItem.value?.assignments ?? []);

const availableRelatedProjects = computed<Project[]>(() => {
  const item = activeItem.value;
  if (!item) return [];
  const excluded = new Set([item.projectId, ...item.relatedProjectIds]);
  return store.activeProjects.filter((p) => !excluded.has(p.id));
});

const itemOwnerOptions = computed<Person[]>(() => {
  const active = store.activePeople;
  const owner = itemOwner.value;
  if (!owner || active.some((p) => p.id === owner.id)) return active;
  return [owner, ...active];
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
    activeItem.value?.summary,
    activeItem.value?.plannedAt,
    activeItem.value?.nextFollowUpAt,
  ],
  () => {
    titleDraft.value = activeItem.value?.title ?? '';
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
        : store.activePeople[0]?.id || 'U-ME';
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
  if (w.status === '已完成' || w.status === '已终止') return false;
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
  personWorklogs.value.reduce((sum, l) => sum + (l.hours ?? 0), 0)
);

const personWeekHours = computed<number>(() => {
  const today = store.currentDate;
  return personWorklogs.value
    .filter((l) => isDateInWeek(l.date, today))
    .reduce((sum, l) => sum + (l.hours ?? 0), 0);
});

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
    titleDraft.value = item.title;
    return;
  }
  if (next === item.title) return;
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
  const text = progressDraft.value.trim();
  const rawHrs = String(progressHours.value ?? '').trim();
  const hrs = rawHrs === '' ? 0 : Number(rawHrs) || 0;
  if (!text && hrs <= 0) return;

  const note = text || '推进事项并同步登记工时';
  if (hrs > 0) {
    store.addWorklog(item.projectId, item.id, hrs, note);
  } else {
    store.appendWorkItemProgress(item.id, note);
  }
  progressDraft.value = '';
  progressHours.value = 0;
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
            <span class="pill slate pill-square">{{ activeItem.type }}</span>
            <span v-if="activeItem.priority === '高'" class="pill danger pill-square">高优</span>
          </div>

          <div style="display: flex; align-items: center; gap: 4px; flex-shrink: 0">
            <button
              v-if="itemOwner"
              type="button"
              class="text-btn"
              style="font-size: 11px; color: var(--text-muted)"
              @click="store.openInspector('person', itemOwner.id)"
            >
              主责：{{ itemOwner.name.split(' ')[0] }}
            </button>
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

        <h2 class="inspector-title">{{ activeItem.title }}</h2>
        <div style="font-size: 12px; color: var(--text-secondary)">{{ activeItem.summary }}</div>
      </div>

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
          工时({{ itemTotalHours.toFixed(1) }}h)
        </button>
      </div>

      <div class="inspector-body">
        <!-- TAB 1: Overview & Structured Sources & Actions -->
        <template v-if="store.inspector.tab === 'overview'">
          <div
            v-if="activeItem.status === '已终止'"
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
                <input
                  v-model="titleDraft"
                  type="text"
                  class="mini-input"
                  style="width: 100%; height: 27px; font-size: 12px; font-weight: 600"
                  placeholder="输入事项标题..."
                  aria-label="事项标题"
                  @change="commitItemTitle"
                  @keydown.enter.prevent="commitItemTitle"
                />
              </label>
              <label style="display: flex; flex-direction: column; gap: 2px">
                <span class="kv-label">摘要与背景说明</span>
                <textarea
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
                    <option v-for="p in itemOwnerOptions" :key="p.id" :value="p.id">
                      {{ p.name }}{{ p.archived ? ' (已停用)' : '' }}
                    </option>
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
            <div class="kv-item">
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
            <div class="kv-item">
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
              <button
                v-if="itemOwner"
                type="button"
                class="text-btn"
                @click="store.openInspector('person', itemOwner.id)"
              >
                主责人：{{ itemOwner.name }} →
              </button>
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
                v-if="availableParticipants.length > 0"
                v-model="participantToAdd"
                class="mini-select"
                style="height: 24px; font-size: 11px; max-width: 150px"
                aria-label="添加参与人员"
                @change="handleAddParticipant"
              >
                <option value="">+ 添加参与人...</option>
                <option v-for="p in availableParticipants" :key="p.id" :value="p.id">
                  {{ p.name }}{{ p.title ? ` (${p.title})` : '' }}
                </option>
              </select>
            </div>
            <div style="display: flex; gap: 5px; flex-wrap: wrap; align-items: center">
              <template v-if="itemParticipants.length > 0">
                <span
                  v-for="person in itemParticipants"
                  :key="person.id"
                  class="pill accent pill-square"
                  style="gap: 4px"
                >
                  <span style="cursor: pointer" @click="store.openInspector('person', person.id)">
                    @{{ person.name }}
                  </span>
                  <button
                    type="button"
                    title="移除参与人员"
                    aria-label="移除参与人员"
                    style="border: none; background: transparent; padding: 0 2px; font-size: 12px; line-height: 1; color: inherit; opacity: 0.8"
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
                style="width: 105px; height: 26px; font-size: 11.5px"
                aria-label="分工执行人"
              >
                <option v-for="p in store.activePeople" :key="p.id" :value="p.id">
                  {{ p.name }}
                </option>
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
                    <div v-if="src.quote" style="color: var(--text-secondary)">“{{ src.quote }}”</div>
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

          <!-- Quick Progress Composer -->
          <div class="progress-composer">
            <textarea
              v-model="progressDraft"
              placeholder="记录最新推进情况、会议结论或卡点说明（支持 @姓名）..."
              @keydown.meta.enter.prevent="submitProgress"
              @keydown.ctrl.enter.prevent="submitProgress"
            />
            <div style="display: flex; justify-content: space-between; align-items: center; gap: 8px">
              <div style="display: flex; align-items: center; gap: 5px; font-size: 11.5px; color: var(--text-muted)">
                <span>同步记工时:</span>
                <input
                  v-model="progressHours"
                  type="number"
                  class="mini-input tabular"
                  style="width: 58px; height: 24px"
                  min="0"
                  max="16"
                  step="0.5"
                />
                <span>h</span>
              </div>
              <button
                type="button"
                class="btn-primary"
                style="height: 26px; font-size: 11.5px"
                :disabled="!progressDraft.trim() && (Number(String(progressHours ?? '').trim()) || 0) <= 0"
                @click="submitProgress"
              >
                追加推进记录 (⌘Enter)
              </button>
            </div>
          </div>
        </template>

        <!-- TAB 2: Immutable Timeline -->
        <template v-else-if="store.inspector.tab === 'timeline'">
          <div class="progress-composer">
            <textarea
              v-model="progressDraft"
              placeholder="记录最新推进情况、会议结论或卡点说明（⌘Enter 快速提交）..."
              @keydown.meta.enter.prevent="submitProgress"
              @keydown.ctrl.enter.prevent="submitProgress"
            />
            <div style="display: flex; justify-content: space-between; align-items: center; gap: 8px">
              <div style="display: flex; align-items: center; gap: 5px; font-size: 11.5px; color: var(--text-muted)">
                <span>同步记工时:</span>
                <input
                  v-model="progressHours"
                  type="number"
                  class="mini-input tabular"
                  style="width: 58px; height: 24px"
                  min="0"
                  max="16"
                  step="0.5"
                />
                <span>h</span>
              </div>
              <button
                type="button"
                class="btn-primary"
                style="height: 26px; font-size: 11.5px"
                :disabled="!progressDraft.trim() && (Number(String(progressHours ?? '').trim()) || 0) <= 0"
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
                :key="idx"
                class="timeline-entry"
                :class="timelineKindClass(act.kind)"
              >
                <div class="timeline-head">
                  <span class="mono">{{ act.date }}</span>
                  <strong>{{ act.actor }}</strong>
                  <span class="pill pill-square" :class="activityKindLabel(act.kind).tone">
                    {{ activityKindLabel(act.kind).text }}
                  </span>
                </div>
                <div style="margin-top: 2px">{{ act.text }}</div>
              </div>
            </div>
          </div>
        </template>

        <!-- TAB 3: Linked Local Files -->
        <template v-else-if="store.inspector.tab === 'files'">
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
                  }}{{ f.folder }}/{{ f.name }}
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
                  <div style="min-width: 0; flex: 1">
                    <div style="font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap">
                      {{ f.name }}
                    </div>
                    <div
                      class="mono"
                      style="font-size: 10.5px; color: var(--text-muted); overflow: hidden; text-overflow: ellipsis; white-space: nowrap"
                    >
                      {{ f.absolutePath || `${f.folder}/${f.name}` }}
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
          <div class="section-block">
            <div class="section-block-title">
              <span>
                本事项已登记工时 (总计 {{ itemTotalHours.toFixed(1) }}h / {{ store.hoursToManDays(itemTotalHours).toFixed(2) }}人天 · 按 {{ store.hoursPerDay }}h/人天)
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
            <span class="pill accent pill-square">人员档案 · 全局共用</span>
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
                  <span class="pill" :class="pillTone(store.getStatusMeta(w.status).tone)">
                    {{ w.status }}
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
                  {{ log.hours !== null ? `${log.hours.toFixed(1)}h` : '待补工时' }}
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
                  <span class="pill" :class="pillTone(store.getStatusMeta(w.status).tone)">
                    {{ w.status }}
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
