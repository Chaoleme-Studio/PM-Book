<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { Check, Pencil, Trash2, X } from 'lucide-vue-next';
import { usePmBookStore } from '@/stores/pmbook';
import { getWeekRange, isDateInWeek } from '@/utils/week';
import type { WorkItem, Worklog, WorklogEntryType } from '@/types/pmbook';

type StatPeriod = 'day' | 'week' | 'month' | 'all';

const PERIOD_OPTIONS: Array<{ key: StatPeriod; label: string }> = [
  { key: 'day', label: '今日' },
  { key: 'week', label: '本周' },
  { key: 'month', label: '本月' },
  { key: 'all', label: '全部历史' },
];

const store = usePmBookStore();
const today = computed(() => store.currentDate);

// Quick Composer state
const logDate = ref<string>(store.currentDate);
const personId = ref<string>('U-ME');
const projectId = ref<string>(store.scopedProject?.id ?? '');
const itemId = ref<string>('');
const hoursInput = ref<string>('');
const workCategory = ref<string>('');
const entryType = ref<WorklogEntryType | ''>('');
const note = ref<string>('');

// Period & preview state
const showDraftPreview = ref(false);
const statPeriod = ref<StatPeriod>('week');
const expandedSnapshotIds = ref<string[]>([]);

// Inline editing state
const editingId = ref<string | null>(null);
const editDate = ref<string>('');
const editPersonId = ref<string>('U-ME');
const editProjectId = ref<string>('');
const editItemId = ref<string>('');
const editHoursInput = ref<string>('');
const editWorkCategory = ref<string>('');
const editEntryType = ref<WorklogEntryType | ''>('');
const editNote = ref<string>('');

function entryTypeBadge(t?: WorklogEntryType): { label: string; tone: string } | null {
  if (t === 'actual') return { label: '实际', tone: 'ok' };
  if (t === 'planned') return { label: '计划', tone: 'violet' };
  if (t === 'prefill') return { label: '预填', tone: 'warn' };
  return null;
}

const weekRange = computed(() => getWeekRange(today.value));

const periodLabel = computed<string>(() => {
  return PERIOD_OPTIONS.find((p) => p.key === statPeriod.value)?.label ?? '本周';
});

const periodRangeHint = computed<string>(() => {
  if (statPeriod.value === 'day') return today.value;
  if (statPeriod.value === 'week') return `${weekRange.value.start} ~ ${weekRange.value.end}`;
  if (statPeriod.value === 'month') return `${today.value.slice(0, 7)} 全月`;
  return '全部历史';
});

watch(
  () => [store.scopedProject?.id, store.projects.map((p) => p.id).join(',')],
  () => {
    if (store.scopedProject) {
      projectId.value = store.scopedProject.id;
    } else if (projectId.value && !store.projects.some((p) => p.id === projectId.value)) {
      projectId.value = '';
    }
  }
);

const selectableItems = computed<WorkItem[]>(() => {
  if (!projectId.value) return store.workItems;
  return store.workItems.filter(
    (w) => w.projectId === projectId.value || w.relatedProjectIds.includes(projectId.value)
  );
});

const activeSelectableItems = computed<WorkItem[]>(() =>
  selectableItems.value.filter((w) => w.status !== '已完成' && w.status !== '已终止')
);

const closedSelectableItems = computed<WorkItem[]>(() =>
  selectableItems.value.filter((w) => w.status === '已完成' || w.status === '已终止')
);

const editSelectableItems = computed<WorkItem[]>(() => {
  const base = !editProjectId.value
    ? store.workItems
    : store.workItems.filter(
        (w) => w.projectId === editProjectId.value || w.relatedProjectIds.includes(editProjectId.value)
      );
  if (editItemId.value && !base.some((w) => w.id === editItemId.value)) {
    const current = store.workItems.find((w) => w.id === editItemId.value);
    if (current) return [current, ...base];
  }
  return base;
});

const editActiveSelectableItems = computed<WorkItem[]>(() =>
  editSelectableItems.value.filter((w) => w.status !== '已完成' && w.status !== '已终止')
);

const editClosedSelectableItems = computed<WorkItem[]>(() =>
  editSelectableItems.value.filter((w) => w.status === '已完成' || w.status === '已终止')
);

watch(projectId, () => {
  if (itemId.value && !selectableItems.value.some((w) => w.id === itemId.value)) {
    itemId.value = '';
  }
});

watch(itemId, (iid) => {
  if (iid && !projectId.value) {
    const linked = store.workItems.find((w) => w.id === iid);
    if (linked?.projectId) {
      projectId.value = linked.projectId;
    }
  }
});

watch(editItemId, (iid) => {
  if (iid && !editProjectId.value) {
    const linked = store.workItems.find((w) => w.id === iid);
    if (linked?.projectId) {
      editProjectId.value = linked.projectId;
    }
  }
});

watch(
  () => store.activePeople.map((p) => p.id).join(','),
  () => {
    if (personId.value && !store.activePeople.some((p) => p.id === personId.value)) {
      personId.value = store.activePeople[0]?.id ?? 'U-ME';
    }
  }
);

