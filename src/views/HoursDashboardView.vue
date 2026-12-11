<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import type Highcharts from 'highcharts';
import { ChevronDown, ChevronLeft, ChevronRight, ChevronUp, Search } from 'lucide-vue-next';
import { usePmBookStore } from '@/stores/pmbook';
import { displayMentionText } from '@/utils/mentions';
import { isPlannedWorklog } from '@core/itemActivity';
import { formatLocalDate, getWeekRange, parseLocalDate } from '@core/week';
import { isValidCalendarDate } from '@core/meetingSchedule';
import PmChart from '@/components/charts/PmChart.vue';
import { getChartTokens } from '@/utils/chartTheme';
import type { Worklog } from '@/types/pmbook';

type RangeKey = 'this_month' | 'last_month' | 'this_year' | 'all' | 'custom';

const RANGE_TABS: Array<{ key: RangeKey; label: string }> = [
  { key: 'this_month', label: '本月 · 截至今天' },
  { key: 'last_month', label: '上月' },
  { key: 'this_year', label: '本年 · 截至今天' },
  { key: 'all', label: '全部' },
  { key: 'custom', label: '自选日期' },
];

const store = usePmBookStore();
const today = computed(() => store.currentDate);

const personId = ref<string>('U-ME');
const rangeMode = ref<RangeKey>('this_month');
const customStart = ref<string>(`${today.value.slice(0, 7)}-01`);
const customEnd = ref<string>(today.value);
const trendUnit = ref<'week' | 'month'>('week');
const heatmapMonth = ref<string>(today.value.slice(0, 7));
const selectedHmDate = ref<string | null>(null);
const expandedProjects = ref<string[]>([]);
const searchKeyword = ref<string>('');

function addDays(ymd: string, delta: number): string {
  const dt = parseLocalDate(ymd) ?? new Date();
  return formatLocalDate(new Date(dt.getFullYear(), dt.getMonth(), dt.getDate() + delta));
}

function diffDays(a: string, b: string): number {
  const da = parseLocalDate(a);
  const db = parseLocalDate(b);
  if (!da || !db) return 0;
  return Math.max(0, Math.round((db.getTime() - da.getTime()) / 86400000));
}

function isRestDay(ymd: string): boolean {
  const rule = store.getHolidayRule(ymd);
  if (rule) return rule.type === 'holiday';
  const dt = parseLocalDate(ymd);
  if (!dt) return false;
  const wd = dt.getDay();
  return wd === 0 || wd === 6;
}

const bounds = computed<{ start: string; end: string }>(() => {
  const t = today.value;
  const dt = parseLocalDate(t) ?? new Date();
  if (rangeMode.value === 'this_month') {
    return { start: `${t.slice(0, 7)}-01`, end: t };
  }
  if (rangeMode.value === 'last_month') {
    const first = new Date(dt.getFullYear(), dt.getMonth() - 1, 1);
    const last = new Date(dt.getFullYear(), dt.getMonth(), 0);
    return { start: formatLocalDate(first), end: formatLocalDate(last) };
  }
  if (rangeMode.value === 'this_year') {
    return { start: `${dt.getFullYear()}-01-01`, end: t };
  }
  if (rangeMode.value === 'custom') {
    const s = customStart.value || `${t.slice(0, 7)}-01`;
    const e = customEnd.value || t;
    return s <= e ? { start: s, end: e } : { start: e, end: s };
  }
  const dates = store.worklogs.map((w) => (w.date ?? '').slice(0, 10)).filter(isValidCalendarDate).sort();
  return { start: dates[0] ?? `${dt.getFullYear()}-01-01`, end: dates[dates.length - 1] > t ? dates[dates.length - 1] : t };
});

watch(rangeMode, (val) => {
  heatmapMonth.value = val === 'last_month' ? bounds.value.start.slice(0, 7) : today.value.slice(0, 7);
  selectedHmDate.value = null;
});

const scopedPersonLogs = computed<Worklog[]>(() =>
  store.worklogs.filter((wl) => personId.value === 'ALL' || wl.personId === personId.value)
);

const rangedAllLogs = computed<Worklog[]>(() =>
  scopedPersonLogs.value.filter((wl) => {
    const d = (wl.date ?? '').slice(0, 10);
    if (!isValidCalendarDate(d)) return rangeMode.value === 'all';
    return d >= bounds.value.start && d <= bounds.value.end;
  })
);

const rangedLogs = computed<Worklog[]>(() =>
  rangedAllLogs.value.filter((wl) => !isPlannedWorklog(wl))
);

const undatedLogs = computed(() => rangedAllLogs.value.filter((wl) => !isValidCalendarDate((wl.date ?? '').slice(0, 10))));

const contractRollup = computed(() => store.computeScopedRollup(rangedAllLogs.value));

const externalActivePeople = computed(() => store.activePeople.filter((p) => Boolean(p.external)));

function scopePct(val: number, total: number): number {
  if (!Number.isFinite(val) || !Number.isFinite(total) || total <= 0) return 0;
  return Math.min(100, Math.max(0, (val / total) * 100));
}

// Detect future/planned entries later in the same calendar month/year when viewing an up-to-today window
const futureOutsideRangeInfo = computed<{ count: number; hours: number }>(() => {
  if (rangeMode.value !== 'this_month' && rangeMode.value !== 'this_year') {
    return { count: 0, hours: 0 };
  }
  const t = today.value;
  const prefix = rangeMode.value === 'this_month' ? t.slice(0, 7) : t.slice(0, 4);
  const futureLogs = scopedPersonLogs.value.filter((wl) => {
    const d = (wl.date ?? '').slice(0, 10);
    return d.startsWith(prefix) && d > t;
  });
  return {
    count: futureLogs.length,
    hours: futureLogs.reduce((s, l) => s + (l.hours ?? 0), 0),
  };
});

