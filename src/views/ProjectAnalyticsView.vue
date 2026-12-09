<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import type Highcharts from 'highcharts';
import { ArrowLeft, ExternalLink } from 'lucide-vue-next';
import { usePmBookStore } from '@/stores/pmbook';
import { isPlannedWorklog, isStrictYmd } from '@/utils/itemActivity';
import { isActiveWorkItem, workItemStatusLabel, workItemTypeLabel } from '@/utils/workItemDisplay';
import { getWeekRange, isDateInWeek } from '@/utils/week';
import {
  findContractAndModule,
  flattenHierarchyTree,
  resolveItemAttribution,
  resolveWorklogAttribution,
} from '@/utils/hierarchyRollup';
import PmChart from '@/components/charts/PmChart.vue';
import { getChartPalette, getChartTokens, getStatusChartColor } from '@/utils/chartTheme';
import type { Contract, ContractModule, Project, WorkItem, Worklog } from '@/types/pmbook';

type AnalyticsDimension = 'workload' | 'budget' | 'delivery';
type Perspective = 'project' | 'person';
type RangeKey = 'day' | 'week' | 'month' | 'year' | 'all';
type AreaMode = 'treemap' | 'timeline';
type TreemapLevel = 'grouped' | 'flat';
type DrillAreaMode = 'treemap' | 'areaspline';

const ANALYTICS_DIMENSIONS: Array<{ key: AnalyticsDimension; label: string }> = [
  { key: 'workload', label: '工时与模块投入' },
  { key: 'budget', label: '预算燃尽与范围蔓延' },
  { key: 'delivery', label: '交付闭环与卡点健康' },
];

interface TreemapTileCustom {
  isGroup?: boolean;
  entityId?: string;
  entityName?: string;
  itemId?: string;
  hasItem?: boolean;
  projectId?: string;
  projectName?: string;
  title: string;
  shortTitle: string;
  hours: number;
  manDays: number;
  share: number;
}

const RANGE_TABS: Array<{ key: RangeKey; label: string }> = [
  { key: 'day', label: '本日' },
  { key: 'week', label: '本周' },
  { key: 'month', label: '本月' },
  { key: 'year', label: '本年' },
  { key: 'all', label: '全部' },
];

const store = usePmBookStore();
const today = computed(() => store.currentDate);
const activeDimension = ref<AnalyticsDimension>('workload');

function onDimensionTabKeydown(event: KeyboardEvent, idx: number): void {
  const len = ANALYTICS_DIMENSIONS.length;
  let nextIdx = -1;
  if (event.key === 'ArrowRight') nextIdx = (idx + 1) % len;
  else if (event.key === 'ArrowLeft') nextIdx = (idx - 1 + len) % len;
  else if (event.key === 'Home') nextIdx = 0;
  else if (event.key === 'End') nextIdx = len - 1;
  if (nextIdx >= 0) {
    event.preventDefault();
    activeDimension.value = ANALYTICS_DIMENSIONS[nextIdx].key;
  }
}

const perspective = ref<Perspective>('project');
const includeInactiveOrExternalPeople = ref<boolean>(false);
const range = ref<RangeKey>('month');
const areaMode = ref<AreaMode>('treemap');
const treemapLevel = ref<TreemapLevel>('grouped');
const pieMetric = ref<'hours' | 'category' | 'items'>('hours');
const drillId = ref<string | null>(null);
const drillAreaMode = ref<DrillAreaMode>('treemap');

watch(
  perspective,
  () => {
    drillId.value = null;
  },
  { flush: 'sync' }
);

const tokens = computed(() => getChartTokens(store.theme));
const palette = computed(() => getChartPalette(store.theme));

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function truncateText(text: string, maxLen = 18): string {
  if (text.length <= maxLen) return text;
  return `${text.slice(0, maxLen - 1)}…`;
}

function inRange(dateStr: string): boolean {
  if (range.value === 'all') return true;
  const d = (dateStr || '').slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) return false;
  const t = today.value;
  if (range.value === 'day') return d === t;
  if (range.value === 'week') return isDateInWeek(d, t);
  if (range.value === 'month') return d.slice(0, 7) === t.slice(0, 7);
  if (range.value === 'year') return d.slice(0, 4) === t.slice(0, 4);
  return true;
}

const rangedAllWorklogs = computed<Worklog[]>(() => {
  const seen = new Set<string>();
  const out: Worklog[] = [];
  for (const wl of store.worklogs) {
    if (!wl || seen.has(wl.id)) continue;
    if (!inRange(wl.date)) continue;
    seen.add(wl.id);
    out.push(wl);
  }
  return out;
});

const rangedWorklogs = computed<Worklog[]>(() =>
  rangedAllWorklogs.value.filter((wl) => !isPlannedWorklog(wl))
);

const globalRollup = computed(() => store.computeScopedRollup(rangedAllWorklogs.value));
const contractScopeProjectFilter = ref<string>(store.scopedProject?.id ?? '');

const rangedItems = computed<WorkItem[]>(() => {
  if (range.value === 'all') return store.workItems;
  const loggedItems = new Set(rangedWorklogs.value.map((w) => w.itemId).filter(Boolean));
  return store.workItems.filter(
    (w) =>
      inRange(store.getItemEffectiveLastMovedAt(w, today.value)) ||
      inRange(w.raisedAt) ||
      loggedItems.has(w.id) ||
      w.activities.some((a) => inRange(a.date))
  );
});

const workItemMap = computed(() => {
  const map = new Map<string, WorkItem>();
  for (const w of store.workItems) map.set(w.id, w);
  return map;
});

function personInvolvedInItem(item: WorkItem, personId: string): boolean {
  return (
    item.ownerId === personId ||
    Boolean(item.participantIds?.includes(personId)) ||
    Boolean(item.assignments?.some((assignment) => assignment.personId === personId)) ||
    item.actions.some((action) => action.ownerId === personId && !action.done)
  );
}

// Level 1 Aggregated Rows (by Project or by Person), colored with unified restrained palette after sorting
const summaryRows = computed(() => {
  const pal = palette.value;
  const neu = tokens.value.neutral;

  if (perspective.value === 'project') {
    const ids = new Set<string>(store.activeProjects.map((p) => p.id));
    if (store.scopedProject?.id) ids.add(store.scopedProject.id);
    rangedWorklogs.value.forEach((wl) => ids.add(wl.projectId || 'COMMON'));
    rangedItems.value.forEach((w) => ids.add(w.projectId || 'COMMON'));

    const rows = [...ids]
      .map((pid) => {
        const proj = pid === 'COMMON' ? null : store.getProject(pid);
        const logs = rangedWorklogs.value.filter((wl) => (wl.projectId || 'COMMON') === pid);
        const items = rangedItems.value.filter(
          (w) => (w.projectId || 'COMMON') === pid || w.relatedProjectIds.includes(pid)
        );
        const hours = logs.reduce((s, l) => s + (l.hours ?? 0), 0);
        const blocked = items.filter((w) => !w.recurrence && w.status === '已阻塞').length;
        const done = items.filter((w) => !w.recurrence && w.status === '已完成').length;
        const completedInRange = items.filter(
          (w) => !w.recurrence && w.status === '已完成' && Boolean(w.completedAt) && inRange(w.completedAt!)
        ).length;
        const openRisks = store.risks.filter(
          (r) => r.projectId === pid && r.status !== '已关闭' && r.status !== '已缓解'
        ).length;
        return {
          id: pid,
          name: proj ? proj.name : '跨项目日常管理',
          sub: proj ? `${proj.code} · ${proj.phase}` : '日常协调',
          archived: Boolean(proj?.archived),
          external: false,
          hours,
          itemCount: items.length,
          blocked,
          done,
          completedInRange,
          openRisks,
        };
      })
      .filter((r) => r.hours > 0 || r.itemCount > 0 || r.id !== 'COMMON')
      .sort((a, b) => b.hours - a.hours || b.itemCount - a.itemCount);

    let colorIdx = 0;
    return rows.map((r) => ({
      ...r,
      color: r.id === 'COMMON' ? neu : pal[colorIdx++ % pal.length],
    }));
  }

  const rows = store.people
    .map((person) => {
      const logs = rangedWorklogs.value.filter((wl) => wl.personId === person.id);
      const items = rangedItems.value.filter((w) => personInvolvedInItem(w, person.id));
      const hours = logs.reduce((s, l) => s + (l.hours ?? 0), 0);
      return {
        id: person.id,
        name: person.name,
        sub: person.dept || person.title || '成员',
        archived: Boolean(person.archived),
        external: Boolean(person.external),
        hours,
        itemCount: items.length,
        blocked: items.filter((w) => !w.recurrence && w.status === '已阻塞').length,
        done: items.filter((w) => !w.recurrence && w.status === '已完成').length,
        completedInRange: items.filter(
          (w) => !w.recurrence && w.status === '已完成' && Boolean(w.completedAt) && inRange(w.completedAt!)
        ).length,
        openRisks: store.risks.filter(
          (r) => r.ownerId === person.id && r.status !== '已关闭' && r.status !== '已缓解'
        ).length,
      };
    })
    .filter((r) => {
      if (r.hours <= 0 && r.itemCount <= 0) return false;
      if (!includeInactiveOrExternalPeople.value) {
        if (r.external) return false;
        if (r.archived && r.hours <= 0) return false;
      }
      return true;
    })
    .sort((a, b) => b.hours - a.hours || b.itemCount - a.itemCount);

  return rows.map((r, idx) => ({
    ...r,
    color: pal[idx % pal.length],
  }));
});

watch(
  () => store.scopedProject?.id,
  (pid, prevPid) => {
    contractScopeProjectFilter.value = pid ?? '';
    if (pid) {
      perspective.value = 'project';
      drillId.value = pid;
    } else if (prevPid) {
      drillId.value = null;
    } else if (drillId.value && !store.getProject(drillId.value)) {
      drillId.value = null;
    }
  },
  { immediate: true }
);

watch([perspective, range, summaryRows], () => {
  if (drillId.value && !summaryRows.value.some((r) => r.id === drillId.value)) {
    drillId.value = null;
  }
});

const totalHours = computed(() => globalRollup.value.totalHours);
const blockedCount = computed(() => rangedItems.value.filter((w) => !w.recurrence && w.status === '已阻塞').length);
const doneCount = computed(() => rangedItems.value.filter((w) => !w.recurrence && w.status === '已完成').length);
const completedInRangeCount = computed(
  () => store.workItems.filter((w) => !w.recurrence && w.status === '已完成' && Boolean(w.completedAt) && inRange(w.completedAt!)).length
);
const globalOpenItemsCount = computed(
  () => store.workItems.filter((w) => isActiveWorkItem(w, today.value)).length
);
const openRiskCount = computed(() => store.risks.filter((r) => r.status !== '已关闭' && r.status !== '已缓解').length);

const activeEntityCount = computed(
  () => summaryRows.value.filter((r) => r.hours > 0 || r.itemCount > 0).length
);
const activePeopleLibraryCount = computed(() =>
  includeInactiveOrExternalPeople.value ? store.people.length : store.internalActivePeople.length
);

// Consistent tonal treemap project color lookup (works in both project and person perspective)
const treemapProjectColorMap = computed(() => {
  const tmPal = tokens.value.treemapPalette;
  const tmNeu = tokens.value.treemapNeutral;
  const map = new Map<string, string>();
  if (perspective.value === 'project') {
    let idx = 0;
    for (const r of summaryRows.value) {
      map.set(r.id, r.id === 'COMMON' ? tmNeu : tmPal[idx++ % tmPal.length]);
    }
    return map;
  }
  const totals = new Map<string, number>();
  for (const wl of rangedWorklogs.value) {
    if (!wl.hours || wl.hours <= 0) continue;
    const pid = wl.projectId || 'COMMON';
    totals.set(pid, (totals.get(pid) ?? 0) + wl.hours);
  }
  const sortedPids = [...totals.entries()].sort((a, b) => b[1] - a[1]).map(([pid]) => pid);
  let colorIdx = 0;
  for (const pid of sortedPids) {
    map.set(pid, pid === 'COMMON' ? tmNeu : tmPal[colorIdx++ % tmPal.length]);
  }
  return map;
});

function resolveProjectName(pid: string): string {
  if (!pid || pid === 'COMMON') return '跨项目日常管理';
  return store.getProject(pid)?.name || pid;
}

function buildDonutCenterRender(totalText: string, subText: string): Highcharts.ChartRenderCallbackFunction {
  return function () {
    const t = tokens.value;
    const chartAny = this as Highcharts.Chart & { _pmCenterGroup?: Highcharts.SVGElement };
    if (chartAny._pmCenterGroup) {
      chartAny._pmCenterGroup.destroy();
      chartAny._pmCenterGroup = undefined;
    }
    const series = this.series[0] as (Highcharts.Series & { center?: [number, number, number, number] }) | undefined;
    if (!series?.center) return;
    const cx = this.plotLeft + series.center[0];
    const cy = this.plotTop + series.center[1];
    const group = this.renderer.g('pm-donut-center').add();
    this.renderer
      .text(totalText, cx, cy - 2)
      .attr({ align: 'center' })
      .css({ fontSize: '15px', fontWeight: '700', color: t.textPrimary, fontFamily: t.fontFamily })
      .add(group);
    this.renderer
      .text(subText, cx, cy + 15)
      .attr({ align: 'center' })
      .css({ fontSize: '10.5px', fontWeight: '500', color: t.textMuted, fontFamily: t.fontFamily })
      .add(group);
    chartAny._pmCenterGroup = group;
  };
}

function buildTreemapSeriesOptions(
  data: Highcharts.PointOptionsObject[],
  isGrouped: boolean,
  allowEntityDrill: boolean
): Highcharts.Options {
  const t = tokens.value;

  const groupedLevels: Highcharts.PlotTreemapLevelsOptions[] = [
    {
      level: 1,
      layoutAlgorithm: 'squarified',
      borderWidth: 1,
      borderColor: t.border,
      groupPadding: 5,
      dataLabels: {
        enabled: true,
        headers: true,
        align: 'left',
        padding: 5,
        style: {
          color: t.textPrimary,
          textOutline: 'none',
          fontSize: '11.5px',
          fontWeight: '600',
          textOverflow: 'ellipsis',
          lineClamp: 1,
        },
      },
    },
    {
      level: 2,
      layoutAlgorithm: 'squarified',
      borderWidth: 2,
      borderColor: t.tooltipBg,
      colorVariation: {
        key: 'brightness',
        to: t.isDark ? 0.10 : -0.06,
      },
      dataLabels: {
        enabled: true,
        align: 'left',
        verticalAlign: 'top',
        inside: true,
        padding: 6,
        style: {
          color: t.textPrimary,
          textOutline: 'none',
          fontSize: '11.5px',
          fontWeight: '600',
          textOverflow: 'ellipsis',
        },
        formatter() {
          const c = this.options.custom as TreemapTileCustom | undefined;
          if (!c) return escapeHtml(this.name || '');
          return `${escapeHtml(c.shortTitle)}<br/><span style="font-size:10.5px;font-weight:500;color:${t.textSecondary}">${c.hours.toFixed(1)}h</span>`;
        },
      },
    },
  ];

  const flatLevels: Highcharts.PlotTreemapLevelsOptions[] = [
    {
      level: 1,
      layoutAlgorithm: 'squarified',
      borderWidth: 2,
      borderColor: t.tooltipBg,
      dataLabels: {
        enabled: true,
        align: 'left',
        verticalAlign: 'top',
        inside: true,
        padding: 6,
        style: {
          color: t.textPrimary,
          textOutline: 'none',
          fontSize: '11.5px',
          fontWeight: '600',
          textOverflow: 'ellipsis',
        },
        formatter() {
          const c = this.options.custom as TreemapTileCustom | undefined;
          if (!c) return escapeHtml(this.name || '');
          return `${escapeHtml(c.shortTitle)}<br/><span style="font-size:10.5px;font-weight:500;color:${t.textSecondary}">${c.hours.toFixed(1)}h</span>`;
        },
      },
    },
  ];

  return {
    chart: { type: 'treemap', spacing: [6, 6, 6, 6] },
    xAxis: { visible: false },
    yAxis: { visible: false },
    legend: { enabled: false },
    tooltip: {
      useHTML: true,
      formatter() {
        const c = this.options.custom as TreemapTileCustom | undefined;
        if (!c) return escapeHtml(this.name || '');
        if (c.isGroup) {
          const groupHint = allowEntityDrill && c.entityId ? '点击进入该项目/成员二级下钻' : '';
          return (
            `<div style="line-height:1.55;min-width:170px">` +
            `<div style="font-weight:650;margin-bottom:4px">${escapeHtml(c.title)}</div>` +
            `<div>投入工时：<b>${c.hours.toFixed(1)}h</b> · ${c.manDays.toFixed(2)} 人天</div>` +
            `<div>工时占比：<b>${c.share.toFixed(1)}%</b></div>` +
            (groupHint ? `<div style="font-size:10.5px;color:${t.accent};margin-top:4px">${groupHint}</div>` : '') +
            `</div>`
          );
        }
        const idTag = c.itemId ? escapeHtml(c.itemId) : '未绑事项';
        const hint = c.hasItem
          ? '点击打开事项详情'
          : allowEntityDrill && c.entityId
            ? '点击下钻查看明细'
            : '';
        return (
          `<div style="line-height:1.55;min-width:195px;max-width:290px;white-space:normal">` +
          `<div style="font-weight:650;margin-bottom:3px">${escapeHtml(c.title)}</div>` +
          `<div style="font-size:11px;color:${t.textMuted};margin-bottom:4px">` +
          `${idTag}${c.projectName ? ` · 工时归集：${escapeHtml(c.projectName)}` : ''}` +
          `</div>` +
          `<div>投入工时：<b>${c.hours.toFixed(1)}h</b> · ${c.manDays.toFixed(2)} 人天</div>` +
          `<div>工时占比：<b>${c.share.toFixed(1)}%</b></div>` +
          (hint ? `<div style="font-size:10.5px;color:${t.accent};margin-top:4px">${hint}</div>` : '') +
          `</div>`
        );
      },
    },
    plotOptions: {
      treemap: {
        layoutAlgorithm: 'squarified',
        alternateStartingDirection: true,
        allowTraversingTree: false,
        nodeSizeBy: 'leaf',
        borderRadius: 4,
        cursor: 'pointer',
        point: {
          events: {
            click() {
              const c = this.options.custom as TreemapTileCustom | undefined;
              if (!c) return;
              if (c.isGroup) {
                if (allowEntityDrill && c.entityId) {
                  drillId.value = c.entityId;
                }
                return;
              }
              if (c.hasItem && c.itemId) {
                store.openInspector('item', c.itemId);
                return;
              }
              if (allowEntityDrill && c.entityId) {
                drillId.value = c.entityId;
              }
            },
          },
        },
      },
    },
    series: [
      {
        type: 'treemap',
        name: '工时投入',
        // Highcharts reserves header space from series-level options. Placing
        // levels only in plotOptions makes a project header hide its first item.
        levels: isGrouped ? groupedLevels : flatLevels,
        data,
      },
    ],
  };
}

