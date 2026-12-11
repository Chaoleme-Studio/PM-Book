<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import RecurringOccurrenceInput from '@/components/RecurringOccurrenceInput.vue';
import { usePmBookStore } from '@/stores/pmbook';
import { clearFormDraft, loadFormDraft, saveFormDraft } from '@/utils/drafts';
import { getRecurringTaskOccurrences } from '@/utils/recurringTasks';
import { formatRecurringCompletion, recurringCompletionParts, recurringCompletionTimestamp } from '@/utils/recurringCompletion';
import { formatLocalDate, parseLocalDate } from '@/utils/week';
import type { WorkItem } from '@/types/pmbook';

const props = defineProps<{ item: WorkItem }>();
const store = usePmBookStore();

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

const recurringFrequencyDraft = ref<'weekly' | 'monthly'>('weekly');
const recurringStartDraft = ref('');
const recurringUntilDraft = ref('');
const recurringShowOnCalendarDraft = ref(false);
const recurringCompletionDate = ref('');
const recurringCompletedAt = ref('');
const recurringCompletedTime = ref('');
const recurringCompletionNote = ref('');
const recurringCompletionDrafts = ref<Record<string, RecurringCompletionEdit>>({});

let isRestoringRecurringDraft = false;
function recurringDraftKey(itemId: string): string {
  return `item-recurring-editor:${itemId}`;
}
function completionEdit(): RecurringCompletionEdit {
  return {
    completedAt: recurringCompletedAt.value,
    completedTime: recurringCompletedTime.value,
    note: recurringCompletionNote.value,
  };
}
function defaultCompletionEdit(date: string): RecurringCompletionEdit {
  const existing = date ? props.item.recurringCompletions?.find((entry) => entry.occurrenceDate === date) : undefined;
  const parts = existing ? recurringCompletionParts(existing.completedAt) : { date: store.currentDate, time: '' };
  return { completedAt: parts.date, completedTime: parts.time, note: existing?.note ?? '' };
}
function captureCompletionEdit(date: string): void {
  const current = completionEdit();
  const baseline = defaultCompletionEdit(date);
  const next = { ...recurringCompletionDrafts.value };
  if (
    current.completedAt === baseline.completedAt &&
    current.completedTime === baseline.completedTime &&
    current.note === baseline.note
  ) {
    delete next[date];
  } else {
    next[date] = current;
  }
  recurringCompletionDrafts.value = next;
}
const recurringCompletionDraftDates = computed(() =>
  Object.keys(recurringCompletionDrafts.value).sort((a, b) => b.localeCompare(a))
);

function persistRecurringEditorDraft(): void {
  if (isRestoringRecurringDraft) return;
  const item = props.item;
  const rule = item.recurrence;
  if (!rule) return;
  const draft: RecurringEditorDraft = {};
  if (
    recurringFrequencyDraft.value !== rule.frequency ||
    recurringStartDraft.value !== rule.startDate ||
    recurringUntilDraft.value !== (rule.until ?? '') ||
    recurringShowOnCalendarDraft.value !== Boolean(rule.showOnCalendar)
  ) {
    draft.rule = {
      frequency: recurringFrequencyDraft.value,
      startDate: recurringStartDraft.value,
      until: recurringUntilDraft.value,
      showOnCalendar: recurringShowOnCalendarDraft.value,
    };
  }
  if (recurringCompletionDraftDates.value.length) {
    draft.completions = { ...recurringCompletionDrafts.value };
    draft.selectedCompletionDate = recurringCompletionDate.value;
  }
  const key = recurringDraftKey(item.id);
  if (draft.rule || draft.completions) saveFormDraft(key, draft);
  else if (loadFormDraft(key)) clearFormDraft(key);
}

