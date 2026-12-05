<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { todayStr, usePmBookStore } from '@/stores/pmbook';
import { getWeekRange, isDateInWeek } from '@/utils/week';
import type { WorkItem, Worklog } from '@/types/pmbook';

type StatPeriod = 'day' | 'week' | 'month' | 'all';

const PERIOD_OPTIONS: Array<{ key: StatPeriod; label: string }> = [
  { key: 'day', label: '今日' },
  { key: 'week', label: '本周' },
  { key: 'month', label: '本月' },
  { key: 'all', label: '全部历史' },
];

const store = usePmBookStore();

// Quick Composer state
const logDate = ref<string>(todayStr());
const personId = ref<string>('U-ME');
const projectId = ref<string>(store.scopedProject?.id ?? '');
const itemId = ref<string>('');
const hoursInput = ref<string>('');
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
const editNote = ref<string>('');

const weekRange = computed(() => getWeekRange(todayStr()));

const periodLabel = computed<string>(() => {
  return PERIOD_OPTIONS.find((p) => p.key === statPeriod.value)?.label ?? '本周';
});

const periodRangeHint = computed<string>(() => {
  const today = todayStr();
  if (statPeriod.value === 'day') return today;
  if (statPeriod.value === 'week') return `${weekRange.value.start} ~ ${weekRange.value.end}`;
  if (statPeriod.value === 'month') return `${today.slice(0, 7)} 全月`;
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
  const active = store.workItems.filter(
    (w) => w.status !== '已完成' && w.status !== '已终止'
  );
  if (!projectId.value) return active;
  return active.filter(
    (w) => w.projectId === projectId.value || w.relatedProjectIds.includes(projectId.value)
  );
});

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

