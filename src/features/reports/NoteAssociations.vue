<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { usePmBookStore } from '@/stores/pmbook';
import SearchableSelect, { type SearchableSelectOption } from '@/components/SearchableSelect';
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
const availableMeetingOptions = computed<SearchableSelectOption[]>(() =>
  availableMeetings.value.map((meeting) => ({
    value: meeting.id,
    label: `${meeting.title} · ${meeting.date}`,
    keywords: `${meeting.id} ${meeting.title} ${meeting.date}`,
  }))
);
const availableItemOptions = computed<SearchableSelectOption[]>(() =>
  availableItems.value.map((item) => ({
    value: item.id,
    label: `${item.id} · [${item.type}] ${item.title}`,
    keywords: `${item.id} ${item.type} ${item.title}`,
  }))
);
watch(() => props.note.id, () => { meetingToLink.value = ''; itemToLink.value = ''; });

function updateLinks(key: 'linkedMeetingIds' | 'linkedItemIds', id: string, add: boolean): void {
  if (!id || store.workspaceReadBlocked || store.workspaceTransitionLabel ||
      getActiveDraftNamespace() !== store.activeWorkspaceNamespace) return;
  const current = store.notes.find((entry) => entry.id === props.note.id) as FreeNote | undefined;
  if (!current) return;
  const existing = current[key] ?? [];
  const values = add ? [...new Set([...existing, id])] : existing.filter((value) => value !== id);
  const patch: Partial<Pick<FreeNote, 'linkedMeetingIds' | 'linkedItemIds' | 'noteScope'>> = {
    [key]: values,
    ...(key === 'linkedMeetingIds' && add && !current.noteScope && !(current.linkedMeetingIds?.length)
      ? { noteScope: 'free' as const }
      : {}),
  };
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
      <SearchableSelect
        v-model="meetingToLink"
        class="association-picker"
        trigger-class="mini-select"
        aria-label="选择关联会议"
        placeholder="选择会议"
        search-placeholder="搜索会议标题或日期..."
        :empty-option="{ value: '', label: '选择会议' }"
        :options="availableMeetingOptions"
      />
      <button type="button" class="btn-secondary" :disabled="!meetingToLink" @click="updateLinks('linkedMeetingIds', meetingToLink, true)">关联会议</button>
    </div>
    <div class="association-group">
      <span>需求 / 任务</span>
      <span v-for="id in itemIds" :key="id" class="association-pill">
        {{ store.workItems.find((item) => item.id === id)?.title || `${id}（已删除）` }}
        <button type="button" :aria-label="`解除需求任务关联 ${id}`" title="解除关联，保留笔记" @click="updateLinks('linkedItemIds', id, false)">×</button>
      </span>
      <SearchableSelect
        v-model="itemToLink"
        class="association-picker"
        trigger-class="mini-select"
        aria-label="选择关联需求或任务"
        placeholder="选择需求或任务"
        search-placeholder="搜索需求/任务编号或标题..."
        :empty-option="{ value: '', label: '选择需求或任务' }"
        :options="availableItemOptions"
      />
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
.association-picker { min-width: 180px; max-width: 280px; }
</style>