const composerArchivedProject = computed(() => {
  if (!projectId.value) return null;
  const found = store.getProject(projectId.value);
  return found?.archived ? found : null;
});

const editingWorklog = computed<Worklog | null>(() =>
  editingId.value ? store.worklogs.find((w) => w.id === editingId.value) ?? null : null
);

const editPersonOptions = computed(() => {
  const activeIds = new Set(store.activePeople.map((p) => p.id));
  const opts = store.activePeople.map((p) => ({ id: p.id, label: p.name }));
  const extraIds = new Set<string>();
  if (editingWorklog.value?.personId && !activeIds.has(editingWorklog.value.personId)) {
    extraIds.add(editingWorklog.value.personId);
  }
  if (editPersonId.value && !activeIds.has(editPersonId.value)) {
    extraIds.add(editPersonId.value);
  }
  for (const pid of extraIds) {
    const found = store.people.find((p) => p.id === pid);
    if (found) {
      opts.push({ id: found.id, label: `${found.name} (已停用)` });
    }
  }
  return opts;
});

const editProjectOptions = computed(() => {
  const activeIds = new Set(store.activeProjects.map((p) => p.id));
  const opts = store.activeProjects.map((p) => ({ id: p.id, label: p.name }));
  const extraIds = new Set<string>();
  if (editingWorklog.value?.projectId && !activeIds.has(editingWorklog.value.projectId)) {
    extraIds.add(editingWorklog.value.projectId);
  }
  if (editProjectId.value && !activeIds.has(editProjectId.value)) {
    extraIds.add(editProjectId.value);
  }
  for (const projId of extraIds) {
    const found = store.projects.find((p) => p.id === projId);
    if (found) {
      opts.push({ id: found.id, label: `${found.name} (已归档)` });
    }
  }
  return opts;
});

function parseOptionalHours(rawVal: string): { valid: boolean; value: number | null } {
  const trimmed = String(rawVal ?? '').trim();
  if (!trimmed) return { valid: true, value: null };
  const num = Number(trimmed);
  if (!Number.isFinite(num) || num <= 0 || num > 24) {
    return { valid: false, value: null };
  }
  return { valid: true, value: num };
}

function matchesPeriod(dateStr: string, period: StatPeriod, refDate: string): boolean {
  if (period === 'all') return true;
  if (period === 'day') return dateStr === refDate;
  if (period === 'week') return isDateInWeek(dateStr, refDate);
  if (period === 'month') return dateStr.slice(0, 7) === refDate.slice(0, 7);
  return true;
}

const scopedLogs = computed<Worklog[]>(() => {
  const pid = store.activeTab.projectId;
  if (!pid) return store.worklogs;
  return store.worklogs.filter((wl) => wl.projectId === pid);
});

const scopedWeekLogs = computed<Worklog[]>(() => {
  return scopedLogs.value.filter((wl) => isDateInWeek(wl.date, today.value));
});

const visibleLogs = computed<Worklog[]>(() => {
  return scopedLogs.value.filter((wl) => matchesPeriod(wl.date, statPeriod.value, today.value));
});

const visibleTotalHours = computed<number>(() =>
  visibleLogs.value.reduce((sum, wl) => sum + (wl.hours ?? 0), 0)
);

const visiblePendingCount = computed<number>(() =>
  visibleLogs.value.filter((wl) => wl.hours === null).length
);

const todayMyHours = computed<number>(() => {
  return store.worklogs
    .filter((wl) => wl.personId === 'U-ME' && wl.date === today.value)
    .reduce((sum, x) => sum + (x.hours ?? 0), 0);
});

function dateBadge(dateStr: string): { label: string; tone: string } {
  const cur = today.value;
  if (dateStr === cur) return { label: '今日', tone: 'ok' };
  if (dateStr > cur) return { label: '排期', tone: 'violet' };
  if (isDateInWeek(dateStr, cur)) return { label: '本周', tone: 'accent' };
  return { label: '历史', tone: 'slate' };
}

interface ProjectHourRow {
  key: string;
  name: string;
  hours: number;
  pendingCount: number;
  color: string;
  percent: number;
}

const byProjectRows = computed<ProjectHourRow[]>(() => {
  const map: Record<string, { hours: number; pendingCount: number }> = {};
  visibleLogs.value.forEach((wl) => {
    const key = wl.projectId || 'COMMON';
    if (!map[key]) map[key] = { hours: 0, pendingCount: 0 };
    if (wl.hours === null) {
      map[key].pendingCount += 1;
    } else {
      map[key].hours += wl.hours;
    }
  });
  const maxHours = Math.max(
    store.hoursPerDay * 2,
    ...Object.values(map).map((x) => x.hours),
    1
  );
  return Object.entries(map)
    .sort((a, b) => b[1].hours - a[1].hours || b[1].pendingCount - a[1].pendingCount)
    .map(([pid, stats]) => {
      const proj = pid === 'COMMON' ? null : store.getProject(pid);
      return {
        key: pid,
        name: proj ? proj.name : '日常项目管理与协同',
        hours: stats.hours,
        pendingCount: stats.pendingCount,
        color: proj ? proj.color : 'var(--accent)',
        percent: Math.min(100, Math.round((stats.hours / maxHours) * 100)),
      };
    });
});