// Allocation by Work Category (PingCode / Redmine activity dimension)
const categoryAllocations = computed(() => {
  const map = new Map<string, number>();
  for (const wl of rangedLogs.value) {
    if (!wl.hours || wl.hours <= 0) continue;
    const cat = wl.workCategory?.trim() || '未分类';
    map.set(cat, (map.get(cat) ?? 0) + wl.hours);
  }
  const total = Math.max(kpi.value.totalHours, 0.01);
  return [...map.entries()]
    .sort((a, b) => b[1] - a[1])
    .map(([name, hours]) => ({
      name,
      hours,
      percent: Math.round((hours / total) * 100),
    }));
});

// Daily aggregated hours within active range
const dailyMap = computed<Map<string, { hours: number; pending: number; logs: Worklog[] }>>(() => {
  const map = new Map<string, { hours: number; pending: number; logs: Worklog[] }>();
  for (const wl of rangedLogs.value) {
    const d = (wl.date ?? '').slice(0, 10);
    if (!isValidCalendarDate(d)) continue;
    const cur = map.get(d) ?? { hours: 0, pending: 0, logs: [] };
    if (wl.hours === null) cur.pending += 1;
    else cur.hours += wl.hours;
    cur.logs.push(wl);
    map.set(d, cur);
  }
  return map;
});

// Person-day aggregated hours within active range (key = `${personId}::${date}`)
const personDayMap = computed<
  Map<string, { personId: string; date: string; hours: number; pending: number; logs: Worklog[] }>
>(() => {
  const map = new Map<
    string,
    { personId: string; date: string; hours: number; pending: number; logs: Worklog[] }
  >();
  for (const wl of rangedLogs.value) {
    const d = (wl.date ?? '').slice(0, 10);
    if (!isValidCalendarDate(d)) continue;
    const pid = wl.personId || 'U-ME';
    const key = `${pid}::${d}`;
    const cur = map.get(key) ?? { personId: pid, date: d, hours: 0, pending: 0, logs: [] };
    if (wl.hours === null) cur.pending += 1;
    else cur.hours += wl.hours;
    cur.logs.push(wl);
    map.set(key, cur);
  }
  return map;
});

const stdH = computed(() => store.hoursPerDay || 8);

const kpi = computed(() => {
  let datedHours = 0;
  const undatedHours = undatedLogs.value.filter((wl) => !isPlannedWorklog(wl))
    .reduce((sum, wl) => sum + (typeof wl.hours === 'number' && Number.isFinite(wl.hours) && wl.hours > 0 ? wl.hours : 0), 0);
  let loggedPersonDays = 0;
  let overDays = 0;
  let underDays = 0;
  let exactDays = 0;
  let workdayExtraHours = 0;
  let restDayCount = 0;
  let restDayHours = 0;
  let makeupWorkdayCount = 0;

  for (const pd of personDayMap.value.values()) {
    if (pd.hours <= 0) continue;
    const roundedH = Math.round(pd.hours * 1000) / 1000;
    loggedPersonDays += 1;
    datedHours += pd.hours;
    const rule = store.getHolidayRule(pd.date);
    if (rule?.type === 'workday') makeupWorkdayCount += 1;

    if (isRestDay(pd.date)) {
      restDayCount += 1;
      restDayHours += pd.hours;
    } else if (roundedH > stdH.value) {
      workdayExtraHours += roundedH - stdH.value;
    }

    if (roundedH < stdH.value) underDays += 1;
    else if (roundedH === stdH.value) exactDays += 1;
    else overDays += 1;
  }

  const validDates: string[] = [];
  for (const [d, info] of dailyMap.value.entries()) {
    if (info.hours > 0) validDates.push(d);
  }

  validDates.sort();
  let longestStreak = 0;
  let curStreak = 0;
  let streakStart = '';
  let bestRange = '';
  for (let i = 0; i < validDates.length; i += 1) {
    if (i === 0 || diffDays(validDates[i - 1], validDates[i]) !== 1) {
      curStreak = 1;
      streakStart = validDates[i];
    } else {
      curStreak += 1;
    }
    if (curStreak > longestStreak) {
      longestStreak = curStreak;
      bestRange = curStreak > 1 ? `${streakStart} ~ ${validDates[i]}` : validDates[i];
    }
  }

  // Workdays registration rate (up to today)
  const capEnd = bounds.value.end > today.value ? today.value : bounds.value.end;
  let expectedWorkdays = 0;
  let loggedWorkdays = 0;
  if (bounds.value.start <= capEnd) {
    const rateStart =
      diffDays(bounds.value.start, capEnd) <= 3660
        ? bounds.value.start
        : addDays(capEnd, -3660);
    let cursor = rateStart;
    while (cursor <= capEnd) {
      if (!isRestDay(cursor)) {
        expectedWorkdays += 1;
        if ((dailyMap.value.get(cursor)?.hours ?? 0) > 0) loggedWorkdays += 1;
      }
      cursor = addDays(cursor, 1);
    }
  }

  // Previous equivalent period comparison
  const span = diffDays(bounds.value.start, bounds.value.end);
  const prevEnd = addDays(bounds.value.start, -1);
  const prevStart = addDays(prevEnd, -span);
  let prevHours = 0;
  const prevPersonDaysSet = new Set<string>();
  for (const wl of scopedPersonLogs.value) {
    if (isPlannedWorklog(wl)) continue;
    const d = (wl.date ?? '').slice(0, 10);
    if (d >= prevStart && d <= prevEnd && wl.hours !== null && wl.hours > 0) {
      prevHours += wl.hours;
      prevPersonDaysSet.add(`${wl.personId || 'U-ME'}::${d}`);
    }
  }

  const totalHours = datedHours + undatedHours;
  const avgDaily = loggedPersonDays > 0 ? datedHours / loggedPersonDays : 0;
  const extraHours = workdayExtraHours + restDayHours;

  return {
    totalHours,
    totalWorkdays: store.hoursToManDays(totalHours),
    loggedPersonDays,
    refHours: loggedPersonDays * stdH.value,
    avgDaily,
    avgDelta: avgDaily - stdH.value,
    extraHours,
    extraWorkdays: store.hoursToManDays(extraHours),
    workdayExtraHours,
    restDayCount,
    restDayHours,
    makeupWorkdayCount,
    underDays,
    exactDays,
    overDays,
    longestStreak,
    bestRange,
    expectedWorkdays,
    loggedWorkdays,
    workdayRate: expectedWorkdays > 0 ? Math.round((loggedWorkdays / expectedWorkdays) * 100) : 0,
    prevStart,
    prevEnd,
    prevHours,
    prevDays: prevPersonDaysSet.size,
    periodDelta: datedHours - prevHours,
  };
});