// Featured Card Mode A: Level 1 Treemap Data & Options
const level1TreemapPoints = computed<Highcharts.PointOptionsObject[]>(() => {
  const positiveLogs = rangedWorklogs.value.filter((wl) => typeof wl.hours === 'number' && wl.hours > 0);
  const sumHours = positiveLogs.reduce((s, wl) => s + (wl.hours ?? 0), 0);
  if (positiveLogs.length === 0 || sumHours <= 0) return [];

  if (treemapLevel.value === 'flat') {
    const agg = new Map<string, { itemId: string; projectId: string; projectIds: Set<string>; hours: number }>();
    for (const wl of positiveLogs) {
      const pid = wl.projectId || 'COMMON';
      const key = wl.itemId ? `ITEM:${wl.itemId}` : `DAILY:${pid}`;
      const cur = agg.get(key) ?? { itemId: wl.itemId || '', projectId: pid, projectIds: new Set<string>(), hours: 0 };
      cur.hours += wl.hours ?? 0;
      cur.projectIds.add(pid);
      agg.set(key, cur);
    }

    const tmPal = tokens.value.treemapPalette;
    const tmNeu = tokens.value.treemapNeutral;
    return [...agg.entries()]
      .sort((a, b) => b[1].hours - a[1].hours)
      .map(([key, entry], idx) => {
        const item = entry.itemId ? workItemMap.value.get(entry.itemId) ?? null : null;
        const pid = item?.projectId || entry.projectId || 'COMMON';
        const projectName = [...entry.projectIds].map(resolveProjectName).join('、');
        const title = entry.itemId
          ? item?.title || `事项 ${entry.itemId}`
          : `未绑事项日常工时 · ${projectName}`;
        const shortTitle = entry.itemId
          ? truncateText(item?.title || entry.itemId, 20)
          : `日常工时 · ${truncateText(projectName, 10)}`;
        const color = entry.itemId
          ? treemapProjectColorMap.value.get(pid) ?? tmPal[idx % tmPal.length]
          : tmNeu;
        const hours = Number(entry.hours.toFixed(2));
        const custom: TreemapTileCustom = {
          isGroup: false,
          entityId: pid,
          itemId: entry.itemId,
          hasItem: Boolean(item),
          projectId: pid,
          projectName,
          title,
          shortTitle,
          hours,
          manDays: store.hoursToManDays(entry.hours),
          share: (entry.hours / sumHours) * 100,
        };
        return {
          id: key,
          name: title,
          value: hours,
          color,
          custom,
        };
      });
  }

  // Grouped 2-level treemap: Level 1 = Project (or Person), Level 2 = WorkItems + Daily Work
  const groups = new Map<
    string,
    {
      name: string;
      color: string;
      hours: number;
      leaves: Map<string, { itemId: string; projectId: string; projectIds: Set<string>; hours: number }>;
    }
  >();

  const tmPal = tokens.value.treemapPalette;
  const tmNeu = tokens.value.treemapNeutral;
  let grpColorIdx = 0;
  const rowTreemapColorMap = new Map<string, string>();
  for (const r of summaryRows.value) {
    rowTreemapColorMap.set(r.id, r.id === 'COMMON' ? tmNeu : tmPal[grpColorIdx++ % tmPal.length]);
  }
  const rowNameMap = new Map(summaryRows.value.map((r) => [r.id, r.name]));

  const personById = new Map(store.people.map((p) => [p.id, p]));
  for (const wl of positiveLogs) {
    const pid = wl.projectId || 'COMMON';
    const gid = perspective.value === 'project' ? pid : wl.personId || 'U-ME';
    if (perspective.value === 'person' && !includeInactiveOrExternalPeople.value) {
      if (personById.get(gid)?.external) continue;
    }
    const gName =
      rowNameMap.get(gid) ??
      (perspective.value === 'project' ? resolveProjectName(gid) : store.getPerson(gid).name);
    const gColor = rowTreemapColorMap.get(gid) ?? (gid === 'COMMON' ? tmNeu : tmPal[grpColorIdx++ % tmPal.length]);

    let grp = groups.get(gid);
    if (!grp) {
      grp = { name: gName, color: gColor, hours: 0, leaves: new Map() };
      groups.set(gid, grp);
    }
    grp.hours += wl.hours ?? 0;

    const leafKey = wl.itemId ? `ITEM:${wl.itemId}` : `DAILY:${pid}`;
    const leaf = grp.leaves.get(leafKey) ?? {
      itemId: wl.itemId || '', projectId: pid, projectIds: new Set<string>(), hours: 0,
    };
    leaf.hours += wl.hours ?? 0;
    leaf.projectIds.add(pid);
    grp.leaves.set(leafKey, leaf);
  }

  const points: Highcharts.PointOptionsObject[] = [];
  const sortedGroups = [...groups.entries()].sort((a, b) => b[1].hours - a[1].hours);

  for (const [gid, grp] of sortedGroups) {
    const groupNodeId = `GRP:${gid}`;
    const groupCustom: TreemapTileCustom = {
      isGroup: true,
      entityId: gid,
      entityName: grp.name,
      title: grp.name,
      shortTitle: truncateText(grp.name, 16),
      hours: grp.hours,
      manDays: store.hoursToManDays(grp.hours),
      share: (grp.hours / sumHours) * 100,
    };
    points.push({
      id: groupNodeId,
      name: `${grp.name} · ${grp.hours.toFixed(1)}h`,
      color: grp.color,
      custom: groupCustom,
    });

    const sortedLeaves = [...grp.leaves.entries()].sort((a, b) => b[1].hours - a[1].hours);
    for (const [leafKey, leaf] of sortedLeaves) {
      const item = leaf.itemId ? workItemMap.value.get(leaf.itemId) ?? null : null;
      const pid = item?.projectId || leaf.projectId || 'COMMON';
      const projectName = [...leaf.projectIds].map(resolveProjectName).join('、');
      const title = leaf.itemId
        ? item?.title || `事项 ${leaf.itemId}`
        : perspective.value === 'project'
          ? '未绑事项日常工时'
          : `未绑事项日常工时 · ${projectName}`;
      const shortTitle = leaf.itemId
        ? truncateText(item?.title || leaf.itemId, 18)
        : perspective.value === 'project'
          ? '未绑事项日常工时'
          : `日常 · ${truncateText(projectName, 10)}`;
      const hours = Number(leaf.hours.toFixed(2));
      const leafCustom: TreemapTileCustom = {
        isGroup: false,
        entityId: gid,
        itemId: leaf.itemId,
        hasItem: Boolean(item),
        projectId: pid,
        projectName,
        title,
        shortTitle,
        hours,
        manDays: store.hoursToManDays(leaf.hours),
        share: (leaf.hours / sumHours) * 100,
      };
      points.push({
        id: `LEAF:${gid}:${leafKey}`,
        parent: groupNodeId,
        name: title,
        value: hours,
        custom: leafCustom,
      });
    }
  }

  return points;
});

const level1TreemapOptions = computed<Highcharts.Options>(() =>
  buildTreemapSeriesOptions(level1TreemapPoints.value, treemapLevel.value === 'grouped', true)
);

// Featured Card Mode B: Stacked Area Trend for Top 5 Entities
const level1StackedTrend = computed<{
  labels: string[];
  series: Array<{ id: string; name: string; color: string; data: number[] }>;
}>(() => {
  const top = summaryRows.value.filter((r) => r.hours > 0).slice(0, 5);
  const bucketKey = (d: string) =>
    range.value === 'year' || range.value === 'all'
      ? d.slice(0, 7)
      : range.value === 'month'
        ? getWeekRange(d).start
        : d;

  const keysSet = new Set<string>();
  rangedWorklogs.value.forEach((wl) => {
    if (wl.hours && wl.hours > 0) keysSet.add(bucketKey(wl.date.slice(0, 10)));
  });
  const keys = [...keysSet].sort();

  const series = top.map((ent) => ({
    id: ent.id,
    name: ent.name,
    color: ent.color,
    data: keys.map((k) => {
      const sum = rangedWorklogs.value
        .filter((wl) => {
          const matchEnt =
            perspective.value === 'project' ? (wl.projectId || 'COMMON') === ent.id : wl.personId === ent.id;
          return matchEnt && bucketKey(wl.date.slice(0, 10)) === k;
        })
        .reduce((s, l) => s + (l.hours ?? 0), 0);
      return Number(sum.toFixed(1));
    }),
  }));

  return {
    labels: keys.map((k) => {
      if (range.value === 'month' && k.length === 10) return `${k.slice(5)}周`;
      return k.length === 10 ? k.slice(5) : k;
    }),
    series,
  };
});

const level1TimelineOptions = computed<Highcharts.Options>(() => {
  const t = tokens.value;
  const { labels, series } = level1StackedTrend.value;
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
        let total = 0;
        const rowsHtml = pts
          .map((pt) => {
            const val = Number(pt.y ?? 0);
            total += val;
            const c = String(pt.color ?? t.accent);
            return (
              `<div style="display:flex;align-items:center;justify-content:space-between;gap:14px;line-height:1.6">` +
              `<span style="display:inline-flex;align-items:center;gap:6px">` +
              `<span style="width:8px;height:8px;border-radius:2px;background:${c}"></span>` +
              `${escapeHtml(pt.series.name)}` +
              `</span>` +
              `<b>${val.toFixed(1)}h</b>` +
              `</div>`
            );
          })
          .join('');
        return (
          `<div style="min-width:175px">` +
          `<div style="font-weight:650;margin-bottom:5px;border-bottom:1px solid ${t.border};padding-bottom:3px">${header}</div>` +
          rowsHtml +
          `<div style="margin-top:5px;padding-top:4px;border-top:1px solid ${t.border};display:flex;justify-content:space-between;font-size:11px;color:${t.textMuted}">` +
          `<span>Top ${pts.length} 合计</span>` +
          `<b style="color:${t.textPrimary}">${total.toFixed(1)}h (${store.hoursToManDays(total).toFixed(2)} 人天)</b>` +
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
    series: series.map((s) => ({
      type: 'areaspline',
      name: s.name,
      color: s.color,
      data: s.data,
    })),
  };
});

// Level 1 Horizontal Bar Chart (Top 10 with logged hours)
const level1BarRows = computed(() => summaryRows.value.filter((r) => r.hours > 0).slice(0, 10));

const level1BarOptions = computed<Highcharts.Options>(() => {
  const t = tokens.value;
  const rows = level1BarRows.value;
  const sum = Math.max(totalHours.value, 0.01);
  return {
    chart: { type: 'bar' },
    legend: { enabled: false },
    xAxis: {
      categories: rows.map((r) => r.name),
      labels: {
        align: 'left',
        reserveSpace: true,
        style: {
          width: 120,
          lineClamp: 1,
          textOverflow: 'ellipsis',
          color: t.textSecondary,
          fontSize: '11.5px',
        },
      },
    },
    yAxis: {
      min: 0,
      maxPadding: 0.16,
      labels: { format: '{value}h' },
    },
    tooltip: {
      useHTML: true,
      formatter() {
        const c = this.options.custom as { hours: number; manDays: number; share: number; sub: string } | undefined;
        const hrs = c?.hours ?? Number(this.y ?? 0);
        const md = c?.manDays ?? store.hoursToManDays(hrs);
        const share = c?.share ?? (hrs / sum) * 100;
        return (
          `<div style="line-height:1.55;min-width:170px">` +
          `<div style="font-weight:650">${escapeHtml(this.name || String(this.category ?? ''))}</div>` +
          (c?.sub ? `<div style="font-size:11px;color:${t.textMuted};margin-bottom:4px">${escapeHtml(c.sub)}</div>` : '') +
          `<div>已登记：<b>${hrs.toFixed(1)}h</b> · ${md.toFixed(2)} 人天</div>` +
          `<div>占全局：<b>${share.toFixed(1)}%</b></div>` +
          `<div style="font-size:10.5px;color:${t.accent};margin-top:4px">点击下钻查看明细</div>` +
          `</div>`
        );
      },
    },
    plotOptions: {
      bar: {
        borderRadius: 4,
        borderWidth: 0,
        maxPointWidth: 20,
        cursor: 'pointer',
        dataLabels: {
          enabled: true,
          formatter() {
            return `${Number(this.y ?? 0).toFixed(1)}h`;
          },
          style: {
            color: t.textSecondary,
            fontSize: '11px',
            fontWeight: '600',
            textOutline: 'none',
          },
        },
        point: {
          events: {
            click() {
              const key = this.options.custom?.key as string | undefined;
              if (key) drillId.value = key;
            },
          },
        },
      },
    },
    series: [
      {
        type: 'bar',
        name: '已登记工时',
        data: rows.map((r) => ({
          name: r.name,
          y: Number(r.hours.toFixed(1)),
          color: r.color,
          custom: {
            key: r.id,
            hours: r.hours,
            manDays: store.hoursToManDays(r.hours),
            share: (r.hours / sum) * 100,
            sub: r.sub,
          },
        })),
      },
    ],
  };
});

// Level 1 Donut Pie Chart (Top 7 + 其他 (N项)) — supports Hours / Work Category / Item Count
const level1PieData = computed(() => {
  const t = tokens.value;
  const pal = palette.value;
  if (pieMetric.value === 'category') {
    const map = new Map<string, number>();
    for (const wl of rangedWorklogs.value) {
      if (!wl.hours || wl.hours <= 0) continue;
      const cat = wl.workCategory?.trim() || '未分类';
      map.set(cat, (map.get(cat) ?? 0) + wl.hours);
    }
    const sorted = [...map.entries()]
      .sort((a, b) => b[1] - a[1])
      .map(([cat, h], idx) => ({
        key: '__CATEGORY__',
        name: cat,
        value: Number(h.toFixed(1)),
        color: cat === '未分类' ? t.neutral : pal[idx % pal.length],
      }));
    if (sorted.length <= 7) return sorted;
    const top7 = sorted.slice(0, 7);
    const rest = sorted.slice(7);
    const restSum = rest.reduce((s, d) => s + d.value, 0);
    return [
      ...top7,
      { key: '__OTHER__', name: `其他 (${rest.length}类)`, value: Number(restSum.toFixed(1)), color: t.neutral },
    ];
  }

  const nonZero = summaryRows.value
    .map((r) => ({
      key: r.id,
      name: r.name,
      value: pieMetric.value === 'hours' ? Number(r.hours.toFixed(1)) : r.itemCount,
      color: r.color,
    }))
    .filter((s) => s.value > 0)
    .sort((a, b) => b.value - a.value);

  if (nonZero.length <= 7) return nonZero;
  const top7 = nonZero.slice(0, 7);
  const rest = nonZero.slice(7);
  const restSum = rest.reduce((sum, s) => sum + s.value, 0);
  return [
    ...top7,
    {
      key: '__OTHER__',
      name: `其他 (${rest.length}项)`,
      value: pieMetric.value === 'hours' ? Number(restSum.toFixed(1)) : restSum,
      color: t.neutral,
    },
  ];
});

const level1PieOptions = computed<Highcharts.Options>(() => {
  const t = tokens.value;
  const slices = level1PieData.value;
  const isHoursLike = pieMetric.value === 'hours' || pieMetric.value === 'category';
  const unit = isHoursLike ? 'h' : '项';
  const total = slices.reduce((s, d) => s + d.value, 0);
  const totalText = isHoursLike ? `${total.toFixed(1)}h` : `${total}项`;
  const subText = pieMetric.value === 'hours' ? '总工时' : pieMetric.value === 'category' ? '按工作类别' : '累计归属';

  return {
    chart: {
      type: 'pie',
      events: {
        render: buildDonutCenterRender(totalText, subText),
      },
    },
    legend: {
      enabled: true,
      layout: 'vertical',
      align: 'right',
      verticalAlign: 'middle',
      maxWidth: '48%',
      itemMarginBottom: 4,
      itemStyle: {
        color: t.textSecondary,
        fontSize: '11px',
        fontWeight: '500',
        textOverflow: 'ellipsis',
      },
      labelFormatter() {
        const pt = this as Highcharts.Point;
        const val = Number(pt.y ?? 0);
        const valStr = isHoursLike ? `${val.toFixed(1)}h` : `${val}项`;
        return `${truncateText(pt.name || '', 11)} · ${valStr}`;
      },
    },
    tooltip: {
      useHTML: true,
      formatter() {
        const val = Number(this.y ?? 0);
        const pct = Number(this.percentage ?? 0);
        const k = this.options.custom?.key as string | undefined;
        const valStr = isHoursLike ? `${val.toFixed(1)}h` : `${val} 项`;
        return (
          `<div style="line-height:1.55;min-width:155px">` +
          `<div style="font-weight:650;margin-bottom:3px">${escapeHtml(this.name || '')}</div>` +
          `<div>${pieMetric.value === 'category' ? '该类别工时' : pieMetric.value === 'hours' ? '投入工时' : '关联事项'}：<b>${valStr}</b></div>` +
          `<div>占比：<b>${pct.toFixed(1)}%</b></div>` +
          (k && k !== '__OTHER__' && k !== '__CATEGORY__'
            ? `<div style="font-size:10.5px;color:${t.accent};margin-top:4px">点击下钻查看明细</div>`
            : '') +
          `</div>`
        );
      },
    },
    plotOptions: {
      pie: {
        innerSize: '58%',
        borderWidth: 1.5,
        borderColor: t.tooltipBg,
        showInLegend: true,
        dataLabels: { enabled: false },
        point: {
          events: {
            click() {
              const k = this.options.custom?.key as string | undefined;
              if (k && k !== '__OTHER__' && k !== '__CATEGORY__') drillId.value = k;
            },
          },
        },
      },
    },
    series: [
      {
        type: 'pie',
        name: pieMetric.value === 'hours' ? '工时占比' : pieMetric.value === 'category' ? '工作类别占比' : '事项占比',
        data: slices.map((s) => ({
          name: s.name,
          y: s.value,
          color: s.color,
          cursor: s.key !== '__OTHER__' && s.key !== '__CATEGORY__' ? 'pointer' : 'default',
          custom: { key: s.key, unit },
        })),
      },
    ],
  };
});