const weeklyDraftText = computed<string>(() => {
  const range = weekRange.value;
  const logs = scopedWeekLogs.value;
  const totalH = logs.reduce((s, l) => s + (l.hours ?? 0), 0);
  const totalDays = store.hoursToManDays(totalH);
  const pending = logs.filter((l) => l.hours === null).length;
  const scopeSuffix = store.scopedProject ? ` · ${store.scopedProject.name}` : '';
  if (logs.length === 0) {
    return [
      `# 本周工作汇报草稿 (${range.label}${scopeSuffix})`,
      `- 统计周期：${range.start} ~ ${range.end}`,
      '- 本周尚无工时与推进流水，请先登记工作记录。',
    ].join('\n');
  }
  const lines = [
    `# 本周工作汇报草稿 (${range.label}${scopeSuffix})`,
    `- 统计周期：${range.start} ~ ${range.end}`,
    `- 本周记录：${logs.length} 条 · 已登记工时 ${totalH.toFixed(1)}h（${totalDays.toFixed(2)} 人天，按 ${store.hoursPerDay}h/人天折算）${pending > 0 ? ` · 另有 ${pending} 条待补工时` : ''}`,
    '',
    '## 本周重点推进明细（附出处）',
    ...logs.map((wl) => {
      const projName = wl.projectId ? store.getProject(wl.projectId)?.name ?? wl.projectId : '日常跨项目协调';
      const personName = store.getPerson(wl.personId).name;
      const refTag = wl.itemId ? ` [${wl.itemId}]` : '';
      const hrsText = wl.hours !== null ? `${wl.hours.toFixed(1)}h` : '待补工时';
      return `- [${wl.date}] ${personName} · ${projName}${refTag}（${hrsText}）：${wl.note}`;
    }),
  ];
  return lines.join('\n');
});

const composerHoursCheck = computed(() => parseOptionalHours(hoursInput.value));

const canSubmit = computed<boolean>(
  () => note.value.trim().length > 0 && composerHoursCheck.value.valid
);

function onHoursInput(event: Event): void {
  hoursInput.value = (event.target as HTMLInputElement).value;
}

function onEditHoursInput(event: Event): void {
  editHoursInput.value = (event.target as HTMLInputElement).value;
}

function submitWorklog(): void {
  const cleanNote = note.value.trim();
  if (!canSubmit.value || !cleanNote) return;
  const effectiveProjId =
    projectId.value ||
    (itemId.value ? store.workItems.find((w) => w.id === itemId.value)?.projectId || '' : '');
  store.addWorklog(
    effectiveProjId,
    itemId.value,
    composerHoursCheck.value.value,
    cleanNote,
    logDate.value || store.currentDate,
    personId.value || 'U-ME',
    true,
    {
      workCategory: workCategory.value || undefined,
      entryType: entryType.value || undefined,
    }
  );
  note.value = '';
  hoursInput.value = '';
  // Keep last selected workCategory for effortless consecutive logging!
}

function startEdit(wl: Worklog): void {
  editingId.value = wl.id;
  editDate.value = wl.date;
  editPersonId.value = wl.personId;
  editProjectId.value = wl.projectId;
  editItemId.value = wl.itemId;
  editHoursInput.value = wl.hours !== null ? String(wl.hours) : '';
  editWorkCategory.value = wl.workCategory ?? '';
  editEntryType.value = wl.entryType ?? '';
  editNote.value = wl.note;
}

function cancelEdit(): void {
  editingId.value = null;
}

const editHoursCheck = computed(() => parseOptionalHours(editHoursInput.value));

function saveEdit(worklogId: string): void {
  const cleanNote = editNote.value.trim();
  if (!cleanNote) {
    store.pushToast('工作内容说明不能为空', 'warn');
    return;
  }
  if (!editHoursCheck.value.valid) {
    store.pushToast('工时须留空或填写 0 ~ 24 之间的正数', 'warn');
    return;
  }
  const existing = store.worklogs.find((wl) => wl.id === worklogId);
  const selectedItem = editItemId.value
    ? store.workItems.find((item) => item.id === editItemId.value)
    : undefined;
  const effectiveEditProjectId = editProjectId.value || selectedItem?.projectId || '';
  if (
    existing && selectedItem && effectiveEditProjectId &&
    (existing.projectId !== effectiveEditProjectId || existing.itemId !== editItemId.value) &&
    selectedItem.projectId !== effectiveEditProjectId &&
    !selectedItem.relatedProjectIds.includes(effectiveEditProjectId)
  ) {
    store.pushToast('所选事项未关联该项目，请选择该项目的事项或先解除事项关联', 'warn');
    return;
  }
  store.updateWorklog(worklogId, {
    date: editDate.value || store.currentDate,
    personId: editPersonId.value || 'U-ME',
    projectId: effectiveEditProjectId,
    itemId: editItemId.value,
    hours: editHoursCheck.value.value,
    workCategory: editWorkCategory.value,
    entryType: editEntryType.value,
    note: cleanNote,
  });
  editingId.value = null;
}