// Monthly Heatmap
function shiftHeatmapMonth(delta: -1 | 1): void {
  const [y, m] = heatmapMonth.value.split('-').map(Number);
  const dt = new Date(y, m - 1 + delta, 1);
  heatmapMonth.value = `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}`;
  selectedHmDate.value = null;
}

const heatmapCells = computed(() => {
  const [y, m] = heatmapMonth.value.split('-').map(Number);
  const first = new Date(y, m - 1, 1);
  const offset = (first.getDay() + 6) % 7;
  const daysInMonth = new Date(y, m, 0).getDate();

  const monthLogsMap = new Map<string, { hours: number; pending: number }>();
  for (const wl of scopedPersonLogs.value) {
    if (isPlannedWorklog(wl)) continue;
    const d = (wl.date ?? '').slice(0, 10);
    if (!d.startsWith(heatmapMonth.value)) continue;
    const cur = monthLogsMap.get(d) ?? { hours: 0, pending: 0 };
    if (wl.hours === null) cur.pending += 1;
    else cur.hours += wl.hours;
    monthLogsMap.set(d, cur);
  }

  const cells: Array<{
    date: string;
    day: number;
    hours: number;
    pending: number;
    isWeekend: boolean;
    badge: '休' | '班' | '';
    levelClass: string;
  } | null> = [];

  for (let i = 0; i < offset; i += 1) cells.push(null);
  for (let d = 1; d <= daysInMonth; d += 1) {
    const ymd = formatLocalDate(new Date(y, m - 1, d));
    const dt = new Date(y, m - 1, d);
    const wd = dt.getDay();
    const isWeekend = wd === 0 || wd === 6;
    const info = monthLogsMap.get(ymd) ?? { hours: 0, pending: 0 };
    const rule = store.getHolidayRule(ymd);
    const badge = rule?.type === 'holiday' ? '休' : rule?.type === 'workday' ? '班' : '';
    let levelClass = 'lv-0';
    if (info.hours === 0 && info.pending > 0) levelClass = 'lv-pending';
    else if (info.hours > stdH.value) levelClass = 'lv-over';
    else if (info.hours >= stdH.value) levelClass = 'lv-std';
    else if (info.hours > 0) levelClass = 'lv-low';
    cells.push({ date: ymd, day: d, hours: info.hours, pending: info.pending, isWeekend, badge, levelClass });
  }
  return cells;
});

const selectedHmLogs = computed(() => {
  if (!selectedHmDate.value) return [];
  return scopedPersonLogs.value.filter(
    (wl) => !isPlannedWorklog(wl) && (wl.date ?? '').slice(0, 10) === selectedHmDate.value
  );
});

const chartTokens = computed(() => getChartTokens(store.theme));

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

// Trend Chart (Weekly or Monthly)
const trendChart = computed<{ labels: string[]; normal: number[]; extra: number[] }>(() => {
  const bucket = new Map<string, { normal: number; extra: number }>();
  for (const pd of personDayMap.value.values()) {
    if (pd.hours <= 0) continue;
    const roundedH = Math.round(pd.hours * 1000) / 1000;
    const key = trendUnit.value === 'week' ? getWeekRange(pd.date).start : pd.date.slice(0, 7);
    const cur = bucket.get(key) ?? { normal: 0, extra: 0 };
    const extra = isRestDay(pd.date) ? roundedH : Math.max(0, roundedH - stdH.value);
    cur.normal += Math.max(0, roundedH - extra);
    cur.extra += extra;
    bucket.set(key, cur);
  }
  const keys = [...bucket.keys()].sort();
  return {
    labels: keys.map((k) => (trendUnit.value === 'week' ? `${k.slice(5)}周` : k)),
    normal: keys.map((k) => Number((bucket.get(k)?.normal ?? 0).toFixed(1))),
    extra: keys.map((k) => Number((bucket.get(k)?.extra ?? 0).toFixed(1))),
  };
});

const trendChartOptions = computed<Highcharts.Options>(() => {
  const t = chartTokens.value;
  const { labels, normal, extra } = trendChart.value;
  return {
    chart: { type: 'areaspline' },
    xAxis: {
      categories: labels,
      tickmarkPlacement: 'on',
    },
    yAxis: {
      min: 0,
      labels: { format: '{value}h' },
    },
    legend: {
      enabled: true,
      align: 'left',
      verticalAlign: 'top',
      itemMarginBottom: 6,
    },
    tooltip: {
      shared: true,
      useHTML: true,
      formatter() {
        const pts = this.points ?? [];
        const header = escapeHtml(String(pts[0]?.category ?? this.key ?? ''));
        let sum = 0;
        const rowsHtml = pts
          .map((pt) => {
            const val = Number(pt.y ?? 0);
            sum += val;
            const color = String(pt.color ?? t.accent);
            return (
              `<div style="display:flex;align-items:center;justify-content:space-between;gap:14px;line-height:1.6">` +
              `<span style="display:inline-flex;align-items:center;gap:6px">` +
              `<span style="width:8px;height:8px;border-radius:2px;background:${color}"></span>` +
              `${escapeHtml(pt.series.name)}` +
              `</span>` +
              `<b>${val.toFixed(1)}h</b>` +
              `</div>`
            );
          })
          .join('');
        return (
          `<div style="min-width:165px">` +
          `<div style="font-weight:650;margin-bottom:5px;border-bottom:1px solid ${t.border};padding-bottom:3px">${header}</div>` +
          rowsHtml +
          `<div style="margin-top:5px;padding-top:4px;border-top:1px solid ${t.border};display:flex;justify-content:space-between;font-size:11px;color:${t.textMuted}">` +
          `<span>周期合计</span>` +
          `<b style="color:${t.textPrimary}">${sum.toFixed(1)}h (${store.hoursToManDays(sum).toFixed(2)} 人天)</b>` +
          `</div></div>`
        );
      },
    },
    plotOptions: {
      areaspline: {
        stacking: 'normal',
        lineWidth: 2,
        fillOpacity: t.isDark ? 0.28 : 0.22,
        marker: {
          enabled: labels.length <= 12,
          radius: 3,
          lineWidth: 1,
        },
      },
    },
    series: [
      {
        type: 'areaspline',
        name: '常规工时',
        color: t.accent,
        data: normal,
      },
      {
        type: 'areaspline',
        name: '额外投入',
        color: t.warn,
        data: extra,
      },
    ],
  };
});

