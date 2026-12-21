<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import MentionEditor from '@/components/MentionEditor.vue';
import MentionText from '@/components/MentionText.vue';
import MeetingChaptersPanel from '@/features/meetings/MeetingChaptersPanel.vue';
import NotesView from '@/views/NotesView.vue';
import SearchableSelect, { type SearchableSelectGroup, type SearchableSelectOption } from '@/components/SearchableSelect';
import {
  Check,
  ExternalLink,
  FileAudio,
  FileText,
  FolderSearch,
  Pencil,
  Plus,
  Search,
  Trash2,
  Video,
  Volume2,
  X,
} from 'lucide-vue-next';
import { usePmBookStore } from '@/stores/pmbook';
import { displayMentionText } from '@/utils/mentions';
import { clearFormDraft, flushPendingFormDraftSaves, getActiveDraftNamespace, guardDirtyFormClose, loadFormDraft, saveFormDraft, scheduleTextFormDraftWithStatus, type ItemDraftRecovery } from '@/utils/drafts';
import { flattenHierarchyTree } from '@core/hierarchyRollup';
import { isValidCalendarDate, MEETING_HOLIDAY_POLICY_LABELS, suggestedMeetingHolidayPolicy } from '@core/meetingSchedule';
import { isRecurringTaskEnded } from '@core/recurringTasks';
import { linkedMeetingsForItems, meetingBelongsToProject, meetingItemScope, meetingOccurrenceKey } from '@core/meetingItemLinks';
import type {
  CanonicalWorkItemType,
  ContractModule,
  Meeting,
  MeetingCandidate,
  MeetingHolidayPolicy,
  MeetingMediaFile,
  Person,
  WorkItem,
} from '@/types/pmbook';

interface NewMeetingDraft {
  title: string;
  date: string;
  time: string;
  projectId: string;
  location: string;
  audioFile: string;
  audioMeta: { name: string; path: string; size?: string } | null;
  notes: string;
  summary?: string;
  frequency?: '' | 'daily' | 'weekly' | 'monthly';
  until?: string;
  holidayPolicy?: MeetingHolidayPolicy;
}

interface MeetingMetadataDraft {
  title: string;
  location: string;
  summary: string;
  frequency: '' | 'daily' | 'weekly' | 'monthly';
  until: string;
  holidayPolicy: MeetingHolidayPolicy;
}

const NEW_MEETING_DRAFT_KEY = 'new-meeting';

const store = usePmBookStore();

function flushMeetingDraftsOnExit(): void {
  void flushPendingFormDraftSaves();
}

onMounted(() => window.addEventListener('pagehide', flushMeetingDraftsOnExit));
onBeforeUnmount(() => {
  window.removeEventListener('pagehide', flushMeetingDraftsOnExit);
  flushMeetingDraftsOnExit();
});

// Explicit in-view project filter ('ALL' or projectId)
const selectedProjectFilter = ref<string>(store.activeTab.projectId ?? 'ALL');
const selectedWorkItemFilter = ref('');
const includeFilteredItemChildren = ref(true);
const meetingSearchQuery = ref('');
const meetingItemToLink = ref('');

const showCreateForm = ref(false);
const newTitle = ref('');
const newMeetingDate = ref<string>(store.currentDate);
const newMeetingTime = ref<string>('');
const newProjectId = ref<string>(store.scopedProject?.id ?? store.activeProjects[0]?.id ?? '');
const newLocation = ref('');
const newAudioFile = ref('');
const newAudioMeta = ref<{ name: string; path: string; size?: string } | null>(null);
const newNotes = ref('');
const newSummary = ref('');
const newFrequency = ref<'' | 'daily' | 'weekly' | 'monthly'>('');
const newUntil = ref('');
const newHolidayPolicy = ref<MeetingHolidayPolicy>('none');
let newHolidayPolicyTouched = false;
const editMetadataId = ref('');
const editTitle = ref('');
const editLocation = ref('');
const editSummary = ref('');
const editFrequency = ref<'' | 'daily' | 'weekly' | 'monthly'>('');
const editUntil = ref('');
const editHolidayPolicy = ref<MeetingHolidayPolicy>('none');
const metadataBaseline = ref<MeetingMetadataDraft | null>(null);
let restoringMetadataDraft = false;

function metadataDraftKey(meetingId: string): string { return `meeting-metadata:${meetingId}`; }
function metadataForMeeting(meeting: Meeting): MeetingMetadataDraft {
  return {
    title: meeting.title,
    location: meeting.location,
    summary: meeting.summary ?? '',
    frequency: meeting.recurrence?.frequency ?? '',
    until: meeting.recurrence?.until ?? '',
    holidayPolicy: meeting.recurrence?.holidayPolicy ?? 'none',
  };
}
function currentMetadataDraft(): MeetingMetadataDraft {
  return {
    title: editTitle.value,
    location: editLocation.value,
    summary: editSummary.value,
    frequency: editFrequency.value,
    until: editUntil.value,
    holidayPolicy: editHolidayPolicy.value,
  };
}
const isMetadataDirty = computed(() => Boolean(editMetadataId.value && metadataBaseline.value && JSON.stringify(currentMetadataDraft()) !== JSON.stringify(metadataBaseline.value)));
watch([editTitle, editLocation, editSummary, editFrequency, editUntil, editHolidayPolicy], () => {
  if (restoringMetadataDraft || !editMetadataId.value) return;
  if (isMetadataDirty.value) saveFormDraft(metadataDraftKey(editMetadataId.value), currentMetadataDraft());
  else clearFormDraft(metadataDraftKey(editMetadataId.value));
}, { flush: 'sync' });

watch([newFrequency, newMeetingDate], ([freq, dateStr], [prevFreq]) => {
  if (!freq) {
    newHolidayPolicyTouched = false;
    newHolidayPolicy.value = 'none';
    return;
  }
  if (!newHolidayPolicyTouched || !prevFreq) {
    newHolidayPolicy.value = suggestedMeetingHolidayPolicy(dateStr, freq);
  }
});

watch(editFrequency, (freq, prevFreq) => {
  if (restoringMetadataDraft) return;
  if (!freq) {
    editHolidayPolicy.value = 'none';
  } else if (!prevFreq && editHolidayPolicy.value === 'none') {
    const meeting = store.meetings.find((entry) => entry.id === editMetadataId.value);
    if (meeting) editHolidayPolicy.value = suggestedMeetingHolidayPolicy(meeting.date.slice(0, 10), freq);
  }
});

function startEditMetadata(meeting: Meeting): void {
  const baseline = metadataForMeeting(meeting);
  const saved = loadFormDraft<Partial<MeetingMetadataDraft>>(metadataDraftKey(meeting.id));
  restoringMetadataDraft = true;
  editMetadataId.value = meeting.id;
  metadataBaseline.value = baseline;
  editTitle.value = saved?.title ?? baseline.title;
  editLocation.value = saved?.location ?? baseline.location;
  editSummary.value = saved?.summary ?? baseline.summary;
  editFrequency.value = saved?.frequency ?? baseline.frequency;
  editUntil.value = saved?.until ?? baseline.until;
  editHolidayPolicy.value = saved?.holidayPolicy ?? baseline.holidayPolicy;
  restoringMetadataDraft = false;
}
function cancelMetadata(): void {
  guardDirtyFormClose({
    isDirty: isMetadataDirty.value,
    openConfirmDialog: store.openConfirmDialog,
    title: '退出会议编辑？',
    message: '会议内容尚未保存，草稿已保留。确定退出编辑吗？',
    onDiscardAndClose: () => { editMetadataId.value = ''; },
  });
}
async function saveMetadata(meeting: Meeting, overwriteConflict = false, expectedLive?: MeetingMetadataDraft, expectedDraft?: MeetingMetadataDraft): Promise<void> {
  if (!editTitle.value.trim() || (editFrequency.value && editUntil.value && (!isValidCalendarDate(editUntil.value) || editUntil.value < meeting.date.slice(0, 10)))) {
    store.pushToast('请填写会议主题及有效的重复结束日期', 'warn');
    return;
  }
  const submitted = currentMetadataDraft();
  if (expectedDraft && JSON.stringify(submitted) !== JSON.stringify(expectedDraft)) {
    store.pushToast('会议草稿已再次变化，请重新确认', 'warn');
    return;
  }
  const baseline = metadataBaseline.value;
  const live = store.meetings.find((entry) => entry.id === meeting.id);
  if (!baseline || !live) return;
  const liveMetadata = metadataForMeeting(live);
  if (expectedLive && JSON.stringify(liveMetadata) !== JSON.stringify(expectedLive)) {
    store.pushToast('会议内容已再次变化，请重新确认', 'warn');
    return;
  }
  const fields: Array<keyof MeetingMetadataDraft> = ['title', 'location', 'summary', 'frequency', 'until', 'holidayPolicy'];
  const conflicts = fields.filter((field) => submitted[field] !== baseline[field] && liveMetadata[field] !== baseline[field] && submitted[field] !== liveMetadata[field]);
  if (conflicts.length && !overwriteConflict) {
    store.openConfirmDialog({
      title: '覆盖其他来源更新的会议内容？',
      message: '会议资料在编辑期间发生变化。确认后仅覆盖你修改过的字段，本地草稿会保留至保存成功。',
      confirmText: '确认覆盖',
      onConfirm: () => { void saveMetadata(meeting, true, liveMetadata, submitted); },
    });
    return;
  }
  const namespace = getActiveDraftNamespace();
  const patch: Partial<Pick<Meeting, 'title' | 'location' | 'summary'>> & { recurrence?: Meeting['recurrence'] | null } = {};
  if (submitted.title !== baseline.title) patch.title = submitted.title;
  if (submitted.location !== baseline.location) patch.location = submitted.location;
  if (submitted.summary !== baseline.summary) patch.summary = submitted.summary;
  if (!live.seriesId && (submitted.frequency !== baseline.frequency || submitted.until !== baseline.until || submitted.holidayPolicy !== baseline.holidayPolicy)) {
    const frequency = submitted.frequency !== baseline.frequency ? submitted.frequency : liveMetadata.frequency;
    const until = submitted.until !== baseline.until ? submitted.until : liveMetadata.until;
    const holidayPolicy = submitted.holidayPolicy !== baseline.holidayPolicy ? submitted.holidayPolicy : liveMetadata.holidayPolicy;
    patch.recurrence = frequency
      ? {
          frequency,
          ...(until ? { until } : {}),
          ...(holidayPolicy && holidayPolicy !== 'none' ? { holidayPolicy } : {}),
          ...(live.recurrence?.exceptions ? { exceptions: live.recurrence.exceptions } : {}),
        }
      : null;
  }
  store.updateMeeting(meeting.id, patch);
  const afterUpdate = store.meetings.find((entry) => entry.id === meeting.id);
  if (!afterUpdate || (patch.title !== undefined && afterUpdate.title !== patch.title.trim()) ||
      (patch.location !== undefined && afterUpdate.location !== patch.location.trim()) ||
      (patch.summary !== undefined && (afterUpdate.summary ?? '') !== patch.summary.trim())) return;
  let saved = false;
  try { saved = await store.flushPendingPersistence(); } catch { /* retain draft */ }
  if (!saved) { store.pushToast('会议内容保存失败，草稿已保留', 'error'); return; }
  const afterSave = store.meetings.find((entry) => entry.id === meeting.id);
  if (getActiveDraftNamespace() !== namespace || editMetadataId.value !== meeting.id || JSON.stringify(currentMetadataDraft()) !== JSON.stringify(submitted) ||
      !afterSave || (patch.title !== undefined && afterSave.title !== patch.title.trim()) ||
      (patch.location !== undefined && afterSave.location !== patch.location.trim()) ||
      (patch.summary !== undefined && (afterSave.summary ?? '') !== patch.summary.trim()) ||
      (patch.recurrence !== undefined && JSON.stringify(afterSave.recurrence ?? null) !== JSON.stringify(patch.recurrence))) return;
  clearFormDraft(metadataDraftKey(meeting.id));
  editMetadataId.value = '';
}

const editingDateMeetingId = ref<string | null>(null);
const editMeetingDateDraft = ref<string>('');
const editMeetingTimeDraft = ref<string>('');

function startEditMeetingDate(mtg: Meeting): void {
  editingDateMeetingId.value = mtg.id;
  const parts = (mtg.date || '').trim().split(/\s+/);
  editMeetingDateDraft.value = /^\d{4}-\d{2}-\d{2}$/.test(parts[0] || '') ? parts[0] : store.currentDate;
  editMeetingTimeDraft.value = parts[1] && /^\d{2}:\d{2}/.test(parts[1]) ? parts[1].slice(0, 5) : '';
}

function saveEditMeetingDate(mtgId: string): void {
  const d = editMeetingDateDraft.value.trim();
  const meeting = store.meetings.find((entry) => entry.id === mtgId);
  if (!isValidCalendarDate(d) || (meeting?.recurrence?.until && d > meeting.recurrence.until)) {
    store.pushToast('会议日期无效，或晚于系列重复结束日期', 'warn');
    return;
  }
  const t = editMeetingTimeDraft.value.trim();
  store.updateMeeting(mtgId, { date: t ? `${d} ${t}` : d });
  editingDateMeetingId.value = null;
}

type MeetingDetailTab = 'transcript' | 'summary' | 'chapters' | 'notes';
const meetingDetailTabs: Array<{ key: MeetingDetailTab; label: string }> = [
  { key: 'transcript', label: '转写' },
  { key: 'summary', label: '会议纪要' },
  { key: 'chapters', label: '章节' },
  { key: 'notes', label: '笔记' },
];
// Keep the existing minutes and action workflow immediately available.
const activeMeetingDetailTab = ref<MeetingDetailTab>('summary');
const transcriptDraft = ref('');
const transcriptBaseline = ref('');
const transcriptSavingKeys = ref(new Set<string>());
const transcriptFailedKeys = ref(new Set<string>());
const transcriptSaveSequences = new Map<string, number>();
let isRestoringTranscriptDraft = false;
const editingNotes = ref(false);
const notesDraft = ref('');
const notesBaseline = ref('');
const notesBaselineUnknown = ref(false);
const hasRestoredNotesDraft = ref(false);
let isRestoringNotesDraft = false;
const chaptersPanelRef = ref<InstanceType<typeof MeetingChaptersPanel> | null>(null);

function meetingNotesDraftKey(meetingId: string): string {
  return `meeting-notes:${meetingId}`;
}

function meetingTranscriptDraftKey(meetingId: string): string {
  return `meeting-transcript:${meetingId}`;
}

function meetingChapterDraftKey(meetingId: string): string {
  return `meeting-chapter:${meetingId}`;
}

function readMeetingTranscriptDraft(meetingId: string): { text: string; baseline?: string } | null {
  const raw = loadFormDraft<{ text?: string; baseline?: string }>(meetingTranscriptDraftKey(meetingId));
  if (raw && typeof raw === 'object' && typeof raw.text === 'string') {
    return { text: raw.text, ...(typeof raw.baseline === 'string' ? { baseline: raw.baseline } : {}) };
  }
  return null;
}

function getMeetingBaselineNotesText(mtg: Meeting): string {
  return (mtg.notesHtml ?? []).join('\n');
}