function removeWorklog(wl: Worklog): void {
  const projName = wl.projectId ? store.getProject(wl.projectId)?.name ?? wl.projectId : '日常跨项目协调';
  const hrsLabel = wl.hours !== null ? `${wl.hours.toFixed(1)}h` : '待补工时';
  store.openConfirmDialog({
    title: '确认删除工作记录',
    message: `确定要删除 ${wl.date} · ${store.getPerson(wl.personId).name}（${projName} · ${hrsLabel}）的工作记录「${wl.note}」吗？删除后将同步重算项目已用人天。`,
    confirmText: '确认删除',
    danger: true,
    onConfirm: () => {
      if (editingId.value === wl.id) editingId.value = null;
      store.deleteWorklog(wl.id);
    },
  });
}

function isSnapshotExpanded(id: string): boolean {
  return expandedSnapshotIds.value.includes(id);
}

function toggleSnapshot(id: string): void {
  const idx = expandedSnapshotIds.value.indexOf(id);
  if (idx >= 0) {
    expandedSnapshotIds.value.splice(idx, 1);
  } else {
    expandedSnapshotIds.value.push(id);
  }
}

async function copySnapshotMarkdown(text: string): Promise<void> {
  if (!text) return;
  try {
    await navigator.clipboard.writeText(text);
    store.pushToast('已复制周报快照 Markdown', 'success');
  } catch {
    store.pushToast('复制失败，请手动选中文本复制', 'warn');
  }
}
</script>