// Level 2 Drill-down Data
const drillEntity = computed(() => summaryRows.value.find((r) => r.id === drillId.value) ?? null);

const drillWorklogs = computed(() => {
  if (!drillId.value) return [];
  return rangedWorklogs.value.filter((wl) =>
    perspective.value === 'project' ? (wl.projectId || 'COMMON') === drillId.value : wl.personId === drillId.value
  );
});

const drillItems = computed(() => {
  const target = drillId.value;
  if (!target) return [];
  return rangedItems.value.filter((w) =>
    perspective.value === 'project'
      ? (w.projectId || 'COMMON') === target || w.relatedProjectIds.includes(target)
      : personInvolvedInItem(w, target)
  );
});

// Level 2 Chart 1: 事项状态分布 (Highcharts Donut using getStatusChartColor)
const drillStatusSlices = computed(() => {
  const counts = new Map<string, number>();
  for (const w of drillItems.value) {
    const status = workItemStatusLabel(w);
    counts.set(status, (counts.get(status) ?? 0) + 1);
  }
  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1])
    .map(([status, count]) => ({
      name: status,
      y: count,
      color: getStatusChartColor(status, store.theme),
    }));
});

const drillStatusPieOptions = computed<Highcharts.Options>(() => {
  const t = tokens.value;
  const slices = drillStatusSlices.value;
  const total = slices.reduce((s, d) => s + d.y, 0);

  return {
    chart: {
      type: 'pie',
      events: {
        render: buildDonutCenterRender(`${total}项`, '事项分布'),
      },
    },
    legend: {
      enabled: true,
      layout: 'vertical',
      align: 'right',
      verticalAlign: 'middle',
      maxWidth: '46%',
      itemMarginBottom: 4,
      itemStyle: {
        color: t.textSecondary,
        fontSize: '11.5px',
        fontWeight: '500',
      },
      labelFormatter() {
        const pt = this as Highcharts.Point;
        return `${pt.name} · ${Number(pt.y ?? 0)}项`;
      },
    },
    tooltip: {
      useHTML: true,
      formatter() {
        const val = Number(this.y ?? 0);
        const pct = Number(this.percentage ?? 0);
        return (
          `<div style="line-height:1.55;min-width:130px">` +
          `<div style="font-weight:650;margin-bottom:3px">${escapeHtml(this.name || '')}</div>` +
          `<div>事项数：<b>${val} 项</b></div>` +
          `<div>占比：<b>${pct.toFixed(1)}%</b></div>` +
          `</div>`
        );
      },
    },
    plotOptions: {
      pie: {
        innerSize: '58%',
        borderWidth: 1.5,
        borderColor: t.tooltipBg,
        showInLegend: true,
        dataLabels: { enabled: false },
      },
    },
    series: [
      {
        type: 'pie',
        name: '事项状态',
        data: slices,
      },
    ],
  };
});

// Level 2 Chart 2: 成员工时贡献 / 各项目工时分布 (Highcharts horizontal bar)
const drillBreakdownRows = computed(() => {
  const pal = palette.value;
  const map = new Map<string, number>();
  for (const wl of drillWorklogs.value) {
    if (!wl.hours || wl.hours <= 0) continue;
    const key = perspective.value === 'project' ? wl.personId : wl.projectId || 'COMMON';
    map.set(key, (map.get(key) ?? 0) + wl.hours);
  }
  return [...map.entries()]
    .sort((a, b) => b[1] - a[1])
    .map(([k, h], idx) => {
      const person = perspective.value === 'project' ? store.getPerson(k) : null;
      return {
        key: k,
        label: person
          ? person.archived
            ? `${person.name} (已停用)`
            : person.name
          : k === 'COMMON'
            ? '跨项目日常管理'
            : store.getProject(k)?.name || k,
        hours: h,
        color: k === 'COMMON' ? tokens.value.neutral : pal[idx % pal.length],
      };
    });
});

const drillBreakdownBarOptions = computed<Highcharts.Options>(() => {
  const t = tokens.value;
  const rows = drillBreakdownRows.value;
  const total = Math.max(
    rows.reduce((s, r) => s + r.hours, 0),
    0.01
  );

  return {
    chart: { type: 'bar' },
    legend: { enabled: false },
    xAxis: {
      categories: rows.map((r) => r.label),
      labels: {
        align: 'left',
        reserveSpace: true,
        style: {
          width: 115,
          lineClamp: 1,
          textOverflow: 'ellipsis',
          color: t.textSecondary,
          fontSize: '11.5px',
        },
      },
    },
    yAxis: {
      min: 0,
      maxPadding: 0.16,
      labels: { format: '{value}h' },
    },
    tooltip: {
      useHTML: true,
      formatter() {
        const hrs = Number(this.y ?? 0);
        const md = store.hoursToManDays(hrs);
        const pct = (hrs / total) * 100;
        return (
          `<div style="line-height:1.55;min-width:155px">` +
          `<div style="font-weight:650;margin-bottom:3px">${escapeHtml(this.name || String(this.category ?? ''))}</div>` +
          `<div>投入工时：<b>${hrs.toFixed(1)}h</b> · ${md.toFixed(2)} 人天</div>` +
          `<div>占当前实体：<b>${pct.toFixed(1)}%</b></div>` +
          `</div>`
        );
      },
    },
    plotOptions: {
      bar: {
        borderRadius: 4,
        borderWidth: 0,
        maxPointWidth: 20,
        dataLabels: {
          enabled: true,
          formatter() {
            return `${Number(this.y ?? 0).toFixed(1)}h`;
          },
          style: {
            color: t.textSecondary,
            fontSize: '11px',
            fontWeight: '600',
            textOutline: 'none',
          },
        },
      },
    },
    series: [
      {
        type: 'bar',
        name: perspective.value === 'project' ? '成员工时' : '项目工时',
        data: rows.map((r) => ({
          name: r.label,
          y: Number(r.hours.toFixed(1)),
          color: r.color,
        })),
      },
    ],
  };
});

// Level 2 Chart 3A: 该项目/成员下「事项工时面积占比 (treemap)」
const drillTreemapPoints = computed<Highcharts.PointOptionsObject[]>(() => {
  const positiveLogs = drillWorklogs.value.filter((wl) => typeof wl.hours === 'number' && wl.hours > 0);
  const sumHours = positiveLogs.reduce((s, wl) => s + (wl.hours ?? 0), 0);
  if (positiveLogs.length === 0 || sumHours <= 0) return [];

  const tmPal = tokens.value.treemapPalette;
  const tmNeu = tokens.value.treemapNeutral;
  const agg = new Map<string, { itemId: string; projectId: string; projectIds: Set<string>; hours: number }>();

  for (const wl of positiveLogs) {
    const pid = wl.projectId || 'COMMON';
    const key = wl.itemId ? `ITEM:${wl.itemId}` : `DAILY:${pid}`;
    const cur = agg.get(key) ?? { itemId: wl.itemId || '', projectId: pid, projectIds: new Set<string>(), hours: 0 };
    cur.hours += wl.hours ?? 0;
    cur.projectIds.add(pid);
    agg.set(key, cur);
  }

  return [...agg.entries()]
    .sort((a, b) => b[1].hours - a[1].hours)
    .map(([key, entry], idx) => {
      const item = entry.itemId ? workItemMap.value.get(entry.itemId) ?? null : null;
      const pid = item?.projectId || entry.projectId || 'COMMON';
      const projectName = [...entry.projectIds].map(resolveProjectName).join('、');
      const title = entry.itemId
        ? item?.title || `事项 ${entry.itemId}`
        : `未绑事项日常工时 · ${projectName}`;
      const shortTitle = entry.itemId
        ? truncateText(item?.title || entry.itemId, 20)
        : `日常工时 · ${truncateText(projectName, 10)}`;
      const color = entry.itemId ? tmPal[idx % tmPal.length] : tmNeu;
      const hours = Number(entry.hours.toFixed(2));
      const custom: TreemapTileCustom = {
        isGroup: false,
        itemId: entry.itemId,
        hasItem: Boolean(item),
        projectId: pid,
        projectName,
        title,
        shortTitle,
        hours,
        manDays: store.hoursToManDays(entry.hours),
        share: (entry.hours / sumHours) * 100,
      };
      return {
        id: key,
        name: title,
        value: hours,
        color,
        custom,
      };
    });
});

const drillTreemapOptions = computed<Highcharts.Options>(() =>
  buildTreemapSeriesOptions(drillTreemapPoints.value, false, false)
);

// Level 2 Chart 3B: 每日投入面积图 (Highcharts areaspline)
const drillDailyPoints = computed(() => {
  const map = new Map<string, number>();
  for (const wl of drillWorklogs.value) {
    if (!wl.hours || wl.hours <= 0) continue;
    const d = wl.date.slice(0, 10);
    map.set(d, (map.get(d) ?? 0) + wl.hours);
  }
  const dates = [...map.keys()].sort();
  return {
    labels: dates.map((d) => d.slice(5)),
    fullDates: dates,
    values: dates.map((d) => Number((map.get(d) ?? 0).toFixed(1))),
  };
});

const drillDailyAreaOptions = computed<Highcharts.Options>(() => {
  const t = tokens.value;
  const { labels, fullDates, values } = drillDailyPoints.value;
  const color = drillEntity.value?.color || t.accent;

  return {
    chart: { type: 'areaspline' },
    legend: { enabled: false },
    xAxis: {
      categories: labels,
      tickmarkPlacement: 'on',
    },
    yAxis: {
      min: 0,
      labels: { format: '{value}h' },
    },
    tooltip: {
      shared: true,
      useHTML: true,
      formatter() {
        const pts = this.points ?? [];
        const pt = pts[0];
        const idx = pt?.index ?? 0;
        const dateLabel = fullDates[idx] || String(pt?.category ?? '');
        const hrs = Number(pt?.y ?? this.y ?? 0);
        return (
          `<div style="line-height:1.55;min-width:145px">` +
          `<div style="font-weight:650;margin-bottom:3px">${escapeHtml(dateLabel)}</div>` +
          `<div>${escapeHtml(drillEntity.value?.name || '工时投入')}：<b>${hrs.toFixed(1)}h</b></div>` +
          `<div style="font-size:11px;color:${t.textMuted}">折算：${store.hoursToManDays(hrs).toFixed(2)} 人天</div>` +
          `</div>`
        );
      },
    },
    plotOptions: {
      areaspline: {
        lineWidth: 2,
        fillOpacity: t.isDark ? 0.28 : 0.2,
        marker: {
          enabled: labels.length <= 14,
          radius: 3.5,
        },
      },
    },
    series: [
      {
        type: 'areaspline',
        name: drillEntity.value?.name || '工时投入',
        color,
        data: values,
      },
    ],
  };
});

interface ContractModuleRowView {
  module: ContractModule;
  depth: number;
  directHours: number;
  descendantHours: number;
  cumulativeHours: number;
  sharePct: number;
}

interface ContractModuleGroupView {
  contract: Contract;
  projectName: string;
  totalHours: number;
  unassignedToModuleHours: number;
  rows: ContractModuleRowView[];
}

function pctOf(part: number, total: number): number {
  if (!Number.isFinite(part) || !Number.isFinite(total) || total <= 0) return 0;
  return Math.min(100, Math.max(0, (part / total) * 100));
}

function buildContractModuleGroups(
  contractsList: ReadonlyArray<Contract>,
  rollup: ReturnType<typeof store.computeScopedRollup>
): ContractModuleGroupView[] {
  const denom = rollup.totalHours;
  const groups: ContractModuleGroupView[] = [];
  for (const c of contractsList) {
    const sortedModules = [...(c.modules ?? [])].sort(
      (a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0) || a.code.localeCompare(b.code)
    );
    const flat = flattenHierarchyTree(sortedModules, (m) => m.name);
    const cStat = rollup.byContractId.get(c.id) ?? { totalHours: 0, unassignedToModuleHours: 0 };
    const rows: ContractModuleRowView[] = flat.map(({ node, depth }) => {
      const bucket = rollup.byModuleId.get(node.id) ?? {
        directHours: 0,
        descendantHours: 0,
        cumulativeHours: 0,
        directLogCount: 0,
      };
      return {
        module: node,
        depth,
        directHours: bucket.directHours,
        descendantHours: bucket.descendantHours,
        cumulativeHours: bucket.cumulativeHours,
        sharePct: pctOf(bucket.cumulativeHours, denom),
      };
    });
    if (rows.length === 0 && cStat.totalHours <= 0) continue;
    groups.push({
      contract: c,
      projectName: resolveProjectName(c.projectId),
      totalHours: cStat.totalHours,
      unassignedToModuleHours: cStat.unassignedToModuleHours,
      rows,
    });
  }
  return groups.sort((a, b) => b.totalHours - a.totalHours);
}

const level1ContractLogs = computed<Worklog[]>(() => {
  const pid = contractScopeProjectFilter.value;
  if (!pid) return rangedWorklogs.value;
  return rangedWorklogs.value.filter((wl) => (wl.projectId || 'COMMON') === pid);
});

const level1ContractRollup = computed(() => store.computeScopedRollup(level1ContractLogs.value));

const level1ContractGroups = computed<ContractModuleGroupView[]>(() => {
  const pid = contractScopeProjectFilter.value;
  const scopedContracts = pid
    ? store.contracts.filter((c) => c.projectId === pid)
    : store.contracts;
  return buildContractModuleGroups(scopedContracts, level1ContractRollup.value);
});

const drillRollup = computed(() => store.computeScopedRollup(drillWorklogs.value));

const drillContractGroups = computed<ContractModuleGroupView[]>(() => {
  if (!drillId.value) return [];
  if (perspective.value === 'project') {
    if (drillId.value === 'COMMON') return [];
    const scopedContracts = store.contracts.filter((c) => c.projectId === drillId.value);
    return buildContractModuleGroups(scopedContracts, drillRollup.value);
  }
  const activeContractIds = new Set<string>();
  for (const [cid, stat] of drillRollup.value.byContractId.entries()) {
    if (stat.totalHours > 0) activeContractIds.add(cid);
  }
  const scopedContracts = store.contracts.filter(
    (c) => activeContractIds.has(c.id) || (c.modules ?? []).some((m) => (drillRollup.value.byModuleId.get(m.id)?.cumulativeHours ?? 0) > 0)
  );
  return buildContractModuleGroups(scopedContracts, drillRollup.value);
});

const drillItemRankRows = computed(() => {
  return [...drillItems.value]
    .map((w) => {
      const bucket = drillRollup.value.byItemId.get(w.id) ?? {
        directHours: 0,
        descendantHours: 0,
        cumulativeHours: 0,
        directLogCount: 0,
      };
      const attr = resolveItemAttribution(w, workItemMap.value, store.contracts);
      const { contract, module } = findContractAndModule(store.contracts, attr.contractId, attr.contractModuleId);
      const moduleLabel = module
        ? `${module.code ? `${module.code} ` : ''}${module.name}`
        : contract
          ? `${contract.name} · 未绑模块`
          : '未关联合同模块';
      return {
        item: w,
        typeLabel: workItemTypeLabel(w),
        moduleLabel,
        contractScope: attr.contractScope,
        hasModule: Boolean(module),
        directHours: bucket.directHours,
        descendantHours: bucket.descendantHours,
        cumulativeHours: bucket.cumulativeHours,
      };
    })
    .sort((a, b) => b.cumulativeHours - a.cumulativeHours || b.directHours - a.directHours);
});

// ============================================================================
// Shared Portfolio Helpers & Tab 2: 预算燃尽与范围蔓延 (Budget Burn & Scope Creep)
// ============================================================================
const hoursDivisor = computed<number>(() => (store.hoursPerDay > 0 ? store.hoursPerDay : 8));

function rawManDays(hours: number): number {
  return hours / hoursDivisor.value;
}

function formatDays(days: number): string {
  return Number.isFinite(days) ? days.toFixed(2) : '0.00';
}

function formatBudgetDays(days: number): string {
  return Number.isInteger(days) ? String(days) : days.toFixed(1);
}

function formatCny(amount: number): string {
  return `¥${amount.toLocaleString()}`;
}

function formatCnyCompact(amount: number): string {
  if (Math.abs(amount) >= 10000) {
    return `¥${(amount / 10000).toFixed(2).replace(/\.?0+$/, '')}万`;
  }
  return formatCny(amount);
}

const activeRangeLabel = computed<string>(
  () => RANGE_TABS.find((t) => t.key === range.value)?.label ?? '本月'
);

const selectedScopeProject = computed<Project | null>(() =>
  contractScopeProjectFilter.value ? store.getProject(contractScopeProjectFilter.value) : null
);

/** All deduplicated actual worklogs across the full timeline (excludes planned & prefill). */
const allActualWorklogs = computed<Worklog[]>(() => {
  const seen = new Set<string>();
  const out: Worklog[] = [];
  for (const wl of store.worklogs) {
    if (!wl || seen.has(wl.id)) continue;
    seen.add(wl.id);
    if (isPlannedWorklog(wl)) continue;
    if (typeof wl.hours !== 'number' || !Number.isFinite(wl.hours) || wl.hours <= 0) continue;
    out.push(wl);
  }
  return out;
});

const budgetScopedProjects = computed<Project[]>(() => {
  if (contractScopeProjectFilter.value) {
    const p = store.getProject(contractScopeProjectFilter.value);
    return p ? [p] : [];
  }
  const archivedWithLogs = new Set(allActualWorklogs.value.map((wl) => wl.projectId).filter(Boolean));
  return store.projects.filter((p) => !p.archived || archivedWithLogs.has(p.id));
});

const budgetScopedLogs = computed<Worklog[]>(() => {
  const pid = contractScopeProjectFilter.value;
  if (pid) return allActualWorklogs.value.filter((wl) => wl.projectId === pid);
  return allActualWorklogs.value;
});

interface BudgetProjectRow {
  project: Project | null;
  projectId: string;
  name: string;
  phase: string;
  archived: boolean;
  budgetDays: number | null;
  inHours: number;
  outHours: number;
  unassignedHours: number;
  totalHours: number;
  inDays: number;
  outDays: number;
  unassignedDays: number;
  totalDays: number;
  remainingDays: number | null;
  burnPct: number | null;
  outSharePct: number;
  inBarPct: number;
  outBarPct: number;
  isOverrun: boolean;
  isNearBudget: boolean;
  isHighScopeCreep: boolean;
  isHealthy: boolean;
}