function readMeetingNotesDraft(meetingId: string): { text: string; baseline?: string } | null {
  const raw = loadFormDraft<{ text?: string; baseline?: string }>(meetingNotesDraftKey(meetingId));
  if (raw && typeof raw === 'object' && typeof raw.text === 'string') {
    return { text: raw.text, ...(typeof raw.baseline === 'string' ? { baseline: raw.baseline } : {}) };
  }
  return null;
}

const isNotesDirty = computed<boolean>(() => {
  const mtg = currentMeeting.value;
  if (!editingNotes.value || !mtg) return false;
  return notesDraft.value !== notesBaseline.value;
});

const notesConflict = computed<boolean>(() => {
  const meeting = currentMeeting.value;
  if (!meeting || !isNotesDirty.value) return false;
  const latest = getMeetingBaselineNotesText(meeting);
  return (notesBaselineUnknown.value || latest !== notesBaseline.value) && latest !== notesDraft.value;
});

function currentNotesDraft(): { text: string; baseline?: string } {
  return { text: notesDraft.value, ...(notesBaselineUnknown.value ? {} : { baseline: notesBaseline.value }) };
}

const candOwnerId = ref<string>(
  store.internalActivePeople[0]?.id ?? store.activePeople[0]?.id ?? 'U-ME'
);
const candProjectId = ref<string>('');
const candText = ref('');
const candTargetItemId = ref('');
const candItemType = ref<CanonicalWorkItemType>('任务');
const candDueDate = ref('');
const candParentId = ref('');
const candContractModuleId = ref('');
const attendeeToAdd = ref('');
const temporaryAttendeeName = ref('');

const externalActivePeople = computed<Person[]>(() =>
  store.activePeople.filter((p) => p.external && !p.temporary)
);

const availableAttendeeInternal = computed<Person[]>(() => {
  const existing = new Set(currentMeeting.value?.attendees ?? []);
  return store.internalActivePeople.filter((p) => !existing.has(p.id));
});

const availableAttendeeExternal = computed<Person[]>(() => {
  const existing = new Set(currentMeeting.value?.attendees ?? []);
  return externalActivePeople.value.filter((p) => !existing.has(p.id));
});

