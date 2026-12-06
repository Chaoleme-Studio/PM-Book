<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import type Highcharts from 'highcharts';
import { ArrowLeft, ExternalLink } from 'lucide-vue-next';
import { usePmBookStore } from '@/stores/pmbook';
import { getWeekRange, isDateInWeek } from '@/utils/week';
import PmChart from '@/components/charts/PmChart.vue';
import { getChartPalette, getChartTokens, getStatusChartColor } from '@/utils/chartTheme';
import type { WorkItem, WorkItemStatus, Worklog } from '@/types/pmbook';

type Perspective = 'project' | 'person';
type RangeKey = 'day' | 'week' | 'month' | 'year' | 'all';
type AreaMode = 'treemap' | 'timeline';
type TreemapLevel = 'grouped' | 'flat';
type DrillAreaMode = 'treemap' | 'areaspline';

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

const perspective = ref<Perspective>('project');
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

const rangedWorklogs = computed<Worklog[]>(() => store.worklogs.filter((wl) => inRange(wl.date)));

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
        const blocked = items.filter((w) => w.status === '已阻塞').length;
        const done = items.filter((w) => w.status === '已完成').length;
        const completedInRange = items.filter(
          (w) => w.status === '已完成' && Boolean(w.completedAt) && inRange(w.completedAt!)
        ).length;
        const openRisks = store.risks.filter(
          (r) => r.projectId === pid && r.status !== '已关闭' && r.status !== '已缓解'
        ).length;
        return {
          id: pid,
          name: proj ? proj.name : '跨项目日常管理',
          sub: proj ? `${proj.code} · ${proj.phase}` : '日常协调',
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
        hours,
        itemCount: items.length,
        blocked: items.filter((w) => w.status === '已阻塞').length,
        done: items.filter((w) => w.status === '已完成').length,
        completedInRange: items.filter(
          (w) => w.status === '已完成' && Boolean(w.completedAt) && inRange(w.completedAt!)
        ).length,
        openRisks: store.risks.filter(
          (r) => r.ownerId === person.id && r.status !== '已关闭' && r.status !== '已缓解'
        ).length,
      };
    })
    .filter((r) => r.hours > 0 || r.itemCount > 0)
    .sort((a, b) => b.hours - a.hours || b.itemCount - a.itemCount);

  return rows.map((r, idx) => ({
    ...r,
    color: pal[idx % pal.length],
  }));
});

