<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue';
import { usePmBookStore } from '@/stores/pmbook';
import MentionEditor from '@/components/MentionEditor.vue';
import { clearFormDraft, flushPendingFormDraftSaves, getActiveDraftNamespace, loadFormDraft, scheduleTextFormDraftWithStatus } from '@/utils/drafts';
import type { Meeting } from '@/types/pmbook';

const props = defineProps<{ meeting: Meeting }>();
const emit = defineEmits<{ clear: [] }>();
const store = usePmBookStore();

interface MeetingMinutesDraft { text: string; baseline?: string }
const meetingMinutesText = ref('');
const meetingMinutesBaseline = ref<string | null>(null);
const meetingMinutesSaving = ref(false);
const meetingMinutesMessage = ref('');
let restoringMeetingMinutes = false;
let meetingMinutesDraftSequence = 0;
function meetingMinutesDraftKey(id: string): string { return `meeting-notes:${id}`; }
function meetingMinutesValue(meeting: Meeting): string { return (meeting.notesHtml ?? []).join('\n'); }
const activeMeetingMinutesValue = computed(() => props.meeting ? meetingMinutesValue(props.meeting) : '');
const meetingMinutesConflict = computed(() => {
  const meeting = props.meeting;
  if (!meeting) return false;
  const latest = activeMeetingMinutesValue.value;
  return meetingMinutesText.value !== latest &&
    (meetingMinutesBaseline.value === null || latest !== meetingMinutesBaseline.value);
});

function loadMeetingMinutes(meeting: Meeting | undefined): void {
  restoringMeetingMinutes = true;
  try {
    meetingMinutesDraftSequence += 1;
    meetingMinutesMessage.value = '';
    if (!meeting) {
      meetingMinutesText.value = '';
      meetingMinutesBaseline.value = null;
      return;
    }
    const latest = meetingMinutesValue(meeting);
    const saved = loadFormDraft<MeetingMinutesDraft>(meetingMinutesDraftKey(meeting.id));
    const text = saved && typeof saved === 'object' ? saved.text : undefined;
    if (typeof text === 'string' && text !== latest) {
      meetingMinutesText.value = text;
      meetingMinutesBaseline.value = typeof saved === 'object' && typeof saved?.baseline === 'string' ? saved.baseline : null;
      meetingMinutesMessage.value = '已恢复未提交的会议纪要草稿';
    } else {
      meetingMinutesText.value = latest;
      meetingMinutesBaseline.value = latest;
    }
  } finally {
    restoringMeetingMinutes = false;
  }
}

watch([() => props.meeting.id, () => store.activeWorkspaceNamespace], () => {
  loadMeetingMinutes(props.meeting);
}, { immediate: true, flush: 'sync' });

watch(() => props.meeting ? activeMeetingMinutesValue.value : undefined, (latest, previous) => {
  if (latest === undefined || latest === previous || meetingMinutesSaving.value || restoringMeetingMinutes) return;
  if (meetingMinutesText.value === meetingMinutesBaseline.value || meetingMinutesText.value === latest) {
    restoringMeetingMinutes = true;
    meetingMinutesText.value = latest;
    meetingMinutesBaseline.value = latest;
    restoringMeetingMinutes = false;
  }
}, { flush: 'sync' });

watch(meetingMinutesText, (text) => {
  const meeting = props.meeting;
  if (restoringMeetingMinutes || !meeting || getActiveDraftNamespace() !== store.activeWorkspaceNamespace) return;
  const key = meetingMinutesDraftKey(meeting.id);
  if (meetingMinutesBaseline.value !== null && text === meetingMinutesBaseline.value) {
    meetingMinutesDraftSequence += 1;
    clearFormDraft(key);
    meetingMinutesMessage.value = '';
    return;
  }
  const sequence = ++meetingMinutesDraftSequence;
  meetingMinutesMessage.value = '未保存，草稿暂存中';
  void scheduleTextFormDraftWithStatus(key, {
    text,
    ...(meetingMinutesBaseline.value !== null ? { baseline: meetingMinutesBaseline.value } : {}),
  }).then((ok) => {
    if (!ok && sequence === meetingMinutesDraftSequence) meetingMinutesMessage.value = '草稿暂存失败，请检查存储后重试';
  });
}, { flush: 'sync' });

function loadLatestMeetingMinutes(): void {
  const meeting = props.meeting;
  if (!meeting) return;
  clearFormDraft(meetingMinutesDraftKey(meeting.id));
  loadMeetingMinutes(meeting);
}

function flushMeetingDraftAfterInput(): void {
  setTimeout(() => { void flushPendingFormDraftSaves(); }, 0);
}