watch(
  () => store.activePeople,
  (list) => {
    if (!list.some((p) => p.id === candOwnerId.value)) {
      candOwnerId.value = store.internalActivePeople[0]?.id ?? list[0]?.id ?? 'U-ME';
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
  () => store.selectedMeetingId,
  (mtgId) => {
    if (!mtgId || selectedProjectFilter.value === 'ALL') return;
    const mtg = store.meetings.find((m) => m.id === mtgId);
    if (mtg && mtg.projectId !== selectedProjectFilter.value && !mtg.relatedProjectIds.includes(selectedProjectFilter.value)) {
      selectedProjectFilter.value = mtg.projectId || 'ALL';
    }
  },
  { immediate: true }
);

watch(
  () => [store.scopedProject?.id, store.activeProjects.length, selectedProjectFilter.value],
  () => {
    if (selectedProjectFilter.value !== 'ALL') {
      newProjectId.value = selectedProjectFilter.value;
    } else if (store.scopedProject) {
      newProjectId.value = store.scopedProject.id;
    } else if (!newProjectId.value || !store.projects.some((p) => p.id === newProjectId.value)) {
      newProjectId.value = store.activeProjects[0]?.id ?? store.projects[0]?.id ?? '';
    }
  }
);

const scopedMeetings = computed<Meeting[]>(() => {
  const pid = selectedProjectFilter.value;
  const projectMeetings = store.meetings.filter((meeting) => meetingBelongsToProject(meeting, pid));
  if (!selectedWorkItemFilter.value) return projectMeetings;
  const selected = store.workItems.find((item) => item.id === selectedWorkItemFilter.value);
  if (!selected) return [];
  const scope = meetingItemScope(store.workItems, selected.id, selected.type === '需求' && includeFilteredItemChildren.value);
  const links = linkedMeetingsForItems(projectMeetings, store.workItems, scope);
  return links.map((link) => link.meeting);
});

const currentMeeting = computed<Meeting | null>(() => {
  return (
    scopedMeetings.value.find((m) => m.id === store.selectedMeetingId) ??
    scopedMeetings.value[0] ??
    null
  );
});

const visibleMeetings = computed<Meeting[]>(() => {
  const terms = meetingSearchQuery.value.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (terms.length === 0) return scopedMeetings.value;
  return scopedMeetings.value.filter((m) => {
    const projName = store.getProject(m.projectId)?.name || '未归属项目';
    const haystack = `${m.id} ${m.title} ${m.date} ${m.location ?? ''} ${m.summary ?? ''} ${projName}`.toLowerCase();
    return terms.every((t) => haystack.includes(t));
  });
});

const allMeetingItemLinks = computed(() => linkedMeetingsForItems(store.meetings, store.workItems));
const currentMeetingItemLinks = computed(() => {
  const meeting = currentMeeting.value;
  return meeting ? allMeetingItemLinks.value.find((link) => link.key === meetingOccurrenceKey(meeting)) : undefined;
});
const currentMeetingItems = computed(() => {
  const ids = new Set(currentMeetingItemLinks.value?.evidence.map((entry) => entry.itemId) ?? []);
  return store.workItems.filter((item) => ids.has(item.id));
});
const availableMeetingItems = computed(() => {
  const linked = new Set(currentMeetingItems.value.map((item) => item.id));
  return store.workItems.filter((item) => !linked.has(item.id));
});
const workItemFilterOptions = computed<SearchableSelectOption[]>(() =>
  store.workItems.map((item) => ({
    value: item.id,
    label: `${item.type} · ${item.title} · ${store.getProject(item.projectId)?.name || '未归属项目'}`,
    keywords: `${item.id} ${item.type} ${item.title} ${store.getProject(item.projectId)?.name || ''}`,
  }))
);
const availableMeetingItemOptions = computed<SearchableSelectOption[]>(() =>
  availableMeetingItems.value.map((item) => ({
    value: item.id,
    label: `${item.type} · ${item.title} · ${store.getProject(item.projectId)?.name || '未归属项目'}`,
    keywords: `${item.id} ${item.type} ${item.title} ${store.getProject(item.projectId)?.name || ''}`,
  }))
);
const selectedFilterItem = computed(() => store.workItems.find((item) => item.id === selectedWorkItemFilter.value));
watch(selectedWorkItemFilter, () => { includeFilteredItemChildren.value = true; });
watch(() => currentMeeting.value?.id, () => { meetingItemToLink.value = ''; });
watch(() => store.activeWorkspaceNamespace, () => { meetingSearchQuery.value = ''; });

function meetingItemLinkLabels(itemId: string): string[] {
  const kinds = new Set(currentMeetingItemLinks.value?.evidence.filter((entry) => entry.itemId === itemId).map((entry) => entry.kind));
  return [
    ...(kinds.has('manual') ? ['手工关联'] : []),
    ...(kinds.has('source') ? ['会议来源'] : []),
    ...(kinds.has('action') ? ['会议行动'] : []),
  ];
}

function linkMeetingItem(): void {
  const meeting = currentMeeting.value;
  const item = store.workItems.find((entry) => entry.id === meetingItemToLink.value);
  if (!meeting || !item || currentMeetingItems.value.some((entry) => entry.id === item.id)) return;
  store.addWorkItemSource(item.id, { type: '会议关联', refId: meeting.id, label: meeting.title, quote: '' });
  meetingItemToLink.value = '';
}

function unlinkManualMeetingItem(itemId: string): void {
  const meetingIds = currentMeetingItemLinks.value?.evidence
    .filter((entry) => entry.itemId === itemId && entry.kind === 'manual')
    .map((entry) => entry.meetingId) ?? [];
  store.unlinkManualMeetingItem(itemId, meetingIds);
}

const meetingDraftRecoveries = ref<ItemDraftRecovery[]>([]);
watch([() => currentMeeting.value, () => store.isSampleMode], ([meeting]) => {
  const recovered = meeting ? loadFormDraft<ItemDraftRecovery[]>(`meeting-draft-recovery:${meeting.id}`) : null;
  meetingDraftRecoveries.value = Array.isArray(recovered) ? recovered : [];
}, { immediate: true, flush: 'sync' });

function meetingRecoveryText(entry: ItemDraftRecovery): string {
  if (typeof entry.payload === 'string') return entry.payload;
  if (entry.payload && typeof entry.payload === 'object' && 'text' in entry.payload) {
    return String((entry.payload as { text?: unknown }).text ?? '');
  }
  return JSON.stringify(entry.payload, null, 2) ?? '';
}

function getDefaultCandidateProjectId(mtg: Meeting | null): string {
  if (!mtg) return store.activeTab.projectId || '';
  return mtg.projectId || mtg.relatedProjectIds[0] || store.activeTab.projectId || '';
}

function resolvedCandidateProjectId(cand: MeetingCandidate): string {
  if (cand.projectId !== undefined) return cand.projectId;
  return getDefaultCandidateProjectId(currentMeeting.value);
}

function selectableWorkItemsForProject(projectId: string): WorkItem[] {
  const mtg = currentMeeting.value;
  const relatedSet = new Set<string>([
    ...(mtg?.relatedProjectIds ?? []),
    ...(mtg?.projectId ? [mtg.projectId] : []),
  ]);
  if (!projectId) return store.workItems;
  const matching = store.workItems.filter(
    (w) => w.projectId === projectId || w.relatedProjectIds.includes(projectId) || relatedSet.has(w.projectId)
  );
  const rest = store.workItems.filter(
    (w) => !(w.projectId === projectId || w.relatedProjectIds.includes(projectId) || relatedSet.has(w.projectId))
  );
  return [...matching, ...rest];
}

function parentOptionsForProject(projectId: string): Array<{ id: string; label: string }> {
  const mtg = currentMeeting.value;
  const relatedSet = new Set<string>([
    ...(mtg?.relatedProjectIds ?? []),
    ...(mtg?.projectId ? [mtg.projectId] : []),
  ]);
  const eligible = store.workItems.filter((w) => {
    if (w.recurrence || w.status === '已终止') return false;
    if (!projectId) return true;
    return w.projectId === projectId || relatedSet.has(w.projectId) || !w.projectId;
  });
  const flat = flattenHierarchyTree(eligible, (w) => w.title);
  return flat.map((entry) => ({
    id: entry.node.id,
    label: `${'\u00A0\u00A0'.repeat(entry.depth)}${entry.depth > 0 ? '└ ' : ''}${entry.node.id} · ${entry.node.title}`,
  }));
}

function contractModuleGroupsForProject(projectId: string): Array<{
  contractId: string;
  contractLabel: string;
  modules: Array<{ id: string; label: string; keywords?: string }>;
}> {
  const mtg = currentMeeting.value;
  const relatedSet = new Set<string>([
    ...(mtg?.relatedProjectIds ?? []),
    ...(mtg?.projectId ? [mtg.projectId] : []),
  ]);
  return store.contracts
    .filter((c) => {
      if ((c.modules ?? []).length === 0) return false;
      if (!projectId) return true;
      return c.projectId === projectId || relatedSet.has(c.projectId);
    })
    .map((ct) => {
      const flat = flattenHierarchyTree<ContractModule>(
        ct.modules ?? [],
        (m) => (m.code ? `${m.code} ${m.name}` : m.name)
      );
      return {
        contractId: ct.id,
        contractLabel: ct.code ? `${ct.code} · ${ct.name}` : ct.name,
        modules: flat.map((n) => ({
          id: n.node.id,
          label: `${'\u00A0\u00A0'.repeat(n.depth)}${n.depth > 0 ? '└ ' : ''}${n.node.code ? `${n.node.code} ` : ''}${n.node.name} (${n.node.scope === 'out' ? '合同外' : '合同内'})`,
          keywords: `${n.node.id} ${n.node.code ?? ''} ${n.node.name} ${n.node.description ?? ''}`,
        })),
      };
    });
}

const selectableWorkItems = computed(() => selectableWorkItemsForProject(candProjectId.value));
const inlineParentOptions = computed(() => parentOptionsForProject(candProjectId.value));
const inlineContractModuleGroups = computed(() => contractModuleGroupsForProject(candProjectId.value));

function workItemSelectOptionsForProject(projectId: string, labelPrefix = ''): SearchableSelectOption[] {
  return selectableWorkItemsForProject(projectId).map((item) => ({
    value: item.id,
    label: `${labelPrefix}[${item.type}] ${item.id} · ${item.title.slice(0, 20)}`,
    keywords: `${item.id} ${item.type} ${item.status} ${item.title}`,
  }));
}

function parentSelectOptionsForProject(projectId: string): SearchableSelectOption[] {
  return parentOptionsForProject(projectId).map((opt) => ({
    value: opt.id,
    label: opt.label,
    keywords: opt.label,
  }));
}

function contractModuleSelectGroupsForProject(projectId: string): SearchableSelectGroup[] {
  return contractModuleGroupsForProject(projectId).map((grp) => ({
    label: grp.contractLabel,
    options: grp.modules.map((mod) => ({
      value: mod.id,
      label: mod.label,
      keywords: `${grp.contractLabel} ${mod.label} ${mod.id} ${mod.keywords ?? ''}`,
    })),
  }));
}

function detectMediaKind(fileNameOrPath: string): MeetingMediaFile['kind'] {
  const clean = fileNameOrPath.split(/[?#]/)[0];
  const ext = clean.includes('.') ? clean.slice(clean.lastIndexOf('.') + 1).toLowerCase() : '';
  if (['mp4', 'mov', 'webm', 'mkv', 'm4v'].includes(ext)) return 'video';
  if (['m4a', 'mp3', 'wav', 'aac', 'ogg', 'flac'].includes(ext)) return 'audio';
  return 'doc';
}

function isAbsolutePath(filePath: string): boolean {
  const trimmed = filePath.trim();
  if (!trimmed) return false;
  return /^(\/|\\|[a-zA-Z]:[\\/])/.test(trimmed);
}

function baseFileName(filePath: string): string {
  const parts = filePath.split(/[/\\]/);
  return parts[parts.length - 1] || filePath;
}

function mediaSrc(filePath: string): string {
  return `pmbook-media://local?path=${encodeURIComponent(filePath)}`;
}

function mediaKindLabel(kind: MeetingMediaFile['kind']): string {
  if (kind === 'video') return '录屏视频';
  if (kind === 'audio') return '会议录音';
  return '会议文档';
}

function mediaKindTone(kind: MeetingMediaFile['kind']): string {
  if (kind === 'video') return 'violet';
  if (kind === 'audio') return 'accent';
  return 'slate';
}

const activeMediaList = computed<MeetingMediaFile[]>(() => currentMeeting.value?.mediaFiles ?? []);

watch(
  currentMeeting,
  (mtg) => {
    if (mtg && store.selectedMeetingId !== mtg.id) {
      store.selectedMeetingId = mtg.id;
    }
  },
  { immediate: true }
);

watch(
  () => [currentMeeting.value?.id, store.activeTab.projectId, store.isSampleMode] as const,
  () => {
    const mtg = currentMeeting.value;
    candProjectId.value = getDefaultCandidateProjectId(mtg);
    candTargetItemId.value = '';
    candItemType.value = '任务';
    candDueDate.value = '';
    candParentId.value = '';
    candContractModuleId.value = '';
    attendeeToAdd.value = '';
    editingDateMeetingId.value = null;

    isRestoringNotesDraft = true;
    if (mtg) {
      const baseline = getMeetingBaselineNotesText(mtg);
      const savedDraft = readMeetingNotesDraft(mtg.id);
      if (savedDraft !== null && savedDraft.text !== baseline) {
        notesDraft.value = savedDraft.text;
        notesBaseline.value = savedDraft.baseline ?? baseline;
        notesBaselineUnknown.value = savedDraft.baseline === undefined;
        hasRestoredNotesDraft.value = true;
        editingNotes.value = true;
      } else {
        notesDraft.value = baseline;
        notesBaseline.value = baseline;
        notesBaselineUnknown.value = false;
        hasRestoredNotesDraft.value = false;
        editingNotes.value = false;
      }
    } else {
      notesDraft.value = '';
      notesBaseline.value = '';
      notesBaselineUnknown.value = false;
      hasRestoredNotesDraft.value = false;
      editingNotes.value = false;
    }
    isRestoringNotesDraft = false;
  },
  { immediate: true, flush: 'sync' }
);

watch(
  notesDraft,
  (text) => {
    if (isRestoringNotesDraft) return;
    const mtg = currentMeeting.value;
    if (!editingNotes.value || !mtg) return;
    const key = meetingNotesDraftKey(mtg.id);
    if (text !== notesBaseline.value) {
      void scheduleTextFormDraftWithStatus(key, currentNotesDraft());
    } else {
      clearFormDraft(key);
      hasRestoredNotesDraft.value = false;
    }
  },
  { flush: 'sync' }
);

watch(candProjectId, () => {
  if (candTargetItemId.value && !selectableWorkItems.value.some((w) => w.id === candTargetItemId.value)) {
    candTargetItemId.value = '';
  }
  if (candParentId.value && !inlineParentOptions.value.some((opt) => opt.id === candParentId.value)) {
    candParentId.value = '';
  }
  if (
    candContractModuleId.value &&
    !inlineContractModuleGroups.value.some((g) => g.modules.some((m) => m.id === candContractModuleId.value))
  ) {
    candContractModuleId.value = '';
  }
});

// Keep an unfinished transcript per meeting and workspace, including when the
// user switches tabs, meetings, or the view is unmounted before a blur event.
watch(
  [() => currentMeeting.value, () => store.isSampleMode],
  ([meeting]) => {
    isRestoringTranscriptDraft = true;
    try {
      const baseline = meeting?.transcriptSnippet ?? '';
      const saved = meeting ? readMeetingTranscriptDraft(meeting.id) : null;
      transcriptDraft.value = saved !== null && saved.text !== baseline ? saved.text : baseline;
      transcriptBaseline.value = saved !== null && saved.text !== baseline ? (saved.baseline ?? baseline) : baseline;
    } finally {
      isRestoringTranscriptDraft = false;
    }
  },
  { immediate: true, flush: 'sync' }
);

watch(
  () => [currentMeeting.value?.id, currentMeeting.value?.transcriptSnippet] as const,
  ([id, snippet], [previousId, previousSnippet]) => {
    if (!id || id !== previousId || isRestoringTranscriptDraft) return;
    const saved = readMeetingTranscriptDraft(id);
    if (saved !== null && saved.text !== (snippet ?? '')) return;
    if (transcriptDraft.value !== (previousSnippet ?? '') && transcriptDraft.value !== (snippet ?? '')) return;
    isRestoringTranscriptDraft = true;
    try {
      transcriptDraft.value = snippet ?? '';
      transcriptBaseline.value = snippet ?? '';
    } finally {
      isRestoringTranscriptDraft = false;
    }
  },
  { flush: 'sync' }
);

watch(transcriptDraft, (text) => {
  const meeting = currentMeeting.value;
  if (isRestoringTranscriptDraft || !meeting) return;
  const key = meetingTranscriptDraftKey(meeting.id);
  if (text !== (meeting.transcriptSnippet ?? '') || readMeetingTranscriptDraft(meeting.id) !== null) {
    void scheduleTextFormDraftWithStatus(key, { text, baseline: transcriptBaseline.value });
  }
  if (text === (meeting.transcriptSnippet ?? '')) {
    transcriptBaseline.value = meeting.transcriptSnippet ?? '';
  }
}, { flush: 'sync' });

const isNewMeetingDirty = computed<boolean>(() =>
  Boolean(
    newTitle.value.trim() ||
      newMeetingTime.value.trim() ||
      newLocation.value.trim() ||
      newSummary.value.trim() ||
      newAudioFile.value.trim() ||
      newNotes.value.trim() || newFrequency.value || newUntil.value
  )
);

function resetCreateForm(): void {
  newTitle.value = '';
  newMeetingDate.value = store.currentDate;
  newMeetingTime.value = '';
  newProjectId.value =
    selectedProjectFilter.value !== 'ALL'
      ? selectedProjectFilter.value
      : (store.scopedProject?.id ?? store.activeProjects[0]?.id ?? '');
  newLocation.value = '';
  newSummary.value = '';
  newAudioFile.value = '';
  newAudioMeta.value = null;
  newNotes.value = '';
  newFrequency.value = '';
  newUntil.value = '';
  newHolidayPolicy.value = 'none';
  newHolidayPolicyTouched = false;
}

function openCreateForm(): void {
  const draft = loadFormDraft<NewMeetingDraft>(NEW_MEETING_DRAFT_KEY);
  if (draft) {
    newTitle.value = draft.title ?? '';
    newMeetingDate.value = draft.date || store.currentDate;
    newMeetingTime.value = draft.time ?? '';
    newProjectId.value =
      draft.projectId !== undefined
        ? draft.projectId
        : (store.scopedProject?.id ?? store.activeProjects[0]?.id ?? '');
    newLocation.value = draft.location ?? '';
    newSummary.value = draft.summary ?? '';
    newAudioFile.value = draft.audioFile ?? '';
    newAudioMeta.value = draft.audioMeta ?? null;
    newNotes.value = draft.notes ?? '';
    newHolidayPolicyTouched = Boolean(draft.holidayPolicy);
    newFrequency.value = draft.frequency ?? '';
    newUntil.value = draft.until ?? '';
    newHolidayPolicy.value = draft.holidayPolicy ?? (draft.frequency ? suggestedMeetingHolidayPolicy(newMeetingDate.value, draft.frequency) : 'none');
  } else {
    resetCreateForm();
  }
  showCreateForm.value = true;
}

function requestCloseCreateForm(): void {
  guardDirtyFormClose({
    isDirty: isNewMeetingDirty.value,
    openConfirmDialog: store.openConfirmDialog,
    onDiscardAndClose: () => {
      showCreateForm.value = false;
    },
  });
}

function toggleCreateForm(): void {
  if (showCreateForm.value) {
    requestCloseCreateForm();
  } else {
    openCreateForm();
  }
}

watch(
  [showCreateForm, newTitle, newMeetingDate, newMeetingTime, newProjectId, newLocation, newSummary, newAudioFile, newAudioMeta, newNotes, newFrequency, newUntil, newHolidayPolicy],
  ([open]) => {
    if (!open) return;
    if (isNewMeetingDirty.value) {
      saveFormDraft<NewMeetingDraft>(NEW_MEETING_DRAFT_KEY, {
        title: newTitle.value,
        date: newMeetingDate.value,
        time: newMeetingTime.value,
        projectId: newProjectId.value,
        location: newLocation.value,
        summary: newSummary.value,
        audioFile: newAudioFile.value,
        audioMeta: newAudioMeta.value,
        notes: newNotes.value,
        frequency: newFrequency.value,
        until: newUntil.value,
        ...(newHolidayPolicy.value !== 'none' ? { holidayPolicy: newHolidayPolicy.value } : {}),
      });
    } else {
      clearFormDraft(NEW_MEETING_DRAFT_KEY);
    }
  }
);

const transcriptDirty = computed<boolean>(() =>
  Boolean(currentMeeting.value && transcriptDraft.value !== (currentMeeting.value.transcriptSnippet ?? ''))
);

const transcriptConflict = computed<boolean>(() =>
  Boolean(currentMeeting.value && transcriptDirty.value && transcriptBaseline.value !== (currentMeeting.value.transcriptSnippet ?? ''))
);

const currentTranscriptSaveKey = computed(() => {
  // Mode changes invalidate this computed even when the meeting ID is equal.
  void store.isSampleMode;
  return currentMeeting.value ? `${getActiveDraftNamespace()}::${currentMeeting.value.id}` : '';
});
const transcriptSaving = computed(() => transcriptSavingKeys.value.has(currentTranscriptSaveKey.value));
const transcriptSaveFailed = computed(() => transcriptFailedKeys.value.has(currentTranscriptSaveKey.value));

function updateTranscriptSaveKey(target: typeof transcriptSavingKeys, key: string, present: boolean): void {
  const next = new Set(target.value);
  if (present) next.add(key);
  else next.delete(key);
  target.value = next;
}

function waitForTranscriptPersistence(mtg: Meeting, submittedText: string): void {
  const meetingId = mtg.id;
  const namespace = getActiveDraftNamespace();
  const saveKey = `${namespace}::${meetingId}`;
  const sequence = (transcriptSaveSequences.get(saveKey) ?? 0) + 1;
  transcriptSaveSequences.set(saveKey, sequence);
  updateTranscriptSaveKey(transcriptSavingKeys, saveKey, true);
  updateTranscriptSaveKey(transcriptFailedKeys, saveKey, false);
  void store.flushPendingPersistence().then((ok) => {
    if (transcriptSaveSequences.get(saveKey) === sequence) {
      updateTranscriptSaveKey(transcriptSavingKeys, saveKey, false);
      updateTranscriptSaveKey(transcriptFailedKeys, saveKey, !ok);
    }
    if (!ok || getActiveDraftNamespace() !== namespace) return;
    const savedMeeting = store.meetings.find((entry) => entry.id === meetingId);
    const savedDraft = readMeetingTranscriptDraft(meetingId);
    if (savedMeeting === mtg && savedMeeting.transcriptSnippet === submittedText && savedDraft?.text === submittedText) {
      clearFormDraft(meetingTranscriptDraftKey(meetingId));
    }
  }).catch(() => {
    if (transcriptSaveSequences.get(saveKey) === sequence) {
      updateTranscriptSaveKey(transcriptSavingKeys, saveKey, false);
      updateTranscriptSaveKey(transcriptFailedKeys, saveKey, true);
    }
  });
}

function commitTranscriptDraft(): void {
  const mtg = currentMeeting.value;
  if (!mtg) return;
  const submittedText = transcriptDraft.value;
  if (submittedText === (mtg.transcriptSnippet ?? '')) {
    if (transcriptSaveFailed.value) waitForTranscriptPersistence(mtg, submittedText);
    return;
  }
  store.updateMeeting(mtg.id, { transcriptSnippet: submittedText });
  // A blocked workspace rejects updates. Keep the separate draft in that case.
  if (mtg.transcriptSnippet === submittedText) {
    store.syncMeetingMentions(mtg.id);
    transcriptBaseline.value = submittedText;
    // updateMeeting mutates memory before SQLite settles. Never discard the
    // only durable draft until the same workspace confirms the actual save.
    waitForTranscriptPersistence(mtg, submittedText);
  }
}

function autoSaveTranscriptDraft(): void {
  void flushPendingFormDraftSaves();
  if (!transcriptDirty.value || transcriptConflict.value) return;
  commitTranscriptDraft();
}

function onTranscriptInput(event: Event): void {
  const inputType = (event as InputEvent).inputType;
  // A bulk paste/drop can contain the whole recording, so do not leave it
  // solely in memory for the debounce interval.
  if (inputType === 'insertFromPaste' || inputType === 'insertFromDrop') {
    void flushPendingFormDraftSaves();
  }
}

function saveTranscriptDraft(): void {
  const meeting = currentMeeting.value;
  if (!meeting || (!transcriptDirty.value && !transcriptSaveFailed.value)) return;
  if (!transcriptConflict.value) {
    commitTranscriptDraft();
    return;
  }
  const meetingId = meeting.id;
  const latestText = meeting.transcriptSnippet ?? '';
  const requestedText = transcriptDraft.value;
  store.openConfirmDialog({
    title: '覆盖其他来源更新的转写？',
    message: '这场会议的转写在你编辑期间发生了变化。确认后将用当前草稿覆盖最新转写；可先取消并查看最新内容。',
    confirmText: '确认覆盖',
    danger: false,
    onConfirm: () => {
      const current = currentMeeting.value;
      if (!current || current.id !== meetingId || (current.transcriptSnippet ?? '') !== latestText || transcriptDraft.value !== requestedText) {
        store.pushToast('会议转写或草稿已再次变化，请重新确认', 'warn');
        return;
      }
      commitTranscriptDraft();
    },
  });
}

function selectMeetingDetailTab(tab: MeetingDetailTab): void {
  if (activeMeetingDetailTab.value === tab) return;
  void flushPendingFormDraftSaves();
  if (activeMeetingDetailTab.value === 'transcript') {
    if (transcriptConflict.value) store.pushToast('转写内容已变化，本地草稿已保留，请查看后确认', 'warn');
    else autoSaveTranscriptDraft();
  }
  activeMeetingDetailTab.value = tab;
}

function handleMeetingTabKey(event: KeyboardEvent, tab: MeetingDetailTab): void {
  const keys = meetingDetailTabs.map((item) => item.key);
  const current = keys.indexOf(tab);
  let target: number;
  if (event.key === 'ArrowRight') target = (current + 1) % keys.length;
  else if (event.key === 'ArrowLeft') target = (current - 1 + keys.length) % keys.length;
  else if (event.key === 'Home') target = 0;
  else if (event.key === 'End') target = keys.length - 1;
  else return;
  event.preventDefault();
  const next = keys[target];
  if (!next) return;
  selectMeetingDetailTab(next);
  void nextTick(() => document.getElementById(`meeting-tab-${next}`)?.focus());
}

function startEditNotes(): void {
  const mtg = currentMeeting.value;
  if (!mtg) return;
  const baseline = getMeetingBaselineNotesText(mtg);
  const savedDraft = readMeetingNotesDraft(mtg.id);
  isRestoringNotesDraft = true;
  if (savedDraft !== null && savedDraft.text !== baseline) {
    notesDraft.value = savedDraft.text;
    notesBaseline.value = savedDraft.baseline ?? baseline;
    notesBaselineUnknown.value = savedDraft.baseline === undefined;
    hasRestoredNotesDraft.value = true;
  } else {
    notesDraft.value = baseline;
    notesBaseline.value = baseline;
    notesBaselineUnknown.value = false;
    hasRestoredNotesDraft.value = false;
  }
  editingNotes.value = true;
  isRestoringNotesDraft = false;
}

function discardNotesDraft(): void {
  const mtg = currentMeeting.value;
  if (!mtg) return;
  clearFormDraft(meetingNotesDraftKey(mtg.id));
  isRestoringNotesDraft = true;
  notesDraft.value = getMeetingBaselineNotesText(mtg);
  notesBaseline.value = notesDraft.value;
  notesBaselineUnknown.value = false;
  hasRestoredNotesDraft.value = false;
  isRestoringNotesDraft = false;
  store.pushToast('已放弃未保存草稿并还原会议纪要原文', 'info');
}

function cancelEditNotes(): void {
  const mtg = currentMeeting.value;
  if (!mtg) {
    editingNotes.value = false;
    return;
  }
  if (isNotesDirty.value) {
    saveFormDraft(meetingNotesDraftKey(mtg.id), currentNotesDraft());
  }
  guardDirtyFormClose({
    isDirty: isNotesDirty.value,
    openConfirmDialog: store.openConfirmDialog,
    title: '退出纪要编辑？',
    message: '当前会议纪要尚未保存（已为你自动暂存草稿），确定退出编辑吗？',
    onDiscardAndClose: () => {
      editingNotes.value = false;
    },
  });
}

function selectMeeting(targetMeetingId: string): void {
  const mtg = currentMeeting.value;
  if (mtg?.id === targetMeetingId) return;
  void flushPendingFormDraftSaves();
  if (transcriptConflict.value) store.pushToast('转写内容已变化，本地草稿已保留，请查看后确认', 'warn');
  else autoSaveTranscriptDraft();
  if (mtg && isNotesDirty.value) {
    saveFormDraft(meetingNotesDraftKey(mtg.id), currentNotesDraft());
  }
  const chaptersDirty = mtg ? (chaptersPanelRef.value?.saveDraftIfDirty() ?? false) : false;
  if (editMetadataId.value && isMetadataDirty.value) saveFormDraft(metadataDraftKey(editMetadataId.value), currentMetadataDraft());
  guardDirtyFormClose({
    isDirty: isNotesDirty.value || isMetadataDirty.value || chaptersDirty,
    openConfirmDialog: store.openConfirmDialog,
    title: '切换会议确认',
    message: '当前会议内容尚未保存（已为你自动暂存草稿），确定切换到其他会议吗？',
    onDiscardAndClose: () => {
      editMetadataId.value = '';
      store.selectedMeetingId = targetMeetingId;
    },
  });
}

async function saveNotesDraft(overwriteConflict = false): Promise<void> {
  const mtg = currentMeeting.value;
  if (!mtg) return;
  const submittedText = notesDraft.value;
  const meetingId = mtg.id;
  const namespace = getActiveDraftNamespace();
  const latestText = getMeetingBaselineNotesText(mtg);
  if (!isNotesDirty.value) {
    clearFormDraft(meetingNotesDraftKey(meetingId));
    isRestoringNotesDraft = true;
    notesDraft.value = latestText;
    notesBaseline.value = latestText;
    notesBaselineUnknown.value = false;
    hasRestoredNotesDraft.value = false;
    editingNotes.value = false;
    isRestoringNotesDraft = false;
    return;
  }
  if (notesConflict.value && !overwriteConflict) {
    store.openConfirmDialog({
      title: '覆盖其他来源更新的会议纪要？',
      message: '会议纪要在编辑期间发生变化。确认后将用本地草稿覆盖最新纪要；可先取消并查看最新内容。',
      confirmText: '确认覆盖',
      onConfirm: () => {
        const latest = currentMeeting.value;
        if (getActiveDraftNamespace() !== namespace || !latest || latest.id !== meetingId ||
            getMeetingBaselineNotesText(latest) !== latestText || notesDraft.value !== submittedText) {
          store.pushToast('会议纪要或草稿已再次变化，请重新确认', 'warn');
          return;
        }
        void saveNotesDraft(true);
      },
    });
    return;
  }
  const lines = submittedText === '' ? [] : submittedText.split('\n');
  store.updateMeeting(mtg.id, {
    notesHtml: lines,
  });
  if (JSON.stringify(mtg.notesHtml) !== JSON.stringify(lines)) return;
  store.syncMeetingMentions(mtg.id);
  let saved = false;
  try { saved = await store.flushPendingPersistence(); } catch { /* retain draft for retry */ }
  if (!saved) {
    store.pushToast('会议纪要保存失败，草稿已保留', 'error');
    return;
  }
  if (getActiveDraftNamespace() !== namespace || currentMeeting.value?.id !== meetingId || notesDraft.value !== submittedText ||
      JSON.stringify(currentMeeting.value.notesHtml) !== JSON.stringify(lines)) return;
  clearFormDraft(meetingNotesDraftKey(meetingId));
  notesBaseline.value = lines.join('\n');
  notesBaselineUnknown.value = false;
  hasRestoredNotesDraft.value = false;
  editingNotes.value = false;
}

function meetingHasRecordedContent(mtg: Meeting): boolean {
  const hasNotes = mtg.notesHtml.some((line) => line.replace(/<[^>]+>/g, '').trim().length > 0);
  const hasTranscript = mtg.transcriptSnippet.trim().length > 0;
  const seriesSummary = mtg.seriesId ? (store.meetings.find((m) => m.id === mtg.seriesId)?.summary ?? '').trim() : '';
  const summaryText = (mtg.summary ?? '').trim();
  const hasSummary = summaryText.length > 0 && summaryText !== seriesSummary;
  const hasMedia = mtg.mediaFiles.length > 0;
  const hasChapters = (mtg.chapters?.length ?? 0) > 0;
  const hasCandidates = mtg.candidates.length > 0;
  const hasLinkedNotes = store.notes.some((note) => note.linkedMeetingIds?.includes(mtg.id));
  const hasWorklogs = store.worklogs.some(
    (worklog) =>
      worklog.meetingId === mtg.id ||
      (Boolean(mtg.seriesId && mtg.occurrenceDate) &&
        worklog.meetingId === mtg.seriesId &&
        worklog.meetingOccurrenceDate === mtg.occurrenceDate),
  );
  return hasNotes || hasTranscript || hasSummary || hasMedia || hasChapters || hasCandidates || hasLinkedNotes || hasWorklogs;
}

function clearMeetingDrafts(mtgId: string): void {
  clearFormDraft(meetingNotesDraftKey(mtgId));
  clearFormDraft(meetingTranscriptDraftKey(mtgId));
  clearFormDraft(meetingChapterDraftKey(mtgId));
}

function confirmDeleteMeeting(mtg: Meeting): void {
  const mtgId = mtg.id;
  const isOccurrence = Boolean(mtg.seriesId && mtg.occurrenceDate);
  const isSeriesRoot = Boolean(mtg.recurrence && !mtg.seriesId);
  if (isOccurrence && mtg.occurrenceDate) {
    const hasContent = meetingHasRecordedContent(mtg);
    store.openConfirmDialog({
      title: hasContent ? '确认删除会议（含已录入内容）' : '确认删除会议',
      message: hasContent
        ? `本次「${mtg.title}」（${mtg.occurrenceDate}）已包含纪要、待办、工时、附件或关联报告内容。确定要从会议列表中删除这条记录吗？本场次的原始纪要与待办草稿将被移除；已转化的事项、历史工时及独立笔记仍会保留（若仅需暂停本次但保留记录，请在日历中选择「本次不开」）。`
        : `本次「${mtg.title}」（${mtg.occurrenceDate}）为空白场次记录（无纪要、待办或工时）。确定要删除这条记录吗？删除后该日期将恢复按原周期规则展示。`,
      danger: true,
      confirmText: '确认删除',
      onConfirm: () => {
        store.deleteMeeting(mtgId, { permanent: true });
        if (!store.meetings.some((meeting) => meeting.id === mtgId)) {
          clearMeetingDrafts(mtgId);
        }
      },
    });
    return;
  }
  store.openConfirmDialog({
    title: isSeriesRoot ? '停止周期会议系列' : '确认删除会议',
    message: isSeriesRoot
      ? `确定要停止周期会议「${mtg.title}」吗？停止后将不再生成后续日历场次，已有场次、纪要与工时将保留，可随时点击「恢复周期系列」重新启用。`
      : `确定要删除会议「${mtg.title}」（${mtg.date}）吗？已转化的事项、历史场次和工作记录将保留。`,
    danger: true,
    confirmText: isSeriesRoot ? '停止系列' : '确认删除',
    onConfirm: () => {
      store.deleteMeeting(mtgId);
      if (!store.meetings.some((meeting) => meeting.id === mtgId)) {
        clearMeetingDrafts(mtgId);
      }
    },
  });
}

function confirmDeleteCandidate(meeting: Meeting, candidate: MeetingCandidate): void {
  const namespace = getActiveDraftNamespace();
  const snapshot = JSON.stringify(candidate);
  store.openConfirmDialog({
    title: '删除会议待办？',
    message: '仅删除这条会议待办，关联的需求、任务和已记录的推进会保留。',
    danger: true,
    confirmText: '删除待办',
    onConfirm: () => {
      const latest = store.meetings.find((entry) => entry.id === meeting.id)?.candidates.find((entry) => entry.id === candidate.id);
      if (getActiveDraftNamespace() !== namespace || !latest || JSON.stringify(latest) !== snapshot) {
        store.pushToast('待办或工作区已变化，请重新确认后再删除', 'warn');
        return;
      }
      store.removeMeetingCandidate(meeting.id, candidate.id);
    },
  });
}

function unresolvedCount(meeting: Meeting): number {
  return meeting.candidates.filter(store.isMeetingCandidateUnresolved).length;
}

function deletedCandidateItemTitle(candidate: MeetingCandidate): string {
  const title = (candidate as MeetingCandidate & { deletedTargetItemTitle?: unknown }).deletedTargetItemTitle;
  return typeof title === 'string' ? title : '';
}

function pillTone(tone: string): string {
  return tone === 'indigo' ? 'violet' : tone;
}

function getLinkedWorkItem(itemId: string): WorkItem | null {
  if (!itemId) return null;
  return store.workItems.find((w) => w.id === itemId) ?? null;
}

function handleAddAttendee(): void {
  const mtg = currentMeeting.value;
  const uid = attendeeToAdd.value;
  if (!mtg || !uid) return;
  if (!mtg.attendees.includes(uid)) {
    store.updateMeeting(mtg.id, { attendees: [...mtg.attendees, uid] }, { silent: true });
  }
  attendeeToAdd.value = '';
}

function addTemporaryAttendee(): void {
  const mtg = currentMeeting.value;
  const name = temporaryAttendeeName.value.trim();
  if (!mtg || !name) return;
  if (store.addTemporaryMeetingAttendee(mtg.id, name)) temporaryAttendeeName.value = '';
}

function handleRemoveAttendee(uid: string): void {
  const mtg = currentMeeting.value;
  if (!mtg) return;
  const next = mtg.attendees.filter((id) => id !== uid);
  if (next.length === 0) {
    store.pushToast('会议至少保留一位参会人', 'warn');
    return;
  }
  store.updateMeeting(mtg.id, { attendees: next }, { silent: true });
}

async function pickAudioOrDocFile(): Promise<void> {
  if (!window.desktop?.selectFiles) {
    store.pushToast('本地文件选择器仅在 Electron 桌面端可用，你也可以手动输入文件路径', 'info');
    return;
  }
  try {
    const picked = await window.desktop.selectFiles();
    if (picked.length > 0) {
      const first = picked[0];
      newAudioFile.value = first.absolutePath || first.name;
      newAudioMeta.value = {
        name: first.name,
        path: first.absolutePath || first.name,
        size: first.size,
      };
    }
  } catch {
    store.pushToast('选取文件失败，请重试', 'error');
  }
}

async function addMediaFilesToActiveMeeting(): Promise<void> {
  const activeMeeting = currentMeeting.value;
  if (!activeMeeting) return;
  if (!window.desktop?.selectFiles) {
    store.pushToast('本地录音 / 录屏视频选取与内嵌播放仅在 Electron 桌面端可用', 'info');
    return;
  }
  try {
    const picked = await window.desktop.selectFiles();
    if (picked.length === 0) return;
    for (const file of picked) {
      store.addMeetingMediaFile(activeMeeting.id, {
        name: file.name,
        kind: detectMediaKind(file.name),
        path: file.absolutePath || file.name,
        size: file.size,
      });
    }
  } catch {
    store.pushToast('选取录音或录屏文件失败，请重试', 'error');
  }
}

async function openMediaPath(pathStr: string): Promise<void> {
  if (!pathStr || pathStr === '暂未关联本地录音文件') return;
  if (window.desktop?.openLocalPath) {
    try {
      const errMsg = await window.desktop.openLocalPath(pathStr);
      if (errMsg) {
        store.pushToast(`无法打开该文件：${errMsg}`, 'error');
      }
    } catch {
      store.pushToast('调用系统默认应用打开失败，请检查文件是否存在', 'error');
    }
  } else {
    store.pushToast('用系统应用打开本地文件仅在 Electron 桌面端可用', 'info');
  }
}

async function revealAudioFile(pathStr: string): Promise<void> {
  if (!pathStr || pathStr === '暂未关联本地录音文件') return;
  if (window.desktop?.revealLocalPath) {
    try {
      await window.desktop.revealLocalPath(pathStr);
    } catch {
      store.pushToast('未能定位该本地路径', 'error');
    }
  } else {
    store.pushToast('本地路径定位仅在 Electron 桌面端可用', 'info');
  }
}

function submitCreateMeeting(): void {
  const title = newTitle.value.trim();
  if (!title) return;
  const trimmedAudio = newAudioFile.value.trim();
  if (trimmedAudio && !isAbsolutePath(trimmedAudio)) {
    store.pushToast('请填写本地文件的绝对路径、使用文件选择器，或留空', 'warn');
    return;
  }
  const datePart = newMeetingDate.value.trim() || store.currentDate;
  if (!isValidCalendarDate(datePart) || (newUntil.value && (!isValidCalendarDate(newUntil.value) || newUntil.value < datePart))) {
    store.pushToast('会议日期或重复结束日期无效', 'warn');
    return;
  }
  const timePart = newMeetingTime.value.trim();
  const meetingDateStr = timePart ? `${datePart} ${timePart}` : datePart;
  const created = store.createMeeting({
    projectId: newProjectId.value,
    title,
    date: meetingDateStr,
    location: newLocation.value,
    summary: newSummary.value,
    notes: newNotes.value,
    ...(newFrequency.value
      ? {
          recurrence: {
            frequency: newFrequency.value,
            ...(newUntil.value ? { until: newUntil.value } : {}),
            ...(newHolidayPolicy.value && newHolidayPolicy.value !== 'none' ? { holidayPolicy: newHolidayPolicy.value } : {}),
          },
        }
      : {}),
  });
  if (!created) return;
  if (newAudioMeta.value && newAudioMeta.value.path === trimmedAudio) {
    store.addMeetingMediaFile(created.id, {
      name: newAudioMeta.value.name,
      kind: detectMediaKind(newAudioMeta.value.name),
      path: newAudioMeta.value.path,
      size: newAudioMeta.value.size,
    });
  } else if (trimmedAudio && isAbsolutePath(trimmedAudio)) {
    store.addMeetingMediaFile(created.id, {
      name: baseFileName(trimmedAudio),
      kind: detectMediaKind(trimmedAudio),
      path: trimmedAudio,
    });
  }
  clearFormDraft(NEW_MEETING_DRAFT_KEY);
  resetCreateForm();
  showCreateForm.value = false;
}

function submitCandidate(): void {
  if (!currentMeeting.value) return;
  const text = candText.value.trim();
  if (!text) return;
  store.addMeetingCandidate(
    currentMeeting.value.id,
    candOwnerId.value || 'U-ME',
    text,
    candTargetItemId.value,
    candProjectId.value,
    candTargetItemId.value
      ? undefined
      : {
          itemType: candItemType.value,
          dueDate: candDueDate.value.trim(),
          parentId: candParentId.value || null,
          contractModuleId: candContractModuleId.value,
        }
  );
  candText.value = '';
  candTargetItemId.value = '';
  candDueDate.value = '';
  candParentId.value = '';
  candContractModuleId.value = '';
}

function onCandidateProjectChange(meetingId: string, candidateId: string, event: Event): void {
  const target = event.target as HTMLSelectElement | null;
  if (!target) return;
  store.updateMeetingCandidate(meetingId, candidateId, {
    projectId: target.value,
    parentId: null,
    contractModuleId: '',
  });
}

function onCandidateModeChange(meetingId: string, cand: MeetingCandidate, event: Event): void {
  const target = event.target as HTMLSelectElement | null;
  if (!target) return;
  const mode = target.value === 'append' ? 'append' : 'new';
  store.updateMeetingCandidate(meetingId, cand.id, {
    mode,
    targetItemId: mode === 'new' ? '' : cand.targetItemId,
  });
}

function onCandidateTypeChange(meetingId: string, candidateId: string, event: Event): void {
  const target = event.target as HTMLSelectElement | null;
  if (!target) return;
  const itemType: CanonicalWorkItemType = target.value === '需求' ? '需求' : '任务';
  store.updateMeetingCandidate(meetingId, candidateId, { itemType });
}

function onCandidateOwnerChange(meetingId: string, candidateId: string, event: Event): void {
  const target = event.target as HTMLSelectElement | null;
  if (!target || !target.value) return;
  store.updateMeetingCandidate(meetingId, candidateId, { ownerId: target.value });
}

function onCandidateDueDateChange(meetingId: string, candidateId: string, event: Event): void {
  const target = event.target as HTMLInputElement | null;
  if (!target) return;
  store.updateMeetingCandidate(meetingId, candidateId, { dueDate: target.value.trim() });
}

function onCandidateParentChange(meetingId: string, candidateId: string, event: Event): void {
  const target = event.target as HTMLSelectElement | null;
  if (!target) return;
  store.updateMeetingCandidate(meetingId, candidateId, { parentId: target.value || null });
}

function onCandidateContractModuleChange(meetingId: string, candidateId: string, event: Event): void {
  const target = event.target as HTMLSelectElement | null;
  if (!target) return;
  store.updateMeetingCandidate(meetingId, candidateId, { contractModuleId: target.value });
}

function onCandidateTargetItemChange(meetingId: string, candidateId: string, event: Event): void {
  const target = event.target as HTMLSelectElement | null;
  if (!target) return;
  store.updateMeetingCandidate(meetingId, candidateId, {
    mode: 'append',
    targetItemId: target.value,
  });
}
</script>

<template>
  <div>
    <!-- View Header -->
    <div class="view-header">
      <div>
        <div class="view-title-row">
          <h1 class="view-title">会议中心 · 录音、录屏、纪要与事项双向打通</h1>
          <span class="pill slate tabular">{{ scopedMeetings.length }} 场会议</span>
        </div>
        <p class="view-subtitle">
          会议中的每句话可直接关联已有事项（自动沉淀进该事项的历史）或转为新事项，支持本地录音与录屏视频直接内嵌播放。
        </p>
      </div>
      <div class="view-toolbar">
        <select
          v-model="selectedProjectFilter"
          class="mini-select"
          aria-label="按项目筛选会议"
        >
          <option value="ALL">全部会议</option>
          <option v-for="p in store.activeProjects" :key="p.id" :value="p.id">
            {{ p.name }}
          </option>
        </select>
        <SearchableSelect
          v-model="selectedWorkItemFilter"
          class="meeting-toolbar-item-filter"
          trigger-class="mini-select"
          aria-label="按需求或任务筛选会议"
          placeholder="全部需求 / 任务"
          search-placeholder="搜索需求或任务..."
          :empty-option="{ value: '', label: '全部需求 / 任务' }"
          :options="workItemFilterOptions"
        />
        <label v-if="selectedFilterItem?.type === '需求'" class="meeting-filter-children">
          <input v-model="includeFilteredItemChildren" type="checkbox" />包含子项
        </label>
        <button
          type="button"
          class="btn-primary"
          @click="toggleCreateForm"
        >
          <X v-if="showCreateForm" :size="13" />
          <Plus v-else :size="13" />
          <span>{{ showCreateForm ? '收起表单' : '新建会议' }}</span>
        </button>
      </div>
    </div>

    <!-- Production Inline Create Meeting Form -->
    <form v-if="showCreateForm" class="panel-card" @submit.prevent="submitCreateMeeting">
      <div class="panel-head">
        <span class="panel-title">新建会议（纪要和本地资料均可选）</span>
        <button type="button" class="text-btn" @click="requestCloseCreateForm">关闭</button>
      </div>
      <div class="panel-body padded meeting-form-body">
        <div class="form-grid-2">
          <div class="field-group">
            <label class="field-label" for="mtg-title">会议主题 *</label>
            <input
              id="mtg-title"
              v-model="newTitle"
              type="text"
              class="field-input"
              placeholder="例如：二期初验准备与遗留项评审会"
              required
            />
          </div>
          <div class="field-group">
            <label class="field-label" for="mtg-proj">归属项目</label>
            <select id="mtg-proj" v-model="newProjectId" class="field-select">
              <option value="">暂不指定项目</option>
              <option v-for="p in store.projects" :key="p.id" :value="p.id">
                {{ p.name }}
              </option>
            </select>
          </div>
        </div>

        <div class="form-grid-2">
          <div class="field-group">
            <label class="field-label" for="mtg-date">会议日期与时间</label>
            <div class="meeting-inline-row">
              <input
                id="mtg-date"
                v-model="newMeetingDate"
                type="date"
                class="field-input mono tabular meeting-flex-1"
                required
              />
              <input
                v-model="newMeetingTime"
                type="time"
                class="field-input mono tabular meeting-create-time"
                aria-label="会议时间（可选）"
                title="可选会议开始时间"
              />
            </div>
          </div>
          <div class="field-group">
            <label class="field-label" for="mtg-loc">会议地点 / 线上频道</label>
            <input
              id="mtg-loc"
              v-model="newLocation"
              type="text"
              class="field-input"
              placeholder="例如：主楼 1102 会议室 / 腾讯会议"
            />
          </div>
        </div>

        <div class="form-grid-2">
          <div class="field-group"><label class="field-label" for="mtg-frequency">重复频率</label>
            <select id="mtg-frequency" v-model="newFrequency" class="field-select">
              <option value="">不重复</option><option value="daily">每天</option><option value="weekly">每周</option><option value="monthly">每月</option>
            </select>
          </div>
          <div v-if="newFrequency" class="field-group"><label class="field-label" for="mtg-until">重复至（可选）</label>
            <input id="mtg-until" v-model="newUntil" type="date" class="field-input" :min="newMeetingDate" />
          </div>
          <div v-if="newFrequency" class="field-group"><label class="field-label" for="mtg-holiday-policy">节假日调整（如元旦/春节）</label>
            <select id="mtg-holiday-policy" v-model="newHolidayPolicy" class="field-select" @change="newHolidayPolicyTouched = true">
              <option v-for="(label, policy) in MEETING_HOLIDAY_POLICY_LABELS" :key="policy" :value="policy">{{ label }}</option>
            </select>
          </div>
        </div>

        <div class="field-group">
          <label class="field-label" for="mtg-summary">会议摘要（可选）</label>
          <MentionEditor id="mtg-summary" v-model="newSummary" class="field-textarea" :rows="2" placeholder="会前背景、议题或提醒..." />
        </div>

        <div class="field-group">
          <label class="field-label" for="mtg-audio">关联本地录音 / 录屏 / 文档路径（可选）</label>
          <div class="meeting-inline-row">
            <input
              id="mtg-audio"
              v-model="newAudioFile"
              type="text"
              class="field-input mono meeting-flex-1"
              placeholder="点击右侧按钮选取本地录音、录屏或附件..."
            />
            <button type="button" class="btn-secondary" @click="pickAudioOrDocFile">
              <FileAudio :size="13" />
              <span>选取本地文件</span>
            </button>
          </div>
        </div>

        <div class="field-group">
          <label class="field-label" for="mtg-notes">会议讨论要点（可选，每行一条纪要）</label>
          <MentionEditor
            id="mtg-notes"
            v-model="newNotes"
            rows="3"
            class="field-textarea"
            placeholder="输入会议核心决议、同步事项与讨论结论，按换行分段..."
          />
        </div>

        <div class="meeting-form-actions">
          <button type="button" class="btn-secondary" @click="requestCloseCreateForm">取消</button>
          <button type="submit" class="btn-primary" :disabled="!newTitle.trim()">
            保存会议
          </button>
        </div>
      </div>
    </form>

    <!-- Empty State -->
    <div v-if="scopedMeetings.length === 0" class="panel-card">
      <div class="panel-body padded meeting-empty-state">
        <div class="meeting-empty-title">
          {{ selectedWorkItemFilter ? '当前需求或任务暂无关联会议' : selectedProjectFilter === 'ALL' ? '尚无会议纪要记录' : '当前筛选项目下暂无会议记录' }}
        </div>
        <div class="meeting-empty-desc">
          记录项目周例会、评审会或甲方沟通会，可挂接本地录音/录屏视频直接内嵌播放，并将待确认待办一键写入事项台账。
        </div>
        <div class="meeting-empty-actions">
          <button
            v-if="selectedWorkItemFilter"
            type="button"
            class="btn-secondary"
            @click="selectedWorkItemFilter = ''"
          >
            清除需求 / 任务筛选
          </button>
          <button
            v-if="selectedProjectFilter !== 'ALL'"
            type="button"
            class="btn-secondary"
            @click="selectedProjectFilter = 'ALL'"
          >
            查看全部会议
          </button>
          <button type="button" class="btn-primary" @click="openCreateForm">
            <Plus :size="13" />
            <span>新建会议</span>
          </button>
        </div>
      </div>
    </div>

    <!-- Split Meeting Workspace -->
    <div v-else class="meeting-layout" :class="{ 'inspector-open': Boolean(store.inspector) }">
      <!-- Left: Meeting List Card -->
      <div class="meeting-list-card">
        <div class="panel-head">
          <span class="panel-title">会议列表 ({{ visibleMeetings.length }}<template v-if="visibleMeetings.length !== scopedMeetings.length">/{{ scopedMeetings.length }}</template>)</span>
        </div>
        <div class="meeting-list-search">
          <Search :size="13" />
          <input
            v-model="meetingSearchQuery"
            type="search"
            class="mini-input meeting-list-search-input"
            aria-label="搜索会议列表"
            placeholder="搜索会议标题、日期、地点..."
          />
        </div>
        <div v-if="visibleMeetings.length === 0" class="meeting-list-empty">
          <div>没有匹配的会议，请调整搜索关键词</div>
          <button
            v-if="meetingSearchQuery.trim()"
            type="button"
            class="text-btn"
            @click="meetingSearchQuery = ''"
          >
            清空搜索
          </button>
        </div>
        <div
          v-for="m in visibleMeetings"
          :key="m.id"
          class="meeting-list-item"
          :class="{ active: currentMeeting?.id === m.id }"
          @click="selectMeeting(m.id)"
        >
          <div class="meeting-list-title">
            <span>{{ m.title }}</span>
            <span v-if="m.cancelledOccurrence" class="pill warn">已取消</span>
            <span v-else-if="m.cancelledSeries" class="pill warn">已停止</span>
            <button
              v-if="m.cancelledSeries && m.recurrence && !m.seriesId"
              type="button"
              class="text-btn"
              title="恢复该周期会议系列"
              @click.stop="store.restoreMeetingSeries(m.id)"
            >
              恢复系列
            </button>
          </div>
          <div class="meeting-list-meta">
            <span class="meeting-list-sub">
              {{ m.date.slice(0, 10) }} · {{ store.getProject(m.projectId)?.name || '未归属项目' }}
            </span>
            <span v-if="unresolvedCount(m) > 0" class="pill warn tabular">
              {{ unresolvedCount(m) }} 项未关闭
            </span>
            <span v-else-if="m.candidates.some((entry) => entry.confirmed || entry.targetItemId || !deletedCandidateItemTitle(entry))" class="pill ok">待办已全部关闭</span>
            <span v-else-if="m.candidates.length" class="pill slate">原关联事项已删除</span>
            <span v-else class="pill slate">暂无待办</span>
          </div>
        </div>
      </div>

      <!-- Right: Active Meeting Detail Workspace -->
      <div v-if="currentMeeting" class="meeting-detail-col">
        <div class="panel-card meeting-card-flush">
          <div class="panel-head">
            <div>
              <div class="meeting-detail-title">{{ currentMeeting.title }} <span v-if="currentMeeting.cancelledOccurrence" class="pill warn">已取消，本次记录已保留</span><span v-else-if="currentMeeting.cancelledSeries || (currentMeeting.seriesId && store.meetings.find((m) => m.id === currentMeeting?.seriesId)?.cancelledSeries)" class="pill warn">系列已停止，历史已保留</span></div>
              <div class="meeting-detail-meta">
                <template v-if="editingDateMeetingId === currentMeeting.id">
                  <input
                    v-model="editMeetingDateDraft"
                    type="date"
                    class="mini-input mono tabular meeting-resched-date"
                    aria-label="修改实际会议日期"
                  />
                  <input
                    v-model="editMeetingTimeDraft"
                    type="time"
                    class="mini-input mono tabular meeting-resched-time"
                    aria-label="修改实际会议时间"
                  />
                  <button
                    type="button"
                    class="btn-primary btn-sm"
                    @click="saveEditMeetingDate(currentMeeting.id)"
                  >
                    保存
                  </button>
                  <button
                    type="button"
                    class="btn-ghost btn-sm"
                    @click="editingDateMeetingId = null"
                  >
                    取消
                  </button>
                </template>
                <template v-else>
                  <span
                    class="tabular meeting-date-trigger"
                    title="点击修改实际会议日期（不影响记录创建时间）"
                    @click="startEditMeetingDate(currentMeeting)"
                  >
                    {{ currentMeeting.date }}
                  </span>
                  <span
                    v-if="currentMeeting.createdAt && currentMeeting.createdAt !== currentMeeting.date"
                    class="meeting-created-at"
                  >
                    (录入于 {{ currentMeeting.createdAt }})
                  </span>
                </template>
                <span>· {{ currentMeeting.location }} · 主项目：</span>
                <strong>{{ store.getProject(currentMeeting.projectId)?.name || '未归属项目' }}</strong>
                <template v-if="currentMeeting.relatedProjectIds.length > 0">
                  · 关联：
                  <span
                    v-for="pid in currentMeeting.relatedProjectIds"
                    :key="pid"
                    class="pill slate pill-square meeting-related-pill"
                  >
                    {{ store.getProject(pid)?.name || pid }}
                  </span>
                </template>
              </div>
            </div>
            <div class="meeting-head-actions">
              <button
                v-if="editMetadataId !== currentMeeting.id"
                type="button"
                class="btn-secondary"
                @click="startEditMetadata(currentMeeting)"
              >编辑{{ currentMeeting.seriesId ? '本次' : currentMeeting.recurrence ? '系列' : '会议' }}</button>
              <button v-if="currentMeeting.seriesId && store.meetings.some((m) => m.id === currentMeeting?.seriesId)"
                type="button" class="btn-secondary" @click="store.openMeeting(currentMeeting.seriesId)">查看 / 修改系列</button>
              <button v-if="currentMeeting.cancelledOccurrence && currentMeeting.seriesId && currentMeeting.occurrenceDate"
                type="button" class="btn-secondary" @click="store.openMeetingOccurrence(currentMeeting.seriesId, currentMeeting.occurrenceDate, currentMeeting.date.slice(0, 10))">恢复本次会议</button>
              <button
                v-if="(currentMeeting.cancelledSeries && currentMeeting.recurrence && !currentMeeting.seriesId) || (currentMeeting.seriesId && store.meetings.find((m) => m.id === currentMeeting?.seriesId)?.cancelledSeries)"
                type="button"
                class="btn-secondary"
                @click="store.restoreMeetingSeries(currentMeeting.seriesId || currentMeeting.id)"
              >恢复周期系列</button>
              <button
                type="button"
                class="btn-secondary"
                @click="addMediaFilesToActiveMeeting"
              >
                <Video :size="13" />
                <span>添加录音 / 录屏视频</span>
              </button>
              <button
                v-if="(currentMeeting.seriesId && currentMeeting.occurrenceDate) || (!currentMeeting.cancelledOccurrence && !currentMeeting.cancelledSeries)"
                type="button"
                class="btn-ghost meeting-delete-btn"
                title="删除当前会议"
                aria-label="删除当前会议"
                @click="confirmDeleteMeeting(currentMeeting)"
              >
                <Trash2 :size="13" />
                <span>删除会议</span>
              </button>
            </div>
          </div>

          <form v-if="editMetadataId === currentMeeting.id" class="panel-body padded meeting-edit-meta-form" @submit.prevent="saveMetadata(currentMeeting)">
            <input v-model="editTitle" class="mini-input meeting-edit-meta-input" aria-label="编辑会议主题" required />
            <input v-model="editLocation" class="mini-input meeting-edit-meta-input" aria-label="编辑会议地点" placeholder="地点" />
            <MentionEditor v-model="editSummary" class="mini-input meeting-edit-meta-summary" aria-label="编辑会议摘要" placeholder="会前背景、议题或提醒（可选）" :rows="2" />
            <template v-if="!currentMeeting.seriesId">
              <select v-model="editFrequency" class="mini-select meeting-edit-meta-freq" aria-label="编辑重复频率">
                <option value="">不重复</option><option value="daily">每天</option><option value="weekly">每周</option><option value="monthly">每月</option>
              </select>
              <input v-if="editFrequency" v-model="editUntil" type="date" class="mini-input meeting-edit-meta-until" aria-label="编辑重复结束日期" :min="currentMeeting.date.slice(0, 10)" />
              <select v-if="editFrequency" v-model="editHolidayPolicy" class="mini-select meeting-edit-meta-policy" aria-label="编辑节假日调整策略">
                <option v-for="(label, policy) in MEETING_HOLIDAY_POLICY_LABELS" :key="policy" :value="policy">{{ label }}</option>
              </select>
            </template>
            <button type="submit" class="btn-primary">保存</button><button type="button" class="btn-secondary" @click="cancelMetadata">取消</button>
          </form>

          <div class="panel-body padded meeting-detail-body">
            <div v-if="currentMeeting.summary" class="meeting-feature-hint meeting-summary-block"><strong>会议摘要：</strong><MentionText :text="currentMeeting.summary" /></div>
            <!-- Embedded Audio & Screen-Recording Video Player Section -->
            <div>
              <div class="section-block-title">
                <span>🎬 录音与录屏视频内嵌播放区（本地直读，不复制原文件）</span>
                <span class="pill slate tabular">{{ activeMediaList.length }} 份媒体</span>
              </div>

              <div v-if="activeMediaList.length > 0">
                <div
                  v-for="m in activeMediaList"
                  :key="m.id"
                  class="media-player-card"
                >
                  <div class="media-card-head">
                    <div class="media-card-info">
                      <Video
                        v-if="m.kind === 'video'"
                        :size="15"
                        class="media-icon-video"
                      />
                      <Volume2
                        v-else-if="m.kind === 'audio'"
                        :size="15"
                        class="media-icon-audio"
                      />
                      <FileText
                        v-else
                        :size="15"
                        class="media-icon-doc"
                      />
                      <span
                        class="mono media-card-name"
                        :title="m.path"
                      >
                        {{ m.name }}
                      </span>
                      <span class="pill" :class="mediaKindTone(m.kind)">
                        {{ mediaKindLabel(m.kind) }}
                      </span>
                      <span
                        v-if="m.size"
                        class="tabular media-card-size"
                      >
                        {{ m.size }}
                      </span>
                    </div>

                    <div class="row-icon-actions">
                      <button
                        v-if="m.path"
                        type="button"
                        class="row-icon-btn"
                        title="用系统默认应用打开"
                        aria-label="系统打开"
                        @click="openMediaPath(m.path)"
                      >
                        <ExternalLink :size="13" />
                      </button>
                      <button
                        v-if="m.path"
                        type="button"
                        class="row-icon-btn"
                        title="在文件夹中定位"
                        aria-label="定位文件"
                        @click="revealAudioFile(m.path)"
                      >
                        <FolderSearch :size="13" />
                      </button>
                      <button
                        type="button"
                        class="row-icon-btn danger"
                        title="移除关联（不删除本地原文件）"
                        aria-label="移除媒体关联"
                        @click="store.removeMeetingMediaFile(currentMeeting.id, m.id)"
                      >
                        <X :size="13" />
                      </button>
                    </div>
                  </div>

                  <video
                    v-if="m.kind === 'video' && m.path"
                    controls
                    preload="metadata"
                    :src="mediaSrc(m.path)"
                  />
                  <audio
                    v-else-if="m.kind === 'audio' && m.path"
                    controls
                    preload="metadata"
                    :src="mediaSrc(m.path)"
                  />
                  <div
                    v-else
                    class="media-doc-path-row"
                  >
                    <span
                      class="mono media-doc-path"
                      :title="m.path"
                    >
                      {{ m.path || '示例文件，尚未关联本地路径' }}
                    </span>
                    <button
                      v-if="m.path"
                      type="button"
                      class="text-btn"
                      @click="openMediaPath(m.path)"
                    >
                      系统打开
                    </button>
                  </div>
                </div>
              </div>

              <div
                v-else
                class="audio-bar"
              >
                <div class="audio-bar-lead">
                  <FileAudio :size="15" class="audio-bar-icon" />
                  <span class="audio-bar-hint">
                    暂未关联本地录音或录屏视频（支持 mp4 / mov / webm / m4a / mp3 / wav 直接内嵌播放）
                  </span>
                </div>
                <button
                  type="button"
                  class="btn-secondary btn-sm"
                  @click="addMediaFilesToActiveMeeting"
                >
                  <Video :size="12" />
                  <span>添加录音 / 录屏视频</span>
                </button>
              </div>
            </div>

            <!-- Attendees -->
            <div class="meeting-attendees-bar">
              <span class="meeting-attendees-label">参会与提及人员：</span>
              <span
                v-for="uid in currentMeeting.attendees"
                :key="uid"
                class="mention-tag meeting-attendee-tag"
                :title="store.getPerson(uid).archived ? '已停用成员（历史保留）' : '点击查看人员详情'"
              >
                <span @click="store.openInspector('person', uid)">
                  @{{ store.getPerson(uid).name }}{{ store.getPerson(uid).temporary ? ' · 临时' : '' }}
                </span>
                <button
                  v-if="currentMeeting.attendees.length > 1"
                  type="button"
                  title="移除参会人"
                  aria-label="移除参会人"
                  class="meeting-attendee-remove"
                  @click.stop="handleRemoveAttendee(uid)"
                >
                  ×
                </button>
              </span>
              <select
                v-if="availableAttendeeInternal.length > 0 || availableAttendeeExternal.length > 0"
                v-model="attendeeToAdd"
                class="mini-select meeting-attendee-select"
                aria-label="新增参会人"
                @change="handleAddAttendee"
              >
                <option value="">+ 新增参会人...</option>
                <optgroup v-if="availableAttendeeInternal.length > 0" label="活跃项目成员">
                  <option v-for="p in availableAttendeeInternal" :key="p.id" :value="p.id">
                    @{{ p.name }}
                  </option>
                </optgroup>
                <optgroup v-if="availableAttendeeExternal.length > 0" label="外部协作人员">
                  <option v-for="p in availableAttendeeExternal" :key="p.id" :value="p.id">
                    @{{ p.name }}
                  </option>
                </optgroup>
              </select>
              <input v-model="temporaryAttendeeName" class="mini-input meeting-temp-attendee-input" placeholder="姓名后按 Enter" aria-label="临时参会人姓名" @keydown.enter.prevent="addTemporaryAttendee" />
              <button type="button" class="text-btn" :disabled="!temporaryAttendeeName.trim()" @click="addTemporaryAttendee">加入会议</button>
            </div>

            <details v-if="meetingDraftRecoveries.length" class="meeting-recoveries" aria-label="保留的会议冲突草稿">
              <summary>已保留 {{ meetingDraftRecoveries.length }} 份编号冲突前的会议草稿，点击查看</summary>
              <p>这些内容与当前表单分开保存，可复制后自行整理。</p>
              <div v-for="entry in meetingDraftRecoveries" :key="entry.id" class="meeting-recovery-entry">
                <strong>{{ entry.kind === 'meeting-transcript' ? '转写草稿' : entry.kind === 'meeting-notes' ? '纪要草稿' : entry.kind === 'meeting-metadata' ? '会议资料草稿' : '其他草稿' }} · 原会议编号 {{ entry.originalItemId }}</strong>
                <pre>{{ meetingRecoveryText(entry) }}</pre>
              </div>
            </details>

            <section class="section-block meeting-associated-items" aria-label="本会议关联需求与任务">
              <div class="section-block-title">关联需求 / 任务（{{ currentMeetingItems.length }}）</div>
              <div v-if="!currentMeetingItems.length" class="meeting-muted-text">暂无关联，可直接选择需求或任务。</div>
              <div v-for="item in currentMeetingItems" :key="item.id" class="meeting-associated-row">
                <button type="button" class="text-btn" @click="store.openInspector('item', item.id)">{{ item.type }} · {{ item.title }}</button>
                <span class="meeting-muted-text">{{ meetingItemLinkLabels(item.id).join('、') }}</span>
                <button v-if="meetingItemLinkLabels(item.id).includes('手工关联')" type="button" class="text-btn"
                  :aria-label="`解除 ${item.title} 的手工会议关联`" title="仅解除手工关联，保留会议行动和原文来源"
                  @click="unlinkManualMeetingItem(item.id)">解除手工关联</button>
              </div>
              <div class="meeting-associated-picker">
                <SearchableSelect
                  v-model="meetingItemToLink"
                  class="meeting-associated-select"
                  trigger-class="mini-select"
                  aria-label="选择关联需求或任务"
                  placeholder="选择需求 / 任务"
                  search-placeholder="搜索需求或任务..."
                  :empty-option="{ value: '', label: '选择需求 / 任务' }"
                  :options="availableMeetingItemOptions"
                />
                <button type="button" class="btn-secondary meeting-mini-btn" :disabled="!meetingItemToLink" @click="linkMeetingItem">关联</button>
              </div>
            </section>

            <div class="meeting-detail-tabs" role="tablist" aria-label="会议内容">
              <button
                v-for="tab in meetingDetailTabs"
                :id="`meeting-tab-${tab.key}`"
                :key="tab.key"
                type="button"
                class="meeting-detail-tab"
                :class="{ active: activeMeetingDetailTab === tab.key }"
                role="tab"
                :aria-selected="activeMeetingDetailTab === tab.key"
                :aria-controls="`meeting-panel-${tab.key}`"
                :tabindex="activeMeetingDetailTab === tab.key ? 0 : -1"
                @click="selectMeetingDetailTab(tab.key)"
                @keydown="handleMeetingTabKey($event, tab.key)"
              >
                {{ tab.label }}
              </button>
            </div>

            <!-- Reserved AI Voice Transcription & Manual Transcript Editor Section -->
            <div
              id="meeting-panel-transcript"
              v-show="activeMeetingDetailTab === 'transcript'"
              class="section-block meeting-transcript-panel"
              role="tabpanel"
              aria-labelledby="meeting-tab-transcript"
            >
              <div class="section-block-title meeting-block-head-tight">
                <span>会议转写</span>
                <div class="meeting-block-actions">
                  <span
                    class="meeting-transcript-status"
                    :class="{ 'is-warn': transcriptDirty || transcriptSaveFailed }"
                  >
                    {{ transcriptConflict ? '● 本地草稿待核对' : transcriptDirty ? '● 未保存（失焦自动保存）' : transcriptSaving ? '正在保存（草稿已暂存）' : transcriptSaveFailed ? '保存失败，草稿已保留' : '✓ 失焦自动持久化' }}
                  </span>
                  <button
                    type="button"
                    class="btn-secondary meeting-mini-btn"
                    :disabled="(!transcriptDirty && !transcriptSaveFailed) || transcriptSaving"
                    @click="saveTranscriptDraft"
                  >
                    <Check :size="12" />
                    <span>保存逐字稿</span>
                  </button>
                  <span class="pill slate">自动转写暂未开放</span>
                  <button
                    type="button"
                    class="btn-secondary meeting-mini-btn meeting-disabled-btn"
                    disabled
                    title="自动转写功能暂未开放"
                  >
                    自动转写（暂未开放）
                  </button>
                </div>
              </div>
              <div v-if="transcriptConflict" class="meeting-transcript-conflict" role="alert">
                <strong>转写内容已变化，本地草稿已保留。</strong>
                <span>请核对最新内容；点击“保存逐字稿”后可确认是否覆盖。</span>
                <details>
                  <summary>查看最新转写</summary>
                  <pre>{{ displayMentionText(currentMeeting.transcriptSnippet || '（暂无内容）', store.people) }}</pre>
                </details>
              </div>
              <MentionEditor
                v-model="transcriptDraft"
                rows="4"
                class="field-textarea mono meeting-transcript-editor"
                placeholder="在这里手工粘贴或编辑会议录音逐字稿..."
                aria-label="会议逐字稿手工编辑与 AI 转写预留区"
                @input="onTranscriptInput"
                @change="autoSaveTranscriptDraft"
                @blur="autoSaveTranscriptDraft"
              />
              <div class="meeting-transcript-foot">
                <span>支持在此直接补充或修正逐字稿文本，作为后续结构化纪要与待办提取的原始依据。</span>
                <span class="mono tabular">{{ transcriptDraft.length }} 字</span>
              </div>
            </div>

            <div
              id="meeting-panel-summary"
              v-show="activeMeetingDetailTab === 'summary'"
              role="tabpanel"
              aria-labelledby="meeting-tab-summary"
              class="meeting-summary-tab-panel"
            >
            <div class="meeting-muted-text">AI 自动生成暂未开放，可手工编辑会议纪要。</div>
            <!-- Candidate Action Items Block (AI / Manual Confirmation Queue) -->
            <div class="section-block meeting-candidates-block">
              <div class="section-block-title meeting-candidates-title">
                <span>
                  ✦ 会议待确认与未关闭待办（共 {{ currentMeeting.candidates.length }} 项 · {{ unresolvedCount(currentMeeting) }} 项未关闭）
                </span>
              </div>

              <div
                v-if="currentMeeting.candidates.length > 0"
                class="meeting-candidates-list"
              >
                <div
                  v-for="cand in currentMeeting.candidates"
                  :key="cand.id"
                  class="meeting-candidate-card"
                >
                  <div class="meeting-candidate-top">
                    <div class="meeting-candidate-main">
                      <div class="meeting-candidate-text"><MentionText :text="cand.text" /></div>
                      <div class="meeting-candidate-meta">
                        <span
                          class="mention-tag"
                          @click="store.openInspector('person', cand.ownerId)"
                        >
                          @{{ store.getPerson(cand.ownerId).name }}
                        </span>
                        <span class="pill slate pill-square">
                          {{ store.getProject(resolvedCandidateProjectId(cand))?.name || '未指定项目' }}
                        </span>
                        <template v-if="cand.confirmed && cand.targetItemId">
                          <template v-if="getLinkedWorkItem(cand.targetItemId)">
                            <span
                              class="meeting-linked-item-wrap"
                              title="点击一键打开关联需求/任务详情检查器"
                              @click="store.openInspector('item', cand.targetItemId)"
                            >
                              <span class="item-ref-tag">#{{ getLinkedWorkItem(cand.targetItemId)!.id }}</span>
                              <span
                                class="pill pill-square"
                                :class="getLinkedWorkItem(cand.targetItemId)!.type === '需求' ? 'violet' : 'accent'"
                              >
                                {{ getLinkedWorkItem(cand.targetItemId)!.type }}
                              </span>
                              <span
                                class="pill"
                                :class="getLinkedWorkItem(cand.targetItemId)!.recurrence ? 'accent' : pillTone(store.getStatusMeta(getLinkedWorkItem(cand.targetItemId)!.status).tone)"
                              >
                                {{ getLinkedWorkItem(cand.targetItemId)!.recurrence ? (isRecurringTaskEnded(getLinkedWorkItem(cand.targetItemId)!.recurrence!, store.currentDate) ? '周期已结束' : '周期任务进行中') : getLinkedWorkItem(cand.targetItemId)!.status }}
                              </span>
                              <span
                                v-if="getLinkedWorkItem(cand.targetItemId)!.dueDate"
                                class="pill slate mono tabular"
                              >
                                截止 {{ getLinkedWorkItem(cand.targetItemId)!.dueDate }}
                              </span>
                              <span v-else class="pill slate">未设截止</span>
                            </span>
                          </template>
                          <template v-else>
                            <span class="item-ref-tag">#{{ cand.targetItemId }}</span>
                            <span class="pill warn" title="关联事项不存在，请核对会议待办">
                              关联事项缺失
                            </span>
                          </template>
                        </template>
                        <span v-else-if="cand.confirmed" class="pill warn">未绑定工作项</span>
                        <span
                          v-if="!cand.confirmed && !cand.targetItemId && deletedCandidateItemTitle(cand)"
                          class="pill warn"
                        >
                          原关联事项已删除：{{ deletedCandidateItemTitle(cand) }}
                        </span>
                      </div>
                    </div>

                    <div class="meeting-candidate-cta">
                      <button
                        v-if="cand.confirmed && cand.targetItemId && getLinkedWorkItem(cand.targetItemId)"
                        type="button"
                        class="btn-secondary meeting-mini-btn"
                        @click="store.openInspector('item', cand.targetItemId)"
                      >
                        打开详情
                      </button>
                      <button
                        v-else-if="!cand.confirmed && deletedCandidateItemTitle(cand) && !store.isDeletedMeetingCandidateBeingHandled(currentMeeting.id, cand.id)"
                        type="button"
                        class="btn-secondary meeting-mini-btn"
                        @click="store.resumeDeletedMeetingCandidate(currentMeeting.id, cand.id)"
                      >
                        重新处理
                      </button>
                      <button
                        v-else-if="!cand.confirmed"
                        type="button"
                        class="btn-primary meeting-mini-btn"
                        :disabled="cand.mode === 'append' && !cand.targetItemId"
                        @click="
                          store.confirmMeetingCandidate(
                            currentMeeting.id,
                            cand.id,
                            resolvedCandidateProjectId(cand)
                          )
                        "
                      >
                        {{
                          cand.mode === 'append'
                            ? '确认追加推进'
                            : cand.itemType === '需求'
                              ? '确认生成需求'
                              : '确认生成任务'
                        }}
                      </button>
                      <button
                        type="button"
                        class="btn-secondary meeting-mini-btn"
                        aria-label="删除待办"
                        title="删除待办，保留关联事项"
                        @click="confirmDeleteCandidate(currentMeeting, cand)"
                      >
                        <Trash2 :size="13" /> 删除
                      </button>
                    </div>
                  </div>

                  <!-- Pre-Confirmation Attribute Configuration -->
                  <div
                    v-if="!cand.confirmed && (!deletedCandidateItemTitle(cand) || store.isDeletedMeetingCandidateBeingHandled(currentMeeting.id, cand.id))"
                    class="meeting-cand-config-row"
                  >
                    <select
                      :value="cand.mode"
                      class="mini-select meeting-cand-ctrl"
                      aria-label="处理方式"
                      @change="onCandidateModeChange(currentMeeting.id, cand, $event)"
                    >
                      <option value="new">新建工作项</option>
                      <option value="append">关联已有需求/任务</option>
                    </select>

                    <select
                      v-if="cand.mode !== 'append'"
                      :value="cand.itemType === '需求' ? '需求' : '任务'"
                      class="mini-select meeting-cand-ctrl"
                      aria-label="生成类型"
                      @change="onCandidateTypeChange(currentMeeting.id, cand.id, $event)"
                    >
                      <option value="任务">类型：任务</option>
                      <option value="需求">类型：需求</option>
                    </select>

                    <select
                      :value="cand.ownerId"
                      class="mini-select meeting-cand-ctrl meeting-cand-owner"
                      aria-label="选择待办责任人"
                      @change="onCandidateOwnerChange(currentMeeting.id, cand.id, $event)"
                    >
                      <option
                        v-if="cand.ownerId && store.getPerson(cand.ownerId).archived"
                        :value="cand.ownerId"
                        disabled
                      >
                        @{{ store.getPerson(cand.ownerId).name }}（已停用）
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

                    <template v-if="cand.mode === 'append'">
                      <SearchableSelect
                        :model-value="cand.targetItemId || ''"
                        class="meeting-cand-target"
                        trigger-class="mini-select meeting-cand-ctrl"
                        aria-label="选择要追加推进的已有需求或任务"
                        placeholder="请选择已有需求 / 任务..."
                        search-placeholder="搜索已有需求或任务..."
                        :empty-option="{ value: '', label: '请选择已有需求 / 任务...' }"
                        :options="workItemSelectOptionsForProject(resolvedCandidateProjectId(cand))"
                        @change="onCandidateTargetItemChange(currentMeeting.id, cand.id, $event)"
                      />
                    </template>
                    <template v-else>
                      <select
                        :value="resolvedCandidateProjectId(cand)"
                        class="mini-select meeting-cand-ctrl meeting-cand-project"
                        aria-label="选择候选待办归属项目"
                        @change="onCandidateProjectChange(currentMeeting.id, cand.id, $event)"
                      >
                        <option value="">未指定项目</option>
                        <option v-for="p in store.activeProjects" :key="p.id" :value="p.id">
                          {{ p.name }}
                        </option>
                        <option
                          v-if="
                            resolvedCandidateProjectId(cand) &&
                            store.getProject(resolvedCandidateProjectId(cand))?.archived
                          "
                          :value="resolvedCandidateProjectId(cand)"
                        >
                          {{ store.getProject(resolvedCandidateProjectId(cand))?.name }}（已归档）
                        </option>
                      </select>

                      <input
                        type="date"
                        class="mini-input mono tabular meeting-cand-ctrl meeting-cand-due"
                        :value="cand.dueDate || ''"
                        title="截止日期（可空）"
                        aria-label="待办截止日期"
                        @change="onCandidateDueDateChange(currentMeeting.id, cand.id, $event)"
                      />

                      <SearchableSelect
                        :model-value="cand.parentId || ''"
                        class="meeting-cand-parent"
                        trigger-class="mini-select meeting-cand-ctrl"
                        aria-label="所属上级需求（可选）"
                        placeholder="上级需求：无"
                        search-placeholder="搜索上级需求..."
                        :empty-option="{ value: '', label: '上级需求：无' }"
                        :options="parentSelectOptionsForProject(resolvedCandidateProjectId(cand))"
                        @change="onCandidateParentChange(currentMeeting.id, cand.id, $event)"
                      />

                      <SearchableSelect
                        :model-value="cand.contractModuleId || ''"
                        class="meeting-cand-module"
                        trigger-class="mini-select meeting-cand-ctrl"
                        aria-label="合同功能模块（可选）"
                        placeholder="合同模块：不挂载"
                        search-placeholder="搜索合同或模块..."
                        :empty-option="{ value: '', label: '合同模块：不挂载' }"
                        :groups="contractModuleSelectGroupsForProject(resolvedCandidateProjectId(cand))"
                        @change="onCandidateContractModuleChange(currentMeeting.id, cand.id, $event)"
                      />
                    </template>
                  </div>
                </div>
              </div>
              <div
                v-else
                class="meeting-cand-empty"
              >
                当前会议暂无待确认待办，可在下方快速录入并指派责任人。
              </div>

              <!-- Inline Add Action Item Bar -->
              <form class="progress-composer" @submit.prevent="submitCandidate">
                <MentionEditor
                  v-model="candText"
                  placeholder="快速添加一条会议待确认待办（支持 @人员，确认后自动生成任务或追加至已有事项）..."
                  @keydown.meta.enter.prevent="submitCandidate"
                  @keydown.ctrl.enter.prevent="submitCandidate"
                />
                <div class="meeting-composer-foot">
                  <div class="meeting-composer-controls">
                    <SearchableSelect
                      v-model="candTargetItemId"
                      class="meeting-composer-target"
                      trigger-class="mini-select"
                      aria-label="关联已有事项"
                      placeholder="确认后：生成新工作项"
                      search-placeholder="搜索已有需求或任务..."
                      :empty-option="{ value: '', label: '确认后：生成新工作项' }"
                      :options="workItemSelectOptionsForProject(candProjectId, '追加至 ')"
                    />
                    <select
                      v-if="!candTargetItemId"
                      v-model="candItemType"
                      class="mini-select"
                      aria-label="待办工作项类型"
                    >
                      <option value="任务">类型：任务</option>
                      <option value="需求">类型：需求</option>
                    </select>
                    <select
                      v-if="!candTargetItemId"
                      v-model="candProjectId"
                      class="mini-select meeting-composer-project"
                      aria-label="待办归属项目"
                    >
                      <option value="">未指定项目</option>
                      <option v-for="p in store.activeProjects" :key="p.id" :value="p.id">
                        项目：{{ p.name }}
                      </option>
                      <option
                        v-if="candProjectId && store.getProject(candProjectId)?.archived"
                        :value="candProjectId"
                      >
                        项目：{{ store.getProject(candProjectId)?.name }}（已归档）
                      </option>
                    </select>
                    <select v-model="candOwnerId" class="mini-select meeting-composer-owner" aria-label="待办责任人">
                      <optgroup v-if="store.internalActivePeople.length > 0" label="活跃项目成员">
                        <option v-for="person in store.internalActivePeople" :key="person.id" :value="person.id">
                          @{{ person.name }}
                        </option>
                      </optgroup>
                      <optgroup v-if="externalActivePeople.length > 0" label="外部协作人员">
                        <option v-for="person in externalActivePeople" :key="person.id" :value="person.id">
                          @{{ person.name }}
                        </option>
                      </optgroup>
                    </select>
                    <input
                      v-if="!candTargetItemId"
                      v-model="candDueDate"
                      type="date"
                      class="mini-input mono tabular meeting-composer-due"
                      title="截止日期（可空）"
                      aria-label="新待办截止日期"
                    />
                    <SearchableSelect
                      v-if="!candTargetItemId"
                      v-model="candParentId"
                      class="meeting-composer-parent"
                      trigger-class="mini-select"
                      aria-label="新待办上级需求"
                      placeholder="上级需求：无"
                      search-placeholder="搜索上级需求..."
                      :empty-option="{ value: '', label: '上级需求：无' }"
                      :options="parentSelectOptionsForProject(candProjectId)"
                    />
                    <SearchableSelect
                      v-if="!candTargetItemId"
                      v-model="candContractModuleId"
                      class="meeting-composer-module"
                      trigger-class="mini-select"
                      aria-label="新待办合同模块"
                      placeholder="合同模块：不挂载"
                      search-placeholder="搜索合同或模块..."
                      :empty-option="{ value: '', label: '合同模块：不挂载' }"
                      :groups="contractModuleSelectGroupsForProject(candProjectId)"
                    />
                  </div>
                  <button
                    type="submit"
                    class="btn-primary"
                    :disabled="!candText.trim()"
                  >
                    <Plus :size="12" />
                    <span>添加待办</span>
                  </button>
                </div>
              </form>
            </div>

            <!-- Structured Online Minutes -->
            <div>
              <div class="section-block-title meeting-notes-head">
                <span>📝 结构化会议纪要（支持 @人员 关联任务参与人）</span>
                <div class="meeting-notes-actions">
                  <button
                    v-if="!editingNotes"
                    type="button"
                    class="btn-secondary meeting-mini-btn"
                    @click="startEditNotes"
                  >
                    <Pencil :size="12" />
                    <span>编辑纪要</span>
                  </button>
                  <template v-else>
                    <button
                      type="button"
                      class="btn-ghost meeting-mini-btn"
                      @click="cancelEditNotes"
                    >
                      取消
                    </button>
                    <button
                      type="button"
                      class="btn-primary meeting-mini-btn"
                      @click="saveNotesDraft()"
                    >
                      <Check :size="12" />
                      <span>保存纪要</span>
                    </button>
                  </template>
                </div>
              </div>

              <div v-if="editingNotes" class="meeting-notes-editor-wrap">
                <div v-if="notesConflict" class="meeting-transcript-conflict" role="alert">
                  <strong>会议纪要已变化，本地草稿已保留。</strong>
                  <details>
                    <summary>查看最新纪要</summary>
                    <pre>{{ getMeetingBaselineNotesText(currentMeeting) || '（暂无内容）' }}</pre>
                  </details>
                </div>
                <div
                  v-if="hasRestoredNotesDraft"
                  class="meeting-notes-draft-banner"
                >
                  <span>已恢复上次未保存的纪要草稿</span>
                  <button
                    type="button"
                    class="text-btn meeting-notes-discard-btn"
                    @click="discardNotesDraft"
                  >
                    放弃草稿还原原文
                  </button>
                </div>
                <MentionEditor
                  v-model="notesDraft"
                  rows="5"
                  class="field-textarea meeting-notes-textarea"
                  placeholder="每行一条会议纪要，支持输入 @姓名..."
                />
              </div>
              <div v-else class="meeting-notes-list">
                <div
                  v-for="(line, idx) in currentMeeting.notesHtml"
                  :key="idx"
                  class="source-row meeting-note-row"
                >
                  <div class="meeting-flex-1">
                    <div class="meeting-note-row-meta">
                      <span class="pill slate pill-square">纪要 #{{ idx + 1 }}</span>
                      <span class="mono meeting-note-id">
                        {{ currentMeeting.id }}
                      </span>
                    </div>
                    <div class="meeting-note-body"><MentionText :text="line" /></div>
                  </div>
                </div>
              </div>
            </div>
            </div>

            <MeetingChaptersPanel
              ref="chaptersPanelRef"
              v-show="activeMeetingDetailTab === 'chapters'"
              :meeting="currentMeeting"
            />

            <div
              id="meeting-panel-notes"
              v-show="activeMeetingDetailTab === 'notes'"
              role="tabpanel"
              aria-labelledby="meeting-tab-notes"
            >
              <NotesView
                v-if="activeMeetingDetailTab === 'notes'"
                :key="`${store.activeWorkspaceNamespace}::${currentMeeting.id}`"
                :meeting-id="currentMeeting.id"
                embedded
              />
            </div>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.meeting-filter-children,
.meeting-associated-row,
.meeting-associated-picker {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
}
.meeting-filter-children { color: var(--text-muted); font-size: 12px; white-space: nowrap; }
.meeting-associated-items { margin: 0 0 12px; }
.meeting-associated-row { padding: 4px 0; }
.meeting-associated-picker { margin-top: 8px; }
.meeting-associated-select { flex: 1 1 180px; min-width: 0; }
.meeting-form-body {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.meeting-inline-row {
  display: flex;
  gap: 6px;
  align-items: center;
}

.meeting-flex-1 {
  flex: 1;
}

.meeting-create-time {
  width: 128px;
}

.meeting-form-actions {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
}

.meeting-empty-state {
  padding: 40px 20px;
  text-align: center;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 10px;
}

.meeting-empty-title {
  font-size: 14px;
  font-weight: 650;
}

.meeting-empty-desc {
  font-size: 12px;
  color: var(--text-muted);
  max-width: 460px;
}

.meeting-empty-actions {
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
  justify-content: center;
}

.meeting-layout {
  display: grid;
  grid-template-columns: 270px minmax(0, 1fr);
  gap: 14px;
  align-items: start;
}

.meeting-layout.inspector-open {
  grid-template-columns: 1fr;
}

@container main-canvas (max-width: 900px) {
  .meeting-layout {
    grid-template-columns: 1fr;
  }
}

.meeting-list-card {
  border: 1px solid var(--border-hairline);
  border-radius: var(--radius-md);
  background: var(--bg-surface);
  overflow: hidden;
}

.meeting-toolbar-item-filter {
  min-width: 190px;
  max-width: 260px;
}

.meeting-associated-select {
  flex: 1 1 auto;
  min-width: 0;
}

.meeting-list-search {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 6px 10px;
  border-bottom: 1px solid var(--border-hairline);
  color: var(--text-muted);
  background: var(--bg-surface);
}

.meeting-list-search-input {
  flex: 1;
  min-width: 0;
  height: 25px;
  font-size: 11.5px;
}

.meeting-list-empty {
  padding: 16px 12px;
  text-align: center;
  font-size: 11.5px;
  color: var(--text-muted);
}

.meeting-list-item {
  padding: 10px 12px;
  border-bottom: 1px solid var(--border-hairline);
  cursor: pointer;
}

.meeting-list-item:last-child {
  border-bottom: none;
}

.meeting-list-item:hover {
  background: var(--bg-hover);
}

.meeting-list-item.active {
  background: var(--bg-active);
}

.meeting-list-title {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  font-weight: 600;
  font-size: 12.5px;
  margin-bottom: 3px;
}

.meeting-list-meta {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  font-size: 11px;
  color: var(--text-muted);
}

.meeting-list-sub {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.meeting-detail-col {
  display: flex;
  flex-direction: column;
  gap: 12px;
  min-width: 0;
}

.meeting-card-flush {
  margin-bottom: 0;
}

.meeting-detail-title {
  font-size: 15px;
  font-weight: 680;
}

.meeting-detail-meta {
  font-size: 11.5px;
  color: var(--text-muted);
  margin-top: 2px;
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}

.meeting-resched-date {
  width: 140px;
  height: var(--ctrl-h-xs);
  font-size: 11.5px;
}

.meeting-resched-time {
  width: 108px;
  height: var(--ctrl-h-xs);
  font-size: 11.5px;
}

.meeting-date-trigger {
  cursor: pointer;
  text-decoration: underline dotted;
}

.meeting-created-at {
  font-size: 10.5px;
  color: var(--text-faint);
}

.meeting-related-pill {
  margin-left: 3px;
}

.meeting-head-actions {
  display: flex;
  gap: 6px;
  flex-shrink: 0;
  flex-wrap: wrap;
}

.meeting-delete-btn {
  color: var(--danger);
}

.meeting-edit-meta-form {
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
  align-items: center;
  border-bottom: 1px solid var(--border-hairline);
}

.meeting-edit-meta-input {
  min-width: 160px;
}

.meeting-edit-meta-summary {
  flex: 1 1 220px;
  min-width: 200px;
}

.meeting-edit-meta-freq {
  min-width: 116px;
}

.meeting-edit-meta-until {
  width: 140px;
}

.meeting-detail-body {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.meeting-summary-block {
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}

.media-player-card {
  border: 1px solid var(--border-hairline);
  border-radius: var(--radius-md);
  background: var(--bg-surface-2);
  padding: 10px 12px;
  margin-bottom: 10px;
}

.media-player-card video {
  width: 100%;
  max-height: 360px;
  border-radius: var(--radius-sm);
  background: #000;
  margin-top: 8px;
}

.media-player-card audio {
  width: 100%;
  height: 36px;
  margin-top: 8px;
}

.media-card-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.media-card-info {
  display: flex;
  align-items: center;
  gap: 7px;
  min-width: 0;
  flex: 1;
}

.media-icon-video {
  color: var(--violet);
  flex-shrink: 0;
}

.media-icon-audio {
  color: var(--accent);
  flex-shrink: 0;
}

.media-icon-doc {
  color: var(--text-secondary);
  flex-shrink: 0;
}

.media-card-name {
  font-size: 12px;
  font-weight: 600;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.media-card-size {
  font-size: 11px;
  color: var(--text-muted);
  flex-shrink: 0;
}

.media-doc-path-row {
  margin-top: 6px;
  font-size: 11.5px;
  color: var(--text-muted);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.media-doc-path {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.audio-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 10px;
  padding: 9px 12px;
  border-radius: var(--radius-md);
  background: var(--bg-surface-2);
  border: 1px solid var(--border-hairline);
}

.audio-bar-lead {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
  flex: 1;
}

.audio-bar-icon {
  color: var(--text-muted);
  flex-shrink: 0;
}

.audio-bar-hint {
  font-size: 12px;
  color: var(--text-muted);
}

.meeting-attendees-bar {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
  font-size: 12px;
}

.meeting-attendees-label {
  color: var(--text-muted);
}

.meeting-attendee-tag {
  gap: 4px;
}

.meeting-attendee-remove {
  border: none;
  background: transparent;
  padding: 0 1px;
  font-size: 11px;
  line-height: 1;
  color: inherit;
  opacity: 0.75;
  cursor: pointer;
}

.meeting-attendee-select {
  height: var(--ctrl-h-sm);
  font-size: 11.5px;
  min-width: 150px;
  max-width: 210px;
}

.meeting-temp-attendee-input {
  width: 170px;
  min-width: 150px;
  height: var(--ctrl-h-sm);
}

.meeting-detail-tabs {
  display: flex;
  align-items: stretch;
  gap: 4px;
  min-width: 0;
  overflow-x: auto;
  border-bottom: 1px solid var(--border-hairline);
}

.meeting-detail-tab {
  flex: 0 0 auto;
  padding: 9px 14px;
  border: 0;
  border-bottom: 2px solid transparent;
  background: transparent;
  color: var(--text-muted);
  font: inherit;
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
}

.meeting-detail-tab:hover {
  color: var(--text-primary);
}

.meeting-detail-tab.active {
  border-bottom-color: var(--accent);
  color: var(--accent);
}

.meeting-detail-tab:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: -2px;
  border-radius: 4px 4px 0 0;
}

.meeting-transcript-panel {
  background: var(--bg-surface-2);
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.meeting-block-head-tight {
  margin-bottom: 0;
  flex-wrap: wrap;
  gap: 8px;
}

.meeting-block-head-spaced {
  margin-bottom: 8px;
  flex-wrap: wrap;
  gap: 8px;
}

.meeting-block-actions {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}

.meeting-transcript-status {
  font-size: 11px;
  color: var(--text-muted);
}

.meeting-transcript-status.is-warn {
  color: var(--warn);
}

.meeting-mini-btn {
  height: 24px;
  font-size: 11px;
  padding: 0 8px;
}

.meeting-disabled-btn {
  opacity: 0.6;
  cursor: not-allowed;
}

.meeting-transcript-editor {
  font-size: 12px;
  line-height: 1.6;
  resize: vertical;
}

.meeting-transcript-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  font-size: 11px;
  color: var(--text-muted);
  flex-wrap: wrap;
}

.meeting-summary-tab-panel {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.meeting-feature-hint {
  color: var(--text-muted);
  font-size: 11.5px;
  line-height: 1.5;
}

.meeting-candidates-block {
  border-color: rgba(124, 58, 237, 0.3);
  background: var(--violet-soft);
}

.meeting-candidates-title {
  color: var(--violet);
}

.meeting-candidates-list {
  display: flex;
  flex-direction: column;
  gap: 7px;
  margin-bottom: 10px;
}

.meeting-candidate-card {
  display: flex;
  flex-direction: column;
  gap: 6px;
  background: var(--bg-surface);
  padding: 8px 10px;
  border-radius: var(--radius-sm);
  border: 1px solid var(--border-hairline);
}

.meeting-candidate-top {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 10px;
}

.meeting-candidate-main {
  font-size: 12px;
  min-width: 0;
  flex: 1;
}

.meeting-candidate-text {
  font-weight: 500;
  line-height: 1.45;
}

.meeting-candidate-meta {
  font-size: 11px;
  color: var(--text-muted);
  margin-top: 4px;
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}

.meeting-linked-item-wrap {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  flex-wrap: wrap;
  cursor: pointer;
}

.meeting-candidate-cta {
  flex-shrink: 0;
  display: flex;
  align-items: center;
  gap: 6px;
}

.meeting-cand-config-row {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
  padding-top: 6px;
  border-top: 1px dashed var(--border-hairline);
}

.meeting-cand-ctrl {
  height: var(--ctrl-h-xs);
  font-size: 11.5px;
}

.meeting-cand-owner {
  min-width: 132px;
  max-width: 190px;
}

.meeting-cand-target {
  flex: 1 1 220px;
  min-width: 200px;
  max-width: 340px;
}

.meeting-cand-project {
  min-width: 145px;
  max-width: 220px;
}

.meeting-cand-due {
  width: 134px;
  padding: 0 6px;
}

.meeting-cand-parent {
  flex: 1 1 170px;
  min-width: 165px;
  max-width: 260px;
}

.meeting-cand-module {
  flex: 1 1 180px;
  min-width: 175px;
  max-width: 280px;
}

.meeting-cand-empty {
  font-size: 12px;
  color: var(--text-muted);
  margin-bottom: 10px;
}

.progress-composer {
  display: flex;
  flex-direction: column;
  gap: 7px;
  padding: 9px;
  border-radius: var(--radius-sm);
  background: var(--bg-surface-2);
  border: 1px solid var(--border-hairline);
}

.progress-composer :deep(textarea) {
  width: 100%;
  border: none;
  background: transparent;
  resize: vertical;
  min-height: 44px;
  font-size: 12px;
  outline: none;
}

.meeting-composer-foot {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.meeting-composer-controls {
  display: flex;
  gap: 6px;
  align-items: center;
  flex-wrap: wrap;
  flex: 1 1 320px;
  min-width: 0;
}

.meeting-composer-target {
  min-width: 180px;
  max-width: 280px;
}

.meeting-composer-project {
  min-width: 145px;
  max-width: 220px;
}

.meeting-composer-owner {
  min-width: 132px;
  max-width: 190px;
}

.meeting-composer-due {
  width: 134px;
  height: var(--ctrl-h-sm);
  font-size: 11.5px;
  padding: 0 6px;
}

.meeting-composer-parent {
  min-width: 165px;
  max-width: 260px;
}

.meeting-composer-module {
  min-width: 175px;
  max-width: 280px;
}

.meeting-mentions-block {
  background: var(--bg-surface-2);
}

.meeting-subhint {
  font-size: 11px;
  color: var(--text-muted);
}

.meeting-mentions-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.meeting-mention-row {
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  background: var(--bg-surface);
}

.meeting-mention-lead {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  min-width: 0;
  flex: 1;
}

.meeting-todo-check-btn {
  width: 20px;
  height: 20px;
  margin-top: 1px;
}

.meeting-check-done {
  color: var(--ok);
}

.meeting-todo-box {
  width: 10px;
  height: 10px;
  border: 1.5px solid var(--text-muted);
  border-radius: 3px;
  display: inline-block;
}

.meeting-mention-content {
  min-width: 0;
  flex: 1;
  font-size: 12px;
}

.meeting-mention-badges {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
  margin-bottom: 2px;
}

.meeting-todo-status-pill {
  font-size: 10px;
  cursor: pointer;
}

.meeting-mention-text {
  line-height: 1.45;
  word-break: break-word;
  color: var(--text-primary);
}

.meeting-mention-text.is-done {
  text-decoration: line-through;
  color: var(--text-muted);
}

.meeting-mention-cta {
  flex-shrink: 0;
  display: flex;
  align-items: center;
  gap: 6px;
}

.meeting-muted-text {
  font-size: 12px;
  color: var(--text-muted);
}

.meeting-notes-head {
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 8px;
}

.meeting-notes-actions {
  display: flex;
  align-items: center;
  gap: 6px;
}

.meeting-notes-editor-wrap {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.meeting-notes-draft-banner {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 6px 10px;
  border-radius: var(--radius-sm);
  background: var(--accent-soft);
  border: 1px solid var(--border-hairline);
  font-size: 11.5px;
  color: var(--text-secondary);
  flex-wrap: wrap;
}

.meeting-notes-discard-btn {
  font-size: 11.5px;
}

.meeting-notes-textarea {
  font-size: 12.5px;
  line-height: 1.55;
}

.meeting-notes-list {
  display: flex;
  flex-direction: column;
  gap: 7px;
}

.meeting-note-row {
  padding: 9px 11px;
  align-items: flex-start;
}

.meeting-note-row-meta {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-bottom: 4px;
}

.meeting-note-id {
  font-size: 11px;
  color: var(--text-muted);
}

.meeting-note-body {
  font-size: 12.5px;
  line-height: 1.55;
}

.meeting-transcript-conflict {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 9px 10px;
  border: 1px solid var(--border-hairline);
  border-radius: var(--radius-sm);
  color: var(--text-secondary);
  font-size: 11.5px;
}

.meeting-transcript-conflict strong {
  color: var(--warn);
}

.meeting-transcript-conflict summary {
  cursor: pointer;
}

.meeting-transcript-conflict pre {
  margin: 6px 0 0;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  font: inherit;
}

.meeting-recoveries {
  padding: 10px 12px;
  border: 1px solid var(--border-hairline);
  border-radius: var(--radius-sm);
  color: var(--text-secondary);
  font-size: 11.5px;
}

.meeting-recoveries summary {
  color: var(--warn);
  cursor: pointer;
}

.meeting-recoveries p {
  margin: 6px 0 0;
  color: var(--text-muted);
}

.meeting-recovery-entry {
  margin-top: 8px;
}

.meeting-recovery-entry pre {
  margin: 4px 0 0;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  font: inherit;
}
</style>
