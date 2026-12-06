<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { Bell, ChevronLeft, ChevronRight, Flag, Mic, Trash2 } from 'lucide-vue-next';
import { usePmBookStore } from '@/stores/pmbook';
import { formatLocalDate, parseLocalDate } from '@/utils/week';
import type { WorkItem, Worklog } from '@/types/pmbook';

type CalendarMode = 'day' | 'week' | 'month' | 'year';

interface CalendarSpanEvent {
  id: string;
  kind: 'holiday' | 'workday' | 'item' | 'followup' | 'milestone' | 'meeting' | 'worklog';
  title: string;
  startDate: string; // YYYY-MM-DD
  endDate: string;   // YYYY-MM-DD (inclusive)
  color?: string;
  targetType?: 'item' | 'meeting' | 'milestone' | 'worklog';
  targetId?: string;
  priority: number;  // lower = placed higher in week lanes
}

interface PlacedTrackBar {
  event: CalendarSpanEvent;
  startCol: number;  // 1..7
  span: number;      // 1..7
  lane: number;      // 1..N
  contLeft: boolean;
  contRight: boolean;
}

interface WeekRow {
  key: string;
  days: Array<{
    date: string;
    dayNum: number;
    monthNum: number;
    inMonth: boolean;
    isWeekend: boolean;
    isToday: boolean;
    hours: number;
    overflowCount: number;
  }>;
  visibleBars: PlacedTrackBar[];
  laneCount: number;
}

const MODE_TABS: Array<{ key: CalendarMode; label: string }> = [
  { key: 'day', label: '日' },
  { key: 'week', label: '周' },
  { key: 'month', label: '月' },
  { key: 'year', label: '年' },
];

const WEEKDAYS = ['周一', '周二', '周三', '周四', '周五', '周六', '周日'];
const MAX_VISIBLE_LANES = 4;

const store = usePmBookStore();
const today = computed(() => store.currentDate);

const mode = ref<CalendarMode>('month');
const anchorDate = ref<string>(store.currentDate);
const selectedDate = ref<string>(store.currentDate);
const personFilter = ref<string>('U-ME');
const projectFilter = ref<string>(store.scopedProject?.id ?? '');
const showItems = ref<boolean>(true);

// Quick daily log composer
const quickProjectId = ref<string>(store.scopedProject?.id ?? '');
const quickItemId = ref<string>('');
const quickHours = ref<string | number>('');
const quickNote = ref<string>('');

watch(
  () => store.scopedProject?.id,
  (pid) => {
    projectFilter.value = pid ?? '';
    quickProjectId.value = pid ?? '';
  }
);

function isYmd(val: string | undefined): val is string {
  return Boolean(val && /^\d{4}-\d{2}-\d{2}$/.test(val.slice(0, 10)));
}

function addDays(ymd: string, delta: number): string {
  const dt = parseLocalDate(ymd) ?? new Date();
  return formatLocalDate(new Date(dt.getFullYear(), dt.getMonth(), dt.getDate() + delta));
}

function addMonths(ymd: string, delta: number): string {
  const dt = parseLocalDate(ymd) ?? new Date();
  const nextFirst = new Date(dt.getFullYear(), dt.getMonth() + delta, 1);
  const lastDay = new Date(nextFirst.getFullYear(), nextFirst.getMonth() + 1, 0).getDate();
  return formatLocalDate(new Date(nextFirst.getFullYear(), nextFirst.getMonth(), Math.min(dt.getDate(), lastDay)));
}

function mondayOfWeek(ymd: string): string {
  const dt = parseLocalDate(ymd) ?? new Date();
  const diff = (dt.getDay() + 6) % 7;
  return formatLocalDate(new Date(dt.getFullYear(), dt.getMonth(), dt.getDate() - diff));
}

function diffDays(a: string, b: string): number {
  const da = parseLocalDate(a);
  const db = parseLocalDate(b);
  if (!da || !db) return 0;
  return Math.round((db.getTime() - da.getTime()) / 86400000);
}

function matchesProject(pid: string, related: string[] = []): boolean {
  if (!projectFilter.value) return true;
  if (projectFilter.value === 'COMMON') return !pid;
  return pid === projectFilter.value || related.includes(projectFilter.value);
}

function matchesPersonForItem(w: WorkItem): boolean {
  if (personFilter.value === 'ALL') return true;
  return (
    w.ownerId === personFilter.value ||
    Boolean(w.participantIds?.includes(personFilter.value)) ||
    Boolean(w.assignments?.some((a) => a.personId === personFilter.value)) ||
    w.actions.some((action) => action.ownerId === personFilter.value && !action.done)
  );
}

// Navigation
function stepRange(dir: -1 | 1): void {
  if (mode.value === 'day') {
    anchorDate.value = addDays(anchorDate.value, dir);
    selectedDate.value = anchorDate.value;
  } else if (mode.value === 'week') {
    anchorDate.value = addDays(anchorDate.value, dir * 7);
    selectedDate.value = anchorDate.value;
  } else if (mode.value === 'month') {
    anchorDate.value = addMonths(anchorDate.value, dir);
  } else {
    const dt = parseLocalDate(anchorDate.value) ?? new Date();
    anchorDate.value = formatLocalDate(new Date(dt.getFullYear() + dir, dt.getMonth(), 1));
  }
}

function jumpToday(): void {
  anchorDate.value = today.value;
  selectedDate.value = today.value;
}