// Weekday Distribution Column Chart (Mon..Sun)
const weekdayBars = computed<Array<{ label: string; value: number; isWeekend: boolean }>>(() => {
  const names = ['周一', '周二', '周三', '周四', '周五', '周六', '周日'];
  const totals = new Array<number>(7).fill(0);
  for (const [d, info] of dailyMap.value.entries()) {
    const dt = parseLocalDate(d);
    if (!dt) continue;
    const idx = (dt.getDay() + 6) % 7;
    totals[idx] += info.hours;
  }
  return names.map((label, idx) => ({
    label,
    value: Number(totals[idx].toFixed(1)),
    isWeekend: idx >= 5,
  }));
});

const weekdayChartOptions = computed<Highcharts.Options>(() => {
  const t = chartTokens.value;
  const bars = weekdayBars.value;
  return {
    chart: { type: 'column' },
    legend: { enabled: false },
    xAxis: {
      categories: bars.map((b) => b.label),
    },
    yAxis: {
      min: 0,
      softMax: stdH.value * 1.15,
      maxPadding: 0.14,
      labels: { format: '{value}h' },
      plotLines: [
        {
          value: stdH.value,
          color: t.warn,
          width: 1.5,
          dashStyle: 'Dash',
          zIndex: 4,
          label: {
            text: `基准 ${stdH.value}h`,
            align: 'right',
            x: -4,
            y: -5,
            style: {
              color: t.warn,
              fontSize: '10.5px',
              fontWeight: '600',
            },
          },
        },
      ],
    },
    tooltip: {
      useHTML: true,
      formatter() {
        const hrs = Number(this.y ?? 0);
        const md = store.hoursToManDays(hrs);
        const label = escapeHtml(String(this.category ?? this.key ?? ''));
        return (
          `<div style="line-height:1.55;min-width:145px">` +
          `<div style="font-weight:650;margin-bottom:3px">${label}</div>` +
          `<div>累计工时：<b>${hrs.toFixed(1)}h</b></div>` +
          `<div style="font-size:11px;color:${t.textMuted}">折算：${md.toFixed(2)} 人天（参考基准 ${stdH.value}h）</div>` +
          `</div>`
        );
      },
    },
    plotOptions: {
      column: {
        borderRadius: 4,
        borderWidth: 0,
        maxPointWidth: 34,
        dataLabels: {
          enabled: true,
          formatter() {
            const v = Number(this.y ?? 0);
            return v > 0 ? `${v.toFixed(1)}h` : '';
          },
          style: {
            color: t.textSecondary,
            fontSize: '10.5px',
            fontWeight: '600',
            textOutline: 'none',
          },
        },
      },
    },
    series: [
      {
        type: 'column',
        name: '星期分布',
        data: bars.map((b) => ({
          y: b.value,
          color: b.isWeekend ? t.warn : t.accent,
        })),
      },
    ],
  };
});

// Allocation by Project & Contract
const projectAllocations = computed(() => {
  const map = new Map<string, { hours: number; logs: Worklog[] }>();
  for (const wl of rangedLogs.value) {
    const key = wl.projectId || 'COMMON';
    const cur = map.get(key) ?? { hours: 0, logs: [] };
    cur.hours += wl.hours ?? 0;
    cur.logs.push(wl);
    map.set(key, cur);
  }
  const total = Math.max(kpi.value.totalHours, 0.01);
  const tokens = getChartTokens(store.theme);
  const pal = tokens.palette;
  let colorIdx = 0;
  return [...map.entries()]
    .sort((a, b) => b[1].hours - a[1].hours)
    .map(([pid, data]) => {
      const proj = pid === 'COMMON' ? null : store.getProject(pid);
      const contracts = pid === 'COMMON' ? [] : store.contracts.filter((c) => c.projectId === pid);
      return {
        key: pid,
        name: proj ? proj.name : '跨项目日常管理与协调',
        color: pid === 'COMMON' ? tokens.neutral : pal[colorIdx++ % pal.length],
        contractNames: contracts.map((c) => c.name),
        hours: data.hours,
        percent: Math.round((data.hours / total) * 100),
        logs: [...data.logs].sort((a, b) => String(b.date ?? '').localeCompare(String(a.date ?? ''))),
      };
    });
});

function toggleProjectExpand(key: string): void {
  const idx = expandedProjects.value.indexOf(key);
  if (idx >= 0) expandedProjects.value.splice(idx, 1);
  else expandedProjects.value.push(key);
}

const searchedLogs = computed(() => {
  const q = searchKeyword.value.trim().toLowerCase();
  const sorted = [...rangedLogs.value].sort((a, b) => String(b.date ?? '').localeCompare(String(a.date ?? '')));
  if (!q) return sorted.slice(0, 12);
  return sorted.filter((wl) => {
    const pName = wl.projectId ? store.getProject(wl.projectId)?.name ?? '' : '日常';
    return `${wl.date} ${pName} ${wl.itemId} ${wl.note}`.toLowerCase().includes(q);
  });
});
</script>

