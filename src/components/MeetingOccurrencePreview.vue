<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import MentionText from '@/components/MentionText.vue';
import { usePmBookStore } from '@/stores/pmbook';

const store = usePmBookStore();
const preview = computed(() => store.meetingOccurrencePreview);
const series = computed(() => store.meetings.find((meeting) => meeting.id === preview.value?.seriesId));
const occurrence = computed(() => store.meetings.find((meeting) => meeting.seriesId === preview.value?.seriesId && meeting.occurrenceDate === preview.value?.occurrenceDate));
const cancelled = computed(() => Boolean(occurrence.value?.cancelledOccurrence || (preview.value && series.value?.recurrence?.exceptions?.[preview.value.occurrenceDate] === null)));
const editingDate = ref(false);
const date = ref('');
const time = ref('');
watch(preview, (value) => {
  editingDate.value = false;
  date.value = value?.displayedDate ?? '';
  time.value = (occurrence.value?.date ?? series.value?.date ?? '').trim().split(/\s+/)[1]?.slice(0, 5) ?? '';
}, { immediate: true });
function close(): void { store.meetingOccurrencePreview = null; }
watch(() => store.workspaceTransitionLabel, (label) => { if (label) close(); });
function move(): void {
  if (!date.value) return;
  store.actOnMeetingOccurrence('move', time.value ? `${date.value} ${time.value}` : date.value);
}
</script>

<template>
  <div v-if="preview && series" class="modal-backdrop" role="dialog" aria-modal="true" aria-label="周期会议场次" @keydown.esc.prevent.stop="close">
    <div class="action-modal-card occurrence-preview">
      <div class="occurrence-head">
        <div><strong>{{ series.title }}</strong><span class="pill" :class="cancelled ? 'slate' : 'violet'">{{ cancelled ? '本次不开' : '计划会议' }}</span></div>
        <button type="button" class="icon-btn" aria-label="关闭会议预览" @click="close">✕</button>
      </div>
      <p class="occurrence-date">{{ preview.displayedDate }}{{ time ? ` ${time}` : '' }} · {{ series.location }}</p>
      <p v-if="occurrence?.summary ?? series.summary" class="occurrence-summary"><MentionText :text="occurrence?.summary ?? series.summary ?? ''" /></p>
      <p v-else class="occurrence-summary">暂无会议摘要</p>
      <form v-if="editingDate && !cancelled" class="occurrence-move" @submit.prevent="move">
        <label>调整到 <input v-model="date" type="date" class="mini-input" aria-label="本次会议新日期" required /></label>
        <label>时间 <input v-model="time" type="time" class="mini-input" aria-label="本次会议新时间" /></label>
        <button type="submit" class="btn-primary">保存改期</button>
        <button type="button" class="btn-secondary" @click="editingDate = false">取消</button>
      </form>
      <div v-else class="occurrence-actions">
        <button v-if="cancelled" type="button" class="btn-secondary" @click="store.actOnMeetingOccurrence('restore')">恢复本次会议</button>
        <template v-else>
          <button type="button" class="btn-primary" @click="store.actOnMeetingOccurrence('record')">{{ occurrence ? '打开本次会议' : '记录本次会议' }}</button>
          <button type="button" class="btn-secondary" @click="editingDate = true">本次改期</button>
          <button type="button" class="btn-secondary" @click="store.actOnMeetingOccurrence('cancel')">本次不开</button>
        </template>
      </div>
      <small>查看日程不会自动生成会议记录；记录、改期或取消时才保存本次安排。</small>
    </div>
  </div>
</template>

<style scoped>
.occurrence-preview {
  width: min(540px, 92vw);
  padding: 18px;
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.occurrence-head,
.occurrence-head > div,
.occurrence-actions,
.occurrence-move {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.occurrence-head {
  justify-content: space-between;
}

.occurrence-move label {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  color: var(--text-secondary);
}

.occurrence-actions {
  justify-content: flex-end;
}

.occurrence-date,
.occurrence-summary {
  margin: 0;
  color: var(--text-secondary);
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}

.occurrence-preview small {
  color: var(--text-muted);
}
</style>