const headerTitle = computed<{ main: string; sub: string }>(() => {
  const dt = parseLocalDate(anchorDate.value) ?? new Date();
  const y = dt.getFullYear();
  const m = dt.getMonth() + 1;
  if (mode.value === 'year') return { main: `${y} 年`, sub: '全年概览' };
  if (mode.value === 'day') {
    const wd = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'][dt.getDay()];
    return { main: `${y}年${m}月${dt.getDate()}日`, sub: wd };
  }
  if (mode.value === 'week') {
    const mon = mondayOfWeek(anchorDate.value);
    const sun = addDays(mon, 6);
    return { main: `${y}年${m}月`, sub: `${mon.slice(5)} ~ ${sun.slice(5)}` };
  }
  return { main: `${m}月`, sub: `${y}年` };
});

// Merge consecutive holiday / makeup-workday dates into continuous multi-day bars (like Apple Calendar)
const holidaySpanEvents = computed<CalendarSpanEvent[]>(() => {
  const entries = Object.entries(store.workspaceConfig.holidays)
    .filter(([d]) => isYmd(d))
    .sort(([a], [b]) => a.localeCompare(b));

  const merged: CalendarSpanEvent[] = [];
  for (const [date, rule] of entries) {
    const prev = merged[merged.length - 1];
    if (
      prev &&
      prev.kind === rule.type &&
      prev.title === rule.label &&
      diffDays(prev.endDate, date) === 1
    ) {
      prev.endDate = date;
    } else {
      merged.push({
        id: `HOL-${date}`,
        kind: rule.type,
        title: rule.label,
        startDate: date,
        endDate: date,
        priority: 0,
      });
    }
  }
  return merged;
});

// Compute filtered daily worklogs map
const filteredWorklogs = computed<Worklog[]>(() =>
  store.worklogs.filter((wl) => {
    if (personFilter.value !== 'ALL' && wl.personId !== personFilter.value) return false;
    return matchesProject(wl.projectId);
  })
);

const hoursByDate = computed<Record<string, number>>(() => {
  const map: Record<string, number> = {};
  for (const wl of filteredWorklogs.value) {
    const d = wl.date.slice(0, 10);
    if (!isYmd(d)) continue;
    map[d] = (map[d] || 0) + (wl.hours ?? 0);
  }
  return map;
});

// Scheduled WorkItems (explicit startDate <= endDate only)
const scheduledItems = computed<WorkItem[]>(() =>
  store.workItems.filter((w) => {
    if (w.status === '已终止') return false;
    if (!matchesProject(w.projectId, w.relatedProjectIds)) return false;
    if (!matchesPersonForItem(w)) return false;
    if (!isYmd(w.startDate) || !isYmd(w.endDate)) return false;
    return w.startDate.slice(0, 10) <= w.endDate.slice(0, 10);
  })
);

// Build unified CalendarSpanEvent list: Holidays + Scheduled Multi-Day WorkItems + Follow-up Reminders + Milestones + Meetings + Daily Worklog Bars
const allSpanEvents = computed<CalendarSpanEvent[]>(() => {
  const list: CalendarSpanEvent[] = [...holidaySpanEvents.value];

  // 1. Multi-day WorkItem spans (ONLY for items with explicit startDate && endDate, never guessed or truncated)
  if (showItems.value) {
    for (const w of scheduledItems.value) {
      const start = w.startDate!.slice(0, 10);
      const end = w.endDate!.slice(0, 10);
      const proj = store.getProject(w.projectId);
      const spanDays = diffDays(start, end) + 1;
      list.push({
        id: `WI-${w.id}`,
        kind: 'item',
        title: `${w.title}${spanDays > 1 ? ` (${spanDays}天)` : ''}`,
        startDate: start,
        endDate: end,
        color: proj?.color,
        targetType: 'item',
        targetId: w.id,
        priority: spanDays > 1 ? 1 : 3,
      });
    }
  }

  // 2. Follow-up reminders (single-day bar on nextFollowUpAt, never treated as item end date)
  for (const w of store.workItems) {
    if (w.status === '已终止' || w.status === '已完成') continue;
    if (!matchesProject(w.projectId, w.relatedProjectIds)) continue;
    if (!matchesPersonForItem(w)) continue;
    if (!isYmd(w.nextFollowUpAt)) continue;
    const d = w.nextFollowUpAt.slice(0, 10);
    list.push({
      id: `FU-${w.id}-${d}`,
      kind: 'followup',
      title: `跟进 · ${w.title}`,
      startDate: d,
      endDate: d,
      targetType: 'item',
      targetId: w.id,
      priority: 3,
    });
  }

  // 3. Milestones
  for (const ms of store.milestones) {
    if (!isYmd(ms.targetDate)) continue;
    if (!matchesProject(ms.projectId)) continue;
    if (personFilter.value !== 'ALL' && ms.ownerId !== personFilter.value) continue;
    const d = ms.targetDate.slice(0, 10);
    list.push({
      id: `MS-${ms.id}`,
      kind: 'milestone',
      title: `里程碑 · ${ms.title}`,
      startDate: d,
      endDate: d,
      targetType: 'milestone',
      targetId: ms.id,
      priority: 2,
    });
  }

  // 4. Meetings
  for (const m of store.meetings) {
    if (!isYmd(m.date)) continue;
    if (!matchesProject(m.projectId, m.relatedProjectIds)) continue;
    if (personFilter.value !== 'ALL' && !m.attendees.includes(personFilter.value)) continue;
    const d = m.date.slice(0, 10);
    list.push({
      id: `MTG-${m.id}`,
      kind: 'meeting',
      title: `会议 · ${m.title}`,
      startDate: d,
      endDate: d,
      targetType: 'meeting',
      targetId: m.id,
      priority: 4,
    });
  }

  // 5. Daily Worklog summary bars (exact wl.date where work was logged)
  const logsByDay = new Map<string, Worklog[]>();
  for (const wl of filteredWorklogs.value) {
    const d = wl.date.slice(0, 10);
    if (!isYmd(d)) continue;
    const arr = logsByDay.get(d) ?? [];
    arr.push(wl);
    logsByDay.set(d, arr);
  }
  for (const [d, logs] of logsByDay.entries()) {
    const hrs = logs.reduce((s, l) => s + (l.hours ?? 0), 0);
    const first = logs[0];
    const firstProj = first.projectId ? store.getProject(first.projectId)?.name : '日常';
    const label = hrs > 0
      ? `${hrs.toFixed(1)}h · ${firstProj}${logs.length > 1 ? ` 等${logs.length}条` : ''}`
      : `待补工时 · ${logs.length}条记录`;
    list.push({
      id: `WL-DAY-${d}`,
      kind: 'worklog',
      title: label,
      startDate: d,
      endDate: d,
      targetType: 'worklog',
      targetId: d,
      priority: 5,
    });
  }

  return list;
});