watch(
  () => store.scopedProject?.id,
  (pid, prevPid) => {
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

const totalHours = computed(() => rangedWorklogs.value.reduce((s, l) => s + (l.hours ?? 0), 0));
const blockedCount = computed(() => rangedItems.value.filter((w) => w.status === '已阻塞').length);
const doneCount = computed(() => rangedItems.value.filter((w) => w.status === '已完成').length);
const completedInRangeCount = computed(
  () => store.workItems.filter((w) => w.status === '已完成' && Boolean(w.completedAt) && inRange(w.completedAt!)).length
);
const globalOpenItemsCount = computed(
  () => store.workItems.filter((w) => w.status !== '已完成' && w.status !== '已终止').length
);
const openRiskCount = computed(() => store.risks.filter((r) => r.status !== '已关闭' && r.status !== '已缓解').length);

const activeEntityCount = computed(
  () => summaryRows.value.filter((r) => r.hours > 0 || r.itemCount > 0).length
);
const activePeopleLibraryCount = computed(() => store.people.filter((p) => !p.archived).length);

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

  for (const wl of positiveLogs) {
    const pid = wl.projectId || 'COMMON';
    const gid = perspective.value === 'project' ? pid : wl.personId || 'U-ME';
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
  const counts = new Map<WorkItemStatus, number>();
  for (const w of drillItems.value) counts.set(w.status, (counts.get(w.status) ?? 0) + 1);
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
    .map(([k, h], idx) => ({
      key: k,
      label:
        perspective.value === 'project'
          ? store.getPerson(k).name
          : k === 'COMMON'
            ? '跨项目日常管理'
            : store.getProject(k)?.name || k,
      hours: h,
      color: k === 'COMMON' ? tokens.value.neutral : pal[idx % pal.length],
    }));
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

function itemLoggedHours(itemId: string): number {
  return drillWorklogs.value.filter((wl) => wl.itemId === itemId).reduce((s, l) => s + (l.hours ?? 0), 0);
}
</script>

<template>
  <div>
    <!-- Header -->
    <div class="view-header">
      <div>
        <div class="view-title-row">
          <h1 class="view-title">项目与多维统计分析</h1>
          <span class="pill accent">{{ perspective === 'project' ? '项目视角' : '人员视角' }}</span>
        </div>
        <p class="view-subtitle">
          支持按本日/本周/本月/本年切片，点击工时面积图块查看事项详情，或点击排行柱/扇区/明细行下钻至单项目/单成员深度视图。
        </p>
      </div>
      <div class="view-toolbar">
        <div class="seg-group">
          <button type="button" class="seg-btn" :class="{ active: perspective === 'project' }" @click="perspective = 'project'">
            项目维度
          </button>
          <button type="button" class="seg-btn" :class="{ active: perspective === 'person' }" @click="perspective = 'person'">
            人员维度
          </button>
        </div>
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
      </div>
    </div>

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
                : `共 ${activePeopleLibraryCount} 名在库成员`
            }}
          </div>
        </div>
        <div class="metric-tile">
          <div class="metric-label"><span>开放风险与问题</span></div>
          <div class="metric-value" :style="{ color: openRiskCount > 0 ? 'var(--danger)' : 'var(--text-primary)' }">
            {{ openRiskCount }}
          </div>
          <div class="metric-sub">跨项目 RAID 实时同步</div>
        </div>
      </div>

      <!-- Featured Full-Width Card -->
      <div class="panel-card">
        <div class="panel-head" style="flex-wrap: wrap">
          <div class="panel-title">工时投入面积图（面积越大 = 工时投入越多）</div>
          <div style="display: flex; align-items: center; gap: 8px; flex-wrap: wrap">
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
      <div class="analytics-2col">
        <div class="panel-card">
          <div class="panel-head">
            <div class="panel-title">工时投入排行（点击柱子下钻）</div>
            <span style="font-size: 11px; color: var(--text-muted)">Top 10</span>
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

      <!-- Detail Table -->
      <div class="panel-card">
        <div class="panel-head" style="flex-wrap: wrap">
          <div class="panel-title">{{ perspective === 'project' ? '项目' : '人员' }}多维明细（点击行进入二级钻取）</div>
          <span style="font-size: 11px; color: var(--text-muted)">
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
                  <div style="display: flex; align-items: center; gap: 7px">
                    <span class="tab-proj-dot" :style="{ background: r.color }" />
                    <strong>{{ r.name }}</strong>
                    <span style="font-size: 11px; color: var(--text-muted)">{{ r.sub }}</span>
                  </div>
                </td>
                <td class="mono tabular">{{ r.itemCount }}</td>
                <td class="mono tabular">{{ r.done }} <span style="color: var(--text-muted); font-size: 11px">({{ r.completedInRange }})</span></td>
                <td class="mono tabular" :style="{ color: r.blocked > 0 ? 'var(--danger)' : 'var(--text-muted)' }">
                  {{ r.blocked }}
                </td>
                <td class="mono tabular">{{ r.openRisks }}</td>
                <td class="mono tabular"><strong>{{ r.hours.toFixed(1) }}h</strong></td>
                <td class="mono tabular">{{ store.hoursToManDays(r.hours).toFixed(2) }} d</td>
              </tr>
              <tr v-if="summaryRows.length === 0">
                <td colspan="7" style="text-align: center; padding: 26px; color: var(--text-muted)">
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
      <div style="display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 8px; margin-bottom: 12px">
        <div class="drill-breadcrumb" style="margin-bottom: 0">
          <button type="button" class="text-btn" style="display: inline-flex; align-items: center; gap: 4px" @click="drillId = null">
            <ArrowLeft :size="13" />
            <span>返回全局总览</span>
          </button>
          <span style="color: var(--text-faint)">/</span>
          <span class="tab-proj-dot" :style="{ background: drillEntity.color }" />
          <strong>{{ drillEntity.name }}</strong>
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
        <div class="panel-head" style="flex-wrap: wrap">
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
          <div class="panel-title">关联事项明细（点击直接查看右侧详情）</div>
        </div>
        <div class="dense-table-wrap">
          <table class="dense-table">
            <thead>
              <tr>
                <th>编号</th>
                <th class="cell-wrap">事项标题</th>
                <th>状态</th>
                <th>负责人</th>
                <th>最近推进</th>
                <th>范围工时</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="w in drillItems" :key="w.id" @click="store.openInspector('item', w.id)">
                <td class="mono" style="color: var(--text-muted)">{{ w.id }}</td>
                <td class="cell-wrap"><strong>{{ w.title }}</strong></td>
                <td><span class="pill slate">{{ w.status }}</span></td>
                <td>{{ store.getPerson(w.ownerId).name }}</td>
                <td class="mono">{{ store.getItemEffectiveLastMovedAt(w, today) || '—' }}</td>
                <td class="mono tabular">{{ itemLoggedHours(w.id).toFixed(1) }}h</td>
              </tr>
              <tr v-if="drillItems.length === 0">
                <td colspan="6" style="text-align: center; padding: 22px; color: var(--text-muted)">暂无关联事项。</td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>
    </template>
  </div>
</template>
