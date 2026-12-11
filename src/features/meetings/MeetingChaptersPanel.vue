<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { Check, Pencil, Plus, Trash2 } from 'lucide-vue-next';
import MentionEditor from '@/components/MentionEditor.vue';
import MentionText from '@/components/MentionText.vue';
import { usePmBookStore } from '@/stores/pmbook';
import { clearFormDraft, getActiveDraftNamespace, guardDirtyFormClose, loadFormDraft, saveFormDraft, scheduleFormDraftWithStatus } from '@/utils/drafts';
import type { Meeting, MeetingChapter } from '@/types/pmbook';

const props = defineProps<{ meeting: Meeting }>();
const store = usePmBookStore();

interface ChapterFields {
  title: string;
  timestamp: string;
  summary: string;
}

interface MeetingChapterDraft extends ChapterFields {
  editingChapterId: string | null;
  baseline?: ChapterFields;
}

const chapterFormOpen = ref(false);
const editingChapterId = ref<string | null>(null);
const chapterTitleDraft = ref('');
const chapterTimestampDraft = ref('');
const chapterSummaryDraft = ref('');
const chapterBaseline = ref<ChapterFields>({
  title: '',
  timestamp: '',
  summary: '',
});
const chapterBaselineUnknown = ref(false);
const hasRestoredChapterDraft = ref(false);
let isRestoringChapterDraft = false;

function meetingChapterDraftKey(meetingId: string): string {
  return `meeting-chapter:${meetingId}`;
}

function readMeetingChapterDraft(meetingId: string): MeetingChapterDraft | null {
  const raw = loadFormDraft<Partial<MeetingChapterDraft>>(meetingChapterDraftKey(meetingId));
  if (!raw || typeof raw !== 'object') return null;
  if (
    typeof raw.title !== 'string' &&
    typeof raw.timestamp !== 'string' &&
    typeof raw.summary !== 'string'
  ) {
    return null;
  }
  return {
    editingChapterId: typeof raw.editingChapterId === 'string' ? raw.editingChapterId : null,
    title: typeof raw.title === 'string' ? raw.title : '',
    timestamp: typeof raw.timestamp === 'string' ? raw.timestamp : '',
    summary: typeof raw.summary === 'string' ? raw.summary : '',
    ...(raw.baseline && typeof raw.baseline.title === 'string' &&
      typeof raw.baseline.timestamp === 'string' && typeof raw.baseline.summary === 'string'
      ? { baseline: { ...raw.baseline } }
      : {}),
  };
}

function currentChapterDraft(): MeetingChapterDraft {
  return {
    editingChapterId: editingChapterId.value,
    title: chapterTitleDraft.value,
    timestamp: chapterTimestampDraft.value,
    summary: chapterSummaryDraft.value,
    ...(chapterBaselineUnknown.value ? {} : { baseline: { ...chapterBaseline.value } }),
  };
}

const currentChapters = computed<MeetingChapter[]>(() => props.meeting.chapters ?? []);

const isChapterDraftDirty = computed<boolean>(() => {
  if (!chapterFormOpen.value) return false;
  return (
    chapterTitleDraft.value !== chapterBaseline.value.title ||
    chapterTimestampDraft.value !== chapterBaseline.value.timestamp ||
    chapterSummaryDraft.value !== chapterBaseline.value.summary
  );
});

function resetChapterFormState(): void {
  chapterFormOpen.value = false;
  editingChapterId.value = null;
  chapterTitleDraft.value = '';
  chapterTimestampDraft.value = '';
  chapterSummaryDraft.value = '';
  chapterBaseline.value = { title: '', timestamp: '', summary: '' };
  chapterBaselineUnknown.value = false;
  hasRestoredChapterDraft.value = false;
}