const budgetProjectRows = computed<BudgetProjectRow[]>(() => {
  const byProject = new Map<
    string,
    { inHours: number; outHours: number; unassignedHours: number }
  >();

  for (const wl of budgetScopedLogs.value) {
    const pid = wl.projectId || 'COMMON';
    const hrs = wl.hours ?? 0;
    const attr = resolveWorklogAttribution(wl, workItemMap.value, store.contracts);
    const cur = byProject.get(pid) ?? { inHours: 0, outHours: 0, unassignedHours: 0 };
    if (attr.contractScope === 'in') cur.inHours += hrs;
    else cur.outHours += hrs;
    if (!attr.contractModuleId) cur.unassignedHours += hrs;
    byProject.set(pid, cur);
  }

  const rows: BudgetProjectRow[] = budgetScopedProjects.value.map((proj) => {
    const stat = byProject.get(proj.id) ?? { inHours: 0, outHours: 0, unassignedHours: 0 };
    const totalHours = stat.inHours + stat.outHours;
    const inDays = rawManDays(stat.inHours);
    const outDays = rawManDays(stat.outHours);
    const unassignedDays = rawManDays(stat.unassignedHours);
    const totalDays = rawManDays(totalHours);
    const budgetDays =
      typeof proj.budgetDays === 'number' && Number.isFinite(proj.budgetDays) && proj.budgetDays > 0
        ? proj.budgetDays
        : null;
    const remainingDays = budgetDays !== null ? budgetDays - totalDays : null;
    const burnPct = budgetDays !== null ? (totalDays / budgetDays) * 100 : null;
    const outSharePct = totalHours > 0 ? (stat.outHours / totalHours) * 100 : 0;

    let inBarPct = 0;
    let outBarPct = 0;
    if (budgetDays !== null) {
      inBarPct = Math.min(100, (inDays / budgetDays) * 100);
      outBarPct = Math.min(Math.max(0, 100 - inBarPct), (outDays / budgetDays) * 100);
    } else if (totalHours > 0) {
      inBarPct = (stat.inHours / totalHours) * 100;
      outBarPct = (stat.outHours / totalHours) * 100;
    }

    const isOverrun = budgetDays !== null && totalDays > budgetDays;
    const isNearBudget = budgetDays !== null && !isOverrun && (burnPct ?? 0) > 85;
    const isHighScopeCreep = totalHours > 0 && outSharePct > 20;
    const isHealthy = budgetDays !== null && !isOverrun && !isNearBudget && !isHighScopeCreep;

    return {
      project: proj,
      projectId: proj.id,
      name: proj.name,
      phase: proj.phase || '进行中',
      archived: Boolean(proj.archived),
      budgetDays,
      inHours: stat.inHours,
      outHours: stat.outHours,
      unassignedHours: stat.unassignedHours,
      totalHours,
      inDays,
      outDays,
      unassignedDays,
      totalDays,
      remainingDays,
      burnPct,
      outSharePct,
      inBarPct,
      outBarPct,
      isOverrun,
      isNearBudget,
      isHighScopeCreep,
      isHealthy,
    };
  });

  // Include cross-project daily management worklogs if any exist in ALL scope
  if (!contractScopeProjectFilter.value) {
    const common = byProject.get('COMMON');
    if (common && common.inHours + common.outHours > 0) {
      const totalHours = common.inHours + common.outHours;
      const inDays = rawManDays(common.inHours);
      const outDays = rawManDays(common.outHours);
      const unassignedDays = rawManDays(common.unassignedHours);
      const totalDays = rawManDays(totalHours);
      const outSharePct = (common.outHours / totalHours) * 100;
      rows.push({
        project: null,
        projectId: 'COMMON',
        name: '跨项目日常管理',
        phase: '日常协调',
        archived: false,
        budgetDays: null,
        inHours: common.inHours,
        outHours: common.outHours,
        unassignedHours: common.unassignedHours,
        totalHours,
        inDays,
        outDays,
        unassignedDays,
        totalDays,
        remainingDays: null,
        burnPct: null,
        outSharePct,
        inBarPct: (common.inHours / totalHours) * 100,
        outBarPct: outSharePct,
        isOverrun: false,
        isNearBudget: false,
        isHighScopeCreep: outSharePct > 20,
        isHealthy: false,
      });
    }
  }

  return rows.sort((a, b) => {
    const aAlert = (a.isOverrun ? 4 : 0) + (a.isNearBudget ? 2 : 0) + (a.isHighScopeCreep ? 1 : 0);
    const bAlert = (b.isOverrun ? 4 : 0) + (b.isNearBudget ? 2 : 0) + (b.isHighScopeCreep ? 1 : 0);
    if (bAlert !== aAlert) return bAlert - aAlert;
    return (b.burnPct ?? -1) - (a.burnPct ?? -1) || b.totalHours - a.totalHours;
  });
});

const budgetKpiSummary = computed(() => {
  let totalBudgetDays = 0;
  let projectsWithBudgetCount = 0;
  let inHours = 0;
  let outHours = 0;
  let unassignedHours = 0;
  let overrunCount = 0;
  let nearBudgetCount = 0;
  let highCreepCount = 0;

  for (const r of budgetProjectRows.value) {
    if (r.budgetDays !== null) {
      totalBudgetDays += r.budgetDays;
      projectsWithBudgetCount++;
    }
    inHours += r.inHours;
    outHours += r.outHours;
    unassignedHours += r.unassignedHours;
    if (r.isOverrun) overrunCount++;
    if (r.isNearBudget) nearBudgetCount++;
    if (r.isHighScopeCreep) highCreepCount++;
  }

  const totalHours = inHours + outHours;
  const totalDays = rawManDays(totalHours);
  const inDays = rawManDays(inHours);
  const outDays = rawManDays(outHours);
  const burnPct = totalBudgetDays > 0 ? (totalDays / totalBudgetDays) * 100 : null;
  const inSharePct = totalHours > 0 ? (inHours / totalHours) * 100 : 0;
  const scopeCreepPct = totalHours > 0 ? (outHours / totalHours) * 100 : 0;

  return {
    totalBudgetDays,
    projectsWithBudgetCount,
    totalHours,
    totalDays,
    inHours,
    inDays,
    outHours,
    outDays,
    unassignedHours,
    burnPct,
    inSharePct,
    scopeCreepPct,
    overrunCount,
    nearBudgetCount,
    highCreepCount,
  };
});

const budgetSingleProjectRollup = computed(() => store.computeScopedRollup(budgetScopedLogs.value));

const budgetSingleProjectContractGroups = computed<ContractModuleGroupView[]>(() => {
  const pid = contractScopeProjectFilter.value;
  if (!pid) return [];
  const scopedContracts = store.contracts.filter((c) => c.projectId === pid);
  return buildContractModuleGroups(scopedContracts, budgetSingleProjectRollup.value);
});

const selectedScopeBudgetHours = computed<number>(() => {
  const proj = selectedScopeProject.value;
  if (!proj || typeof proj.budgetDays !== 'number' || proj.budgetDays <= 0) return 0;
  return proj.budgetDays * hoursDivisor.value;
});

interface OutOfContractConsumerRow {
  key: string;
  itemId: string;
  hasItem: boolean;
  title: string;
  typeLabel: string;
  projectId: string;
  projectName: string;
  hours: number;
  manDays: number;
  shareOfOutPct: number;
  shareOfTotalPct: number;
}

const outOfContractConsumers = computed<OutOfContractConsumerRow[]>(() => {
  const agg = new Map<string, { itemId: string; projectId: string; hours: number }>();
  for (const wl of budgetScopedLogs.value) {
    const attr = resolveWorklogAttribution(wl, workItemMap.value, store.contracts);
    if (attr.contractScope !== 'out') continue;
    const pid = wl.projectId || attr.projectId || 'COMMON';
    const key = wl.itemId ? `ITEM:${wl.itemId}` : `UNBOUND:${pid}`;
    const cur = agg.get(key) ?? { itemId: wl.itemId || '', projectId: pid, hours: 0 };
    cur.hours += wl.hours ?? 0;
    agg.set(key, cur);
  }

  const outTotal = budgetKpiSummary.value.outHours;
  const allTotal = budgetKpiSummary.value.totalHours;

  return [...agg.entries()]
    .sort((a, b) => b[1].hours - a[1].hours)
    .slice(0, 15)
    .map(([key, entry]) => {
      const item = entry.itemId ? workItemMap.value.get(entry.itemId) ?? null : null;
      const pid = item?.projectId || entry.projectId || 'COMMON';
      return {
        key,
        itemId: entry.itemId,
        hasItem: Boolean(item),
        title: item ? item.title : '未关联事项的合同外工时',
        typeLabel: item ? workItemTypeLabel(item) : '日常',
        projectId: pid,
        projectName: resolveProjectName(pid),
        hours: entry.hours,
        manDays: rawManDays(entry.hours),
        shareOfOutPct: outTotal > 0 ? (entry.hours / outTotal) * 100 : 0,
        shareOfTotalPct: allTotal > 0 ? (entry.hours / allTotal) * 100 : 0,
      };
    });
});

// ============================================================================
// Tab 3: 交付闭环与卡点健康 (Delivery Completion & Bottleneck Health)
// ============================================================================
const deliveryScopedItems = computed<WorkItem[]>(() => {
  const pid = contractScopeProjectFilter.value;
  if (pid) {
    return store.workItems.filter((w) => w.projectId === pid || w.relatedProjectIds.includes(pid));
  }
  const archivedIds = new Set(store.archivedProjects.map((p) => p.id));
  return store.workItems.filter(
    (w) => !w.projectId || !archivedIds.has(w.projectId) || w.relatedProjectIds.some((rid) => !archivedIds.has(rid))
  );
});

const deliveryOrdinaryItems = computed<WorkItem[]>(() =>
  deliveryScopedItems.value.filter((w) => !w.recurrence)
);

const deliveryRecurringCount = computed<number>(
  () => deliveryScopedItems.value.length - deliveryOrdinaryItems.value.length
);

const deliveryTerminatedCount = computed<number>(
  () => deliveryOrdinaryItems.value.filter((w) => w.status === '已终止').length
);

const deliveryEffectiveItems = computed<WorkItem[]>(() =>
  deliveryOrdinaryItems.value.filter((w) => w.status !== '已终止')
);

const deliveryDoneItems = computed<WorkItem[]>(() =>
  deliveryEffectiveItems.value.filter((w) => w.status === '已完成')
);

const deliveryActiveItems = computed<WorkItem[]>(() =>
  deliveryEffectiveItems.value.filter((w) => w.status !== '已完成')
);

function isItemOverdue(item: WorkItem): boolean {
  if (item.recurrence || item.status === '已完成' || item.status === '已终止') return false;
  if (!isStrictYmd(item.dueDate)) return false;
  return item.dueDate.trim() < today.value;
}

function itemStaleDays(item: WorkItem): number {
  return store.getItemStaleDays(item, today.value) ?? 0;
}

const deliveryOverdueCount = computed<number>(
  () => deliveryActiveItems.value.filter(isItemOverdue).length
);

const deliveryWaitingCount = computed<number>(
  () => deliveryActiveItems.value.filter((w) => w.status === '待反馈').length
);

const deliveryStalledOver7Count = computed<number>(
  () => deliveryActiveItems.value.filter((w) => itemStaleDays(w) > 7).length
);

const deliveryStalledOrWaitingCount = computed<number>(
  () => deliveryActiveItems.value.filter((w) => itemStaleDays(w) > 7 || w.status === '待反馈').length
);

const deliveryCompletionRate = computed<number | null>(() => {
  const total = deliveryEffectiveItems.value.length;
  if (total === 0) return null;
  return (deliveryDoneItems.value.length / total) * 100;
});

const deliveryScopedContracts = computed<Contract[]>(() => {
  const pid = contractScopeProjectFilter.value;
  if (pid) return store.contracts.filter((c) => c.projectId === pid);
  const archivedIds = new Set(store.archivedProjects.map((p) => p.id));
  return store.contracts.filter((c) => !archivedIds.has(c.projectId));
});

function resolveContractPaidAmount(c: Contract): number {
  const fromPayments = (c.installments ?? []).reduce(
    (sum, ins) =>
      sum + (ins.payments ?? []).reduce((s, p) => s + (Number.isFinite(Number(p.amount)) ? Number(p.amount) : 0), 0),
    0
  );
  if (fromPayments > 0) return fromPayments;
  return Number.isFinite(Number(c.paidAmount)) ? Number(c.paidAmount) : 0;
}

interface DeliveryContractRow {
  contract: Contract;
  direction: 'receivable' | 'payable';
  projectName: string;
  totalAmount: number;
  paidAmount: number;
  remainingAmount: number;
  fulfillmentPct: number;
  settledCount: number;
  preparingCount: number;
  pendingCount: number;
  totalBatches: number;
}

const deliveryContractRows = computed<DeliveryContractRow[]>(() =>
  deliveryScopedContracts.value.map((c) => {
    const direction = c.direction === 'payable' ? 'payable' : 'receivable';
    const totalAmount = Number.isFinite(Number(c.totalAmount)) ? Number(c.totalAmount) : 0;
    const paidAmount = resolveContractPaidAmount(c);
    const remainingAmount = Math.max(0, totalAmount - paidAmount);
    const fulfillmentPct = totalAmount > 0 ? Math.min(100, (paidAmount / totalAmount) * 100) : 0;

    let settledCount = 0;
    let preparingCount = 0;
    let pendingCount = 0;
    for (const ins of c.installments ?? []) {
      if (ins.status === '已到账' || ins.status === '已结清') settledCount++;
      else if (ins.status === '准备申请中' || ins.status === '部分收付') preparingCount++;
      else pendingCount++;
    }

    return {
      contract: c,
      direction,
      projectName: resolveProjectName(c.projectId),
      totalAmount,
      paidAmount,
      remainingAmount,
      fulfillmentPct,
      settledCount,
      preparingCount,
      pendingCount,
      totalBatches: (c.installments ?? []).length,
    };
  })
);

const deliveryContractKpi = computed(() => {
  let recvTotal = 0;
  let recvPaid = 0;
  let recvCount = 0;
  let payTotal = 0;
  let payPaid = 0;
  let payCount = 0;

  for (const row of deliveryContractRows.value) {
    if (row.direction === 'payable') {
      payTotal += row.totalAmount;
      payPaid += row.paidAmount;
      payCount++;
    } else {
      recvTotal += row.totalAmount;
      recvPaid += row.paidAmount;
      recvCount++;
    }
  }

  return {
    recvTotal,
    recvPaid,
    recvCount,
    recvRate: recvTotal > 0 ? (recvPaid / recvTotal) * 100 : null,
    payTotal,
    payPaid,
    payCount,
    payRate: payTotal > 0 ? (payPaid / payTotal) * 100 : null,
    totalCount: recvCount + payCount,
  };
});

interface DeliveryModuleMatrixRow {
  module: ContractModule;
  depth: number;
  totalItems: number;
  doneItems: number;
  inProgressItems: number;
  overdueItems: number;
  completionPct: number | null;
  actualHours: number;
  actualDays: number;
  isHighEffortLowCompletion: boolean;
}

interface DeliveryModuleMatrixGroup {
  contract: Contract;
  projectName: string;
  totalItems: number;
  doneItems: number;
  inProgressItems: number;
  overdueItems: number;
  completionPct: number | null;
  actualHours: number;
  actualDays: number;
  rows: DeliveryModuleMatrixRow[];
}

const deliveryModuleMatrixGroups = computed<DeliveryModuleMatrixGroup[]>(() => {
  const rollup = budgetSingleProjectRollup.value;

  // Map non-recurring effective items to their resolved moduleId / contractId
  const itemsByModuleId = new Map<string, WorkItem[]>();
  const itemsByContractNoModule = new Map<string, WorkItem[]>();

  for (const item of deliveryEffectiveItems.value) {
    const attr = resolveItemAttribution(item, workItemMap.value, store.contracts);
    if (attr.contractModuleId) {
      const list = itemsByModuleId.get(attr.contractModuleId) ?? [];
      list.push(item);
      itemsByModuleId.set(attr.contractModuleId, list);
    } else if (attr.contractId) {
      const list = itemsByContractNoModule.get(attr.contractId) ?? [];
      list.push(item);
      itemsByContractNoModule.set(attr.contractId, list);
    }
  }

  const groups: DeliveryModuleMatrixGroup[] = [];

  for (const c of deliveryScopedContracts.value) {
    const sortedModules = [...(c.modules ?? [])].sort(
      (a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0) || a.code.localeCompare(b.code)
    );
    const modById = new Map(sortedModules.map((m) => [m.id, m]));
    const modChildren = new Map<string, string[]>();
    for (const m of sortedModules) {
      if (m.parentId && modById.has(m.parentId)) {
        const arr = modChildren.get(m.parentId) ?? [];
        arr.push(m.id);
        modChildren.set(m.parentId, arr);
      }
    }

    const subtreeItemsCache = new Map<string, WorkItem[]>();
    const visiting = new Set<string>();
    const collectSubtreeItems = (modId: string): WorkItem[] => {
      const cached = subtreeItemsCache.get(modId);
      if (cached) return cached;
      if (visiting.has(modId)) return itemsByModuleId.get(modId) ?? [];
      visiting.add(modId);
      const collected: WorkItem[] = [...(itemsByModuleId.get(modId) ?? [])];
      for (const cid of modChildren.get(modId) ?? []) {
        collected.push(...collectSubtreeItems(cid));
      }
      visiting.delete(modId);
      subtreeItemsCache.set(modId, collected);
      return collected;
    };

    const flat = flattenHierarchyTree(sortedModules, (m) => m.name);
    const rows: DeliveryModuleMatrixRow[] = flat.map(({ node, depth }) => {
      const items = collectSubtreeItems(node.id);
      const totalItems = items.length;
      const doneItems = items.filter((w) => w.status === '已完成').length;
      const inProgressItems = totalItems - doneItems;
      const overdueItems = items.filter(isItemOverdue).length;
      const completionPct = totalItems > 0 ? (doneItems / totalItems) * 100 : null;
      const actualHours = rollup.byModuleId.get(node.id)?.cumulativeHours ?? 0;
      const actualDays = rawManDays(actualHours);
      const isHighEffortLowCompletion =
        totalItems > 0 && (completionPct ?? 0) < 30 && actualHours >= 8;

      return {
        module: node,
        depth,
        totalItems,
        doneItems,
        inProgressItems,
        overdueItems,
        completionPct,
        actualHours,
        actualDays,
        isHighEffortLowCompletion,
      };
    });

    // Contract totals (unique items across all modules + contract-level unassigned items)
    const contractItems: WorkItem[] = [...(itemsByContractNoModule.get(c.id) ?? [])];
    for (const m of sortedModules) {
      contractItems.push(...(itemsByModuleId.get(m.id) ?? []));
    }
    const cTotalItems = contractItems.length;
    const cDoneItems = contractItems.filter((w) => w.status === '已完成').length;
    const cInProgressItems = cTotalItems - cDoneItems;
    const cOverdueItems = contractItems.filter(isItemOverdue).length;
    const cCompletionPct = cTotalItems > 0 ? (cDoneItems / cTotalItems) * 100 : null;
    const cActualHours = rollup.byContractId.get(c.id)?.totalHours ?? 0;

    if (rows.length === 0 && cTotalItems === 0 && cActualHours <= 0) continue;

    groups.push({
      contract: c,
      projectName: resolveProjectName(c.projectId),
      totalItems: cTotalItems,
      doneItems: cDoneItems,
      inProgressItems: cInProgressItems,
      overdueItems: cOverdueItems,
      completionPct: cCompletionPct,
      actualHours: cActualHours,
      actualDays: rawManDays(cActualHours),
      rows,
    });
  }

  return groups;
});

