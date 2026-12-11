<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { usePmBookStore } from '@/stores/pmbook';
import { getActiveDraftNamespace } from '@/utils/drafts';
import type { FreeNote } from '@/types/pmbook';

const props = withDefaults(defineProps<{ note: FreeNote; meetingId?: string }>(), { meetingId: '' });
const store = usePmBookStore();
const meetingToLink = ref('');
const itemToLink = ref('');
const note = computed(() => props.note);
const meetingIds = computed(() => note.value.linkedMeetingIds ?? []);
const itemIds = computed(() => note.value.linkedItemIds ?? []);
const availableMeetings = computed(() => store.meetings.filter((meeting) => !meetingIds.value.includes(meeting.id)));
const availableItems = computed(() => store.workItems.filter((item) => !itemIds.value.includes(item.id)));
watch(() => props.note.id, () => { meetingToLink.value = ''; itemToLink.value = ''; });

function updateLinks(key: 'linkedMeetingIds' | 'linkedItemIds', id: string, add: boolean): void {
  if (!id || store.workspaceReadBlocked || store.workspaceTransitionLabel ||
      getActiveDraftNamespace() !== store.activeWorkspaceNamespace) return;
  const current = store.notes.find((entry) => entry.id === props.note.id) as FreeNote | undefined;
  if (!current) return;
  const existing = current[key] ?? [];
  const values = add ? [...new Set([...existing, id])] : existing.filter((value) => value !== id);
  const patch = { [key]: values };
  store.updateNote(current.id, patch);
  meetingToLink.value = '';
  itemToLink.value = '';
}
</script>

<template>
  <details class="note-associations">
    <summary>关联会议与需求 / 任务（{{ meetingIds.length + itemIds.length }}）</summary>
    <div class="association-group">
      <span>会议</span>
      <span v-for="id in meetingIds" :key="id" class="association-pill">
        {{ store.meetings.find((meeting) => meeting.id === id)?.title || `${id}（已删除）` }}
        <button type="button" :aria-label="`解除会议关联 ${id}`" title="解除关联，保留笔记" @click="updateLinks('linkedMeetingIds', id, false)">×</button>
      </span>
      <select v-model="meetingToLink" class="mini-select" aria-label="选择关联会议">
        <option value="">选择会议</option>
        <option v-for="meeting in availableMeetings" :key="meeting.id" :value="meeting.id">{{ meeting.title }} · {{ meeting.date }}</option>
      </select>
      <button type="button" class="btn-secondary" :disabled="!meetingToLink" @click="updateLinks('linkedMeetingIds', meetingToLink, true)">关联会议</button>
    </div>
    <div class="association-group">
      <span>需求 / 任务</span>
      <span v-for="id in itemIds" :key="id" class="association-pill">
        {{ store.workItems.find((item) => item.id === id)?.title || `${id}（已删除）` }}
        <button type="button" :aria-label="`解除需求任务关联 ${id}`" title="解除关联，保留笔记" @click="updateLinks('linkedItemIds', id, false)">×</button>
      </span>
      <select v-model="itemToLink" class="mini-select" aria-label="选择关联需求或任务">
        <option value="">选择需求或任务</option>
        <option v-for="item in availableItems" :key="item.id" :value="item.id">{{ item.title }}</option>
      </select>
      <button type="button" class="btn-secondary" :disabled="!itemToLink" @click="updateLinks('linkedItemIds', itemToLink, true)">关联需求或任务</button>
    </div>
  </details>
</template>

<style scoped>
.note-associations { padding: 4px 16px 8px; color: var(--text-muted); font-size: 12px; }
.note-associations summary { cursor: pointer; }
.association-group { display: flex; align-items: center; flex-wrap: wrap; gap: 6px; padding-top: 7px; }
.association-pill { display: inline-flex; align-items: center; gap: 4px; padding: 3px 7px; border: 1px solid var(--border-hairline); border-radius: 5px; }
.association-pill button { border: 0; background: transparent; color: inherit; cursor: pointer; }
</style>