<template>
  <div>
    <!-- Clean Header -->
    <div class="view-header">
      <div>
        <div class="view-title-row">
          <h1 class="view-title">我的工时 · 数据看板</h1>
          <span class="pill slate mono">{{ bounds.start }} — {{ bounds.end }}</span>
          <span v-if="undatedLogs.length" class="pill slate" title="日期缺失或无效的记录计入相应实际或计划总量，不计入日均、日期趋势和加班">
            {{ undatedLogs.length }} 条未设置有效日期
          </span>
          <span
            v-if="rangeMode === 'this_month' || rangeMode === 'this_year'"
            class="pill accent"
            title="当前窗口统计范围为截至今天（不含未来日期）；切换到「全部」或「自选日期」可查看未来排期记录"
          >
            截至今日口径
          </span>
          <span
            v-if="futureOutsideRangeInfo.count > 0"
            class="pill violet pill-clickable"
            title="点击切换到「全部」范围以包含未来/计划日期工时"
            @click="rangeMode = 'all'"
          >
            另有未来日期 {{ futureOutsideRangeInfo.count }} 条 ({{ futureOutsideRangeInfo.hours.toFixed(1) }}h) 未计入截至今日
          </span>
        </div>
        <p class="view-subtitle">
          基于本地 SQLite 已登记工时流水实时核算，按 {{ stdH }}h / 工作日折算，额外投入按工作日超 {{ stdH }}h 及休息日登记统计（未登记不代表无工作）。
        </p>
      </div>
      <div class="view-toolbar hours-toolbar">
        <select v-model="personId" class="mini-select" aria-label="人员视角">
          <option value="ALL">全部成员汇总</option>
          <optgroup v-if="store.internalActivePeople.length > 0" label="活跃项目成员">
            <option v-for="p in store.internalActivePeople" :key="p.id" :value="p.id">
              {{ p.name }}
            </option>
          </optgroup>
          <optgroup v-if="externalActivePeople.length > 0" label="外部对接成员">
            <option v-for="p in externalActivePeople" :key="p.id" :value="p.id">
              {{ p.name }} (外部)
            </option>
          </optgroup>
          <optgroup v-if="store.archivedPeople.length > 0" label="已停用成员（历史回溯）">
            <option v-for="p in store.archivedPeople" :key="p.id" :value="p.id">
              {{ p.name }} (已停用)
            </option>
          </optgroup>
        </select>
        <div class="seg-group">
          <button
            v-for="r in RANGE_TABS"
            :key="r.key"
            type="button"
            class="seg-btn"
            :class="{ active: rangeMode === r.key }"
            @click="rangeMode = r.key"
          >
            {{ r.label }}
          </button>
        </div>
      </div>
    </div>

    <!-- Custom Date Range Filter Bar (keeps view-header uncrowded) -->
    <div v-if="rangeMode === 'custom'" class="view-filter-bar">
      <div class="filter-group">
        <span class="custom-range-label">自选日期范围</span>
        <input v-model="customStart" type="date" class="mini-input mono" aria-label="开始日期" />
        <span class="range-sep">—</span>
        <input v-model="customEnd" type="date" class="mini-input mono" aria-label="结束日期" />
      </div>
    </div>

    <!-- 4 Crisp KPI Metric Tiles -->
    <div class="metric-strip">
      <div class="metric-tile">
        <div class="metric-label"><span>累计工时</span><span class="mono">有效记录</span></div>
        <div class="metric-value">{{ kpi.totalHours.toFixed(1) }}h</div>
        <div class="metric-sub">约 {{ kpi.totalWorkdays.toFixed(2) }} 个 {{ stdH }} 小时工作日</div>
      </div>

      <div class="metric-tile">
        <div class="metric-label">
          <span>{{ personId === 'ALL' ? '登记人日数' : '登记天数' }}</span>
          <span class="mono">参考基准</span>
        </div>
        <div class="metric-value">{{ kpi.loggedPersonDays }} {{ personId === 'ALL' ? '人日' : '天' }}</div>
        <div class="metric-sub">按每{{ personId === 'ALL' ? '人日' : '天' }} {{ stdH }}h 参考 {{ kpi.refHours.toFixed(0) }}h</div>
      </div>

      <div class="metric-tile">
        <div class="metric-label">
          <span>{{ personId === 'ALL' ? '人日均值' : '平均日工时' }}</span>
          <span class="mono">{{ personId === 'ALL' ? '人日节律' : '日均节律' }}</span>
        </div>
        <div class="metric-value">{{ kpi.avgDaily.toFixed(1) }}h</div>
        <div class="metric-sub">
          <template v-if="kpi.loggedPersonDays === 0">暂无已登记{{ personId === 'ALL' ? '人日' : '日期' }}</template>
          <template v-else-if="kpi.avgDelta > 0.05">比基准多 {{ kpi.avgDelta.toFixed(1) }}h / {{ personId === 'ALL' ? '人日' : '天' }}</template>
          <template v-else-if="kpi.avgDelta < -0.05">比基准少 {{ Math.abs(kpi.avgDelta).toFixed(1) }}h / {{ personId === 'ALL' ? '人日' : '天' }}</template>
          <template v-else>与 {{ stdH }}h 基准持平</template>
        </div>
      </div>

      <div class="metric-tile">
        <div class="metric-label"><span>额外投入</span><span class="mono">超基准 + 休息日</span></div>
        <div class="metric-value" :class="{ 'metric-value--warn': kpi.extraHours > 0 }">
          {{ kpi.extraHours.toFixed(1) }}h
        </div>
        <div class="metric-sub">约 {{ kpi.extraWorkdays.toFixed(2) }} 个工作日（超{{ stdH }}h {{ kpi.workdayExtraHours.toFixed(1) }}h · 休息日 {{ kpi.restDayHours.toFixed(1) }}h）</div>
      </div>
    </div>

    <!-- Contract Scope & Functional Module Attribution Overview -->
    <div class="metric-strip">
      <div class="metric-tile">
        <div class="metric-label">
          <span>合同内工时</span>
          <span class="pill ok pill-xs">{{ scopePct(contractRollup.inContractHours, contractRollup.totalHours).toFixed(1) }}%</span>
        </div>
        <div class="metric-value">{{ contractRollup.inContractHours.toFixed(1) }}h</div>
        <div class="metric-sub">{{ store.hoursToManDays(contractRollup.inContractHours).toFixed(2) }} 人天 · 合同内模块投入</div>
      </div>

      <div class="metric-tile">
        <div class="metric-label">
          <span>合同外工时</span>
          <span class="pill warn pill-xs">{{ scopePct(contractRollup.outContractHours, contractRollup.totalHours).toFixed(1) }}%</span>
        </div>
        <div class="metric-value">{{ contractRollup.outContractHours.toFixed(1) }}h</div>
        <div class="metric-sub">{{ store.hoursToManDays(contractRollup.outContractHours).toFixed(2) }} 人天 · 合同外及未归属</div>
      </div>

      <div class="metric-tile">
        <div class="metric-label">
          <span>未关联合同模块工时</span>
          <span class="pill slate pill-xs">{{ scopePct(contractRollup.unassignedModuleHours, contractRollup.totalHours).toFixed(1) }}%</span>
        </div>
        <div class="metric-value">{{ contractRollup.unassignedModuleHours.toFixed(1) }}h</div>
        <div class="metric-sub">{{ store.hoursToManDays(contractRollup.unassignedModuleHours).toFixed(2) }} 人天 · 无合同模块映射记录</div>
      </div>
    </div>

    <!-- Row 1: Registration Rhythm + Monthly Heatmap -->
    <div class="analytics-2col">
      <div class="panel-card">
        <div class="panel-head">
          <div class="panel-title">登记情况与周期对照</div>
          <span class="mono head-meta">
            {{ kpi.periodDelta >= 0 ? `+${kpi.periodDelta.toFixed(1)}h` : `${kpi.periodDelta.toFixed(1)}h` }} 对比上期
          </span>
        </div>
        <div class="panel-body padded rhythm-body">
          <div>
            <div class="rhythm-rate-head">
              <span>工作日登记率（截至今天，按节假日日历核算）</span>
              <strong class="mono">{{ kpi.workdayRate }}% · {{ kpi.loggedWorkdays }} / {{ kpi.expectedWorkdays }} 天</strong>
            </div>
            <div class="progress-track progress-track-full">
              <div class="progress-fill ok" :style="{ width: `${Math.min(100, kpi.workdayRate)}%` }" />
            </div>
          </div>

          <div class="kv-grid">
            <div class="kv-item">
              <span class="kv-label">上期对照 ({{ kpi.prevStart }} ~ {{ kpi.prevEnd }})</span>
              <span class="kv-val mono">{{ kpi.prevHours.toFixed(1) }}h · {{ kpi.prevDays }} {{ personId === 'ALL' ? '人日' : '天' }}</span>
            </div>
            <div class="kv-item">
              <span class="kv-label">最长连续登记</span>
              <span class="kv-val mono">{{ kpi.longestStreak }} 天 {{ kpi.bestRange ? `(${kpi.bestRange})` : '' }}</span>
            </div>
            <div class="kv-item">
              <span class="kv-label">{{ personId === 'ALL' ? '人日工时分布（不足 / 达标 / 超出）' : '日工时分布（不足 / 达标 / 超出）' }}</span>
              <span class="kv-val mono">
                {{ kpi.underDays }} {{ personId === 'ALL' ? '人日' : '天' }} / {{ kpi.exactDays }} {{ personId === 'ALL' ? '人日' : '天' }} / {{ kpi.overDays }} {{ personId === 'ALL' ? '人日' : '天' }}
              </span>
            </div>
            <div class="kv-item">
              <span class="kv-label">休息日 / 调休补班登记</span>
              <span class="kv-val mono">
                {{ kpi.restDayCount }} {{ personId === 'ALL' ? '人日' : '天' }} ({{ kpi.restDayHours.toFixed(1) }}h) / 补班 {{ kpi.makeupWorkdayCount }} {{ personId === 'ALL' ? '人日' : '天' }}
              </span>
            </div>
          </div>

          <div class="rhythm-note">
            8 小时参照仅用于工作量换算，不作为加班认定；每一份投入都值得被看见，也记得给自己留一点休息时间。
          </div>
        </div>
      </div>

      <div class="panel-card">
        <div class="panel-head">
          <div class="panel-title">工时热力 · {{ heatmapMonth }}</div>
          <div class="hm-nav-group">
            <button type="button" class="icon-btn hm-nav-btn" @click="shiftHeatmapMonth(-1)">
              <ChevronLeft :size="14" />
            </button>
            <button type="button" class="icon-btn hm-nav-btn" @click="shiftHeatmapMonth(1)">
              <ChevronRight :size="14" />
            </button>
          </div>
        </div>
        <div class="panel-body padded">
          <div class="hm-grid hm-weekdays">
            <span
              v-for="wd in ['一', '二', '三', '四', '五', '六', '日']"
              :key="wd"
              class="hm-weekday-label"
            >
              {{ wd }}
            </span>
          </div>
          <div class="hm-grid">
            <template v-for="(c, idx) in heatmapCells" :key="idx">
              <div v-if="!c" />
              <div
                v-else
                class="hm-cell"
                :class="[c.levelClass, { weekend: c.isWeekend, selected: selectedHmDate === c.date }]"
                :title="`${c.date} · ${c.hours.toFixed(1)}h`"
                @click="selectedHmDate = selectedHmDate === c.date ? null : c.date"
              >
                <div class="hm-cell-top">
                  <span>{{ c.day }}</span>
                  <span
                    v-if="c.badge"
                    class="hm-cell-badge"
                    :class="c.badge === '休' ? 'hm-badge-holiday' : 'hm-badge-workday'"
                  >
                    {{ c.badge }}
                  </span>
                </div>
                <div class="mono hm-cell-hours">
                  {{ c.hours > 0 ? `${c.hours.toFixed(1)}h` : c.pending > 0 ? '待补' : '' }}
                </div>
              </div>
            </template>
          </div>

          <div class="hm-legend-row">
            <span>橙框：自然周末 · 休：法定放假 · 班：调休补班</span>
            <button type="button" class="text-btn" @click="store.navigate('worklogs')">前往工时填写 →</button>
          </div>
          <div
            v-if="personId === 'ALL'"
            class="hm-all-note"
          >
            注：热力图展示全部成员当日合计总工时；额外投入、均值与分布严格按「成员 × 日」独立核算。
          </div>

          <div v-if="selectedHmDate" class="section-block hm-day-detail">
            <div class="section-block-title">
              <span>{{ selectedHmDate }} 当日记录 ({{ selectedHmLogs.length }})</span>
              <button type="button" class="text-btn" @click="selectedHmDate = null">收起</button>
            </div>
            <div v-if="selectedHmLogs.length === 0" class="hm-day-empty">
              该日暂无登记记录。
            </div>
            <div v-else class="hm-day-list">
              <div v-for="wl in selectedHmLogs" :key="wl.id" class="hm-day-item">
                <strong class="mono hm-day-hrs">{{ wl.hours !== null ? `${wl.hours.toFixed(1)}h` : '待补' }}</strong>
                <span v-if="personId === 'ALL'" class="pill slate pill-square pill-xs pill-noshrink">
                  {{ store.getPerson(wl.personId).name }}
                </span>
                <span class="log-note-text">{{ displayMentionText(wl.note, store.people) }}</span>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>

    <!-- Row 2: Trend + Weekday Distribution -->
    <div class="analytics-2col">
      <div class="panel-card">
        <div class="panel-head">
          <div class="panel-title">登记趋势（常规 vs 额外投入）</div>
          <div class="seg-group">
            <button type="button" class="seg-btn" :class="{ active: trendUnit === 'week' }" @click="trendUnit = 'week'">按周</button>
            <button type="button" class="seg-btn" :class="{ active: trendUnit === 'month' }" @click="trendUnit = 'month'">按月</button>
          </div>
        </div>
        <div class="panel-body padded">
          <PmChart
            :options="trendChartOptions"
            :height="215"
            :is-empty="trendChart.labels.length === 0"
            empty-text="当前范围暂无趋势数据"
          />
        </div>
      </div>

      <div class="panel-card">
        <div class="panel-head">
          <div class="panel-title">星期分布（合并同日多项目）</div>
          <span class="head-meta">周一 ~ 周日</span>
        </div>
        <div class="panel-body padded">
          <PmChart
            :options="weekdayChartOptions"
            :height="215"
            :is-empty="weekdayBars.every((b) => b.value === 0)"
            empty-text="当前范围暂无星期分布数据"
          />
        </div>
      </div>
    </div>

    <!-- Row 3: Project & Contract Allocation + Work Content Search -->
    <div class="analytics-2col">
      <div class="panel-card">
        <div class="panel-head">
          <div class="panel-title">投入去向（项目与合同）</div>
          <span class="mono head-meta">{{ projectAllocations.length }} 项</span>
        </div>
        <div class="panel-body padded alloc-panel-body">
          <div v-if="projectAllocations.length === 0" class="panel-empty-hint">
            当前范围暂无工时投入记录。
          </div>
          <div
            v-if="categoryAllocations.length > 0"
            class="cat-alloc-box"
          >
            <div class="cat-alloc-title">
              按工作类别分布（{{ categoryAllocations.length }} 类）
            </div>
            <div class="cat-alloc-chips">
              <span
                v-for="cat in categoryAllocations"
                :key="cat.name"
                class="pill slate tabular pill-cat"
              >
                {{ cat.name }} · {{ cat.hours.toFixed(1) }}h ({{ cat.percent }}%)
              </span>
            </div>
          </div>
          <div v-for="row in projectAllocations" :key="row.key" class="alloc-row">
            <div class="alloc-head" @click="toggleProjectExpand(row.key)">
              <div class="alloc-head-main">
                <div class="alloc-title-row">
                  <span class="tab-proj-dot" :style="{ background: row.color }" />
                  <strong class="alloc-proj-name">
                    {{ row.name }}
                  </strong>
                </div>
                <div v-if="row.contractNames.length" class="alloc-contracts">
                  项目关联合同（按项目参考，非单笔工时直绑）：{{ row.contractNames.join(' / ') }}
                </div>
              </div>
              <div class="alloc-head-right">
                <span class="mono tabular alloc-hours">
                  {{ row.hours.toFixed(1) }}h · {{ row.percent }}%
                </span>
                <ChevronUp v-if="expandedProjects.includes(row.key)" :size="14" />
                <ChevronDown v-else :size="14" />
              </div>
            </div>
            <div v-if="expandedProjects.includes(row.key)" class="alloc-detail">
              <div
                v-for="wl in row.logs"
                :key="wl.id"
                class="alloc-log-row"
              >
                <span class="mono alloc-log-date">{{ wl.date || '未设置日期' }}</span>
                <strong class="mono alloc-log-hrs">{{ wl.hours !== null ? `${wl.hours.toFixed(1)}h` : '待补' }}</strong>
                <span class="log-note-text">{{ displayMentionText(wl.note, store.people) }}</span>
              </div>
            </div>
          </div>
        </div>
      </div>

      <div class="panel-card">
        <div class="panel-head">
          <div class="panel-title">工作内容检索（当前范围）</div>
          <span class="mono head-meta">命中 {{ searchedLogs.length }} 条</span>
        </div>
        <div class="inline-add-bar">
          <Search :size="13" class="search-icon-muted" />
          <input
            v-model="searchKeyword"
            type="text"
            class="inline-add-input"
            placeholder="输入关键词检索工作说明、项目名或事项编号..."
          />
        </div>
        <div class="panel-body padded search-results-body">
          <div v-if="searchedLogs.length === 0" class="panel-empty-hint">
            未检索到匹配的工作记录。
          </div>
          <div
            v-for="wl in searchedLogs"
            :key="wl.id"
            class="search-result-row"
          >
            <div class="search-result-meta">
              <span class="mono search-result-date">{{ wl.date || '未设置日期' }}</span>
              <strong class="mono search-result-hrs">{{ wl.hours !== null ? `${wl.hours.toFixed(1)}h` : '待补' }}</strong>
              <span class="pill slate pill-square pill-xs">
                {{ wl.projectId ? store.getProject(wl.projectId)?.name || wl.projectId : '日常协调' }}
              </span>
              <span v-if="wl.itemId" class="item-ref-tag" @click="store.openInspector('item', wl.itemId)">{{ wl.itemId }}</span>
            </div>
            <div class="search-result-note">{{ displayMentionText(wl.note, store.people) }}</div>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.analytics-2col {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 14px;
  align-items: start;
}