const deliveryAnomalyModuleCount = computed<number>(() =>
  deliveryModuleMatrixGroups.value.reduce(
    (sum, grp) => sum + grp.rows.filter((r) => r.isHighEffortLowCompletion).length,
    0
  )
);

interface AgingBucketRow {
  key: string;
  label: string;
  tone: 'ok' | 'accent' | 'warn' | 'danger';
  count: number;
  sharePct: number;
}

const deliveryAgingBuckets = computed<AgingBucketRow[]>(() => {
  let b0 = 0;
  let b1 = 0;
  let b2 = 0;
  let b3 = 0;
  for (const item of deliveryActiveItems.value) {
    const days = itemStaleDays(item);
    if (days <= 3) b0++;
    else if (days <= 7) b1++;
    else if (days <= 14) b2++;
    else b3++;
  }
  const total = deliveryActiveItems.value.length;
  return [
    { key: '0-3d', label: '活跃推进 (0–3 天)', tone: 'ok', count: b0, sharePct: pctOf(b0, total) },
    { key: '4-7d', label: '常规跟进 (4–7 天)', tone: 'accent', count: b1, sharePct: pctOf(b1, total) },
    { key: '8-14d', label: '轻度停滞 (8–14 天)', tone: 'warn', count: b2, sharePct: pctOf(b2, total) },
    { key: '>14d', label: '严重停滞 (>14 天)', tone: 'danger', count: b3, sharePct: pctOf(b3, total) },
  ];
});

interface OwnerBottleneckRow {
  ownerId: string;
  ownerName: string;
  activeCount: number;
  waitingCount: number;
  overdueCount: number;
  severeStaleCount: number;
}

const deliveryOwnerBottlenecks = computed<OwnerBottleneckRow[]>(() => {
  const byOwner = new Map<
    string,
    { activeCount: number; waitingCount: number; overdueCount: number; severeStaleCount: number }
  >();
  for (const item of deliveryActiveItems.value) {
    const oid = item.ownerId || 'UNASSIGNED';
    const cur = byOwner.get(oid) ?? { activeCount: 0, waitingCount: 0, overdueCount: 0, severeStaleCount: 0 };
    cur.activeCount++;
    if (item.status === '待反馈') cur.waitingCount++;
    if (isItemOverdue(item)) cur.overdueCount++;
    if (itemStaleDays(item) > 14) cur.severeStaleCount++;
    byOwner.set(oid, cur);
  }
  return [...byOwner.entries()]
    .map(([ownerId, stat]) => ({
      ownerId,
      ownerName: ownerId === 'UNASSIGNED' ? '未指定' : store.getPerson(ownerId).name,
      ...stat,
    }))
    .sort((a, b) => {
      const aRisk = a.waitingCount + a.overdueCount + a.severeStaleCount;
      const bRisk = b.waitingCount + b.overdueCount + b.severeStaleCount;
      if (bRisk !== aRisk) return bRisk - aRisk;
      return b.activeCount - a.activeCount;
    });
});

interface ProjectBottleneckRow {
  projectId: string;
  projectName: string;
  activeCount: number;
  waitingCount: number;
  overdueCount: number;
  severeStaleCount: number;
}

const deliveryProjectBottlenecks = computed<ProjectBottleneckRow[]>(() => {
  const byProj = new Map<
    string,
    { activeCount: number; waitingCount: number; overdueCount: number; severeStaleCount: number }
  >();
  for (const item of deliveryActiveItems.value) {
    const pid = item.projectId || 'COMMON';
    const cur = byProj.get(pid) ?? { activeCount: 0, waitingCount: 0, overdueCount: 0, severeStaleCount: 0 };
    cur.activeCount++;
    if (item.status === '待反馈') cur.waitingCount++;
    if (isItemOverdue(item)) cur.overdueCount++;
    if (itemStaleDays(item) > 14) cur.severeStaleCount++;
    byProj.set(pid, cur);
  }
  return [...byProj.entries()]
    .map(([projectId, stat]) => ({
      projectId,
      projectName: resolveProjectName(projectId),
      ...stat,
    }))
    .sort((a, b) => {
      const aRisk = a.waitingCount + a.overdueCount + a.severeStaleCount;
      const bRisk = b.waitingCount + b.overdueCount + b.severeStaleCount;
      if (bRisk !== aRisk) return bRisk - aRisk;
      return b.activeCount - a.activeCount;
    });
});
</script>