watch(
  [() => props.meeting.id, () => store.activeWorkspaceNamespace, () => store.isSampleMode],
  () => {
    isRestoringChapterDraft = true;
    try {
      const mtg = props.meeting;
      const savedChapterDraft = readMeetingChapterDraft(mtg.id);
      const existingTarget = savedChapterDraft?.editingChapterId
        ? (mtg.chapters ?? []).find((ch) => ch.id === savedChapterDraft.editingChapterId)
        : undefined;
      const liveBaseline = existingTarget
        ? {
            title: existingTarget.title,
            timestamp: existingTarget.timestamp ?? '',
            summary: existingTarget.summary,
          }
        : { title: '', timestamp: '', summary: '' };
      const baseline = savedChapterDraft?.baseline ?? liveBaseline;
      if (
        savedChapterDraft &&
        (savedChapterDraft.title !== baseline.title ||
          savedChapterDraft.timestamp !== baseline.timestamp ||
          savedChapterDraft.summary !== baseline.summary)
      ) {
        chapterFormOpen.value = true;
        // Keep the original identity even if another client deleted it.
        editingChapterId.value = savedChapterDraft.editingChapterId;
        chapterBaseline.value = baseline;
        chapterBaselineUnknown.value = Boolean(savedChapterDraft.editingChapterId && !savedChapterDraft.baseline);
        chapterTitleDraft.value = savedChapterDraft.title;
        chapterTimestampDraft.value = savedChapterDraft.timestamp;
        chapterSummaryDraft.value = savedChapterDraft.summary;
        hasRestoredChapterDraft.value = true;
      } else {
        resetChapterFormState();
      }
    } finally {
      isRestoringChapterDraft = false;
    }
  },
  { immediate: true, flush: 'sync' }
);

watch(
  [chapterFormOpen, editingChapterId, chapterTitleDraft, chapterTimestampDraft, chapterSummaryDraft],
  () => {
    if (isRestoringChapterDraft) return;
    if (!chapterFormOpen.value) return;
    const key = meetingChapterDraftKey(props.meeting.id);
    if (isChapterDraftDirty.value) {
      void scheduleFormDraftWithStatus(key, currentChapterDraft());
    } else {
      clearFormDraft(key);
      hasRestoredChapterDraft.value = false;
    }
  },
  { flush: 'sync' }
);

function startAddChapter(): void {
  const mtg = props.meeting;
  const saved = readMeetingChapterDraft(mtg.id);
  isRestoringChapterDraft = true;
  try {
    chapterFormOpen.value = true;
    editingChapterId.value = null;
    chapterBaseline.value = { title: '', timestamp: '', summary: '' };
    chapterBaselineUnknown.value = false;
    if (saved && saved.editingChapterId === null && (saved.title || saved.timestamp || saved.summary)) {
      chapterTitleDraft.value = saved.title;
      chapterTimestampDraft.value = saved.timestamp;
      chapterSummaryDraft.value = saved.summary;
      hasRestoredChapterDraft.value = true;
    } else {
      chapterTitleDraft.value = '';
      chapterTimestampDraft.value = '';
      chapterSummaryDraft.value = '';
      hasRestoredChapterDraft.value = false;
    }
  } finally {
    isRestoringChapterDraft = false;
  }
}

function startEditChapter(chapter: MeetingChapter): void {
  const mtg = props.meeting;
  const liveBaseline = {
    title: chapter.title,
    timestamp: chapter.timestamp ?? '',
    summary: chapter.summary,
  };
  const saved = readMeetingChapterDraft(mtg.id);
  const baseline = saved?.editingChapterId === chapter.id ? (saved.baseline ?? liveBaseline) : liveBaseline;
  isRestoringChapterDraft = true;
  try {
    chapterFormOpen.value = true;
    editingChapterId.value = chapter.id;
    chapterBaseline.value = baseline;
    chapterBaselineUnknown.value = Boolean(saved?.editingChapterId === chapter.id && !saved.baseline);
    if (
      saved &&
      saved.editingChapterId === chapter.id &&
      (saved.title !== baseline.title ||
        saved.timestamp !== baseline.timestamp ||
        saved.summary !== baseline.summary)
    ) {
      chapterTitleDraft.value = saved.title;
      chapterTimestampDraft.value = saved.timestamp;
      chapterSummaryDraft.value = saved.summary;
      hasRestoredChapterDraft.value = true;
    } else {
      chapterTitleDraft.value = baseline.title;
      chapterTimestampDraft.value = baseline.timestamp;
      chapterSummaryDraft.value = baseline.summary;
      hasRestoredChapterDraft.value = false;
    }
  } finally {
    isRestoringChapterDraft = false;
  }
}

function discardChapterDraft(): void {
  clearFormDraft(meetingChapterDraftKey(props.meeting.id));
  isRestoringChapterDraft = true;
  try {
    const latest = currentChapters.value.find((chapter) => chapter.id === editingChapterId.value);
    if (latest) chapterBaseline.value = { title: latest.title, timestamp: latest.timestamp ?? '', summary: latest.summary };
    chapterBaselineUnknown.value = false;
    chapterTitleDraft.value = chapterBaseline.value.title;
    chapterTimestampDraft.value = chapterBaseline.value.timestamp;
    chapterSummaryDraft.value = chapterBaseline.value.summary;
    hasRestoredChapterDraft.value = false;
  } finally {
    isRestoringChapterDraft = false;
  }
  store.pushToast('已放弃未保存的章节草稿', 'info');
}