@container main-canvas (max-width: 980px) {
  .analytics-2col {
    grid-template-columns: 1fr;
  }
}

.hours-toolbar {
  justify-content: flex-end;
}

.custom-range-label {
  font-size: 12px;
  font-weight: 550;
  color: var(--text-secondary);
}

.range-sep {
  color: var(--text-muted);
}

.pill-clickable {
  cursor: pointer;
}

.pill-xs {
  font-size: 10px;
}

.pill-noshrink {
  flex-shrink: 0;
}

.metric-value--warn {
  color: var(--warn);
}

.head-meta {
  font-size: 11px;
  color: var(--text-muted);
}

.rhythm-body {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.rhythm-rate-head {
  display: flex;
  justify-content: space-between;
  font-size: 12px;
  margin-bottom: 5px;
}

.progress-track-full {
  width: 100%;
  height: 7px;
}

.rhythm-note {
  font-size: 11.5px;
  color: var(--text-muted);
}

/* Monthly Heatmap */
.hm-nav-group {
  display: flex;
  align-items: center;
  gap: 4px;
}

.hm-nav-btn {
  width: 24px;
  height: 24px;
}

.hm-grid {
  display: grid;
  grid-template-columns: repeat(7, minmax(0, 1fr));
  gap: 5px;
}

.hm-weekdays {
  margin-bottom: 5px;
}

.hm-weekday-label {
  text-align: center;
  font-size: 10.5px;
  color: var(--text-muted);
}

.hm-cell {
  border: 1px solid var(--border-hairline);
  border-radius: var(--radius-sm);
  padding: 5px 6px;
  min-height: 50px;
  display: flex;
  flex-direction: column;
  justify-content: space-between;
  cursor: pointer;
  font-variant-numeric: tabular-nums;
  transition: border-color 0.12s;
}

.hm-cell:hover {
  border-color: var(--accent);
}

.hm-cell.selected {
  box-shadow: inset 0 0 0 1.5px var(--accent);
}

.hm-cell.weekend {
  border-color: rgba(217, 119, 6, 0.48);
}

.hm-cell.lv-0 {
  background: var(--bg-surface-2);
}

.hm-cell.lv-low {
  background: rgba(59, 91, 219, 0.1);
}

.hm-cell.lv-std {
  background: rgba(22, 163, 74, 0.14);
}

.hm-cell.lv-over {
  background: rgba(217, 119, 6, 0.2);
}

.hm-cell.lv-pending {
  background: rgba(124, 58, 237, 0.13);
}

.hm-cell-top {
  display: flex;
  justify-content: space-between;
  font-size: 10.5px;
}

.hm-cell-badge {
  font-weight: 650;
}

.hm-badge-holiday {
  color: var(--danger);
}

.hm-badge-workday {
  color: var(--warn);
}

.hm-cell-hours {
  font-size: 11px;
  font-weight: 600;
  color: var(--text-primary);
}

.hm-legend-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 6px;
  margin-top: 8px;
  font-size: 10.5px;
  color: var(--text-muted);
}