<template>
  <div>
    <!-- Header -->
    <div class="view-header">
      <div>
        <div class="view-title-row">
          <h1 class="view-title">项目与多维统计分析</h1>
          <span class="pill accent">
            {{
              activeDimension === 'workload'
                ? perspective === 'project'
                  ? '项目视角'
                  : '人员视角'
                : activeDimension === 'budget'
                  ? '预算燃尽核算'
                  : '交付闭环快照'
            }}
          </span>
        </div>
        <p class="view-subtitle">
          {{
            activeDimension === 'workload'
              ? '支持按本日/本周/本月/本年切片，点击工时面积图块查看事项详情，或点击排行柱/扇区/明细行下钻至单项目/单成员深度视图。'
              : activeDimension === 'budget'
                ? '按项目预算人天对比全周期累计实际投入（自动排除计划与预填工时），定位合同外范围蔓延消耗。'
                : '汇总合同功能模块完成率、活跃事项停滞老化分桶、待反馈与超期卡点及合同款项履约进度。'
          }}
        </p>
      </div>
      <div class="view-toolbar">
        <template v-if="activeDimension === 'workload'">
          <div class="seg-group">
            <button type="button" class="seg-btn" :class="{ active: perspective === 'project' }" @click="perspective = 'project'">
              项目维度
            </button>
            <button type="button" class="seg-btn" :class="{ active: perspective === 'person' }" @click="perspective = 'person'">
              人员维度
            </button>
          </div>
          <label
            v-if="perspective === 'person'"
            class="include-inactive-label"
            title="开启后将纳入已停用人员及外部客户联系人供历史全量核查"
          >
            <input v-model="includeInactiveOrExternalPeople" type="checkbox" class="include-inactive-checkbox" />
            <span>含停用/外部人员</span>
          </label>
          <div class="seg-group">
            <button
              v-for="r in RANGE_TABS"
              :key="r.key"
              type="button"
              class="seg-btn"
              :class="{ active: range === r.key }"
              @click="range = r.key"
            >
              {{ r.label }}
            </button>
          </div>
        </template>
        <span v-else-if="activeDimension === 'budget'" class="pill slate">
          全周期累计核算 · {{ hoursDivisor }}h = 1 人天
        </span>
        <span v-else class="pill slate">
          实时交付状态 · 基准日 {{ today }}
        </span>
      </div>
    </div>

    <!-- Shared Dimension Tab Bar & Project Scope Filter -->
    <div class="view-filter-bar">
      <div class="seg-group analytics-dim-tabs" role="tablist" aria-label="分析维度切换">
        <button
          v-for="(tab, idx) in ANALYTICS_DIMENSIONS"
          :id="`analytics-tab-${tab.key}`"
          :key="tab.key"
          type="button"
          role="tab"
          :aria-selected="activeDimension === tab.key"
          :aria-controls="`analytics-panel-${tab.key}`"
          class="seg-btn"
          :class="{ active: activeDimension === tab.key }"
          @click="activeDimension = tab.key"
          @keydown="onDimensionTabKeydown($event, idx)"
        >
          {{ tab.label }}
        </button>
      </div>
      <div class="filter-group">
        <label class="scope-filter-label" for="analytics-project-scope">项目范围</label>
        <select
          id="analytics-project-scope"
          v-model="contractScopeProjectFilter"
          class="mini-select"
          aria-label="筛选分析项目范围"
        >
          <option value="">全部项目（全局）</option>
          <option v-for="p in store.projects" :key="p.id" :value="p.id">
            {{ p.name }}{{ p.archived ? '（已归档）' : '' }}
          </option>
        </select>
        <button
          v-if="contractScopeProjectFilter && !store.scopedProject"
          type="button"
          class="text-btn"
          @click="contractScopeProjectFilter = ''"
        >
          切回全部项目
        </button>
        <span v-if="activeDimension === 'workload'" class="pill slate pill-xs">
          时间窗口：{{ activeRangeLabel }}
        </span>
      </div>
    </div>

    <!-- TAB 1: 工时与模块投入 (Preserves 100% of existing views & charts) -->
    <div
      v-if="activeDimension === 'workload'"
      id="analytics-panel-workload"
      role="tabpanel"
      aria-labelledby="analytics-tab-workload"
    >
      <!-- LEVEL 1: Global Overview -->
      <template v-if="!drillEntity">
      <div class="metric-strip">
        <div class="metric-tile">
          <div class="metric-label">
            <span>周期活跃事项</span>
            <span class="mono">全局未关闭 {{ globalOpenItemsCount }}</span>
          </div>
          <div class="metric-value">{{ rangedItems.length }}</div>
          <div
            class="metric-sub"
            title="「本周期新完成」仅统计有明确完成日期记录的事项（不猜测历史旧数据的完成时间）；「活跃且已完工」指本周期有活动/工时且当前状态为已完成"
          >
            本周期新完成 {{ completedInRangeCount }} · 活跃且已完工 {{ doneCount }} · 阻塞 {{ blockedCount }}
          </div>
        </div>
        <div class="metric-tile">
          <div class="metric-label"><span>已登记工时（基于已录）</span></div>
          <div class="metric-value">{{ totalHours.toFixed(1) }}h</div>
          <div class="metric-sub">{{ store.hoursToManDays(totalHours).toFixed(2) }} 人天（{{ rangedWorklogs.length }} 条 · {{ store.hoursPerDay }}h/天）</div>
        </div>
        <div class="metric-tile">
          <div class="metric-label">
            <span>{{ perspective === 'project' ? '周期内有活动项目' : '周期内有活动成员' }}</span>
          </div>
          <div class="metric-value">{{ activeEntityCount }}</div>
          <div class="metric-sub">
            {{
              perspective === 'project'
                ? `共 ${store.activeProjects.length} 个未归档项目`
                : includeInactiveOrExternalPeople
                  ? `共 ${activePeopleLibraryCount} 名在库成员（含停用/外部）`
                  : `共 ${activePeopleLibraryCount} 名内部活跃成员`
            }}
          </div>
        </div>
        <div class="metric-tile">
          <div class="metric-label"><span>开放风险与问题</span></div>
          <div class="metric-value" :class="{ 'metric-value--danger': openRiskCount > 0 }">
            {{ openRiskCount }}
          </div>
          <div class="metric-sub">跨项目 RAID 实时同步</div>
        </div>
      </div>

      <!-- Contract Scope & Functional Module Rollup Overview (Deduplicated by Worklog.id) -->
      <div class="metric-strip">
        <div class="metric-tile">
          <div class="metric-label">
            <span>合同内投入</span>
            <span class="pill ok pill-xs">{{ pctOf(globalRollup.inContractHours, globalRollup.totalHours).toFixed(1) }}%</span>
          </div>
          <div class="metric-value">{{ globalRollup.inContractHours.toFixed(1) }}h</div>
          <div class="metric-sub">
            {{ store.hoursToManDays(globalRollup.inContractHours).toFixed(2) }} 人天 · 已去重核算
          </div>
        </div>
        <div class="metric-tile">
          <div class="metric-label">
            <span>合同外投入</span>
            <span class="pill warn pill-xs">{{ pctOf(globalRollup.outContractHours, globalRollup.totalHours).toFixed(1) }}%</span>
          </div>
          <div class="metric-value">{{ globalRollup.outContractHours.toFixed(1) }}h</div>
          <div class="metric-sub">
            {{ store.hoursToManDays(globalRollup.outContractHours).toFixed(2) }} 人天 · 含额外支撑/未归属
          </div>
        </div>
        <div class="metric-tile">
          <div class="metric-label">
            <span>未关联合同模块的工作</span>
            <span class="pill slate pill-xs">{{ pctOf(globalRollup.unassignedModuleHours, globalRollup.totalHours).toFixed(1) }}%</span>
          </div>
          <div class="metric-value">{{ globalRollup.unassignedModuleHours.toFixed(1) }}h</div>
          <div class="metric-sub">
            {{ store.hoursToManDays(globalRollup.unassignedModuleHours).toFixed(2) }} 人天 · 与各顶层模块之和精确等于总投入
          </div>
        </div>
      </div>

      <!-- Featured Full-Width Card -->
      <div class="panel-card">
        <div class="panel-head">
          <div class="panel-title">工时投入面积图（面积越大 = 工时投入越多）</div>
          <div class="panel-head-controls">
            <div v-if="areaMode === 'treemap'" class="seg-group">
              <button
                type="button"
                class="seg-btn"
                :class="{ active: treemapLevel === 'grouped' }"
                @click="treemapLevel = 'grouped'"
              >
                {{ perspective === 'project' ? '项目 + 事项两级' : '成员 + 事项两级' }}
              </button>
              <button
                type="button"
                class="seg-btn"
                :class="{ active: treemapLevel === 'flat' }"
                @click="treemapLevel = 'flat'"
              >
                全部事项面积排行
              </button>
            </div>
            <div class="seg-group">
              <button
                type="button"
                class="seg-btn"
                :class="{ active: areaMode === 'treemap' }"
                @click="areaMode = 'treemap'"
              >
                矩形面积占比
              </button>
              <button
                type="button"
                class="seg-btn"
                :class="{ active: areaMode === 'timeline' }"
                @click="areaMode = 'timeline'"
              >
                时间堆积面积图
              </button>
            </div>
          </div>
        </div>
        <div class="panel-body padded">
          <PmChart
            v-if="areaMode === 'treemap'"
            :options="level1TreemapOptions"
            :height="320"
            :is-empty="level1TreemapPoints.length === 0"
            empty-text="当前时间范围暂无已登记工时"
          />
          <PmChart
            v-else
            :options="level1TimelineOptions"
            :height="270"
            :is-empty="level1StackedTrend.labels.length === 0 || level1StackedTrend.series.length === 0"
            empty-text="当前时间范围暂无工时趋势数据"
          />
        </div>
      </div>

      <!-- Comparison Row -->
      <div class="metric-strip">
        <div class="metric-tile">
          <div class="metric-label">
            <span>合同内投入</span>
            <span class="pill ok pill-xs">{{ pctOf(drillRollup.inContractHours, drillRollup.totalHours).toFixed(1) }}%</span>
          </div>
          <div class="metric-value">{{ drillRollup.inContractHours.toFixed(1) }}h</div>
          <div class="metric-sub">{{ store.hoursToManDays(drillRollup.inContractHours).toFixed(2) }} 人天</div>
        </div>
        <div class="metric-tile">
          <div class="metric-label">
            <span>合同外投入</span>
            <span class="pill warn pill-xs">{{ pctOf(drillRollup.outContractHours, drillRollup.totalHours).toFixed(1) }}%</span>
          </div>
          <div class="metric-value">{{ drillRollup.outContractHours.toFixed(1) }}h</div>
          <div class="metric-sub">{{ store.hoursToManDays(drillRollup.outContractHours).toFixed(2) }} 人天</div>
        </div>
        <div class="metric-tile">
          <div class="metric-label">
            <span>未关联合同模块的工作</span>
            <span class="pill slate pill-xs">{{ pctOf(drillRollup.unassignedModuleHours, drillRollup.totalHours).toFixed(1) }}%</span>
          </div>
          <div class="metric-value">{{ drillRollup.unassignedModuleHours.toFixed(1) }}h</div>
          <div class="metric-sub">{{ store.hoursToManDays(drillRollup.unassignedModuleHours).toFixed(2) }} 人天</div>
        </div>
      </div>

      <div class="analytics-2col">
        <div class="panel-card">
          <div class="panel-head">
            <div class="panel-title">工时投入排行（点击柱子下钻）</div>
            <span class="head-hint">Top 10</span>
          </div>
          <div class="panel-body padded">
            <PmChart
              :options="level1BarOptions"
              :height="270"
              :is-empty="level1BarRows.length === 0"
              empty-text="当前时间范围暂无工时投入"
            />
          </div>
        </div>

        <div class="panel-card">
          <div class="panel-head">
            <div class="panel-title">占比分布（点击扇区下钻）</div>
            <div class="seg-group">
              <button type="button" class="seg-btn" :class="{ active: pieMetric === 'hours' }" @click="pieMetric = 'hours'">
                工时
              </button>
              <button type="button" class="seg-btn" :class="{ active: pieMetric === 'category' }" @click="pieMetric = 'category'">
                工作类别
              </button>
              <button type="button" class="seg-btn" :class="{ active: pieMetric === 'items' }" @click="pieMetric = 'items'">
                事项数
              </button>
            </div>
          </div>
          <div class="panel-body padded">
            <PmChart
              :options="level1PieOptions"
              :height="270"
              :is-empty="level1PieData.length === 0"
              empty-text="暂无占比数据"
            />
          </div>
        </div>
      </div>

      <!-- Contract & Multi-level Functional Module Tree Breakdown -->
      <div class="panel-card">
        <div class="panel-head">
          <div class="panel-title">
            <span>按合同与多级功能模块统计</span>
            <span class="pill slate mono">去重总投入 {{ level1ContractRollup.totalHours.toFixed(1) }}h</span>
          </div>
          <div class="panel-head-controls">
            <select v-model="contractScopeProjectFilter" class="mini-select" aria-label="筛选合同所属项目">
              <option value="">全部项目合同</option>
              <option v-for="p in store.projects" :key="p.id" :value="p.id">{{ p.name }}</option>
            </select>
            <span class="head-hint">
              各顶层模块累计 + 未关联模块 = 100% 总投入（绝不重复计算）
            </span>
          </div>
        </div>
        <div class="dense-table-wrap">
          <table class="dense-table">
            <thead>
              <tr>
                <th class="cell-wrap">合同 / 功能模块编码与名称</th>
                <th>范围</th>
                <th>本级直接投入</th>
                <th>下级汇总投入</th>
                <th>累计总投入</th>
                <th class="col-share-bar">占总工时比例</th>
              </tr>
            </thead>
            <tbody>
              <template v-for="grp in level1ContractGroups" :key="grp.contract.id">
                <tr class="group-row">
                  <td colspan="4">
                    {{ grp.contract.name }}
                    <span class="mono contract-meta">
                      {{ grp.contract.code }} · {{ grp.projectName }}
                    </span>
                  </td>
                  <td class="mono tabular">
                    <strong>{{ grp.totalHours.toFixed(1) }}h</strong>
                    <span class="contract-days">
                      ({{ store.hoursToManDays(grp.totalHours).toFixed(2) }}d)
                    </span>
                  </td>
                  <td class="mono tabular text-muted-cell">
                    {{ pctOf(grp.totalHours, level1ContractRollup.totalHours).toFixed(1) }}%
                    <span v-if="grp.unassignedToModuleHours > 0" class="unassigned-hint">
                      (未分模块 {{ grp.unassignedToModuleHours.toFixed(1) }}h)
                    </span>
                  </td>
                </tr>
                <tr v-for="row in grp.rows" :key="row.module.id" class="row-static">
                  <td class="cell-wrap">
                    <div
                      class="module-tree-cell"
                      :style="{ paddingLeft: `${row.depth * 18}px` }"
                    >
                      <span v-if="row.depth > 0" class="module-branch-icon">└</span>
                      <span v-if="row.module.code" class="mono module-code">
                        {{ row.module.code }}
                      </span>
                      <span :class="row.depth === 0 ? 'module-name-root' : 'module-name-leaf'">{{ row.module.name }}</span>
                    </div>
                  </td>
                  <td>
                    <span class="pill pill-xs" :class="row.module.scope === 'in' ? 'ok' : 'warn'">
                      {{ row.module.scope === 'in' ? '合同内' : '合同外' }}
                    </span>
                  </td>
                  <td class="mono tabular">
                    {{ row.directHours.toFixed(1) }}h
                    <span class="hours-days-sub">
                      ({{ store.hoursToManDays(row.directHours).toFixed(2) }}d)
                    </span>
                  </td>
                  <td class="mono tabular text-secondary-cell">
                    {{ row.descendantHours > 0 ? `${row.descendantHours.toFixed(1)}h` : '—' }}
                  </td>
                  <td class="mono tabular">
                    <strong>{{ row.cumulativeHours.toFixed(1) }}h</strong>
                    <span class="hours-days-sub">
                      ({{ store.hoursToManDays(row.cumulativeHours).toFixed(2) }}d)
                    </span>
                  </td>
                  <td>
                    <div class="progress-mini">
                      <div class="progress-track progress-track-wide">
                        <div
                          class="progress-fill"
                          :class="row.module.scope === 'in' ? 'ok' : 'warn'"
                          :style="{ width: `${row.sharePct}%` }"
                        />
                      </div>
                      <span class="mono tabular progress-pct">{{ row.sharePct.toFixed(1) }}%</span>
                    </div>
                  </td>
                </tr>
              </template>
              <tr class="row-static row-unassigned">
                <td class="cell-wrap"><strong>未关联合同模块的工作</strong></td>
                <td><span class="pill slate pill-xs">未关联</span></td>
                <td class="mono tabular">
                  {{ level1ContractRollup.unassignedModuleHours.toFixed(1) }}h
                  <span class="hours-days-sub">
                    ({{ store.hoursToManDays(level1ContractRollup.unassignedModuleHours).toFixed(2) }}d)
                  </span>
                </td>
                <td class="mono tabular text-muted-cell">—</td>
                <td class="mono tabular">
                  <strong>{{ level1ContractRollup.unassignedModuleHours.toFixed(1) }}h</strong>
                  <span class="hours-days-sub">
                    ({{ store.hoursToManDays(level1ContractRollup.unassignedModuleHours).toFixed(2) }}d)
                  </span>
                </td>
                <td>
                  <div class="progress-mini">
                    <div class="progress-track progress-track-wide">
                      <div
                        class="progress-fill progress-fill-slate"
                        :style="{ width: `${pctOf(level1ContractRollup.unassignedModuleHours, level1ContractRollup.totalHours)}%` }"
                      />
                    </div>
                    <span class="mono tabular progress-pct">
                      {{ pctOf(level1ContractRollup.unassignedModuleHours, level1ContractRollup.totalHours).toFixed(1) }}%
                    </span>
                  </div>
                </td>
              </tr>
              <tr v-if="level1ContractGroups.length === 0 && level1ContractRollup.totalHours === 0">
                <td colspan="6" class="table-empty-cell">
                  当前范围内暂无合同功能模块或已登记工时数据。
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>

      <!-- Detail Table -->
      <div class="panel-card">
        <div class="panel-head">
          <div class="panel-title">{{ perspective === 'project' ? '项目' : '人员' }}多维明细（点击行进入二级钻取）</div>
          <span class="head-hint">
            {{
              perspective === 'project'
                ? '事项数含跨项目关联（各行之和可能大于全局去重总数）'
                : '事项数含负责与参与事项（各行之和可能大于全局去重总数）'
            }}
          </span>
        </div>
        <div class="dense-table-wrap">
          <table class="dense-table">
            <thead>
              <tr>
                <th class="cell-wrap">{{ perspective === 'project' ? '项目名称' : '成员姓名' }}</th>
                <th>周期活跃事项</th>
                <th title="括号内为本周期有明确完成日期记录的新完成数，不猜测旧数据完成日期">活跃已完工 (本周期完成)</th>
                <th>当前阻塞</th>
                <th>开放风险</th>
                <th>已登记工时</th>
                <th>折算人天</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="r in summaryRows" :key="r.id" @click="drillId = r.id">
                <td class="cell-wrap">
                  <div class="entity-name-cell">
                    <span class="tab-proj-dot" :style="{ background: r.color }" />
                    <strong>{{ r.name }}</strong>
                    <span v-if="r.archived" class="pill slate pill-xs">已停用</span>
                    <span v-if="r.external" class="pill violet pill-square pill-xs">外部/客户</span>
                    <span class="entity-sub">{{ r.sub }}</span>
                  </div>
                </td>
                <td class="mono tabular">{{ r.itemCount }}</td>
                <td class="mono tabular">{{ r.done }} <span class="done-sub">({{ r.completedInRange }})</span></td>
                <td class="mono tabular" :class="r.blocked > 0 ? 'text-danger-cell' : 'text-muted-cell'">
                  {{ r.blocked }}
                </td>
                <td class="mono tabular">{{ r.openRisks }}</td>
                <td class="mono tabular"><strong>{{ r.hours.toFixed(1) }}h</strong></td>
                <td class="mono tabular">{{ store.hoursToManDays(r.hours).toFixed(2) }} d</td>
              </tr>
              <tr v-if="summaryRows.length === 0">
                <td colspan="7" class="table-empty-cell">
                  当前时间范围暂无统计数据。
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>
    </template>

    <!-- LEVEL 2: Interactive Drill-Down -->
    <template v-else>
      <div class="drill-header-bar">
        <div class="drill-breadcrumb">
          <button type="button" class="text-btn drill-back-btn" @click="drillId = null">
            <ArrowLeft :size="13" />
            <span>返回全局总览</span>
          </button>
          <span class="drill-sep">/</span>
          <span class="tab-proj-dot" :style="{ background: drillEntity.color }" />
          <strong>{{ drillEntity.name }}</strong>
          <span v-if="drillEntity.archived" class="pill slate pill-xs">已停用</span>
          <span v-if="drillEntity.external" class="pill violet pill-square pill-xs">外部/客户</span>
        </div>

        <button
          v-if="perspective === 'project' && drillEntity.id !== 'COMMON'"
          type="button"
          class="btn-secondary"
          @click="store.openInNewTab('items', drillEntity.id)"
        >
          <ExternalLink :size="13" />
          <span>进入该项目台账</span>
        </button>
      </div>

      <div class="metric-strip">
        <div class="metric-tile">
          <div class="metric-label"><span>关联事项</span></div>
          <div class="metric-value">{{ drillItems.length }}</div>
          <div class="metric-sub">完成 {{ drillEntity.done }} · 阻塞 {{ drillEntity.blocked }}</div>
        </div>
        <div class="metric-tile">
          <div class="metric-label"><span>累计投入</span></div>
          <div class="metric-value">{{ drillEntity.hours.toFixed(1) }}h</div>
          <div class="metric-sub">{{ store.hoursToManDays(drillEntity.hours).toFixed(2) }} 人天</div>
        </div>
        <div class="metric-tile">
          <div class="metric-label"><span>流水笔数</span></div>
          <div class="metric-value">{{ drillWorklogs.length }}</div>
          <div class="metric-sub">有效工时记录</div>
        </div>
        <div class="metric-tile">
          <div class="metric-label"><span>开放风险</span></div>
          <div class="metric-value">{{ drillEntity.openRisks }}</div>
          <div class="metric-sub">关联风险/问题</div>
        </div>
      </div>

      <div class="metric-strip">
        <div class="metric-tile">
          <div class="metric-label">
            <span>合同内投入</span>
            <span class="pill ok pill-xs">{{ pctOf(drillRollup.inContractHours, drillRollup.totalHours).toFixed(1) }}%</span>
          </div>
          <div class="metric-value">{{ drillRollup.inContractHours.toFixed(1) }}h</div>
          <div class="metric-sub">{{ store.hoursToManDays(drillRollup.inContractHours).toFixed(2) }} 人天</div>
        </div>
        <div class="metric-tile">
          <div class="metric-label">
            <span>合同外投入</span>
            <span class="pill warn pill-xs">{{ pctOf(drillRollup.outContractHours, drillRollup.totalHours).toFixed(1) }}%</span>
          </div>
          <div class="metric-value">{{ drillRollup.outContractHours.toFixed(1) }}h</div>
          <div class="metric-sub">{{ store.hoursToManDays(drillRollup.outContractHours).toFixed(2) }} 人天</div>
        </div>
        <div class="metric-tile">
          <div class="metric-label">
            <span>未关联合同模块的工作</span>
            <span class="pill slate pill-xs">{{ pctOf(drillRollup.unassignedModuleHours, drillRollup.totalHours).toFixed(1) }}%</span>
          </div>
          <div class="metric-value">{{ drillRollup.unassignedModuleHours.toFixed(1) }}h</div>
          <div class="metric-sub">{{ store.hoursToManDays(drillRollup.unassignedModuleHours).toFixed(2) }} 人天</div>
        </div>
      </div>

      <div class="analytics-2col">
        <div class="panel-card">
          <div class="panel-head"><div class="panel-title">事项状态分布</div></div>
          <div class="panel-body padded">
            <PmChart
              :options="drillStatusPieOptions"
              :height="245"
              :is-empty="drillStatusSlices.length === 0"
              empty-text="暂无关联事项"
            />
          </div>
        </div>
        <div class="panel-card">
          <div class="panel-head">
            <div class="panel-title">{{ perspective === 'project' ? '成员工时贡献' : '各项目工时分布' }}</div>
          </div>
          <div class="panel-body padded">
            <PmChart
              :options="drillBreakdownBarOptions"
              :height="245"
              :is-empty="drillBreakdownRows.length === 0"
              empty-text="当前时间范围暂无工时记录"
            />
          </div>
        </div>
      </div>

      <div class="panel-card">
        <div class="panel-head">
          <div class="panel-title">
            {{ drillAreaMode === 'treemap' ? '事项工时面积占比（点击事项打开详情）' : '每日投入面积图' }}
          </div>
          <div class="seg-group">
            <button
              type="button"
              class="seg-btn"
              :class="{ active: drillAreaMode === 'treemap' }"
              @click="drillAreaMode = 'treemap'"
            >
              事项工时面积
            </button>
            <button
              type="button"
              class="seg-btn"
              :class="{ active: drillAreaMode === 'areaspline' }"
              @click="drillAreaMode = 'areaspline'"
            >
              每日投入趋势
            </button>
          </div>
        </div>
        <div class="panel-body padded">
          <PmChart
            v-if="drillAreaMode === 'treemap'"
            :options="drillTreemapOptions"
            :height="260"
            :is-empty="drillTreemapPoints.length === 0"
            empty-text="当前时间范围暂无已登记工时"
          />
          <PmChart
            v-else
            :options="drillDailyAreaOptions"
            :height="220"
            :is-empty="drillDailyPoints.labels.length === 0"
            empty-text="当前时间范围暂无每日投入数据"
          />
        </div>
      </div>

      <div class="panel-card">
        <div class="panel-head">
          <div class="panel-title">
            <span>按合同与多级功能模块统计</span>
            <span class="pill slate mono">去重总投入 {{ drillRollup.totalHours.toFixed(1) }}h</span>
          </div>
          <span class="head-hint">
            各顶层模块累计 + 未关联模块 = 100% 总投入
          </span>
        </div>
        <div class="dense-table-wrap">
          <table class="dense-table">
            <thead>
              <tr>
                <th class="cell-wrap">合同 / 功能模块编码与名称</th>
                <th>范围</th>
                <th>本级直接投入</th>
                <th>下级汇总投入</th>
                <th>累计总投入</th>
                <th class="col-share-bar">占总工时比例</th>
              </tr>
            </thead>
            <tbody>
              <template v-for="grp in drillContractGroups" :key="grp.contract.id">
                <tr class="group-row">
                  <td colspan="4">
                    {{ grp.contract.name }}
                    <span class="mono contract-meta">
                      {{ grp.contract.code }} · {{ grp.projectName }}
                    </span>
                  </td>
                  <td class="mono tabular">
                    <strong>{{ grp.totalHours.toFixed(1) }}h</strong>
                    <span class="contract-days">
                      ({{ store.hoursToManDays(grp.totalHours).toFixed(2) }}d)
                    </span>
                  </td>
                  <td class="mono tabular text-muted-cell">
                    {{ pctOf(grp.totalHours, drillRollup.totalHours).toFixed(1) }}%
                  </td>
                </tr>
                <tr v-for="row in grp.rows" :key="row.module.id" class="row-static">
                  <td class="cell-wrap">
                    <div
                      class="module-tree-cell"
                      :style="{ paddingLeft: `${row.depth * 18}px` }"
                    >
                      <span v-if="row.depth > 0" class="module-branch-icon">└</span>
                      <span v-if="row.module.code" class="mono module-code">
                        {{ row.module.code }}
                      </span>
                      <span :class="row.depth === 0 ? 'module-name-root' : 'module-name-leaf'">{{ row.module.name }}</span>
                    </div>
                  </td>
                  <td>
                    <span class="pill pill-xs" :class="row.module.scope === 'in' ? 'ok' : 'warn'">
                      {{ row.module.scope === 'in' ? '合同内' : '合同外' }}
                    </span>
                  </td>
                  <td class="mono tabular">
                    {{ row.directHours.toFixed(1) }}h
                    <span class="hours-days-sub">
                      ({{ store.hoursToManDays(row.directHours).toFixed(2) }}d)
                    </span>
                  </td>
                  <td class="mono tabular text-secondary-cell">
                    {{ row.descendantHours > 0 ? `${row.descendantHours.toFixed(1)}h` : '—' }}
                  </td>
                  <td class="mono tabular">
                    <strong>{{ row.cumulativeHours.toFixed(1) }}h</strong>
                    <span class="hours-days-sub">
                      ({{ store.hoursToManDays(row.cumulativeHours).toFixed(2) }}d)
                    </span>
                  </td>
                  <td>
                    <div class="progress-mini">
                      <div class="progress-track progress-track-wide">
                        <div
                          class="progress-fill"
                          :class="row.module.scope === 'in' ? 'ok' : 'warn'"
                          :style="{ width: `${row.sharePct}%` }"
                        />
                      </div>
                      <span class="mono tabular progress-pct">{{ row.sharePct.toFixed(1) }}%</span>
                    </div>
                  </td>
                </tr>
              </template>
              <tr class="row-static row-unassigned">
                <td class="cell-wrap"><strong>未关联合同模块的工作</strong></td>
                <td><span class="pill slate pill-xs">未关联</span></td>
                <td class="mono tabular">
                  {{ drillRollup.unassignedModuleHours.toFixed(1) }}h
                  <span class="hours-days-sub">
                    ({{ store.hoursToManDays(drillRollup.unassignedModuleHours).toFixed(2) }}d)
                  </span>
                </td>
                <td class="mono tabular text-muted-cell">—</td>
                <td class="mono tabular">
                  <strong>{{ drillRollup.unassignedModuleHours.toFixed(1) }}h</strong>
                  <span class="hours-days-sub">
                    ({{ store.hoursToManDays(drillRollup.unassignedModuleHours).toFixed(2) }}d)
                  </span>
                </td>
                <td>
                  <div class="progress-mini">
                    <div class="progress-track progress-track-wide">
                      <div
                        class="progress-fill progress-fill-slate"
                        :style="{ width: `${pctOf(drillRollup.unassignedModuleHours, drillRollup.totalHours)}%` }"
                      />
                    </div>
                    <span class="mono tabular progress-pct">
                      {{ pctOf(drillRollup.unassignedModuleHours, drillRollup.totalHours).toFixed(1) }}%
                    </span>
                  </div>
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>

      <div class="panel-card">
        <div class="panel-head">
          <div class="panel-title">需求与任务工时排行及明细（点击直接查看右侧详情）</div>
          <span class="head-hint">
            含下级累计工时仅用于查看父需求全量体量；各行累计值不直接相加，总工时严格按原始记录去重
          </span>
        </div>
        <div class="dense-table-wrap">
          <table class="dense-table">
            <thead>
              <tr>
                <th>编号</th>
                <th>类型</th>
                <th class="cell-wrap">事项标题</th>
                <th class="cell-wrap-sm">所属功能模块</th>
                <th>状态</th>
                <th>负责人</th>
                <th>本级直接工时</th>
                <th>含下级累计工时</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="row in drillItemRankRows" :key="row.item.id" @click="store.openInspector('item', row.item.id)">
                <td class="mono text-muted-cell">{{ row.item.id }}</td>
                <td>
                  <span class="pill pill-square pill-sm-type" :class="row.typeLabel === '需求' ? 'accent' : 'slate'">
                    {{ row.typeLabel }}
                  </span>
                </td>
                <td class="cell-wrap"><strong>{{ row.item.title }}</strong></td>
                <td class="cell-wrap-sm">
                  <div class="module-badge-cell">
                    <span
                      class="pill pill-square pill-xs"
                      :class="row.hasModule ? (row.contractScope === 'in' ? 'ok' : 'warn') : 'slate'"
                    >
                      {{ row.hasModule ? (row.contractScope === 'in' ? '合同内' : '合同外') : '未关联' }}
                    </span>
                    <span class="module-label-text">{{ row.moduleLabel }}</span>
                  </div>
                </td>
                <td><span class="pill slate">{{ workItemStatusLabel(row.item) }}</span></td>
                <td>{{ store.getPerson(row.item.ownerId).name }}</td>
                <td class="mono tabular">{{ row.directHours.toFixed(1) }}h</td>
                <td class="mono tabular">
                  <div class="cum-hours-cell">
                    <strong>{{ row.cumulativeHours.toFixed(1) }}h</strong>
                    <span
                      v-if="row.descendantHours > 0"
                      class="pill accent pill-xs"
                      title="已包含全部子需求/子任务的去重汇总工时"
                    >
                      含子项 +{{ row.descendantHours.toFixed(1) }}h
                    </span>
                  </div>
                </td>
              </tr>
              <tr v-if="drillItemRankRows.length === 0">
                <td colspan="8" class="table-empty-cell">暂无关联事项。</td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>
      </template>
    </div>

    <!-- TAB 2: 预算燃尽与范围蔓延 -->
    <div
      v-if="activeDimension === 'budget'"
      id="analytics-panel-budget"
      role="tabpanel"
      aria-labelledby="analytics-tab-budget"
    >
      <!-- Top 4 KPI Cards -->
      <div class="metric-strip">
        <div class="metric-tile">
          <div class="metric-label">
            <span>总预算人天</span>
            <span class="pill slate pill-xs">{{ budgetKpiSummary.projectsWithBudgetCount }} 个项目</span>
          </div>
          <div class="metric-value">
            {{ budgetKpiSummary.totalBudgetDays > 0 ? formatBudgetDays(budgetKpiSummary.totalBudgetDays) : '—' }}
            <span v-if="budgetKpiSummary.totalBudgetDays > 0" class="metric-unit">人天</span>
          </div>
          <div class="metric-sub">
            标准折算 {{ hoursDivisor }}h = 1 人天
          </div>
        </div>

        <div class="metric-tile">
          <div class="metric-label">
            <span>累计实际投入</span>
            <span
              v-if="budgetKpiSummary.burnPct !== null"
              class="pill pill-xs"
              :class="budgetKpiSummary.burnPct > 100 ? 'danger' : budgetKpiSummary.burnPct > 85 ? 'warn' : 'ok'"
            >
              已燃尽 {{ budgetKpiSummary.burnPct.toFixed(1) }}%
            </span>
          </div>
          <div
            class="metric-value"
            :class="{
              'metric-value--danger': budgetKpiSummary.burnPct !== null && budgetKpiSummary.burnPct > 100,
              'metric-value--warn': budgetKpiSummary.burnPct !== null && budgetKpiSummary.burnPct > 85 && budgetKpiSummary.burnPct <= 100,
            }"
          >
            {{ formatDays(budgetKpiSummary.totalDays) }}
            <span class="metric-unit">人天</span>
          </div>
          <div class="metric-sub">
            {{ budgetKpiSummary.totalHours.toFixed(1) }}h · 已剔除计划/预填工时
          </div>
        </div>

        <div class="metric-tile">
          <div class="metric-label">
            <span>合同内交付投入</span>
            <span class="pill ok pill-xs">{{ budgetKpiSummary.inSharePct.toFixed(1) }}%</span>
          </div>
          <div class="metric-value">
            {{ formatDays(budgetKpiSummary.inDays) }}
            <span class="metric-unit">人天</span>
          </div>
          <div class="metric-sub">
            {{ budgetKpiSummary.inHours.toFixed(1) }}h · 占实际投入 {{ budgetKpiSummary.inSharePct.toFixed(1) }}%
          </div>
        </div>

        <div class="metric-tile">
          <div class="metric-label">
            <span>合同外范围蔓延</span>
            <span
              class="pill pill-xs"
              :class="budgetKpiSummary.scopeCreepPct > 30 ? 'danger' : budgetKpiSummary.scopeCreepPct > 20 ? 'warn' : 'slate'"
            >
              占比 {{ budgetKpiSummary.scopeCreepPct.toFixed(1) }}%
            </span>
          </div>
          <div
            class="metric-value"
            :class="{
              'metric-value--danger': budgetKpiSummary.scopeCreepPct > 30,
              'metric-value--warn': budgetKpiSummary.scopeCreepPct > 20 && budgetKpiSummary.scopeCreepPct <= 30,
            }"
          >
            {{ formatDays(budgetKpiSummary.outDays) }}
            <span class="metric-unit">人天</span>
          </div>
          <div class="metric-sub">
            {{ budgetKpiSummary.outHours.toFixed(1) }}h ·
            {{ budgetKpiSummary.scopeCreepPct > 20 ? '合同外占比偏高 (>20%)' : '范围蔓延受控 (<=20%)' }}
          </div>
        </div>
      </div>

      <!-- Project Budget Burn & Scope Breakdown Table -->
      <div class="panel-card">
        <div class="panel-head">
          <div class="panel-title">
            <span>{{ selectedScopeProject ? `单项目预算燃尽 · ${selectedScopeProject.name}` : '多项目预算燃尽与合同范围对比' }}</span>
            <span v-if="budgetKpiSummary.overrunCount > 0" class="pill danger pill-xs">
              超预算 {{ budgetKpiSummary.overrunCount }}
            </span>
            <span v-if="budgetKpiSummary.nearBudgetCount > 0" class="pill warn pill-xs">
              接近预算 {{ budgetKpiSummary.nearBudgetCount }}
            </span>
            <span v-if="budgetKpiSummary.highCreepCount > 0" class="pill warn pill-xs">
              范围蔓延偏高 {{ budgetKpiSummary.highCreepCount }}
            </span>
          </div>
          <div class="panel-head-controls">
            <span class="burn-legend">
              <span class="burn-legend-item"><span class="burn-dot is-in" />合同内</span>
              <span class="burn-legend-item"><span class="burn-dot is-out" />合同外</span>
            </span>
            <span class="head-hint">
              {{ selectedScopeProject ? '仅统计已发生工时' : '点击项目行可下钻至单项目合同拆解' }}
            </span>
          </div>
        </div>
        <div class="dense-table-wrap">
          <table class="dense-table">
            <thead>
              <tr>
                <th class="cell-wrap">项目名称与阶段</th>
                <th>预算 (人天)</th>
                <th>合同内投入 (人天)</th>
                <th>合同外投入 (人天)</th>
                <th>未归属模块投入 (人天)</th>
                <th>剩余预算 (人天)</th>
                <th class="col-burn-bar">预算燃尽进度</th>
                <th>健康状态</th>
              </tr>
            </thead>
            <tbody>
              <tr
                v-for="row in budgetProjectRows"
                :key="row.projectId"
                :class="{ 'row-static': row.projectId === 'COMMON' }"
                @click="row.projectId !== 'COMMON' && (contractScopeProjectFilter = row.projectId)"
              >
                <td class="cell-wrap">
                  <div class="entity-name-cell">
                    <strong>{{ row.name }}</strong>
                    <span class="pill slate pill-xs">{{ row.phase }}</span>
                    <span v-if="row.archived" class="pill slate pill-xs">已归档</span>
                  </div>
                </td>
                <td class="mono tabular">
                  {{ row.budgetDays !== null ? formatBudgetDays(row.budgetDays) : '未设预算' }}
                </td>
                <td class="mono tabular">
                  {{ formatDays(row.inDays) }}
                  <span class="hours-days-sub">({{ row.inHours.toFixed(1) }}h)</span>
                </td>
                <td class="mono tabular" :class="row.isHighScopeCreep ? 'text-warn-cell' : ''">
                  {{ formatDays(row.outDays) }}
                  <span class="hours-days-sub">({{ row.outHours.toFixed(1) }}h)</span>
                </td>
                <td class="mono tabular text-secondary-cell">
                  {{ formatDays(row.unassignedDays) }}
                </td>
                <td class="mono tabular" :class="row.remainingDays !== null && row.remainingDays < 0 ? 'text-danger-cell' : ''">
                  <template v-if="row.remainingDays === null">—</template>
                  <template v-else-if="row.remainingDays < 0">
                    <strong>超支 {{ formatDays(Math.abs(row.remainingDays)) }} 人天</strong>
                  </template>
                  <template v-else>{{ formatDays(row.remainingDays) }}</template>
                </td>
                <td>
                  <div class="burn-stack-wrap">
                    <div
                      class="burn-stack-track"
                      :title="`合同内 ${formatDays(row.inDays)} 人天 / 合同外 ${formatDays(row.outDays)} 人天`"
                    >
                      <div class="burn-stack-seg is-in" :style="{ width: `${row.inBarPct}%` }" />
                      <div class="burn-stack-seg is-out" :style="{ width: `${row.outBarPct}%` }" />
                    </div>
                    <span
                      class="mono tabular progress-pct"
                      :class="row.isOverrun ? 'text-danger-cell' : row.isNearBudget ? 'text-warn-cell' : ''"
                    >
                      {{ row.burnPct !== null ? `${row.burnPct.toFixed(1)}%` : '—' }}
                    </span>
                  </div>
                </td>
                <td>
                  <div class="health-badges-cell">
                    <span v-if="row.isOverrun" class="pill danger pill-xs">已超预算</span>
                    <span v-else-if="row.isNearBudget" class="pill warn pill-xs">接近预算 &gt;85%</span>
                    <span v-else-if="row.budgetDays === null" class="pill slate pill-xs">未设预算</span>
                    <span v-if="row.isHighScopeCreep" class="pill warn pill-xs">
                      合同外占比偏高 {{ row.outSharePct.toFixed(0) }}%
                    </span>
                    <span v-if="row.isHealthy" class="pill ok pill-xs">健康</span>
                  </div>
                </td>
              </tr>
              <tr v-if="budgetProjectRows.length === 0">
                <td colspan="8" class="table-empty-cell">当前范围内暂无项目预算或工时数据。</td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>

      <!-- Single-Project Deep Per-Contract & Per-Module Burn Breakdown -->
      <div v-if="selectedScopeProject" class="panel-card">
        <div class="panel-head">
          <div class="panel-title">
            <span>单项目合同与功能模块燃尽拆解</span>
            <span class="pill accent pill-xs">{{ selectedScopeProject.name }}</span>
            <span class="pill slate mono">
              累计 {{ formatDays(rawManDays(budgetSingleProjectRollup.totalHours)) }} 人天 ({{ budgetSingleProjectRollup.totalHours.toFixed(1) }}h)
            </span>
          </div>
          <span class="head-hint">
            {{ selectedScopeBudgetHours > 0 ? `项目预算基线 ${formatBudgetDays(selectedScopeProject.budgetDays ?? 0)} 人天 (${selectedScopeBudgetHours.toFixed(0)}h)` : '未设置项目预算基线' }}
          </span>
        </div>
        <div class="dense-table-wrap">
          <table class="dense-table">
            <thead>
              <tr>
                <th class="cell-wrap">合同 / 功能模块编码与名称</th>
                <th>范围</th>
                <th>累计工时</th>
                <th>折算人天</th>
                <th>占实际总投入</th>
                <th class="col-share-bar">占项目预算</th>
              </tr>
            </thead>
            <tbody>
              <template v-for="grp in budgetSingleProjectContractGroups" :key="grp.contract.id">
                <tr class="group-row">
                  <td colspan="2">
                    {{ grp.contract.name }}
                    <span class="mono contract-meta">{{ grp.contract.code }}</span>
                  </td>
                  <td class="mono tabular"><strong>{{ grp.totalHours.toFixed(1) }}h</strong></td>
                  <td class="mono tabular"><strong>{{ formatDays(rawManDays(grp.totalHours)) }} d</strong></td>
                  <td class="mono tabular">{{ pctOf(grp.totalHours, budgetSingleProjectRollup.totalHours).toFixed(1) }}%</td>
                  <td class="mono tabular text-muted-cell">
                    {{ selectedScopeBudgetHours > 0 ? `${((grp.totalHours / selectedScopeBudgetHours) * 100).toFixed(1)}%` : '—' }}
                  </td>
                </tr>
                <tr v-for="row in grp.rows" :key="row.module.id" class="row-static">
                  <td class="cell-wrap">
                    <div class="module-tree-cell" :style="{ paddingLeft: `${row.depth * 18}px` }">
                      <span v-if="row.depth > 0" class="module-branch-icon">└</span>
                      <span v-if="row.module.code" class="mono module-code">{{ row.module.code }}</span>
                      <span :class="row.depth === 0 ? 'module-name-root' : 'module-name-leaf'">{{ row.module.name }}</span>
                    </div>
                  </td>
                  <td>
                    <span class="pill pill-xs" :class="row.module.scope === 'in' ? 'ok' : 'warn'">
                      {{ row.module.scope === 'in' ? '合同内' : '合同外' }}
                    </span>
                  </td>
                  <td class="mono tabular">{{ row.cumulativeHours.toFixed(1) }}h</td>
                  <td class="mono tabular"><strong>{{ formatDays(rawManDays(row.cumulativeHours)) }} d</strong></td>
                  <td class="mono tabular">{{ row.sharePct.toFixed(1) }}%</td>
                  <td>
                    <div v-if="selectedScopeBudgetHours > 0" class="progress-mini">
                      <div class="progress-track progress-track-wide">
                        <div
                          class="progress-fill"
                          :class="row.module.scope === 'in' ? 'ok' : 'warn'"
                          :style="{ width: `${Math.min(100, (row.cumulativeHours / selectedScopeBudgetHours) * 100)}%` }"
                        />
                      </div>
                      <span class="mono tabular progress-pct">
                        {{ ((row.cumulativeHours / selectedScopeBudgetHours) * 100).toFixed(1) }}%
                      </span>
                    </div>
                    <span v-else class="text-muted-cell">—</span>
                  </td>
                </tr>
              </template>
              <tr v-if="budgetSingleProjectRollup.unassignedModuleHours > 0" class="row-static row-unassigned">
                <td class="cell-wrap"><strong>未关联合同模块的工作</strong></td>
                <td><span class="pill slate pill-xs">未关联</span></td>
                <td class="mono tabular">{{ budgetSingleProjectRollup.unassignedModuleHours.toFixed(1) }}h</td>
                <td class="mono tabular"><strong>{{ formatDays(rawManDays(budgetSingleProjectRollup.unassignedModuleHours)) }} d</strong></td>
                <td class="mono tabular">
                  {{ pctOf(budgetSingleProjectRollup.unassignedModuleHours, budgetSingleProjectRollup.totalHours).toFixed(1) }}%
                </td>
                <td class="mono tabular text-muted-cell">
                  {{ selectedScopeBudgetHours > 0 ? `${((budgetSingleProjectRollup.unassignedModuleHours / selectedScopeBudgetHours) * 100).toFixed(1)}%` : '—' }}
                </td>
              </tr>
              <tr v-if="budgetSingleProjectContractGroups.length === 0 && budgetSingleProjectRollup.unassignedModuleHours === 0">
                <td colspan="6" class="table-empty-cell">该项目暂无合同模块或实际工时记录。</td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>

      <!-- Out-of-Contract Top Consumers Ranking -->
      <div class="panel-card">
        <div class="panel-head">
          <div class="panel-title">
            <span>合同外范围蔓延消耗排行（Top 15）</span>
            <span class="pill warn mono">合计 {{ formatDays(budgetKpiSummary.outDays) }} 人天</span>
          </div>
          <span class="head-hint">用于与甲方复盘合同外新增需求/额外支撑的工作量证据（点击事项可查看详情）</span>
        </div>
        <div class="dense-table-wrap">
          <table class="dense-table">
            <thead>
              <tr>
                <th>编号</th>
                <th>类型</th>
                <th class="cell-wrap">需求 / 任务标题</th>
                <th>所属项目</th>
                <th>累计合同外工时</th>
                <th>折算人天</th>
                <th class="col-share-bar">占合同外投入</th>
              </tr>
            </thead>
            <tbody>
              <tr
                v-for="row in outOfContractConsumers"
                :key="row.key"
                :class="{ 'row-static': !row.hasItem }"
                @click="row.hasItem && store.openInspector('item', row.itemId)"
              >
                <td class="mono text-muted-cell">{{ row.itemId || '—' }}</td>
                <td>
                  <span class="pill pill-square pill-sm-type" :class="row.typeLabel === '需求' ? 'accent' : 'slate'">
                    {{ row.typeLabel }}
                  </span>
                </td>
                <td class="cell-wrap"><strong>{{ row.title }}</strong></td>
                <td>{{ row.projectName }}</td>
                <td class="mono tabular"><strong>{{ row.hours.toFixed(1) }}h</strong></td>
                <td class="mono tabular">{{ formatDays(row.manDays) }} d</td>
                <td>
                  <div class="progress-mini">
                    <div class="progress-track progress-track-wide">
                      <div class="progress-fill warn" :style="{ width: `${row.shareOfOutPct}%` }" />
                    </div>
                    <span class="mono tabular progress-pct">{{ row.shareOfOutPct.toFixed(1) }}%</span>
                  </div>
                </td>
              </tr>
              <tr v-if="outOfContractConsumers.length === 0">
                <td colspan="7" class="table-empty-cell">当前范围内暂无合同外工时消耗。</td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>
    </div>

    <!-- TAB 3: 交付闭环与卡点健康 -->
    <div
      v-if="activeDimension === 'delivery'"
      id="analytics-panel-delivery"
      role="tabpanel"
      aria-labelledby="analytics-tab-delivery"
    >
      <!-- Top 4 KPI Cards -->
      <div class="metric-strip">
        <div class="metric-tile">
          <div class="metric-label">
            <span>事项总体完成率</span>
            <span class="pill accent pill-xs">{{ deliveryDoneItems.length }} / {{ deliveryEffectiveItems.length }}</span>
          </div>
          <div class="metric-value">
            {{ deliveryCompletionRate !== null ? `${deliveryCompletionRate.toFixed(1)}%` : '—' }}
          </div>
          <div class="metric-sub">
            已剔除终止 {{ deliveryTerminatedCount }} 项 · 周期模板 {{ deliveryRecurringCount }} 项
          </div>
        </div>

        <div class="metric-tile">
          <div class="metric-label"><span>已超期未闭环</span></div>
          <div class="metric-value" :class="{ 'metric-value--danger': deliveryOverdueCount > 0 }">
            {{ deliveryOverdueCount }}
          </div>
          <div class="metric-sub">
            截止日期早于 {{ today }} 的活跃事项
          </div>
        </div>

        <div class="metric-tile">
          <div class="metric-label">
            <span>停滞 &gt;7天 / 待外部反馈</span>
          </div>
          <div class="metric-value" :class="{ 'metric-value--warn': deliveryStalledOrWaitingCount > 0 }">
            {{ deliveryStalledOrWaitingCount }}
          </div>
          <div class="metric-sub">
            停滞 &gt;7天 {{ deliveryStalledOver7Count }} 项 · 待反馈 {{ deliveryWaitingCount }} 项
          </div>
        </div>

        <div class="metric-tile">
          <div class="metric-label">
            <span>合同收款 / 付款履约率</span>
            <span class="pill slate pill-xs">{{ deliveryContractKpi.totalCount }} 份合同</span>
          </div>
          <div class="metric-value">
            <template v-if="deliveryContractKpi.recvRate !== null && deliveryContractKpi.payRate !== null">
              <span class="contract-rate-split">
                收 {{ deliveryContractKpi.recvRate.toFixed(1) }}% / 付 {{ deliveryContractKpi.payRate.toFixed(1) }}%
              </span>
            </template>
            <template v-else-if="deliveryContractKpi.recvRate !== null">
              {{ deliveryContractKpi.recvRate.toFixed(1) }}%
            </template>
            <template v-else-if="deliveryContractKpi.payRate !== null">
              {{ deliveryContractKpi.payRate.toFixed(1) }}%
            </template>
            <template v-else>—</template>
          </div>
          <div class="metric-sub">
            <template v-if="deliveryContractKpi.recvCount > 0 && deliveryContractKpi.payCount > 0">
              收 {{ formatCnyCompact(deliveryContractKpi.recvPaid) }}/{{ formatCnyCompact(deliveryContractKpi.recvTotal) }} ·
              付 {{ formatCnyCompact(deliveryContractKpi.payPaid) }}/{{ formatCnyCompact(deliveryContractKpi.payTotal) }}
            </template>
            <template v-else-if="deliveryContractKpi.recvCount > 0">
              收款已到账 {{ formatCnyCompact(deliveryContractKpi.recvPaid) }} / 总额 {{ formatCnyCompact(deliveryContractKpi.recvTotal) }}
            </template>
            <template v-else-if="deliveryContractKpi.payCount > 0">
              付款已支付 {{ formatCnyCompact(deliveryContractKpi.payPaid) }} / 总额 {{ formatCnyCompact(deliveryContractKpi.payTotal) }}
            </template>
            <template v-else>当前范围暂无合同记录</template>
          </div>
        </div>
      </div>

      <!-- Section A: 合同功能模块「投入 × 完成率」双向矩阵 -->
      <div class="panel-card">
        <div class="panel-head">
          <div class="panel-title">
            <span>合同功能模块「投入 × 完成率」双向矩阵</span>
            <span v-if="deliveryAnomalyModuleCount > 0" class="pill danger pill-xs">
              高投入低完成 {{ deliveryAnomalyModuleCount }} 个模块
            </span>
          </div>
          <span class="head-hint">已完成 / 有效非周期事项数对比累计实际投入人天（&ge;1人天且完成率&lt;30%自动标红提示）</span>
        </div>
        <div class="dense-table-wrap">
          <table class="dense-table">
            <thead>
              <tr>
                <th class="cell-wrap">合同 / 功能模块</th>
                <th>范围</th>
                <th>关联需求与任务</th>
                <th>完成 / 进行中 / 超期</th>
                <th class="col-share-bar">事项完成率</th>
                <th>累计实际投入</th>
                <th>健康标注</th>
              </tr>
            </thead>
            <tbody>
              <template v-for="grp in deliveryModuleMatrixGroups" :key="grp.contract.id">
                <tr class="group-row">
                  <td colspan="2">
                    {{ grp.contract.name }}
                    <span class="mono contract-meta">{{ grp.contract.code }} · {{ grp.projectName }}</span>
                  </td>
                  <td class="mono tabular">{{ grp.totalItems }} 项</td>
                  <td class="mono tabular">{{ grp.doneItems }} / {{ grp.inProgressItems }} / {{ grp.overdueItems }}</td>
                  <td class="mono tabular">
                    {{ grp.completionPct !== null ? `${grp.completionPct.toFixed(1)}%` : '—' }}
                  </td>
                  <td class="mono tabular">
                    <strong>{{ formatDays(grp.actualDays) }} 人天</strong>
                    <span class="hours-days-sub">({{ grp.actualHours.toFixed(1) }}h)</span>
                  </td>
                  <td class="text-muted-cell">合同汇总</td>
                </tr>
                <tr v-for="row in grp.rows" :key="row.module.id" class="row-static">
                  <td class="cell-wrap">
                    <div class="module-tree-cell" :style="{ paddingLeft: `${row.depth * 18}px` }">
                      <span v-if="row.depth > 0" class="module-branch-icon">└</span>
                      <span v-if="row.module.code" class="mono module-code">{{ row.module.code }}</span>
                      <span :class="row.depth === 0 ? 'module-name-root' : 'module-name-leaf'">{{ row.module.name }}</span>
                    </div>
                  </td>
                  <td>
                    <span class="pill pill-xs" :class="row.module.scope === 'in' ? 'ok' : 'warn'">
                      {{ row.module.scope === 'in' ? '合同内' : '合同外' }}
                    </span>
                  </td>
                  <td class="mono tabular">{{ row.totalItems }} 项</td>
                  <td class="mono tabular">
                    <span>{{ row.doneItems }}</span> /
                    <span>{{ row.inProgressItems }}</span> /
                    <span :class="row.overdueItems > 0 ? 'text-danger-cell' : 'text-muted-cell'">{{ row.overdueItems }}</span>
                  </td>
                  <td>
                    <div v-if="row.completionPct !== null" class="progress-mini">
                      <div class="progress-track progress-track-wide">
                        <div
                          class="progress-fill"
                          :class="row.completionPct >= 80 ? 'ok' : row.completionPct < 30 && row.actualHours >= 8 ? 'danger' : ''"
                          :style="{ width: `${row.completionPct}%` }"
                        />
                      </div>
                      <span class="mono tabular progress-pct">{{ row.completionPct.toFixed(1) }}%</span>
                    </div>
                    <span v-else class="text-muted-cell">—</span>
                  </td>
                  <td class="mono tabular">
                    <strong>{{ formatDays(row.actualDays) }} 人天</strong>
                    <span class="hours-days-sub">({{ row.actualHours.toFixed(1) }}h)</span>
                  </td>
                  <td>
                    <span v-if="row.isHighEffortLowCompletion" class="pill danger pill-xs">高投入低完成</span>
                    <span v-else-if="row.completionPct === 100 && row.totalItems > 0" class="pill ok pill-xs">已闭环</span>
                    <span v-else-if="row.overdueItems > 0" class="pill warn pill-xs">含超期项</span>
                    <span v-else class="text-muted-cell">—</span>
                  </td>
                </tr>
              </template>
              <tr v-if="deliveryModuleMatrixGroups.length === 0">
                <td colspan="7" class="table-empty-cell">当前范围内暂无合同功能模块或关联交付事项。</td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>

      <!-- Section B: 未闭环事项停滞老化分布 & 外部反馈卡点统计 -->
      <div class="analytics-2col">
        <div class="panel-card">
          <div class="panel-head">
            <div class="panel-title">未闭环事项停滞老化分布</div>
            <span class="pill slate mono">在手活跃 {{ deliveryActiveItems.length }} 项</span>
          </div>
          <div class="panel-body padded">
            <div class="aging-bucket-list">
              <div v-for="b in deliveryAgingBuckets" :key="b.key" class="aging-bucket-row">
                <div class="aging-bucket-meta">
                  <span class="pill pill-xs" :class="b.tone">{{ b.label }}</span>
                  <span class="mono tabular aging-bucket-count">
                    <strong>{{ b.count }} 项</strong>
                    <span class="hours-days-sub">({{ b.sharePct.toFixed(1) }}%)</span>
                  </span>
                </div>
                <div class="progress-track aging-track">
                  <div class="progress-fill" :class="b.tone === 'accent' ? '' : b.tone" :style="{ width: `${b.sharePct}%` }" />
                </div>
              </div>
            </div>

            <div v-if="!selectedScopeProject && deliveryProjectBottlenecks.length > 0" class="sub-table-block">
              <div class="sub-table-title">分项目卡点汇总</div>
              <div class="dense-table-wrap">
                <table class="dense-table">
                  <thead>
                    <tr>
                      <th class="cell-wrap-sm">项目</th>
                      <th>活跃</th>
                      <th>待反馈</th>
                      <th>超期</th>
                      <th>停滞&gt;14天</th>
                    </tr>
                  </thead>
                  <tbody>
                    <tr v-for="p in deliveryProjectBottlenecks" :key="p.projectId" class="row-static">
                      <td class="cell-wrap-sm">{{ p.projectName }}</td>
                      <td class="mono tabular">{{ p.activeCount }}</td>
                      <td class="mono tabular" :class="p.waitingCount > 0 ? 'text-warn-cell' : 'text-muted-cell'">{{ p.waitingCount }}</td>
                      <td class="mono tabular" :class="p.overdueCount > 0 ? 'text-danger-cell' : 'text-muted-cell'">{{ p.overdueCount }}</td>
                      <td class="mono tabular" :class="p.severeStaleCount > 0 ? 'text-danger-cell' : 'text-muted-cell'">{{ p.severeStaleCount }}</td>
                    </tr>
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        </div>

        <div class="panel-card">
          <div class="panel-head">
            <div class="panel-title">负责人待反馈与停滞卡点统计</div>
            <span class="head-hint">按卡点总数降序</span>
          </div>
          <div class="dense-table-wrap">
            <table class="dense-table">
              <thead>
                <tr>
                  <th>负责人</th>
                  <th>在手活跃数</th>
                  <th>待反馈数</th>
                  <th>超期数</th>
                  <th>严重停滞(&gt;14天)</th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="row in deliveryOwnerBottlenecks" :key="row.ownerId" class="row-static">
                  <td><strong>{{ row.ownerName }}</strong></td>
                  <td class="mono tabular">{{ row.activeCount }}</td>
                  <td class="mono tabular" :class="row.waitingCount > 0 ? 'text-warn-cell' : 'text-muted-cell'">
                    {{ row.waitingCount }}
                  </td>
                  <td class="mono tabular" :class="row.overdueCount > 0 ? 'text-danger-cell' : 'text-muted-cell'">
                    {{ row.overdueCount }}
                  </td>
                  <td class="mono tabular" :class="row.severeStaleCount > 0 ? 'text-danger-cell' : 'text-muted-cell'">
                    {{ row.severeStaleCount }}
                  </td>
                </tr>
                <tr v-if="deliveryOwnerBottlenecks.length === 0">
                  <td colspan="5" class="table-empty-cell">当前范围内暂无未闭环活跃事项。</td>
                </tr>
              </tbody>
            </table>
          </div>
        </div>
      </div>

      <!-- Section C: 合同款项批次履约概览 -->
      <div v-if="deliveryContractRows.length > 0" class="panel-card">
        <div class="panel-head">
          <div class="panel-title">
            <span>合同款项批次履约概览</span>
            <span class="pill slate mono">{{ deliveryContractRows.length }} 份合同</span>
          </div>
          <span class="head-hint">汇总收款/付款合同实际履约进度及各期次当前状态分布</span>
        </div>
        <div class="dense-table-wrap">
          <table class="dense-table">
            <thead>
              <tr>
                <th class="cell-wrap">合同名称 / 方向</th>
                <th>所属项目</th>
                <th>合同总额</th>
                <th>已收 / 已付金额</th>
                <th>待收 / 待付余额</th>
                <th class="col-share-bar">履约进度</th>
                <th>批次状态分布</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="row in deliveryContractRows" :key="row.contract.id" class="row-static">
                <td class="cell-wrap">
                  <div class="entity-name-cell">
                    <span class="pill pill-xs" :class="row.direction === 'payable' ? 'warn' : 'ok'">
                      {{ row.direction === 'payable' ? '付款合同' : '收款合同' }}
                    </span>
                    <strong>{{ row.contract.name }}</strong>
                    <span class="mono entity-sub">{{ row.contract.code }}</span>
                  </div>
                </td>
                <td>{{ row.projectName }}</td>
                <td class="mono tabular">{{ formatCny(row.totalAmount) }}</td>
                <td class="mono tabular"><strong>{{ formatCny(row.paidAmount) }}</strong></td>
                <td class="mono tabular text-secondary-cell">{{ formatCny(row.remainingAmount) }}</td>
                <td>
                  <div class="progress-mini">
                    <div class="progress-track progress-track-wide">
                      <div
                        class="progress-fill"
                        :class="row.fulfillmentPct >= 100 ? 'ok' : row.direction === 'payable' ? 'warn' : ''"
                        :style="{ width: `${row.fulfillmentPct}%` }"
                      />
                    </div>
                    <span class="mono tabular progress-pct">{{ row.fulfillmentPct.toFixed(1) }}%</span>
                  </div>
                </td>
                <td>
                  <div class="health-badges-cell">
                    <span v-if="row.settledCount > 0" class="pill ok pill-xs">已结清 {{ row.settledCount }}</span>
                    <span v-if="row.preparingCount > 0" class="pill warn pill-xs">准备申请中 {{ row.preparingCount }}</span>
                    <span v-if="row.pendingCount > 0" class="pill slate pill-xs">未触发 {{ row.pendingCount }}</span>
                    <span v-if="row.totalBatches === 0" class="text-muted-cell">暂无批次</span>
                  </div>
                </td>
              </tr>
            </tbody>
          </table>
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