// Pack events into non-overlapping horizontal lanes for a 7-day week starting on `weekStart` (Monday)
function buildWeekRow(weekStart: string, activeMonthIdx: number | null): WeekRow {
  const weekEnd = addDays(weekStart, 6);
  const days = Array.from({ length: 7 }, (_, i) => {
    const date = addDays(weekStart, i);
    const dt = parseLocalDate(date) ?? new Date();
    return {
      date,
      dayNum: dt.getDate(),
      monthNum: dt.getMonth() + 1,
      inMonth: activeMonthIdx === null ? true : dt.getMonth() === activeMonthIdx,
      isWeekend: i >= 5,
      isToday: date === today.value,
      hours: hoursByDate.value[date] ?? 0,
      overflowCount: 0,
    };
  });

  // Filter events intersecting [weekStart, weekEnd]
  const intersecting = allSpanEvents.value
    .filter((ev) => ev.startDate <= weekEnd && ev.endDate >= weekStart)
    .map((ev) => {
      const clampedStart = ev.startDate < weekStart ? weekStart : ev.startDate;
      const clampedEnd = ev.endDate > weekEnd ? weekEnd : ev.endDate;
      const startCol = diffDays(weekStart, clampedStart) + 1;
      const endCol = diffDays(weekStart, clampedEnd) + 1;
      return {
        ev,
        startCol,
        endCol,
        span: endCol - startCol + 1,
        contLeft: ev.startDate < weekStart,
        contRight: ev.endDate > weekEnd,
      };
    })
    .sort((a, b) => {
      if (a.ev.priority !== b.ev.priority) return a.ev.priority - b.ev.priority;
      if (a.startCol !== b.startCol) return a.startCol - b.startCol;
      return b.span - a.span;
    });

  // Greedy interval lane packing
  const laneOccupied: boolean[][] = [];
  const placed: PlacedTrackBar[] = [];

  for (const item of intersecting) {
    let laneIdx = 0;
    while (true) {
      if (!laneOccupied[laneIdx]) laneOccupied[laneIdx] = new Array<boolean>(7).fill(false);
      let free = true;
      for (let c = item.startCol - 1; c < item.endCol; c += 1) {
        if (laneOccupied[laneIdx][c]) {
          free = false;
          break;
        }
      }
      if (free) {
        for (let c = item.startCol - 1; c < item.endCol; c += 1) {
          laneOccupied[laneIdx][c] = true;
        }
        break;
      }
      laneIdx += 1;
    }

    if (laneIdx < MAX_VISIBLE_LANES) {
      placed.push({
        event: item.ev,
        startCol: item.startCol,
        span: item.span,
        lane: laneIdx + 1,
        contLeft: item.contLeft,
        contRight: item.contRight,
      });
    } else {
      for (let c = item.startCol - 1; c < item.endCol; c += 1) {
        days[c].overflowCount += 1;
      }
    }
  }

  return {
    key: weekStart,
    days,
    visibleBars: placed,
    laneCount: Math.min(laneOccupied.length, MAX_VISIBLE_LANES),
  };
}

// Month grid (5 or 6 week rows)
const monthWeeks = computed<WeekRow[]>(() => {
  const dt = parseLocalDate(anchorDate.value) ?? new Date();
  const y = dt.getFullYear();
  const m = dt.getMonth();
  const firstOfMonth = formatLocalDate(new Date(y, m, 1));
  const lastOfMonth = formatLocalDate(new Date(y, m + 1, 0));
  const startMon = mondayOfWeek(firstOfMonth);
  const rows: WeekRow[] = [];
  let cursor = startMon;
  for (let w = 0; w < 6; w += 1) {
    if (w > 0 && cursor > lastOfMonth) break;
    rows.push(buildWeekRow(cursor, m));
    cursor = addDays(cursor, 7);
  }
  return rows;
});

// Active week row for Week View
const currentWeekRow = computed<WeekRow>(() => buildWeekRow(mondayOfWeek(anchorDate.value), null));