async function saveMeetingMinutes(overwriteConflict = false, expectedLatest?: string): Promise<void> {
  const meeting = props.meeting;
  if (!meeting || meetingMinutesSaving.value) return;
  const text = meetingMinutesText.value;
  const latest = meetingMinutesValue(meeting);
  const namespace = getActiveDraftNamespace();
  const meetingId = meeting.id;
  if (store.workspaceReadBlocked || store.workspaceTransitionLabel || namespace !== store.activeWorkspaceNamespace) {
    meetingMinutesMessage.value = '当前工作区不可写，草稿已保留';
    return;
  }
  if (expectedLatest !== undefined && latest !== expectedLatest) {
    meetingMinutesMessage.value = '会议纪要再次变化，请重新确认';
    return;
  }
  if (meetingMinutesConflict.value && !overwriteConflict) {
    store.openConfirmDialog({
      title: '覆盖其他来源更新的会议纪要？',
      message: '会议纪要在编辑期间发生变化。确认后将用本地草稿覆盖最新纪要；可先取消并查看最新内容。',
      confirmText: '使用草稿覆盖',
      onConfirm: () => {
        if (getActiveDraftNamespace() !== namespace || store.activeWorkspaceNamespace !== namespace ||
            props.meeting?.id !== meetingId || meetingMinutesText.value !== text) {
          store.pushToast('会议、工作区或草稿已变化，请重新确认', 'warn');
          return;
        }
        void saveMeetingMinutes(true, latest);
      },
    });
    return;
  }
  const lines = text === '' ? [] : text.split('\n');
  meetingMinutesSaving.value = true;
  try {
    store.updateMeeting(meetingId, { notesHtml: lines }, { silent: true });
    const updated = store.meetings.find((entry) => entry.id === meetingId);
    if (!updated || JSON.stringify(updated.notesHtml) !== JSON.stringify(lines)) return;
    let saved = false;
    try { saved = await store.flushPendingPersistence(); } catch { /* keep the draft for retry */ }
    if (!saved) {
      meetingMinutesMessage.value = '会议纪要保存失败，草稿已保留';
      return;
    }
    const current = store.meetings.find((entry) => entry.id === meetingId);
    if (getActiveDraftNamespace() !== namespace || store.activeWorkspaceNamespace !== namespace ||
        !current || meetingMinutesValue(current) !== text) return;
    if (props.meeting?.id !== meetingId) return;
    meetingMinutesBaseline.value = text;
    if (meetingMinutesText.value === text) {
      clearFormDraft(meetingMinutesDraftKey(meetingId));
      meetingMinutesDraftSequence += 1;
      meetingMinutesMessage.value = '已保存';
    } else {
      void scheduleTextFormDraftWithStatus(meetingMinutesDraftKey(meetingId), { text: meetingMinutesText.value, baseline: text });
    }
  } finally {
    meetingMinutesSaving.value = false;
  }
}

function openMeetingFromReport(): void {
  void flushPendingFormDraftSaves();
  store.openMeeting(props.meeting.id);
}

onBeforeUnmount(() => { void flushPendingFormDraftSaves(); });
</script>

<template>
  <div class="meeting-report-root">
          <div class="note-editor-header">
            <div class="note-title-row">
              <h2 class="meeting-report-title">{{ meeting.title }}</h2>
              <div class="meeting-report-header-actions">
                <button type="button" class="btn-secondary" @click="openMeetingFromReport">打开会议</button>
                <button type="button" class="btn-secondary" title="清空会议纪要正文并从工作报告移除" @click="emit('clear')">清空并移除</button>
              </div>
            </div>
            <div class="note-meta-row">
              <span class="pill slate">会议纪要</span>
              <span>{{ store.getProject(meeting.projectId)?.name || '未归属项目' }}</span>
              <span>{{ meeting.date }}</span>
            </div>
          </div>
          <div v-if="meetingMinutesConflict" role="alert" class="note-conflict-banner">
            会议纪要已被其他来源修改，当前草稿仍然保留。
            <button type="button" class="btn-secondary" @click="loadLatestMeetingMinutes">放弃草稿并加载最新内容</button>
          </div>
          <div class="meeting-report-editor">
            <p>此处与会议页面编辑的是同一份纪要。每行一条，支持保留空行和 @人员。</p>
            <MentionEditor
              v-model="meetingMinutesText"
              class="field-textarea meeting-report-textarea"
              aria-label="会议纪要正文"
              placeholder="记录会议纪要…"
              @blur="flushPendingFormDraftSaves"
              @paste="flushMeetingDraftAfterInput"
              @drop="flushMeetingDraftAfterInput"
            />
            <div class="meeting-report-actions">
              <span role="status">{{ meetingMinutesMessage }}</span>
              <button type="button" class="btn-primary" :disabled="meetingMinutesSaving" @click="saveMeetingMinutes()">
                {{ meetingMinutesSaving ? '保存中…' : '保存纪要' }}
              </button>
            </div>
          </div>
  </div>
</template>

<style scoped>
.meeting-report-root { display: flex; flex: 1; flex-direction: column; min-height: 0; }
.note-editor-header { padding: 12px 16px 10px; border-bottom: 1px solid var(--border-hairline); display: flex; flex-direction: column; gap: 8px; background: var(--bg-surface); }
.note-title-row { display: flex; align-items: center; justify-content: space-between; gap: 10px; flex-wrap: wrap; }
.meeting-report-header-actions { display: inline-flex; align-items: center; gap: 8px; flex-shrink: 0; }
.note-meta-row { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; font-size: 11.5px; }
.note-conflict-banner { padding: 8px 16px; color: var(--warn); }
.meeting-report-title { margin: 0; font-size: 18px; min-width: 0; overflow-wrap: anywhere; }
.meeting-report-editor { display: flex; flex: 1; flex-direction: column; gap: 10px; padding: 16px; min-height: 0; }
.meeting-report-editor p { margin: 0; color: var(--text-muted); font-size: 12px; }
.meeting-report-editor :deep(.mention-editor) { display: flex; flex: 1; min-height: 220px; }
.meeting-report-textarea { flex: 1; min-height: 220px; resize: vertical; white-space: pre-wrap; }
.meeting-report-actions { display: flex; align-items: center; justify-content: space-between; gap: 12px; color: var(--text-muted); font-size: 12px; }
</style>
