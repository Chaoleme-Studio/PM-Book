<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { usePmBookStore } from '@/stores/pmbook';
import { getRecurringTaskOccurrences } from '@/utils/recurringTasks';
import { formatLocalDate, parseLocalDate } from '@/utils/week';
import type { WorkItem } from '@/types/pmbook';

const props = withDefaults(defineProps<{
  item: WorkItem;
  anchorDate: string;
  modelValue: string;
  label?: string;
}>(), { label: '任务期次' });
const emit = defineEmits<{ 'update:modelValue': [value: string] }>();
const store = usePmBookStore();
const manual = ref(false);

watch(() => props.item.id, () => { manual.value = false; });

function shiftDays(value: string, days: number): string {
  const date = parseLocalDate(value);
  if (!date) return value;
  return formatLocalDate(new Date(date.getFullYear(), date.getMonth(), date.getDate() + days));
}

// Keep choices bounded even for a series that runs for years. Historical
// references survive rule changes; older dates may also be entered directly.
const choices = computed(() => {
  const rule = props.item.recurrence;
  if (!rule) return [];
  let anchor = props.anchorDate || rule.startDate;
  if (anchor < rule.startDate) anchor = rule.startDate;
  if (rule.until && anchor > rule.until) anchor = rule.until;
  const dates = new Set(getRecurringTaskOccurrences(rule, shiftDays(anchor, -62), shiftDays(anchor, 62)));
  for (const completion of props.item.recurringCompletions ?? []) dates.add(completion.occurrenceDate);
  for (const log of store.worklogs) {
    if (log.itemId === props.item.id && log.recurringOccurrenceDate) dates.add(log.recurringOccurrenceDate);
  }
  if (props.modelValue) dates.add(props.modelValue);
  return [...dates].filter(Boolean).sort((a, b) => b.localeCompare(a));
});

function onSelect(event: Event): void {
  const value = (event.target as HTMLSelectElement).value;
  if (value === '__manual__') {
    manual.value = true;
    return;
  }
  emit('update:modelValue', value);
}
</script>

<template>
  <label class="recurring-occurrence-input">
    <span class="occurrence-label">{{ label }}</span>
    <select v-if="!manual" class="mini-select mono" :value="modelValue" :aria-label="label" @change="onSelect">
      <option value="">请选择期次</option>
      <option v-for="date in choices" :key="date" :value="date">{{ date }}</option>
      <option value="__manual__">输入其他日期…</option>
    </select>
    <template v-else>
      <input :value="modelValue" type="date" class="mini-input mono" :aria-label="label" @input="emit('update:modelValue', ($event.target as HTMLInputElement).value)" />
      <button type="button" class="text-btn" @click="manual = false">选择期次</button>
    </template>
  </label>
</template>

<style scoped>
.recurring-occurrence-input {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  flex-wrap: wrap;
  min-width: 0;
}

.occurrence-label {
  font-size: 11px;
  color: var(--text-muted);
}
</style>