function cancelChapterForm(): void {
  if (isChapterDraftDirty.value) {
    saveFormDraft(meetingChapterDraftKey(props.meeting.id), currentChapterDraft());
  }
  guardDirtyFormClose({
    isDirty: isChapterDraftDirty.value,
    openConfirmDialog: store.openConfirmDialog,
    title: '退出章节编辑？',
    message: '当前章节重点尚未保存（已为你自动暂存草稿），确定退出编辑吗？',
    onDiscardAndClose: () => {
      resetChapterFormState();
    },
  });
}

function nextChapterId(existing: MeetingChapter[]): string {
  let n = existing.length + 1;
  const used = new Set(existing.map((ch) => ch.id));
  while (used.has(`CH-${n}`)) n += 1;
  return `CH-${n}`;
}

async function saveChapterDraft(overwriteConflict = false): Promise<void> {
  const mtg = store.meetings.find((entry) => entry.id === props.meeting.id);
  if (!mtg) return;
  const title = chapterTitleDraft.value.trim();
  if (!title) {
    store.pushToast('请填写章节标题', 'warn');
    return;
  }
  const timestamp = chapterTimestampDraft.value.trim();
  const summary = chapterSummaryDraft.value.trim();
  const submitted = currentChapterDraft();
  const meetingId = mtg.id;
  const namespace = getActiveDraftNamespace();
  const existing = mtg.chapters ?? [];
  const targetId = editingChapterId.value;
  const target = targetId ? existing.find((chapter) => chapter.id === targetId) : undefined;
  const fields: Array<keyof ChapterFields> = ['title', 'timestamp', 'summary'];
  const submittedFields: ChapterFields = { title: submitted.title, timestamp: submitted.timestamp, summary: submitted.summary };
  const changed = fields.filter((field) => submittedFields[field] !== chapterBaseline.value[field]);
  const latestFields: ChapterFields | null = target
    ? { title: target.title, timestamp: target.timestamp ?? '', summary: target.summary }
    : null;
  const conflicts = latestFields
    ? changed.filter((field) => (chapterBaselineUnknown.value || latestFields[field] !== chapterBaseline.value[field]) && latestFields[field] !== submittedFields[field])
    : [];
  if (targetId && (!target || conflicts.length) && !overwriteConflict) {
    const expectedDraft = JSON.stringify(submitted);
    const expectedTarget = JSON.stringify(target ?? null);
    store.openConfirmDialog({
      title: target ? '覆盖其他来源更新的章节？' : '原章节已删除',
      message: target
        ? '章节在编辑期间发生变化。确认后仅覆盖你修改过的字段；其他字段会保留最新内容。'
        : '原章节在编辑期间被删除。确认后会将本地草稿作为新章节添加。',
      confirmText: target ? '确认覆盖' : '重新添加',
      onConfirm: () => {
        const live = store.meetings.find((entry) => entry.id === meetingId);
        const liveTarget = live?.chapters?.find((chapter) => chapter.id === targetId);
        if (getActiveDraftNamespace() !== namespace || props.meeting.id !== meetingId ||
            JSON.stringify(currentChapterDraft()) !== expectedDraft || JSON.stringify(liveTarget ?? null) !== expectedTarget) {
          store.pushToast('章节或草稿已再次变化，请重新确认', 'warn');
          return;
        }
        void saveChapterDraft(true);
      },
    });
    return;
  }

  let nextChapters: MeetingChapter[];
  if (target) {
    const updated = { ...target };
    if (changed.includes('title')) updated.title = title;
    if (changed.includes('summary')) updated.summary = summary;
    if (changed.includes('timestamp')) {
      if (timestamp) updated.timestamp = timestamp;
      else delete updated.timestamp;
    }
    nextChapters = existing.map((chapter) => chapter.id === targetId ? updated : chapter);
  } else {
    nextChapters = [...existing, { id: nextChapterId(existing), title, ...(timestamp ? { timestamp } : {}), summary }];
  }

  store.updateMeeting(meetingId, { chapters: nextChapters });
  const updatedMeeting = store.meetings.find((entry) => entry.id === meetingId);
  if (!updatedMeeting || JSON.stringify(updatedMeeting.chapters ?? []) !== JSON.stringify(nextChapters)) return;
  let saved = false;
  try {
    saved = await store.flushPendingPersistence();
  } catch {
    /* retain draft for retry */
  }
  if (!saved) {
    store.pushToast('章节重点保存失败，草稿已保留', 'error');
    return;
  }
  if (
    getActiveDraftNamespace() !== namespace ||
    props.meeting.id !== meetingId ||
    JSON.stringify(currentChapterDraft()) !== JSON.stringify(submitted) ||
    JSON.stringify(props.meeting.chapters ?? []) !== JSON.stringify(nextChapters)
  ) {
    return;
  }
  clearFormDraft(meetingChapterDraftKey(meetingId));
  resetChapterFormState();
}