// Year View 12 mini-months
const yearMonths = computed(() => {
  const dt = parseLocalDate(anchorDate.value) ?? new Date();
  const y = dt.getFullYear();
  return Array.from({ length: 12 }, (_, mIdx) => {
    const first = new Date(y, mIdx, 1);
    const offset = (first.getDay() + 6) % 7;
    const totalDays = new Date(y, mIdx + 1, 0).getDate();
    const cells: Array<{ date: string; day: number; hours: number; isToday: boolean } | null> = [];
    for (let i = 0; i < offset; i += 1) cells.push(null);
    for (let d = 1; d <= totalDays; d += 1) {
      const ymd = formatLocalDate(new Date(y, mIdx, d));
      cells.push({ date: ymd, day: d, hours: hoursByDate.value[ymd] ?? 0, isToday: ymd === today.value });
    }
    return { month: mIdx + 1, cells };
  });
});

// Selected day detail records
const selectedDayWorklogs = computed(() =>
  filteredWorklogs.value.filter((wl) => wl.date.slice(0, 10) === selectedDate.value)
);
const selectedDayItems = computed(() => {
  const d = selectedDate.value;
  return scheduledItems.value
    .filter((w) => {
      const start = w.startDate!.slice(0, 10);
      const end = w.endDate!.slice(0, 10);
      return start <= d && end >= d;
    })
    .map((item) => ({
      item,
      startDate: item.startDate!.slice(0, 10),
      endDate: item.endDate!.slice(0, 10),
    }));
});
const selectedDayFollowups = computed<WorkItem[]>(() => {
  const d = selectedDate.value;
  return store.workItems.filter(
    (w) =>
      w.status !== '已终止' &&
      w.status !== '已完成' &&
      matchesProject(w.projectId, w.relatedProjectIds) &&
      matchesPersonForItem(w) &&
      isYmd(w.nextFollowUpAt) &&
      w.nextFollowUpAt.slice(0, 10) === d
  );
});
const selectedDayMeetings = computed(() =>
  store.meetings.filter(
    (m) =>
      m.date.slice(0, 10) === selectedDate.value &&
      matchesProject(m.projectId, m.relatedProjectIds) &&
      (personFilter.value === 'ALL' || m.attendees.includes(personFilter.value))
  )
);
const selectedDayMilestones = computed(() =>
  store.milestones.filter(
    (ms) =>
      ms.targetDate.slice(0, 10) === selectedDate.value &&
      matchesProject(ms.projectId) &&
      (personFilter.value === 'ALL' || ms.ownerId === personFilter.value)
  )
);
const selectedDayHours = computed(() =>
  selectedDayWorklogs.value.reduce((s, wl) => s + (wl.hours ?? 0), 0)
);
const selectedDayHoliday = computed(() => store.getHolidayRule(selectedDate.value));
const selectedDayEmpty = computed(
  () =>
    selectedDayItems.value.length === 0 &&
    selectedDayFollowups.value.length === 0 &&
    selectedDayMilestones.value.length === 0 &&
    selectedDayMeetings.value.length === 0 &&
    selectedDayWorklogs.value.length === 0
);

const quickSelectableItems = computed<WorkItem[]>(() => {
  if (!quickProjectId.value) return store.workItems;
  return store.workItems.filter(
    (w) => w.projectId === quickProjectId.value || w.relatedProjectIds.includes(quickProjectId.value)
  );
});

const quickActiveSelectableItems = computed<WorkItem[]>(() =>
  quickSelectableItems.value.filter((w) => w.status !== '已完成' && w.status !== '已终止')
);

const quickClosedSelectableItems = computed<WorkItem[]>(() =>
  quickSelectableItems.value.filter((w) => w.status === '已完成' || w.status === '已终止')
);

watch(quickProjectId, () => {
  if (quickItemId.value && !quickSelectableItems.value.some((w) => w.id === quickItemId.value)) {
    quickItemId.value = '';
  }
});

watch(quickItemId, (iid) => {
  if (iid && !quickProjectId.value) {
    const linked = store.workItems.find((w) => w.id === iid);
    if (linked?.projectId) {
      quickProjectId.value = linked.projectId;
    }
  }
});

function handleBarClick(ev: CalendarSpanEvent): void {
  if (ev.targetType === 'item' && ev.targetId) {
    store.openInspector('item', ev.targetId);
  } else if (ev.targetType === 'meeting' && ev.targetId) {
    store.selectedMeetingId = ev.targetId;
    store.navigate('meetings');
  } else if (ev.targetType === 'milestone') {
    store.navigate('milestones');
  } else if (ev.targetType === 'worklog' && ev.targetId) {
    selectedDate.value = ev.targetId;
  }
}

function barStyle(bar: PlacedTrackBar): Record<string, string> {
  const style: Record<string, string> = {
    gridColumn: `${bar.startCol} / span ${bar.span}`,
    gridRow: `${bar.lane}`,
  };
  if (bar.event.kind === 'item' && bar.event.color) {
    style.backgroundColor = `${bar.event.color}1F`;
    style.color = bar.event.color;
    style.borderColor = `${bar.event.color}40`;
  } else if (bar.event.kind === 'followup') {
    style.backgroundColor = 'var(--warn-soft)';
    style.color = 'var(--warn)';
    style.borderColor = 'rgba(217, 119, 6, 0.28)';
  }
  return style;
}