.hm-all-note {
  margin-top: 6px;
  font-size: 10.5px;
  color: var(--text-muted);
}

.hm-day-detail {
  margin-top: 10px;
}

.hm-day-empty {
  font-size: 11.5px;
  color: var(--text-muted);
}

.hm-day-list {
  display: flex;
  flex-direction: column;
  gap: 5px;
  font-size: 12px;
}

.hm-day-item {
  display: flex;
  align-items: baseline;
  gap: 8px;
}

.hm-day-hrs {
  flex-shrink: 0;
}

.log-note-text {
  color: var(--text-secondary);
}

/* Allocation & Search Panels */
.alloc-panel-body {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.panel-empty-hint {
  padding: 18px 0;
  text-align: center;
  font-size: 12px;
  color: var(--text-muted);
}

.cat-alloc-box {
  padding: 8px 10px;
  border-radius: var(--radius-sm);
  background: var(--bg-surface-2);
  border: 1px solid var(--border-hairline);
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.cat-alloc-title {
  font-size: 11px;
  font-weight: 600;
  color: var(--text-secondary);
}

.cat-alloc-chips {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.pill-cat {
  font-size: 11px;
}

.alloc-row {
  border: 1px solid var(--border-hairline);
  border-radius: var(--radius-sm);
  background: var(--bg-surface-2);
  overflow: hidden;
}

.alloc-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 9px 11px;
  cursor: pointer;
}

.alloc-head:hover {
  background: var(--bg-hover);
}

.alloc-head-main {
  min-width: 0;
  flex: 1;
}

.alloc-title-row {
  display: flex;
  align-items: center;
  gap: 7px;
}

.alloc-proj-name {
  font-size: 12.5px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.alloc-contracts {
  font-size: 11px;
  color: var(--text-muted);
  margin-top: 2px;
}

.alloc-head-right {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-shrink: 0;
}

.alloc-hours {
  font-size: 12px;
  font-weight: 600;
}

.alloc-detail {
  border-top: 1px solid var(--border-hairline);
  background: var(--bg-surface);
  padding: 8px 11px;
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.alloc-log-row {
  display: flex;
  gap: 8px;
  font-size: 11.5px;
  line-height: 1.5;
}

.alloc-log-date {
  color: var(--text-muted);
  flex-shrink: 0;
}

.alloc-log-hrs {
  flex-shrink: 0;
}

.search-icon-muted {
  color: var(--text-muted);
}

.search-results-body {
  display: flex;
  flex-direction: column;
  gap: 8px;
  max-height: 360px;
  overflow-y: auto;
}

.search-result-row {
  padding-bottom: 8px;
  border-bottom: 1px solid var(--border-hairline);
  font-size: 12px;
}

.search-result-meta {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-bottom: 3px;
}

.search-result-date {
  font-size: 11px;
  color: var(--text-muted);
}

.search-result-hrs {
  font-size: 11.5px;
}

.search-result-note {
  color: var(--text-secondary);
  line-height: 1.5;
}
</style>