function moveChapter(index: number, direction: -1 | 1): void {
  const mtg = props.meeting;
  const existing = [...(mtg.chapters ?? [])];
  const targetIndex = index + direction;
  if (index < 0 || index >= existing.length || targetIndex < 0 || targetIndex >= existing.length) return;
  const [moved] = existing.splice(index, 1);
  existing.splice(targetIndex, 0, moved);
  store.updateMeeting(mtg.id, { chapters: existing });
}

function deleteChapter(chapterId: string): void {
  const mtg = props.meeting;
  const existing = mtg.chapters ?? [];
  const next = existing.filter((ch) => ch.id !== chapterId);
  store.updateMeeting(mtg.id, { chapters: next });
  const updatedMeeting = store.meetings.find((entry) => entry.id === mtg.id);
  if (!updatedMeeting || JSON.stringify(updatedMeeting.chapters ?? []) !== JSON.stringify(next)) return;
  if (editingChapterId.value === chapterId) {
    clearFormDraft(meetingChapterDraftKey(mtg.id));
    resetChapterFormState();
  }
}

function saveDraftIfDirty(): boolean {
  if (!isChapterDraftDirty.value) return false;
  saveFormDraft(meetingChapterDraftKey(props.meeting.id), currentChapterDraft());
  return true;
}

defineExpose({ saveDraftIfDirty });
</script>

<template>
  <section
    id="meeting-panel-chapters"
    class="section-block meeting-chapters-panel"
    role="tabpanel"
    aria-labelledby="meeting-tab-chapters"
  >
    <div class="section-block-title meeting-chapters-head">
      <div class="meeting-chapters-heading">
        <span>📑 章节重点</span>
        <span class="pill slate tabular">共 {{ currentChapters.length }} 个章节重点</span>
      </div>
      <button
        v-if="!chapterFormOpen"
        type="button"
        class="btn-primary meeting-mini-btn"
        @click="startAddChapter"
      >
        <Plus :size="12" />
        <span>新增章节重点</span>
      </button>
    </div>

    <form
      v-if="chapterFormOpen"
      class="meeting-chapter-form"
      @submit.prevent="saveChapterDraft()"
    >
      <div v-if="hasRestoredChapterDraft" class="meeting-notes-draft-banner">
        <span>已恢复上次未保存的章节草稿</span>
        <button
          type="button"
          class="text-btn meeting-notes-discard-btn"
          @click="discardChapterDraft"
        >
          放弃草稿
        </button>
      </div>
      <div class="form-grid-2">
        <div class="field-group">
          <label class="field-label" for="meeting-chapter-title">章节标题 *</label>
          <input
            id="meeting-chapter-title"
            v-model="chapterTitleDraft"
            type="text"
            class="field-input"
            aria-label="章节标题"
            placeholder="例如：外部比价服务商报价与命中率评估"
            required
          />
        </div>
        <div class="field-group">
          <label class="field-label" for="meeting-chapter-timestamp">时间段 / 议题标签（可选）</label>
          <input
            id="meeting-chapter-timestamp"
            v-model="chapterTimestampDraft"
            type="text"
            class="field-input mono"
            aria-label="时间段 / 议题标签（可选）"
            placeholder="例如：00:05 - 22:00 或 议题一"
          />
        </div>
      </div>
      <div class="field-group">
        <label class="field-label" for="meeting-chapter-summary">章节重点内容（支持 @人员）</label>
        <MentionEditor
          id="meeting-chapter-summary"
          v-model="chapterSummaryDraft"
          rows="3"
          class="field-textarea meeting-chapter-textarea"
          aria-label="章节重点内容"
          placeholder="总结本章节讲了什么内容、关键结论与分工，支持输入 @姓名..."
        />
      </div>
      <div class="meeting-form-actions">
        <button type="button" class="btn-ghost meeting-mini-btn" @click="cancelChapterForm">取消</button>
        <button type="submit" class="btn-primary meeting-mini-btn" :disabled="!chapterTitleDraft.trim()">
          <Check :size="12" />
          <span>保存章节</span>
        </button>
      </div>
    </form>

    <div v-if="currentChapters.length > 0" class="meeting-chapters-list">
      <article
        v-for="(chapter, idx) in currentChapters"
        :key="chapter.id"
        class="meeting-chapter-card"
      >
        <div class="meeting-chapter-head">
          <div class="meeting-chapter-title-row">
            <span class="meeting-chapter-index mono tabular">{{ String(idx + 1).padStart(2, '0') }}</span>
            <span v-if="chapter.timestamp" class="pill slate mono tabular meeting-chapter-time">
              {{ chapter.timestamp }}
            </span>
            <strong class="meeting-chapter-title">
              <MentionText :text="chapter.title" />
            </strong>
          </div>
          <div class="meeting-chapter-actions">
            <template v-if="currentChapters.length > 1">
              <button
                type="button"
                class="btn-ghost meeting-mini-btn"
                :disabled="idx === 0"
                title="上移章节"
                @click="moveChapter(idx, -1)"
              >
                上移
              </button>
              <button
                type="button"
                class="btn-ghost meeting-mini-btn"
                :disabled="idx === currentChapters.length - 1"
                title="下移章节"
                @click="moveChapter(idx, 1)"
              >
                下移
              </button>
            </template>
            <button
              type="button"
              class="btn-secondary meeting-mini-btn"
              @click="startEditChapter(chapter)"
            >
              <Pencil :size="11" />
              <span>编辑</span>
            </button>
            <button
              type="button"
              class="btn-ghost meeting-mini-btn meeting-delete-btn"
              @click="deleteChapter(chapter.id)"
            >
              <Trash2 :size="11" />
              <span>删除</span>
            </button>
          </div>
        </div>
        <div v-if="chapter.summary" class="meeting-chapter-summary">
          <MentionText :text="chapter.summary" />
        </div>
        <div v-else class="meeting-muted-text">（暂无章节要点说明）</div>
      </article>
    </div>
    <div v-else-if="!chapterFormOpen" class="meeting-chapters-empty">
      <strong>暂无章节重点</strong>
      <p>将会议按时间段或议题拆分为结构化章节，总结每一章节讲了什么内容，并支持 @人员 协同追踪。</p>
      <button type="button" class="btn-primary meeting-mini-btn" @click="startAddChapter">
        <Plus :size="12" />
        <span>新增章节重点</span>
      </button>
    </div>
  </section>