function submitQuickLog(): void {
  const cleanNote = quickNote.value.trim();
  if (!cleanNote) return;
  const rawH = String(quickHours.value ?? '').trim();
  const parsedH = rawH ? Number(rawH) : null;
  if (parsedH !== null && (!Number.isFinite(parsedH) || parsedH <= 0 || parsedH > 24)) {
    store.pushToast('工时须留空或填写 0~24 之间的数值', 'warn');
    return;
  }
  const effectiveProjId =
    quickProjectId.value ||
    (quickItemId.value ? store.workItems.find((w) => w.id === quickItemId.value)?.projectId || '' : '');
  store.addWorklog(
    effectiveProjId,
    quickItemId.value,
    parsedH,
    cleanNote,
    selectedDate.value,
    personFilter.value === 'ALL' ? 'U-ME' : personFilter.value
  );
  quickNote.value = '';
  quickHours.value = '';
}

function confirmDeleteLog(wl: Worklog): void {
  store.openConfirmDialog({
    title: '确认删除工作记录',
    message: `确定删除 ${wl.date} 的记录「${wl.note.slice(0, 40)}」？`,
    confirmText: '确认删除',
    onConfirm: () => store.deleteWorklog(wl.id),
  });
}

function openYearDay(ymd: string): void {
  anchorDate.value = ymd;
  selectedDate.value = ymd;
  mode.value = 'month';
}
</script>