watch(
  [() => props.item, () => store.activeWorkspaceNamespace, () => store.isSampleMode],
  () => {
    isRestoringRecurringDraft = true;
    try {
      const item = props.item;
      const rule = item.recurrence;
      const draft = rule ? loadFormDraft<RecurringEditorDraft>(recurringDraftKey(item.id)) : null;
      recurringFrequencyDraft.value = draft?.rule?.frequency ?? rule?.frequency ?? 'weekly';
      recurringStartDraft.value = draft?.rule?.startDate ?? rule?.startDate ?? '';
      recurringUntilDraft.value = draft?.rule?.until ?? rule?.until ?? '';
      recurringShowOnCalendarDraft.value = draft?.rule?.showOnCalendar ?? Boolean(rule?.showOnCalendar);
      const completions: Record<string, RecurringCompletionEdit> = {};
      for (const [date, value] of Object.entries(draft?.completions ?? {})) {
        if (
          (date === '' || /^\d{4}-\d{2}-\d{2}$/.test(date)) &&
          value &&
          typeof value.completedAt === 'string' &&
          typeof value.completedTime === 'string' &&
          typeof value.note === 'string'
        ) {
          completions[date] = value;
        }
      }
      if (draft?.completion && !completions[draft.completion.occurrenceDate]) {
        completions[draft.completion.occurrenceDate] = {
          completedAt: draft.completion.completedAt,
          completedTime: draft.completion.completedTime,
          note: draft.completion.note,
        };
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
  },
  { immediate: true, flush: 'sync' }
);

// A refresh may replace the same rule while its editor is open. Only update
// fields that have no local draft; never overwrite a user's in-progress edits.
watch(
  () => props.item.recurrence,
  (rule) => {
    const item = props.item;
    if (isRestoringRecurringDraft || !rule || loadFormDraft<RecurringEditorDraft>(recurringDraftKey(item.id))?.rule) return;
    isRestoringRecurringDraft = true;
    try {
      recurringFrequencyDraft.value = rule.frequency;
      recurringStartDraft.value = rule.startDate;
      recurringUntilDraft.value = rule.until ?? '';
      recurringShowOnCalendarDraft.value = Boolean(rule.showOnCalendar);
    } finally {
      isRestoringRecurringDraft = false;
    }
  },
  { deep: true, flush: 'sync' }
);

watch(
  [recurringFrequencyDraft, recurringStartDraft, recurringUntilDraft, recurringShowOnCalendarDraft],
  persistRecurringEditorDraft,
  { flush: 'sync' }
);

watch(
  [recurringCompletedAt, recurringCompletedTime, recurringCompletionNote],
  () => {
    if (isRestoringRecurringDraft || !props.item.recurrence) return;
    captureCompletionEdit(recurringCompletionDate.value);
    persistRecurringEditorDraft();
  },
  { flush: 'sync' }
);

const recurringRecentOccurrences = computed(() => {
  const item = props.item;
  const rule = item.recurrence;
  if (!rule) return [];
  const anchor = rule.until && rule.until < store.currentDate ? rule.until : store.currentDate;
  const dt = parseLocalDate(anchor);
  const from = dt ? formatLocalDate(new Date(dt.getFullYear(), dt.getMonth(), dt.getDate() - 120)) : anchor;
  const dates = new Set(getRecurringTaskOccurrences(rule, from, anchor));
  for (const completion of item.recurringCompletions ?? []) dates.add(completion.occurrenceDate);
  for (const log of store.worklogs) {
    if (log.itemId === item.id && log.recurringOccurrenceDate) dates.add(log.recurringOccurrenceDate);
  }
  return [...dates]
    .sort((a, b) => b.localeCompare(a))
    .slice(0, 8)
    .map((date) => ({
      date,
      completion: (item.recurringCompletions ?? []).find((entry) => entry.occurrenceDate === date),
    }));
});

const recurringLastCompletion = computed(() =>
  [...(props.item.recurringCompletions ?? [])].sort(
    (a, b) => recurringCompletionTimestamp(b.completedAt) - recurringCompletionTimestamp(a.completedAt)
  )[0]
);

watch(
  recurringCompletionDate,
  (date, previousDate) => {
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
    } finally {
      isRestoringRecurringDraft = false;
    }
    persistRecurringEditorDraft();
  },
  { flush: 'sync' }
);

function saveRecurringRule(): void {
  const item = props.item;
  if (!item.recurrence) return;
  const saved = store.updateRecurringTask(item.id, {
    frequency: recurringFrequencyDraft.value,
    startDate: recurringStartDraft.value,
    until: recurringUntilDraft.value || undefined,
    showOnCalendar: recurringShowOnCalendarDraft.value,
  });
  if (saved) persistRecurringEditorDraft();
}

function saveRecurringCompletion(): void {
  const item = props.item;
  if (!item.recurrence || !recurringCompletionDate.value) {
    store.pushToast('请选择要记录的任务期次', 'warn');
    return;
  }
  if (!recurringCompletedAt.value) {
    store.pushToast('请填写实际完成日期', 'warn');
    return;
  }
  const existing = item.recurringCompletions?.find((entry) => entry.occurrenceDate === recurringCompletionDate.value);
  const existingParts = existing ? recurringCompletionParts(existing.completedAt) : null;
  const actual =
    existing && existingParts?.date === recurringCompletedAt.value && existingParts.time === recurringCompletedTime.value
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
</script>

<template>
  <section class="section-block" aria-label="周期任务规则与完成记录">
    <div class="section-block-title"><span>周期与完成记录</span></div>
    <div class="insp-stack-md">
      <div class="insp-grid-2">
        <label class="insp-field"><span class="kv-label">重复频率</span>
          <select v-model="recurringFrequencyDraft" class="mini-select insp-full-ctrl" aria-label="周期重复频率">
            <option value="weekly">每周</option><option value="monthly">每月</option>
          </select>
        </label>
        <label class="insp-field"><span class="kv-label">首次日期</span><input v-model="recurringStartDraft" type="date" class="mini-input insp-full-ctrl" aria-label="周期首次日期" /></label>
        <label class="insp-field"><span class="kv-label">结束日期（可选）</span><input v-model="recurringUntilDraft" type="date" class="mini-input insp-full-ctrl" aria-label="周期结束日期" /></label>
        <div class="insp-switch-row">
          <button type="button" role="switch" class="pm-switch" :aria-checked="recurringShowOnCalendarDraft" aria-label="在日历显示单日标记" @click="recurringShowOnCalendarDraft = !recurringShowOnCalendarDraft"><span class="pm-switch-thumb" /></button>
          <span>在日历显示单日标记</span>
        </div>
      </div>
      <div class="insp-form-row">
        <button type="button" class="btn-secondary" @click="saveRecurringRule">保存周期设置</button>
        <span class="insp-hint-xs">修改规则不会删除历史记录</span>
      </div>
      <div class="insp-divider-top">
        最近完成：<span v-if="recurringLastCompletion" class="mono">{{ formatRecurringCompletion(recurringLastCompletion.completedAt) }}（期次 {{ recurringLastCompletion.occurrenceDate }}）</span><span v-else class="insp-text-muted">暂无完成记录</span>
      </div>
      <div v-if="recurringRecentOccurrences.length" class="insp-stack-xs">
        <div v-for="entry in recurringRecentOccurrences" :key="entry.date" class="source-row insp-occurrence-row">
          <span class="mono">{{ entry.date }}</span>
          <span class="insp-flex-1-muted">{{ entry.completion ? `完成记录 ${formatRecurringCompletion(entry.completion.completedAt)}` : '暂无完成记录' }}</span>
          <button type="button" class="text-btn" @click="recurringCompletionDate = entry.date">{{ entry.completion ? '修改记录' : '记录完成' }}</button>
        </div>
      </div>
      <div v-if="recurringCompletionDraftDates.length" aria-label="未保存的完成记录草稿" class="insp-draft-pills">
        <span>未保存草稿：</span>
        <button v-for="date in recurringCompletionDraftDates" :key="date || 'unselected'" type="button" class="text-btn mono" @click="recurringCompletionDate = date">{{ date || '未选期次' }}</button>
      </div>
      <div class="insp-form-card insp-recurring-completion-form">
        <RecurringOccurrenceInput v-model="recurringCompletionDate" :item="item" :anchor-date="store.currentDate" label="完成期次" />
        <label class="insp-inline-field">实际完成日期 <input v-model="recurringCompletedAt" type="date" class="mini-input mono insp-date-ctrl" aria-label="实际完成日期" /></label>
        <label class="insp-inline-field">时间（可选） <input v-model="recurringCompletedTime" type="time" class="mini-input mono insp-time-ctrl" aria-label="实际完成时间（可选）" /></label>
        <input v-model="recurringCompletionNote" class="mini-input insp-recurring-note" placeholder="完成说明（可选）" aria-label="周期任务完成说明" />
        <button type="button" class="btn-secondary" @click="saveRecurringCompletion">保存完成记录</button>
      </div>
    </div>
  </section>
</template>

<style scoped>
.insp-stack-xs {
  display: flex;
  flex-direction: column;
  gap: 4px;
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

.insp-field {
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

.insp-full-ctrl {
  width: 100%;
}

.insp-text-muted {
  color: var(--text-muted);
}

.insp-hint-xs {
  font-size: 11px;
  color: var(--text-muted);
}

.insp-switch-row {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 11.5px;
}

.insp-divider-top {
  border-top: 1px solid var(--border-hairline);
  padding-top: 8px;
  font-size: 11.5px;
}

.insp-occurrence-row {
  font-size: 11px;
  gap: 8px;
}

.insp-flex-1-muted {
  flex: 1;
  color: var(--text-muted);
}

.insp-draft-pills {
  display: flex;
  gap: 5px;
  align-items: center;
  flex-wrap: wrap;
  font-size: 11px;
  color: var(--text-muted);
}

.insp-form-card {
  padding: 9px 10px;
  border-radius: var(--radius-sm);
  background: var(--bg-surface-2);
  border: 1px solid var(--border-hairline);
}

.insp-recurring-completion-form {
  display: flex;
  gap: 8px;
  align-items: center;
  flex-wrap: wrap;
}

.insp-inline-field {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: 11.5px;
  color: var(--text-secondary);
}

.insp-date-ctrl {
  min-width: 126px;
}

.insp-time-ctrl {
  min-width: 96px;
}

.insp-recurring-note {
  flex: 1 1 140px;
  min-width: 130px;
}
</style>