.include-inactive-label {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: 12px;
  color: var(--text-secondary);
  cursor: pointer;
  user-select: none;
  padding: 0 4px;
}

.include-inactive-checkbox {
  cursor: pointer;
}

.metric-value--danger {
  color: var(--danger);
}

.pill-xs {
  font-size: 10px;
}

.pill-sm-type {
  font-size: 10.5px;
}

.panel-head-controls {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.head-hint {
  font-size: 11px;
  color: var(--text-muted);
}

.col-share-bar {
  min-width: 140px;
}

.contract-meta {
  margin-left: 6px;
  font-weight: 400;
  color: var(--text-muted);
}

.contract-days {
  font-weight: 400;
  color: var(--text-muted);
  margin-left: 4px;
}

.unassigned-hint {
  margin-left: 4px;
  font-size: 10.5px;
}

.row-static {
  cursor: default;
}

.row-unassigned {
  background: var(--bg-surface-2);
}

.module-tree-cell {
  display: flex;
  align-items: center;
  gap: 6px;
}

.module-branch-icon {
  color: var(--text-faint);
  font-size: 11px;
}

.module-code {
  font-size: 11px;
  color: var(--text-muted);
}

.module-name-root {
  font-weight: 600;
}

.module-name-leaf {
  font-weight: 500;
}

.hours-days-sub {
  font-size: 10.5px;
  color: var(--text-muted);
}

.text-muted-cell {
  color: var(--text-muted);
}

.text-secondary-cell {
  color: var(--text-secondary);
}

.text-danger-cell {
  color: var(--danger);
}

.progress-track-wide {
  width: 72px;
}

.progress-fill-slate {
  background: var(--slate);
}

.progress-pct {
  font-size: 11px;
}

.table-empty-cell {
  text-align: center;
  padding: 24px;
  color: var(--text-muted);
}

.entity-name-cell {
  display: flex;
  align-items: center;
  gap: 7px;
  flex-wrap: wrap;
}

.entity-sub {
  font-size: 11px;
  color: var(--text-muted);
}

.done-sub {
  color: var(--text-muted);
  font-size: 11px;
}

/* Level 2 Drilldown Header & Breadcrumb */
.drill-header-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 8px;
  margin-bottom: 12px;
}