<template>
  <div>
    <!-- Clean Apple-Calendar-Style Toolbar -->
    <div class="cal-toolbar">
      <div class="cal-title">
        {{ headerTitle.main }}
        <span>{{ headerTitle.sub }}</span>
      </div>

      <div class="seg-group" role="tablist" aria-label="日历视图切换">
        <button
          v-for="t in MODE_TABS"
          :key="t.key"
          type="button"
          class="seg-btn"
          :class="{ active: mode === t.key }"
          @click="mode = t.key"
        >
          {{ t.label }}
        </button>
      </div>

      <div style="display: flex; align-items: center; gap: 7px; flex-wrap: wrap">
        <select v-model="personFilter" class="mini-select" aria-label="筛选人员">
          <option value="ALL">全部成员</option>
          <option v-for="p in store.people" :key="p.id" :value="p.id">{{ p.name }}</option>
        </select>

        <select v-model="projectFilter" class="mini-select" aria-label="筛选项目">
          <option value="">全部项目</option>
          <option value="COMMON">跨项目日常</option>
          <option v-for="p in store.activeProjects" :key="p.id" :value="p.id">{{ p.name }}</option>
          <option v-for="p in store.archivedProjects" :key="p.id" :value="p.id">{{ p.name }}（已归档）</option>
        </select>

        <button
          type="button"
          class="btn-secondary"
          :style="showItems ? { borderColor: 'var(--accent)', color: 'var(--accent)' } : undefined"
          @click="showItems = !showItems"
        >
          {{ showItems ? '含跨天事项条' : '仅工时与日程' }}
        </button>

        <div class="cal-nav-group">
          <button type="button" class="icon-btn" title="上一周期" @click="stepRange(-1)">
            <ChevronLeft :size="15" />
          </button>
          <button type="button" class="btn-secondary" style="height: 28px" @click="jumpToday">
            今天
          </button>
          <button type="button" class="icon-btn" title="下一周期" @click="stepRange(1)">
            <ChevronRight :size="15" />
          </button>
        </div>
      </div>
    </div>

    <!-- First-Screen Split Layout (Month / Week) or Stacked (Year / Day) -->
    <div :class="mode === 'month' || mode === 'week' ? 'cal-split-layout' : undefined">
      <div v-if="mode !== 'day'" style="min-width: 0">
        <!-- MONTH VIEW: True Multi-Day Spanning Track Architecture -->
        <div
          v-if="mode === 'month'"
          class="cal-board"
          :style="{ marginBottom: 0 }"
        >
          <div class="cal-weekdays">
            <div
              v-for="(wd, idx) in WEEKDAYS"
              :key="wd"
              class="cal-weekday"
              :class="{ weekend: idx >= 5 }"
            >
              {{ wd }}
            </div>
          </div>

          <div
            v-for="week in monthWeeks"
            :key="week.key"
            class="cal-week-row"
          >
            <!-- Layer 1: 7 Clickable Day Backgrounds -->
            <div class="cal-week-bg">
              <div
                v-for="d in week.days"
                :key="d.date"
                class="cal-day-bg"
                :class="{
                  weekend: d.isWeekend,
                  'other-month': !d.inMonth,
                  selected: selectedDate === d.date,
                }"
                @click="selectedDate = d.date"
              />
            </div>

            <!-- Layer 2: Day Numbers & Daily Hours Mini Label -->
            <div class="cal-week-days-header">
              <div v-for="d in week.days" :key="d.date" class="cal-day-header-cell">
                <span v-if="d.hours > 0" class="cal-day-hours-mini">
                  {{ d.hours.toFixed(1) }}h
                </span>
                <span
                  class="cal-day-num"
                  :class="{ 'other-month': !d.inMonth, today: d.isToday }"
                >
                  {{ d.dayNum === 1 ? `${d.monthNum}月1日` : d.dayNum }}
                </span>
              </div>
            </div>

            <!-- Layer 3: Continuous Multi-Day Spanning Bars -->
            <div class="cal-week-tracks">
              <div
                v-for="bar in week.visibleBars"
                :key="`${week.key}-${bar.event.id}`"
                class="cal-span-bar"
                :class="[
                  `kind-${bar.event.kind}`,
                  { 'cont-left': bar.contLeft, 'cont-right': bar.contRight },
                ]"
                :style="barStyle(bar)"
                :title="`${bar.event.title}（${bar.event.startDate}${bar.event.endDate !== bar.event.startDate ? ` ~ ${bar.event.endDate}` : ''}）`"
                @click.stop="handleBarClick(bar.event)"
              >
                <span
                  v-if="bar.event.color && !bar.contLeft"
                  class="cal-span-dot"
                  :style="{ background: bar.event.color }"
                />
                <span
                  v-else-if="bar.event.kind === 'followup' && !bar.contLeft"
                  class="cal-span-dot"
                  style="background: var(--warn)"
                />
                <span style="overflow: hidden; text-overflow: ellipsis">
                  {{ bar.contLeft ? `↳ ${bar.event.title}` : bar.event.title }}
                </span>
              </div>
            </div>

            <!-- Layer 4: Overflow "+N 更多" Indicators -->
            <div v-if="week.days.some((d) => d.overflowCount > 0)" class="cal-more-row">
              <div v-for="d in week.days" :key="d.date">
                <button
                  v-if="d.overflowCount > 0"
                  type="button"
                  class="cal-more-btn"
                  @click="selectedDate = d.date"
                >
                  +{{ d.overflowCount }} 更多
                </button>
              </div>
            </div>
          </div>
        </div>

        <!-- WEEK VIEW: Spanning Multi-Day Tracks + 7 Daily Columns -->
        <div
          v-else-if="mode === 'week'"
          class="cal-board"
          :style="{ marginBottom: 0 }"
        >
          <div class="cal-weekdays">
            <div
              v-for="(d, idx) in currentWeekRow.days"
              :key="d.date"
              class="cal-weekday"
              :class="{ weekend: idx >= 5 }"
              style="cursor: pointer"
              @click="selectedDate = d.date"
            >
              <span>{{ WEEKDAYS[idx] }}</span>
              <span
                class="cal-day-num"
                :class="{ today: d.isToday }"
                style="margin-left: 4px"
              >
                {{ d.monthNum }}/{{ d.dayNum }}
              </span>
            </div>
          </div>

          <div class="cal-week-row" style="min-height: 220px">
            <div class="cal-week-bg">
              <div
                v-for="d in currentWeekRow.days"
                :key="d.date"
                class="cal-day-bg"
                :class="{ weekend: d.isWeekend, selected: selectedDate === d.date }"
                @click="selectedDate = d.date"
              />
            </div>
            <div class="cal-week-days-header">
              <div v-for="d in currentWeekRow.days" :key="d.date" class="cal-day-header-cell">
                <span v-if="d.hours > 0" class="cal-day-hours-mini">合计 {{ d.hours.toFixed(1) }}h</span>
              </div>
            </div>
            <div class="cal-week-tracks">
              <div
                v-for="bar in currentWeekRow.visibleBars"
                :key="`wk-${bar.event.id}`"
                class="cal-span-bar"
                :class="[
                  `kind-${bar.event.kind}`,
                  { 'cont-left': bar.contLeft, 'cont-right': bar.contRight },
                ]"
                :style="barStyle(bar)"
                :title="`${bar.event.title}（${bar.event.startDate}${bar.event.endDate !== bar.event.startDate ? ` ~ ${bar.event.endDate}` : ''}）`"
                @click.stop="handleBarClick(bar.event)"
              >
                <span
                  v-if="bar.event.color && !bar.contLeft"
                  class="cal-span-dot"
                  :style="{ background: bar.event.color }"
                />
                <span
                  v-else-if="bar.event.kind === 'followup' && !bar.contLeft"
                  class="cal-span-dot"
                  style="background: var(--warn)"
                />
                <span style="overflow: hidden; text-overflow: ellipsis">{{ bar.event.title }}</span>
              </div>
            </div>
          </div>
        </div>

        <!-- YEAR VIEW: 12 Clean Mini-Month Cards -->
        <div v-else-if="mode === 'year'" class="cal-year-grid" style="margin-bottom: 14px">
          <div v-for="m in yearMonths" :key="m.month" class="mini-cal-card">
            <div style="font-size: 13px; font-weight: 650; color: var(--text-primary)">
              {{ m.month }} 月
            </div>
            <div class="mini-cal-grid">
              <span
                v-for="wd in ['一', '二', '三', '四', '五', '六', '日']"
                :key="wd"
                style="text-align: center; font-size: 9.5px; color: var(--text-faint)"
              >
                {{ wd }}
              </span>
              <template v-for="(c, i) in m.cells" :key="i">
                <span v-if="!c" />
                <span
                  v-else
                  class="mini-cal-day"
                  :class="{ today: c.isToday }"
                  :style="
                    !c.isToday && c.hours > 0
                      ? {
                          background:
                            c.hours > store.hoursPerDay
                              ? 'var(--warn-soft)'
                              : c.hours >= store.hoursPerDay
                                ? 'var(--ok-soft)'
                                : 'var(--accent-soft)',
                          color:
                            c.hours > store.hoursPerDay
                              ? 'var(--warn)'
                              : c.hours >= store.hoursPerDay
                                ? 'var(--ok)'
                                : 'var(--accent)',
                          fontWeight: 600,
                        }
                      : undefined
                  "
                  :title="c.hours > 0 ? `${c.date} · ${c.hours.toFixed(1)}h` : c.date"
                  @click="openYearDay(c.date)"
                >
                  {{ c.day }}
                </span>
              </template>
            </div>
          </div>
        </div>

        <div
          v-if="(mode === 'month' || mode === 'week') && scheduledItems.length === 0"
          style="margin-top: 8px; font-size: 11.5px; color: var(--text-muted); padding: 0 2px"
        >
          仅对设置了「排期开始~结束」的事项绘制跨天长条，可在事项右侧详情中设置排期。
        </div>
      </div>

      <!-- SELECTED DAY DETAIL + COMPACT QUICK LOG (Right rail in Month/Week, full width in Day/Year) -->
      <div
        class="panel-card"
        style="min-width: 0"
        :style="mode === 'month' || mode === 'week' ? { marginBottom: 0 } : undefined"
      >
        <div class="panel-head" style="flex-wrap: wrap; gap: 6px; padding: 9px 12px">
          <div class="panel-title">
            <span class="mono">{{ selectedDate }}</span>
            <span>当日明细与快速补录</span>
            <span v-if="selectedDayHoliday" class="pill" :class="selectedDayHoliday.type === 'holiday' ? 'danger' : 'warn'">
              {{ selectedDayHoliday.label }}
            </span>
          </div>
          <span class="mono tabular" style="font-size: 11.5px; color: var(--text-secondary)">
            已登记 <strong>{{ selectedDayHours.toFixed(1) }}h</strong>
            <span style="color: var(--text-muted)">
              ({{ store.hoursToManDays(selectedDayHours).toFixed(2) }}人天)
            </span>
          </span>
        </div>

        <!-- Compact Stacked Quick Worklog Form -->
        <form
          style="
            padding: 9px 12px;
            background: var(--bg-surface-2);
            border-bottom: 1px solid var(--border-hairline);
            display: flex;
            flex-direction: column;
            gap: 6px;
          "
          @submit.prevent="submitQuickLog"
        >
          <div style="display: flex; gap: 6px; align-items: center">
            <select v-model="quickProjectId" class="mini-select" style="flex: 1; min-width: 0" aria-label="补录项目">
              <option value="">日常跨项目协调</option>
              <option v-for="p in store.activeProjects" :key="p.id" :value="p.id">{{ p.name }}</option>
              <optgroup v-if="store.archivedProjects.length > 0" label="已归档项目">
                <option v-for="p in store.archivedProjects" :key="p.id" :value="p.id">
                  {{ p.name }}（已归档）
                </option>
              </optgroup>
            </select>
            <input
              v-model="quickHours"
              type="number"
              step="0.5"
              min="0"
              max="24"
              class="mini-input tabular"
              style="width: 76px; flex-shrink: 0"
              placeholder="工时(h)"
              aria-label="工时小时数"
            />
          </div>
          <select v-model="quickItemId" class="mini-select" style="width: 100%; min-width: 0" aria-label="关联事项">
            <option value="">不绑具体事项</option>
            <optgroup v-if="quickActiveSelectableItems.length > 0" label="活跃事项">
              <option v-for="w in quickActiveSelectableItems" :key="w.id" :value="w.id">
                {{ w.id }} · {{ w.title }}
              </option>
            </optgroup>
            <optgroup
              v-if="quickClosedSelectableItems.length > 0"
              label="已完成 / 已终止（可补录历史工时）"
            >
              <option v-for="w in quickClosedSelectableItems" :key="w.id" :value="w.id">
                {{ w.id }} · [{{ w.status }}] {{ w.title }}
              </option>
            </optgroup>
          </select>
          <div style="display: flex; gap: 6px; align-items: center">
            <input
              v-model="quickNote"
              type="text"
              class="mini-input"
              style="flex: 1; min-width: 0"
              :placeholder="`记入 ${selectedDate} 的工作或推进说明...`"
              aria-label="工作内容说明"
            />
            <button type="submit" class="btn-primary" style="height: 28px; padding: 0 10px" :disabled="!quickNote.trim()">
              记入当日
            </button>
          </div>
        </form>

        <div class="panel-body padded" style="display: flex; flex-direction: column; gap: 10px; padding: 10px 12px">
          <!-- 1. Scheduled WorkItems covering Selected Day -->
          <div v-if="selectedDayItems.length > 0">
            <div style="font-size: 11px; font-weight: 600; color: var(--text-muted); margin-bottom: 5px">
              排期覆盖当日 ({{ selectedDayItems.length }})
            </div>
            <div class="source-chip-list">
              <div
                v-for="entry in selectedDayItems"
                :key="entry.item.id"
                class="source-row"
                style="cursor: pointer"
                @click="store.openInspector('item', entry.item.id)"
              >
                <div style="display: flex; align-items: center; gap: 6px; min-width: 0; flex: 1">
                  <span
                    class="cal-span-dot"
                    :style="{ background: store.getProject(entry.item.projectId)?.color || 'var(--accent)' }"
                  />
                  <div style="min-width: 0; flex: 1">
                    <div style="overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-weight: 550; color: var(--text-primary)">
                      {{ entry.item.title }}
                    </div>
                    <div class="mono" style="font-size: 10.5px; color: var(--text-muted)">
                      {{ entry.item.id }} · {{ entry.startDate }} ~ {{ entry.endDate }}
                    </div>
                  </div>
                </div>
                <span class="pill slate" style="font-size: 10px; flex-shrink: 0">{{ entry.item.status }}</span>
              </div>
            </div>
          </div>

          <!-- 2. Follow-up Reminders on Selected Day -->
          <div v-if="selectedDayFollowups.length > 0">
            <div style="font-size: 11px; font-weight: 600; color: var(--text-muted); margin-bottom: 5px">
              当日跟进提醒 ({{ selectedDayFollowups.length }})
            </div>
            <div class="source-chip-list">
              <div
                v-for="w in selectedDayFollowups"
                :key="w.id"
                class="source-row"
                style="cursor: pointer; border-color: rgba(217, 119, 6, 0.25)"
                @click="store.openInspector('item', w.id)"
              >
                <div style="display: flex; align-items: center; gap: 6px; min-width: 0; flex: 1">
                  <Bell :size="12" style="color: var(--warn); flex-shrink: 0" />
                  <span style="overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--text-primary)">
                    <span class="mono" style="font-size: 10.5px; color: var(--text-muted); margin-right: 4px">{{ w.id }}</span>
                    {{ w.title }}
                  </span>
                </div>
                <span class="pill warn" style="font-size: 10px; flex-shrink: 0">跟进</span>
              </div>
            </div>
          </div>

          <!-- 3 & 4. Milestones & Meetings on Selected Day -->
          <div v-if="selectedDayMilestones.length > 0 || selectedDayMeetings.length > 0">
            <div style="font-size: 11px; font-weight: 600; color: var(--text-muted); margin-bottom: 5px">
              里程碑与会议 ({{ selectedDayMilestones.length + selectedDayMeetings.length }})
            </div>
            <div class="source-chip-list">
              <div
                v-for="ms in selectedDayMilestones"
                :key="ms.id"
                class="source-row"
                style="cursor: pointer; color: var(--ok)"
                @click="store.navigate('milestones')"
              >
                <div style="display: flex; align-items: center; gap: 6px; min-width: 0; flex: 1">
                  <Flag :size="12" style="flex-shrink: 0" />
                  <span style="overflow: hidden; text-overflow: ellipsis; white-space: nowrap">
                    {{ ms.phase }} · {{ ms.title }}
                  </span>
                </div>
                <span class="pill ok" style="font-size: 10px; flex-shrink: 0">{{ ms.status }}</span>
              </div>
              <div
                v-for="m in selectedDayMeetings"
                :key="m.id"
                class="source-row"
                style="cursor: pointer; color: var(--violet)"
                @click="store.selectedMeetingId = m.id; store.navigate('meetings')"
              >
                <div style="display: flex; align-items: center; gap: 6px; min-width: 0; flex: 1">
                  <Mic :size="12" style="flex-shrink: 0" />
                  <span style="overflow: hidden; text-overflow: ellipsis; white-space: nowrap">
                    {{ m.title }}
                  </span>
                </div>
                <span class="pill violet" style="font-size: 10px; flex-shrink: 0">会议</span>
              </div>
            </div>
          </div>

          <!-- 5. Daily Worklogs List -->
          <div v-if="selectedDayWorklogs.length > 0">
            <div style="font-size: 11px; font-weight: 600; color: var(--text-muted); margin-bottom: 5px">
              当日工时记录 ({{ selectedDayWorklogs.length }})
            </div>
            <div class="source-chip-list">
              <div
                v-for="wl in selectedDayWorklogs"
                :key="wl.id"
                class="source-row"
                style="flex-direction: column; align-items: stretch; gap: 4px"
              >
                <div style="display: flex; align-items: center; justify-content: space-between; gap: 6px">
                  <div style="display: flex; align-items: center; gap: 5px; min-width: 0; flex-wrap: wrap">
                    <strong style="font-size: 11.5px; color: var(--text-primary)">
                      {{ store.getPerson(wl.personId).name.split(' ')[0] }}
                    </strong>
                    <span v-if="wl.projectId" class="pill slate pill-square" style="font-size: 10px">
                      {{ store.getProject(wl.projectId)?.name || wl.projectId }}
                    </span>
                    <span v-else class="pill accent pill-square" style="font-size: 10px">日常协调</span>
                    <span
                      v-if="wl.itemId"
                      class="item-ref-tag"
                      style="font-size: 10.5px"
                      @click="store.openInspector('item', wl.itemId)"
                    >
                      {{ wl.itemId }}
                    </span>
                  </div>
                  <div style="display: flex; align-items: center; gap: 4px; flex-shrink: 0">
                    <span v-if="wl.hours !== null" class="mono tabular" style="font-size: 11.5px; font-weight: 650; color: var(--accent)">
                      {{ wl.hours.toFixed(1) }}h
                    </span>
                    <span v-else class="pill warn" style="font-size: 10px">待补</span>
                    <button
                      type="button"
                      class="row-icon-btn danger"
                      title="删除记录"
                      @click="confirmDeleteLog(wl)"
                    >
                      <Trash2 :size="12" />
                    </button>
                  </div>
                </div>
                <div style="font-size: 11.5px; color: var(--text-secondary); word-break: break-word; line-height: 1.45">
                  {{ wl.note }}
                </div>
              </div>
            </div>
          </div>

          <div
            v-if="selectedDayEmpty"
            style="text-align: center; padding: 14px 4px; font-size: 11.5px; color: var(--text-muted)"
          >
            {{ selectedDate }} 暂无排期、跟进或工时记录，可在上方直接补录。
          </div>
        </div>
      </div>
    </div>
  </div>
</template>