watch(projectId, () => {
  if (itemId.value && !selectableItems.value.some((w) => w.id === itemId.value)) {
    itemId.value = '';
  }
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

function matchesPeriod(dateStr: string, period: StatPeriod, today: string): boolean {
  if (period === 'all') return true;
  if (period === 'day') return dateStr === today;
  if (period === 'week') return isDateInWeek(dateStr, today);
  if (period === 'month') return dateStr.slice(0, 7) === today.slice(0, 7);
  return true;
}

const scopedLogs = computed<Worklog[]>(() => {
  const pid = store.activeTab.projectId;
  if (!pid) return store.worklogs;
  return store.worklogs.filter((wl) => wl.projectId === pid);
});

const scopedWeekLogs = computed<Worklog[]>(() => {
  const today = todayStr();
  return scopedLogs.value.filter((wl) => isDateInWeek(wl.date, today));
});

const visibleLogs = computed<Worklog[]>(() => {
  const today = todayStr();
  return scopedLogs.value.filter((wl) => matchesPeriod(wl.date, statPeriod.value, today));
});

const visibleTotalHours = computed<number>(() =>
  visibleLogs.value.reduce((sum, wl) => sum + (wl.hours ?? 0), 0)
);

const visiblePendingCount = computed<number>(() =>
  visibleLogs.value.filter((wl) => wl.hours === null).length
);

const todayMyHours = computed<number>(() => {
  const today = todayStr();
  return store.worklogs
    .filter((wl) => wl.personId === 'U-ME' && wl.date === today)
    .reduce((sum, x) => sum + (x.hours ?? 0), 0);
});

function dateBadge(dateStr: string): { label: string; tone: string } {
  const today = todayStr();
  if (dateStr === today) return { label: '今日', tone: 'ok' };
  if (dateStr > today) return { label: '排期', tone: 'violet' };
  if (isDateInWeek(dateStr, today)) return { label: '本周', tone: 'accent' };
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
  store.addWorklog(
    projectId.value,
    itemId.value,
    composerHoursCheck.value.value,
    cleanNote,
    logDate.value || todayStr(),
    personId.value || 'U-ME'
  );
  note.value = '';
  hoursInput.value = '';
}

function startEdit(wl: Worklog): void {
  editingId.value = wl.id;
  editDate.value = wl.date;
  editPersonId.value = wl.personId;
  editProjectId.value = wl.projectId;
  editItemId.value = wl.itemId;
  editHoursInput.value = wl.hours !== null ? String(wl.hours) : '';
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
  store.updateWorklog(worklogId, {
    date: editDate.value || todayStr(),
    personId: editPersonId.value || 'U-ME',
    projectId: editProjectId.value,
    itemId: editItemId.value,
    hours: editHoursCheck.value.value,
    note: cleanNote,
  });
  editingId.value = null;
}

function removeWorklog(worklogId: string): void {
  if (editingId.value === worklogId) editingId.value = null;
  store.deleteWorklog(worklogId);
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
          @click="store.freezeWeeklySnapshot(store.activeTab.projectId)"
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

    <!-- Quick Worklog Composer: Arbitrary Date + Any Person + Optional Hours -->
    <form class="panel-card" @submit.prevent="submitWorklog">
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
          <option v-for="person in store.people" :key="person.id" :value="person.id">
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
          <option v-for="p in store.projects" :key="p.id" :value="p.id">
            {{ p.name }}
          </option>
        </select>

        <select
          v-model="itemId"
          class="mini-select"
          style="width: 195px"
          aria-label="关联事项"
        >
          <option value="">日常管理工作 (不绑具体事项)</option>
          <option v-for="w in selectableItems" :key="w.id" :value="w.id">
            {{ w.id }} · {{ w.title.slice(0, 14) }}
          </option>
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

    <!-- 2-Column Cockpit Grid -->
    <div class="cockpit-grid">
      <!-- Left: Worklogs Table with Day/Week/Month/All Filter & Inline Edit/Delete -->
      <div class="panel-card">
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
                <th>日期</th>
                <th>执行人</th>
                <th>归属项目 / 事项</th>
                <th>工作内容说明</th>
                <th>已登记工时</th>
                <th style="text-align: right">操作</th>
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
                      <option v-for="p in store.people" :key="p.id" :value="p.id">
                        {{ p.name }}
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
                        <option v-for="p in store.projects" :key="p.id" :value="p.id">
                          {{ p.name }}
                        </option>
                      </select>
                      <select
                        v-model="editItemId"
                        class="mini-select"
                        style="height: 24px; font-size: 11px"
                        aria-label="编辑关联事项"
                      >
                        <option value="">不绑具体事项</option>
                        <option v-for="w in editSelectableItems" :key="w.id" :value="w.id">
                          {{ w.id }} · {{ w.title.slice(0, 12) }}
                        </option>
                      </select>
                    </div>
                  </td>
                  <td>
                    <input
                      v-model="editNote"
                      type="text"
                      class="mini-input"
                      style="width: 100%; min-width: 150px; height: 25px; font-size: 11.5px"
                      aria-label="编辑工作内容"
                      @keydown.enter.prevent="saveEdit(wl.id)"
                      @keydown.esc.prevent="cancelEdit"
                    />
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
                    <div style="display: inline-flex; gap: 4px">
                      <button
                        type="button"
                        class="btn-primary"
                        style="height: 24px; padding: 0 8px; font-size: 11px"
                        @click="saveEdit(wl.id)"
                      >
                        保存
                      </button>
                      <button
                        type="button"
                        class="btn-secondary"
                        style="height: 24px; padding: 0 7px; font-size: 11px"
                        @click="cancelEdit"
                      >
                        取消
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
                  <td>{{ wl.note }}</td>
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
                    <div style="display: inline-flex; gap: 6px; align-items: center">
                      <button
                        type="button"
                        class="text-btn"
                        @click="startEdit(wl)"
                      >
                        编辑
                      </button>
                      <button
                        type="button"
                        class="text-btn"
                        style="color: var(--danger)"
                        @click="removeWorklog(wl.id)"
                      >
                        删除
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

      <!-- Right: Project Hours Breakdown + Frozen Weekly Report Snapshots -->
      <div>
        <div class="panel-card">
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

        <div class="panel-card">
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