.drill-breadcrumb {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 4px 10px;
  border-radius: var(--radius-sm);
  background: var(--bg-surface-2);
  border: 1px solid var(--border-hairline);
  font-size: 12px;
}

.drill-back-btn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}

.drill-sep {
  color: var(--text-faint);
}

.module-badge-cell {
  display: flex;
  align-items: center;
  gap: 4px;
  flex-wrap: wrap;
}

.module-label-text {
  font-size: 11.5px;
  color: var(--text-secondary);
}

.cum-hours-cell {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  flex-wrap: wrap;
}

.analytics-dim-tabs {
  flex-wrap: wrap;
}

.scope-filter-label {
  font-size: 11.5px;
  font-weight: 600;
  color: var(--text-secondary);
  white-space: nowrap;
}

.metric-value--warn {
  color: var(--warn);
}

.metric-unit {
  font-size: 12px;
  font-weight: 500;
  color: var(--text-muted);
  margin-left: 2px;
}

.text-warn-cell {
  color: var(--warn);
}

.col-burn-bar {
  min-width: 165px;
}

.burn-legend {
  display: inline-flex;
  align-items: center;
  gap: 10px;
  font-size: 11px;
  color: var(--text-secondary);
}

.burn-legend-item {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}

.burn-dot {
  width: 8px;
  height: 8px;
  border-radius: 2px;
  display: inline-block;
}

.burn-dot.is-in,
.burn-stack-seg.is-in {
  background: var(--ok);
}

.burn-dot.is-out,
.burn-stack-seg.is-out {
  background: var(--warn);
}

.burn-stack-wrap {
  display: flex;
  align-items: center;
  gap: 7px;
}

.burn-stack-track {
  display: flex;
  width: 96px;
  height: 7px;
  border-radius: 99px;
  background: var(--bg-code);
  overflow: hidden;
  flex-shrink: 0;
}

.burn-stack-seg {
  height: 100%;
  flex-shrink: 0;
}

.health-badges-cell {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  flex-wrap: wrap;
}

.contract-rate-split {
  font-size: 17px;
}

.aging-bucket-list {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.aging-bucket-row {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.aging-bucket-meta {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.aging-bucket-count {
  font-size: 12px;
}

.aging-track {
  width: 100%;
  height: 7px;
}

.sub-table-block {
  margin-top: 14px;
  padding-top: 12px;
  border-top: 1px solid var(--border-hairline);
}

.sub-table-title {
  font-size: 11.5px;
  font-weight: 650;
  color: var(--text-secondary);
  margin-bottom: 8px;
}
</style>