<template>
  <div>
    <!-- View Header -->
    <div class="view-header">
      <div>
        <div class="view-title-row">
          <h1 class="view-title">统一工作记录、工时人天与周报快照</h1>
          <span class="pill ok tabular">
            今日本人已登记工时 {{ todayMyHours.toFixed(1) }}h ({{ store.hoursToManDays(todayMyHours).toFixed(2) }}人天 · 按 {{ store.hoursPerDay }}h/人天)
          </span>
        </div>
        <p class="view-subtitle">
          支持任意日期补录与代填，工时可先留空后续补填；日报、周报、月报与项目人天共用同一份真实记录，冻结后永久留存完整明细。
        </p>
      </div>
      <div class="view-toolbar">
        <button
          type="button"
          class="btn-secondary"
          @click="showDraftPreview = !showDraftPreview"
        >
          {{ showDraftPreview ? '收起周报草稿' : '📄 生成本周报草稿 (带出处)' }}
        </button>
        <button
          type="button"
          class="btn-primary"
          @click="store.freezeWeeklySnapshot(store.activeTab.projectId, today)"
        >
          🔒 冻结本周报快照
        </button>
      </div>
    </div>

    <!-- Optional Live Weekly Report Draft Preview -->
    <div v-if="showDraftPreview" class="panel-card">
      <div class="panel-head">
        <div class="panel-title">
          📄 本周报实时草稿 · {{ weekRange.label }}（{{ weekRange.start }} ~ {{ weekRange.end }}）
        </div>
        <div style="display: flex; gap: 10px; align-items: center">
          <button
            type="button"
            class="text-btn"
            @click="copySnapshotMarkdown(weeklyDraftText)"
          >
            复制草稿
          </button>
          <button type="button" class="text-btn" @click="showDraftPreview = false">关闭</button>
        </div>
      </div>
      <div class="panel-body padded">
        <pre
          class="mono"
          style="margin: 0; font-size: 12px; line-height: 1.6; white-space: pre-wrap; color: var(--text-secondary)"
        >{{ weeklyDraftText }}</pre>
      </div>
    </div>

    <!-- Vertical Worklog Stack: Composer -> Full-width Table -> Summary & Snapshots -->
    <div class="worklog-stack">
      <!-- Top: Quick Worklog Composer: Arbitrary Date + Any Person + Optional Hours -->
      <form class="panel-card" style="margin-bottom: 0" @submit.prevent="submitWorklog">
        <div class="panel-head">
          <div class="panel-title">
            ⏱ 快速登记工作与工时（支持补录历史/预填排期、代填成员，工时可留空后续补填）
          </div>
          <span style="font-size: 11px; color: var(--text-muted)">
            折算口径：按 {{ store.hoursPerDay }}h/人天
          </span>
        </div>
        <div
          class="panel-body padded"
          style="display: flex; gap: 8px; flex-wrap: wrap; align-items: center"
        >
          <input
            v-model="logDate"
            type="date"
            class="mini-input mono tabular"
            style="width: 136px"
            aria-label="工作日期"
            title="支持任意过去、今天或未来日期"
          />

          <select
            v-model="personId"
            class="mini-select"
            style="width: 116px"
            aria-label="执行人"
          >
            <option v-for="person in store.activePeople" :key="person.id" :value="person.id">
              {{ person.name }}
            </option>
          </select>

          <select
            v-model="projectId"
            class="mini-select"
            style="width: 170px"
            aria-label="归属项目"
          >
            <option value="">日常跨项目协调 (无归属项目)</option>
            <option v-for="p in store.activeProjects" :key="p.id" :value="p.id">
              {{ p.name }}
            </option>
            <option v-if="composerArchivedProject" :value="composerArchivedProject.id">
              {{ composerArchivedProject.name }} (已归档)
            </option>
          </select>

          <select
            v-model="itemId"
            class="mini-select"
            style="width: 195px"
            aria-label="关联事项"
          >
            <option value="">日常管理工作 (不绑具体事项)</option>
            <optgroup v-if="activeSelectableItems.length > 0" label="活跃事项">
              <option v-for="w in activeSelectableItems" :key="w.id" :value="w.id">
                {{ w.id }} · {{ w.title.slice(0, 14) }}
              </option>
            </optgroup>
            <optgroup
              v-if="closedSelectableItems.length > 0"
              label="已完成 / 已终止（可补录历史工时）"
            >
              <option v-for="w in closedSelectableItems" :key="w.id" :value="w.id">
                {{ w.id }} · [{{ w.status }}] {{ w.title.slice(0, 12) }}
              </option>
            </optgroup>
          </select>

          <select
            v-model="workCategory"
            class="mini-select"
            style="width: 118px"
            aria-label="工作类别（可选）"
            title="可选工作类别（用于按活动维度统计，默认继承上次选择）"
          >
            <option value="">类别：未分类</option>
            <option v-for="cat in store.allWorkCategories" :key="cat" :value="cat">
              {{ cat }}
            </option>
          </select>

          <select
            v-model="entryType"
            class="mini-select"
            style="width: 102px"
            aria-label="记录性质（可选）"
            title="可选标记为实际、计划或预填（留空不自动猜测）"
          >
            <option value="">性质：未标</option>
            <option value="actual">实际投入</option>
            <option value="planned">计划排期</option>
            <option value="prefill">预填记录</option>
          </select>

          <div style="display: inline-flex; align-items: center; gap: 4px">
            <input
              :value="hoursInput"
              type="number"
              class="mini-input tabular"
              style="width: 84px"
              step="0.5"
              placeholder="可空/补填"
              aria-label="投入工时（可选）"
              @input="onHoursInput"
            />
            <span style="font-size: 12px; color: var(--text-muted)">h</span>
          </div>

          <input
            v-model="note"
            type="text"
            class="mini-input"
            style="flex: 1; min-width: 210px"
            placeholder="做了什么具体推进？先记内容、工时留空也可保存..."
          />

          <button type="submit" class="btn-primary" :disabled="!canSubmit">
            {{ hoursInput.trim() ? '记入工时' : '保存工作记录' }}
          </button>
        </div>
      </form>

      <!-- Middle: Full-width Worklogs Table with Day/Week/Month/All Filter & Inline Edit/Delete -->
      <div class="panel-card" style="margin-bottom: 0">
        <div class="panel-head" style="flex-wrap: wrap">
          <div style="display: flex; align-items: center; gap: 10px; flex-wrap: wrap">
            <div class="panel-title">工作流水明细 ({{ visibleLogs.length }} 条)</div>
            <div class="seg-group" role="tablist" aria-label="统计周期切换">
              <button
                v-for="opt in PERIOD_OPTIONS"
                :key="opt.key"
                type="button"
                class="seg-btn"
                :class="{ active: statPeriod === opt.key }"
                @click="statPeriod = opt.key"
              >
                {{ opt.label }}
              </button>
            </div>
          </div>
          <span class="mono tabular" style="font-size: 11.5px; color: var(--text-secondary)">
            {{ periodLabel }}已登记工时 <strong>{{ visibleTotalHours.toFixed(1) }}h</strong> ·
            {{ store.hoursToManDays(visibleTotalHours).toFixed(2) }} 人天（按 {{ store.hoursPerDay }}h/人天）
            <span v-if="visiblePendingCount > 0" class="pill warn" style="margin-left: 5px">
              {{ visiblePendingCount }} 条待补工时
            </span>
          </span>
        </div>

        <div class="dense-table-wrap">
          <table class="dense-table">
            <thead>
              <tr>
                <th style="white-space: nowrap">日期</th>
                <th style="white-space: nowrap">执行人</th>
                <th style="white-space: nowrap">归属项目 / 事项</th>
                <th class="cell-wrap">工作内容说明</th>
                <th style="white-space: nowrap">已登记工时</th>
                <th style="text-align: right; white-space: nowrap">操作</th>
              </tr>
            </thead>
            <tbody>
              <tr
                v-for="wl in visibleLogs"
                :key="wl.id"
                :style="editingId === wl.id ? 'background: var(--bg-active); cursor: default' : 'cursor: default'"
              >
                <!-- Inline Edit Mode -->
                <template v-if="editingId === wl.id">
                  <td style="white-space: nowrap">
                    <input
                      v-model="editDate"
                      type="date"
                      class="mini-input mono tabular"
                      style="width: 124px; height: 25px; font-size: 11.5px"
                      aria-label="编辑日期"
                    />
                  </td>
                  <td style="white-space: nowrap">
                    <select
                      v-model="editPersonId"
                      class="mini-select"
                      style="width: 96px; height: 25px; font-size: 11.5px"
                      aria-label="编辑执行人"
                    >
                      <option v-for="p in editPersonOptions" :key="p.id" :value="p.id">
                        {{ p.label }}
                      </option>
                    </select>
                  </td>
                  <td>
                    <div style="display: flex; flex-direction: column; gap: 4px; min-width: 145px">
                      <select
                        v-model="editProjectId"
                        class="mini-select"
                        style="height: 24px; font-size: 11px"
                        aria-label="编辑归属项目"
                      >
                        <option value="">日常跨项目协调</option>
                        <option v-for="p in editProjectOptions" :key="p.id" :value="p.id">
                          {{ p.label }}
                        </option>
                      </select>
                      <select
                        v-model="editItemId"
                        class="mini-select"
                        style="height: 24px; font-size: 11px"
                        aria-label="编辑关联事项"
                      >
                        <option value="">不绑具体事项</option>
                        <optgroup v-if="editActiveSelectableItems.length > 0" label="活跃事项">
                          <option v-for="w in editActiveSelectableItems" :key="w.id" :value="w.id">
                            {{ w.id }} · {{ w.title.slice(0, 12) }}
                          </option>
                        </optgroup>
                        <optgroup
                          v-if="editClosedSelectableItems.length > 0"
                          label="已完成 / 已终止（可补录历史工时）"
                        >
                          <option v-for="w in editClosedSelectableItems" :key="w.id" :value="w.id">
                            {{ w.id }} · [{{ w.status }}] {{ w.title.slice(0, 10) }}
                          </option>
                        </optgroup>
                      </select>
                    </div>
                  </td>
                  <td class="cell-wrap">
                    <div style="display: flex; flex-direction: column; gap: 4px">
                      <input
                        v-model="editNote"
                        type="text"
                        class="mini-input"
                        style="width: 100%; height: 25px; font-size: 11.5px"
                        aria-label="编辑工作内容"
                        @keydown.enter.prevent="saveEdit(wl.id)"
                        @keydown.esc.prevent="cancelEdit"
                      />
                      <div style="display: flex; gap: 5px; flex-wrap: wrap">
                        <select
                          v-model="editWorkCategory"
                          class="mini-select"
                          style="height: 23px; font-size: 11px; width: 112px"
                          aria-label="编辑工作类别"
                        >
                          <option value="">未分类</option>
                          <option v-for="cat in store.allWorkCategories" :key="cat" :value="cat">
                            {{ cat }}
                          </option>
                        </select>
                        <select
                          v-model="editEntryType"
                          class="mini-select"
                          style="height: 23px; font-size: 11px; width: 96px"
                          aria-label="编辑记录性质"
                        >
                          <option value="">性质未标</option>
                          <option value="actual">实际</option>
                          <option value="planned">计划</option>
                          <option value="prefill">预填</option>
                        </select>
                      </div>
                    </div>
                  </td>
                  <td style="white-space: nowrap">
                    <input
                      :value="editHoursInput"
                      type="number"
                      class="mini-input tabular"
                      style="width: 68px; height: 25px; font-size: 11.5px"
                      step="0.5"
                      placeholder="留空待补"
                      aria-label="编辑工时"
                      @input="onEditHoursInput"
                      @keydown.enter.prevent="saveEdit(wl.id)"
                    />
                  </td>
                  <td style="white-space: nowrap; text-align: right">
                    <div class="row-icon-actions">
                      <button
                        type="button"
                        class="row-icon-btn active"
                        title="保存修改"
                        @click="saveEdit(wl.id)"
                      >
                        <Check :size="13" />
                      </button>
                      <button
                        type="button"
                        class="row-icon-btn"
                        title="取消编辑"
                        @click="cancelEdit"
                      >
                        <X :size="13" />
                      </button>
                    </div>
                  </td>
                </template>

                <!-- Normal Display Mode -->
                <template v-else>
                  <td class="mono tabular" style="font-size: 11.5px; white-space: nowrap">
                    <span>{{ wl.date }}</span>
                    <span
                      class="pill pill-square"
                      :class="dateBadge(wl.date).tone"
                      style="margin-left: 5px; font-size: 10px; padding: 1px 5px"
                    >
                      {{ dateBadge(wl.date).label }}
                    </span>
                  </td>
                  <td style="white-space: nowrap">
                    <span
                      class="mention-tag"
                      @click="store.openInspector('person', wl.personId)"
                    >
                      {{ store.getPerson(wl.personId).name.split(' ')[0] }}
                    </span>
                  </td>
                  <td>
                    <div style="display: flex; align-items: center; gap: 5px; flex-wrap: wrap">
                      <span
                        v-if="wl.projectId && store.getProject(wl.projectId)"
                        class="pill slate pill-square"
                      >
                        {{ store.getProject(wl.projectId)?.name }}
                      </span>
                      <span v-else class="pill accent pill-square">跨项目日常管理</span>
                      <span
                        v-if="wl.itemId"
                        class="item-ref-tag"
                        @click="store.openInspector('item', wl.itemId)"
                      >
                        {{ wl.itemId }}
                      </span>
                    </div>
                  </td>
                  <td class="cell-wrap">
                    <div style="display: flex; align-items: baseline; gap: 5px; flex-wrap: wrap">
                      <span
                        v-if="wl.workCategory"
                        class="pill slate pill-square"
                        style="font-size: 10px; padding: 1px 5px"
                      >
                        {{ wl.workCategory }}
                      </span>
                      <span
                        v-if="entryTypeBadge(wl.entryType)"
                        class="pill"
                        :class="entryTypeBadge(wl.entryType)!.tone"
                        style="font-size: 10px; padding: 1px 5px"
                      >
                        {{ entryTypeBadge(wl.entryType)!.label }}
                      </span>
                      <span>{{ wl.note }}</span>
                    </div>
                  </td>
                  <td class="mono tabular" style="white-space: nowrap">
                    <span v-if="wl.hours !== null" style="font-weight: 650">
                      {{ wl.hours.toFixed(1) }}h
                    </span>
                    <span
                      v-else
                      class="pill warn"
                      style="cursor: pointer"
                      title="点击补填工时"
                      @click="startEdit(wl)"
                    >
                      待补工时
                    </span>
                  </td>
                  <td style="white-space: nowrap; text-align: right">
                    <div class="row-icon-actions">
                      <button
                        type="button"
                        class="row-icon-btn"
                        title="编辑该条工作记录"
                        @click="startEdit(wl)"
                      >
                        <Pencil :size="13" />
                      </button>
                      <button
                        type="button"
                        class="row-icon-btn danger"
                        title="删除该条工作记录"
                        @click="removeWorklog(wl)"
                      >
                        <Trash2 :size="13" />
                      </button>
                    </div>
                  </td>
                </template>
              </tr>

              <tr v-if="visibleLogs.length === 0">
                <td
                  colspan="6"
                  style="text-align: center; padding: 30px; color: var(--text-muted)"
                >
                  {{ periodLabel }}（{{ periodRangeHint }}）暂无工作流水，可在上方登记任意日期记录或切换统计周期。
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>

      <!-- Bottom: 2-Column Summary Grid (Project Hours Breakdown + Frozen Weekly Report Snapshots) -->
      <div class="worklog-summary-grid">
        <div class="panel-card" style="margin-bottom: 0">
          <div class="panel-head" style="flex-wrap: wrap">
            <div>
              <div class="panel-title">各项目已登记工时与人天汇总</div>
              <div style="font-size: 11px; color: var(--text-muted); margin-top: 2px">
                {{ periodLabel }}（{{ periodRangeHint }}）· 按 {{ store.hoursPerDay }}h/人天折算
              </div>
            </div>
            <div class="seg-group">
              <button
                v-for="opt in PERIOD_OPTIONS"
                :key="opt.key"
                type="button"
                class="seg-btn"
                :class="{ active: statPeriod === opt.key }"
                @click="statPeriod = opt.key"
              >
                {{ opt.label }}
              </button>
            </div>
          </div>
          <div
            class="panel-body padded"
            style="display: flex; flex-direction: column; gap: 9px"
          >
            <div
              v-if="byProjectRows.length === 0"
              style="font-size: 12px; color: var(--text-muted); text-align: center; padding: 12px 0"
            >
              {{ periodLabel }}暂无已登记工时记录，可切换「全部历史」或先在上方填报。
            </div>
            <div v-for="row in byProjectRows" :key="row.key">
              <div
                style="display: flex; justify-content: space-between; align-items: center; gap: 8px; font-size: 12px; margin-bottom: 3px"
              >
                <span style="font-weight: 550; overflow: hidden; text-overflow: ellipsis; white-space: nowrap">
                  {{ row.name }}
                </span>
                <span class="mono tabular" style="flex-shrink: 0">
                  已登记 {{ row.hours.toFixed(1) }}h ({{ store.hoursToManDays(row.hours).toFixed(2) }} 人天)
                  <span v-if="row.pendingCount > 0" class="pill warn" style="margin-left: 4px; font-size: 10px">
                    待补 {{ row.pendingCount }}
                  </span>
                </span>
              </div>
              <div class="progress-track" style="width: 100%">
                <div
                  class="progress-fill"
                  :style="{ width: `${row.percent}%`, background: row.color }"
                />
              </div>
            </div>
          </div>
        </div>

        <div class="panel-card" style="margin-bottom: 0">
          <div class="panel-head">
            <div class="panel-title">
              🔒 已冻结历史周报快照 ({{ store.reportSnapshots.length }})
            </div>
          </div>
          <div
            class="panel-body padded"
            style="display: flex; flex-direction: column; gap: 8px"
          >
            <div
              v-if="store.reportSnapshots.length === 0"
              style="font-size: 12px; color: var(--text-muted); text-align: center; padding: 14px 0"
            >
              暂无已冻结周报快照，点击右上角「🔒 冻结本周报快照」即可保存包含完整明细与来源的不可篡改归档。
            </div>
            <div
              v-for="r in store.reportSnapshots"
              :key="r.id"
              class="section-block"
              style="margin: 0"
            >
              <div
                style="cursor: pointer"
                @click="toggleSnapshot(r.id)"
              >
                <div
                  style="display: flex; justify-content: space-between; align-items: center; gap: 6px; margin-bottom: 4px"
                >
                  <strong style="font-size: 12.5px">{{ r.period }}</strong>
                  <div style="display: flex; align-items: center; gap: 6px; flex-shrink: 0">
                    <span class="pill ok">已冻结</span>
                    <span style="font-size: 11px; color: var(--accent)">
                      {{ isSnapshotExpanded(r.id) ? '收起明细 ▴' : '展开明细 ▾' }}
                    </span>
                  </div>
                </div>
                <div
                  class="tabular"
                  style="font-size: 11px; color: var(--text-muted); margin-bottom: 4px"
                >
                  快照时间：{{ r.createdAt }} · 已登记工时 {{ r.totalHours.toFixed(1) }}h ({{ r.totalDays.toFixed(2) }} 人天 · 按 {{ r.hoursPerDay ?? store.hoursPerDay }}h/人天)
                </div>
                <div style="font-size: 12px; color: var(--text-secondary)">
                  {{ r.summary }}
                </div>
              </div>

              <!-- Expanded Snapshot Full Entries & Frozen Markdown -->
              <div
                v-if="isSnapshotExpanded(r.id)"
                style="margin-top: 10px; padding-top: 10px; border-top: 1px solid var(--border-hairline); display: flex; flex-direction: column; gap: 8px"
              >
                <div v-if="r.entries && r.entries.length > 0">
                  <div class="section-block-title" style="margin-bottom: 5px">
                    <span>冻结明细与来源 ({{ r.entries.length }} 条)</span>
                  </div>
                  <div class="source-chip-list">
                    <div
                      v-for="(entry, idx) in r.entries"
                      :key="`${r.id}-e-${idx}`"
                      class="source-row"
                      style="align-items: flex-start"
                    >
                      <div style="min-width: 0; flex: 1">
                        <div style="display: flex; align-items: center; gap: 5px; flex-wrap: wrap; margin-bottom: 2px">
                          <span class="mono tabular" style="font-weight: 600">{{ entry.date }}</span>
                          <span style="color: var(--text-muted)">
                            {{ store.getPerson(entry.personId).name.split(' ')[0] }}
                          </span>
                          <span class="pill slate pill-square" style="font-size: 10px; padding: 1px 5px">
                            {{ entry.projectId ? (store.getProject(entry.projectId)?.name || entry.projectId) : '跨项目日常' }}
                          </span>
                          <span
                            v-if="entry.itemId"
                            class="item-ref-tag"
                            style="font-size: 10.5px"
                            @click.stop="store.openInspector('item', entry.itemId)"
                          >
                            #{{ entry.itemId }}
                          </span>
                        </div>
                        <div style="color: var(--text-secondary); word-break: break-word">
                          {{ entry.note }}
                        </div>
                      </div>
                      <span
                        class="mono pill"
                        :class="entry.hours !== null ? 'ok' : 'warn'"
                        style="flex-shrink: 0"
                      >
                        {{ entry.hours !== null ? `${entry.hours.toFixed(1)}h` : '待补工时' }}
                      </span>
                    </div>
                  </div>
                </div>

                <div v-if="r.markdown">
                  <div class="section-block-title" style="margin-bottom: 5px">
                    <span>冻结周报全文 (Markdown)</span>
                    <button
                      type="button"
                      class="text-btn"
                      @click.stop="copySnapshotMarkdown(r.markdown)"
                    >
                      复制全文
                    </button>
                  </div>
                  <pre
                    class="mono"
                    style="margin: 0; padding: 8px 10px; border-radius: var(--radius-sm); background: var(--bg-surface-2); border: 1px solid var(--border-hairline); font-size: 11px; line-height: 1.55; white-space: pre-wrap; color: var(--text-secondary); overflow-x: auto"
                  >{{ r.markdown }}</pre>
                </div>

                <div
                  v-if="(!r.entries || r.entries.length === 0) && !r.markdown"
                  style="font-size: 11.5px; color: var(--text-muted)"
                >
                  该历史快照未附带逐条明细。
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>