</template>

<style scoped>
.meeting-form-actions {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
}

.meeting-delete-btn {
  color: var(--danger);
}

.meeting-mini-btn {
  height: 24px;
  font-size: 11px;
  padding: 0 8px;
}

.meeting-muted-text {
  font-size: 12px;
  color: var(--text-muted);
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
}

.meeting-notes-discard-btn {
  font-size: 11.5px;
}

.meeting-chapters-panel {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.meeting-chapters-head {
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 8px;
  margin-bottom: 0;
}

.meeting-chapters-heading {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.meeting-chapter-form {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 10px 12px;
  border-radius: var(--radius-sm);
  background: var(--bg-surface-2);
  border: 1px solid var(--border-hairline);
}

.meeting-chapter-textarea {
  font-size: 12.5px;
  line-height: 1.55;
}

.meeting-chapters-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.meeting-chapter-card {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 10px 12px;
  border-radius: var(--radius-sm);
  background: var(--bg-surface-2);
  border: 1px solid var(--border-hairline);
}

.meeting-chapter-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
}

.meeting-chapter-title-row {
  display: flex;
  align-items: center;
  gap: 7px;
  flex-wrap: wrap;
  min-width: 0;
  flex: 1;
}

.meeting-chapter-index {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 24px;
  height: 20px;
  padding: 0 6px;
  border-radius: var(--radius-xs, 4px);
  background: var(--accent-soft);
  color: var(--accent);
  font-size: 11px;
  font-weight: 700;
}

.meeting-chapter-time {
  font-size: 11px;
}

.meeting-chapter-title {
  font-size: 13px;
  font-weight: 650;
  color: var(--text-primary);
  line-height: 1.4;
}

.meeting-chapter-actions {
  display: flex;
  align-items: center;
  gap: 4px;
  flex-shrink: 0;
}

.meeting-chapter-summary {
  font-size: 12.5px;
  line-height: 1.6;
  color: var(--text-secondary);
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  padding-left: 31px;
}

.meeting-chapters-empty {
  padding: 24px 16px;
  border: 1px dashed var(--border-hairline);
  border-radius: var(--radius-sm);
  color: var(--text-muted);
  text-align: center;
  font-size: 12px;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 8px;
}

.meeting-chapters-empty strong {
  color: var(--text-secondary);
}

.meeting-chapters-empty p {
  margin: 0;
  line-height: 1.5;
  max-width: 440px;
}
</style>
