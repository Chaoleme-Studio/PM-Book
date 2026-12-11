<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { Copy, Download, FilePlus2 } from 'lucide-vue-next';
import { usePmBookStore } from '@/stores/pmbook';
import { displayMentionText } from '@/utils/mentions';
import { getWeekRange, isDateInWeek } from '@core/week';
import { flattenHierarchyTree } from '@core/hierarchyRollup';
import { isPlannedWorklog } from '@core/itemActivity';
import { resolveMeetingWorklog } from '@core/meetingSchedule';
import { workItemStatusLabel, workItemTypeLabel } from '@/utils/workItemDisplay';
import type { ReportSnapshotEntry, WorkItem, Worklog } from '@/types/pmbook';

type TabMode = 'weekly' | 'monthly';

const emit = defineEmits<{ created: [id: string] }>();

const store = usePmBookStore();
const today = computed(() => store.currentDate);

const tabMode = ref<TabMode>('weekly');
const projectFilter = ref<string>(store.scopedProject?.id ?? '');
const personFilter = ref<string>('');
const weekRefDate = ref<string>(today.value);
const selectedMonth = ref<string>(today.value.slice(0, 7));

watch(
  () => store.scopedProject?.id,
  (projectId) => {
    projectFilter.value = projectId ?? '';
  }
);

watch(
  () => store.people.map((p) => p.id).join(','),
  () => {
    if (personFilter.value && !store.people.some((p) => p.id === personFilter.value)) {
      personFilter.value = '';
    }
  }
);

const otherPeople = computed(() => store.people.filter((p) => p.id !== 'U-ME'));

const selectedPersonLabel = computed<string>(() => {
  if (!personFilter.value) return '全部成员';
  if (personFilter.value === 'U-ME') {
    const me = store.getPerson('U-ME');
    return me.name && me.name !== '我自己' ? `仅我自己 (${me.name})` : '仅我自己';
  }
  const p = store.getPerson(personFilter.value);
  return p.archived ? `${p.name} (已停用)` : p.name;
});

const activeWeek = computed(() => getWeekRange(weekRefDate.value || today.value));
const activeMonth = computed<string>(() => selectedMonth.value || today.value.slice(0, 7));

const isCurrentPeriod = computed<boolean>(() => {
  if (tabMode.value === 'weekly') {
    return isDateInWeek(today.value, weekRefDate.value || today.value);
  }
  if (tabMode.value === 'monthly') {
    return activeMonth.value === today.value.slice(0, 7);
  }
  return true;
});

const includeCurrentSnapshot = ref<boolean>(isCurrentPeriod.value);

watch(
  [() => tabMode.value, () => weekRefDate.value, () => selectedMonth.value, isCurrentPeriod],
  ([mode]) => {
    void mode;
    includeCurrentSnapshot.value = isCurrentPeriod.value;
  },
  { immediate: true }
);

const periodLogs = computed<Worklog[]>(() => {
  const pid = projectFilter.value;
  const uid = personFilter.value;
  return store.worklogs
    .filter((wl) => {
      if (pid && wl.projectId !== pid) return false;
      if (uid && wl.personId !== uid) return false;
      if (tabMode.value === 'weekly') return isDateInWeek(wl.date, weekRefDate.value || today.value);
      return (wl.date ?? '').startsWith(activeMonth.value);
    })
    .sort((a, b) => b.date.localeCompare(a.date));
});

const actualPeriodLogs = computed<Worklog[]>(() => periodLogs.value.filter((l) => !isPlannedWorklog(l)));
const plannedPeriodLogs = computed<Worklog[]>(() => periodLogs.value.filter((l) => isPlannedWorklog(l)));

const totalHours = computed(() => actualPeriodLogs.value.reduce((s, l) => s + (l.hours ?? 0), 0));
const pendingCount = computed(() => actualPeriodLogs.value.filter((l) => l.hours === null).length);
// Mutually exclusive date partition over actual logs: upToTodayHours + futureDateHours === totalHours
const upToTodayHours = computed(() =>
  actualPeriodLogs.value.filter((l) => l.date <= today.value).reduce((s, l) => s + (l.hours ?? 0), 0)
);
const futureDateHours = computed(() =>
  actualPeriodLogs.value.filter((l) => l.date > today.value).reduce((s, l) => s + (l.hours ?? 0), 0)
);
// Orthogonal planned/prefill breakdown (never included in actual totalHours or contract rollup)
const plannedMarkedHours = computed(() =>
  plannedPeriodLogs.value.reduce((s, l) => s + (l.hours ?? 0), 0)
);

const categoryBreakdown = computed(() => {
  const map = new Map<string, number>();
  for (const wl of actualPeriodLogs.value) {
    if (!wl.hours || wl.hours <= 0) continue;
    const cat = wl.workCategory?.trim() || '未分类';
    map.set(cat, (map.get(cat) ?? 0) + wl.hours);
  }
  return [...map.entries()].sort((a, b) => b[1] - a[1]);
});

const periodRollup = computed(() => store.computeScopedRollup(periodLogs.value));

const workItemById = computed<Map<string, WorkItem>>(() => {
  const map = new Map<string, WorkItem>();
  for (const w of store.workItems) map.set(w.id, w);
  return map;
});

interface ReportModuleSummaryRow {
  contractName: string;
  moduleId: string;
  label: string;
  scope: 'in' | 'out';
  depth: number;
  directHours: number;
  cumulativeHours: number;
}

const periodModuleSummaries = computed<ReportModuleSummaryRow[]>(() => {
  const rollup = periodRollup.value;
  const rows: ReportModuleSummaryRow[] = [];
  for (const c of store.contracts) {
    if (projectFilter.value && c.projectId !== projectFilter.value) continue;
    const sorted = [...(c.modules ?? [])].sort(
      (a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0) || a.code.localeCompare(b.code)
    );
    const flat = flattenHierarchyTree(sorted, (m) => m.name);
    for (const { node, depth } of flat) {
      const bucket = rollup.byModuleId.get(node.id);
      if (!bucket || bucket.cumulativeHours <= 0) continue;
      rows.push({
        contractName: c.name,
        moduleId: node.id,
        label: node.code ? `${node.code} ${node.name}` : node.name,
        scope: node.scope,
        depth,
        directHours: bucket.directHours,
        cumulativeHours: bucket.cumulativeHours,
      });
    }
  }
  return rows;
});

const periodTouchedItems = computed(() => {
  const rollup = periodRollup.value;
  const ids = new Set<string>();
  for (const wl of periodLogs.value) {
    if (wl.itemId && workItemById.value.has(wl.itemId)) ids.add(wl.itemId);
  }
  return [...ids]
    .map((id) => {
      const item = workItemById.value.get(id)!;
      const bucket = rollup.byItemId.get(id);
      return {
        item,
        typeLabel: workItemTypeLabel(item),
        directHours: bucket?.directHours ?? 0,
        cumulativeHours: bucket?.cumulativeHours ?? 0,
      };
    })
    .sort((a, b) => b.directHours - a.directHours);
});

function hasMeetingInfo(log: Pick<Worklog, 'meetingId' | 'meetingTitle' | 'meetingOccurrenceDate' | 'meetingActualDate'>): boolean {
  return Boolean(log.meetingId || log.meetingTitle || log.meetingOccurrenceDate || log.meetingActualDate);
}

function meetingLabel(log: Pick<Worklog, 'meetingId' | 'meetingTitle' | 'meetingOccurrenceDate' | 'meetingActualDate'>): string {
  const resolved = resolveMeetingWorklog(log, store.meetings);
  const date = resolved.date ? `${resolved.dateLabel} ${resolved.date}` : resolved.dateLabel;
  const original = resolved.dateLabel === '场次' && log.meetingOccurrenceDate && log.meetingOccurrenceDate !== resolved.date
    ? `（原场次 ${log.meetingOccurrenceDate}）` : '';
  return `${resolved.title}${log.meetingId ? `·${log.meetingId}` : ''}·${date}${original}`;
}

function formatDueDateHint(item: WorkItem): string {
  if (item.recurrence) {
    const frequency = item.recurrence.frequency === 'weekly' ? '每周' : '每月';
    return `${frequency}${item.recurrence.until ? ` · 至 ${item.recurrence.until}` : ''}`;
  }
  if (!item.dueDate) return '未设截止';
  const overdue =
    item.status !== '已完成' && item.status !== '已终止' && item.dueDate.slice(0, 10) < today.value;
  return overdue ? `截止 ${item.dueDate}(已超期)` : `截止 ${item.dueDate}`;
}

function entryTypeLabel(t?: string): string {
  if (t === 'actual') return '实际';
  if (t === 'planned') return '计划';
  if (t === 'prefill') return '预填';
  return '';
}

const currentBlockedItems = computed(() => {
  const pid = projectFilter.value;
  const uid = personFilter.value;
  return store.workItems.filter((w) => {
    if (pid && w.projectId !== pid && !(w.relatedProjectIds ?? []).includes(pid)) return false;
    if (w.recurrence || (w.status !== '已阻塞' && w.status !== '待反馈')) return false;
    if (!uid) return true;
    return (
      w.ownerId === uid ||
      Boolean(w.participantIds?.includes(uid)) ||
      Boolean(w.assignments?.some((a) => a.personId === uid))
    );
  });
});

const currentOpenRisks = computed(() => {
  const uid = personFilter.value;
  return store.risks.filter((r) => {
    if (projectFilter.value && r.projectId !== projectFilter.value) return false;
    if (r.status === '已关闭' || r.status === '已缓解') return false;
    if (!uid) return true;
    return r.ownerId === uid;
  });
});

const periodMilestones = computed(() => {
  const uid = personFilter.value;
  return store.milestones.filter((ms) => {
    if (projectFilter.value && ms.projectId !== projectFilter.value) return false;
    if (uid && ms.ownerId !== uid) return false;
    if (tabMode.value === 'weekly') return isDateInWeek(ms.targetDate, weekRefDate.value || today.value);
    return ms.targetDate.startsWith(activeMonth.value);
  });
});

const markdownDraft = computed<string>(() => {
  const scopeName = projectFilter.value ? store.getProject(projectFilter.value)?.name || projectFilter.value : '全部项目';
  const personSuffix = personFilter.value ? ` · ${selectedPersonLabel.value}` : '';
  const title =
    tabMode.value === 'weekly'
      ? `# 周度工作汇报 (${activeWeek.value.label} · ${scopeName}${personSuffix})`
      : `# 月度工作汇报 (${activeMonth.value} · ${scopeName}${personSuffix})`;
  const rangeStr =
    tabMode.value === 'weekly' ? `${activeWeek.value.start} ~ ${activeWeek.value.end}` : `${activeMonth.value} 全月`;

  const dateSplitNote =
    futureDateHours.value > 0
      ? `；实际工时按日期拆分：截至今日 ${upToTodayHours.value.toFixed(1)}h + 未来日期 ${futureDateHours.value.toFixed(1)}h`
      : '';
  const plannedTagNote =
    plannedMarkedHours.value > 0
      ? `；另含计划/预填 ${plannedMarkedHours.value.toFixed(1)}h，不计入实际投入`
      : '';
  const plannedSummaryNote =
    plannedPeriodLogs.value.length > 0
      ? `；另含计划/预填记录 ${plannedPeriodLogs.value.length} 条（共 ${plannedMarkedHours.value.toFixed(1)}h，不计入实际工时）`
      : '';
  const lines: string[] = [
    title,
    `- 统计区间：${rangeStr}（整个周期范围${dateSplitNote}${plannedTagNote}）`,
    `- 人员范围：${selectedPersonLabel.value}（基于已登记记录；工时严格按每条记录归属项目统计，不重复累计）`,
    `- 工时投入：实际记录 ${actualPeriodLogs.value.length} 条，实际已投入 **${totalHours.value.toFixed(1)}h**（${store.hoursToManDays(totalHours.value).toFixed(2)} 人天，按 ${store.hoursPerDay}h/人天折算）${pendingCount.value > 0 ? `，另有 ${pendingCount.value} 条待补工时` : ''}${plannedSummaryNote}`,
    ...(categoryBreakdown.value.length > 0
      ? [
          `- 工作类别分布：${categoryBreakdown.value
            .map(([cat, h]) => `${cat} ${h.toFixed(1)}h`)
            .join(' · ')}`,
        ]
      : []),
    '',
    '## 一、合同内外与功能模块投入汇总（按原始工时严格去重）',
    `- 合同内投入：**${periodRollup.value.inContractHours.toFixed(1)}h**（${store.hoursToManDays(periodRollup.value.inContractHours).toFixed(2)} 人天）`,
    `- 合同外投入：**${periodRollup.value.outContractHours.toFixed(1)}h**（${store.hoursToManDays(periodRollup.value.outContractHours).toFixed(2)} 人天）`,
    `- 未关联合同模块的工作：**${periodRollup.value.unassignedModuleHours.toFixed(1)}h**（${store.hoursToManDays(periodRollup.value.unassignedModuleHours).toFixed(2)} 人天）`,
  ];

  if (periodModuleSummaries.value.length > 0) {
    for (const m of periodModuleSummaries.value) {
      const indent = m.depth > 0 ? '  '.repeat(m.depth) : '';
      const scopeTag = m.scope === 'in' ? '合同内' : '合同外';
      const subNote =
        m.cumulativeHours > m.directHours
          ? `，含下级累计 ${m.cumulativeHours.toFixed(1)}h (${store.hoursToManDays(m.cumulativeHours).toFixed(2)} 人天)`
          : '';
      lines.push(
        `  ${indent}- [${m.contractName}] ${m.label}（${scopeTag}）：本级 ${m.directHours.toFixed(1)}h (${store.hoursToManDays(m.directHours).toFixed(2)} 人天)${subNote}`
      );
    }
  } else {
    lines.push('- 本周期暂无关联合同功能模块的工时记录。');
  }

  lines.push('', '## 二、重点推进与工时明细（带出处）');

  if (periodTouchedItems.value.length > 0) {
    lines.push('### 事项进展概览（需求 / 任务）');
    for (const row of periodTouchedItems.value) {
      const w = row.item;
      const dueHint = formatDueDateHint(w);
      const cumNote =
        row.cumulativeHours > row.directHours
          ? ` / 含下级 ${row.cumulativeHours.toFixed(1)}h`
          : '';
      const statusHint = w.recurrence ? '' : `${workItemStatusLabel(w)} · `;
      lines.push(
        `- [${row.typeLabel} · ${w.id}] ${w.title}（${statusHint}${dueHint} · 本级 ${row.directHours.toFixed(1)}h${cumNote}）`
      );
    }
    lines.push('');
  }

  if (periodLogs.value.length === 0) {
    lines.push('- 本周期暂无已登记工作流水。');
  } else {
    for (const wl of periodLogs.value) {
      const pName = wl.projectId ? store.getProject(wl.projectId)?.name ?? wl.projectId : '跨项目日常';
      const person = store.getPerson(wl.personId).name;
      const linked = wl.itemId ? workItemById.value.get(wl.itemId) : undefined;
      const itemTag = wl.itemId
        ? linked
          ? ` [${workItemTypeLabel(linked)}·${wl.itemId}]`
          : ` [${wl.itemId}]`
        : wl.itemTitle ? ` [已删除事项·${wl.itemTitle}]` : '';
      const meetingTag = hasMeetingInfo(wl) ? ` [会议·${meetingLabel(wl)}]` : '';
      const catTag = wl.workCategory ? ` [${wl.workCategory}]` : '';
      const typeLabel = entryTypeLabel(wl.entryType);
      const typeTag = typeLabel ? `(${typeLabel})` : wl.date > today.value ? '(未来日期)' : '';
      const hStr = wl.hours !== null ? `${wl.hours.toFixed(1)}h` : '待补';
      lines.push(`- [${wl.date}]${typeTag} ${person} · ${pName}${itemTag}${meetingTag}${catTag}（${hStr}）：${displayMentionText(wl.note, store.people)}`);
    }
  }

  lines.push('', '## 三、本周期里程碑节点');
  if (periodMilestones.value.length === 0) {
    lines.push('- 本周期暂无里程碑节点。');
  } else {
    for (const ms of periodMilestones.value) {
      const pName = store.getProject(ms.projectId)?.name ?? ms.projectId;
      lines.push(`- [${ms.id}] ${ms.targetDate} · ${pName} · ${ms.phase} — ${ms.title}（${ms.status}）`);
    }
  }

  if (includeCurrentSnapshot.value) {
    lines.push(
      '',
      `## 四、截至今日 (${today.value}) 的当前阻塞事项与开放风险（实时状态快照，非历史周期回溯）`
    );
    if (currentBlockedItems.value.length === 0 && currentOpenRisks.value.length === 0) {
      lines.push('- 当前暂无阻塞事项或开放风险。');
    } else {
      for (const w of currentBlockedItems.value) {
        const typeLabel = w.type === '需求' ? '需求' : '任务';
        const crossTag = projectFilter.value && w.projectId !== projectFilter.value ? ' [跨项目关联]' : '';
        const dueHint = formatDueDateHint(w);
        lines.push(
          `- [${typeLabel} · ${w.id}] (${w.status})${crossTag} ${w.title} · ${dueHint} · 负责人：${store.getPerson(w.ownerId).name}`
        );
      }
      for (const r of currentOpenRisks.value) {
        lines.push(`- [${r.id}] (${r.kind}/${r.level}) ${r.title} · 应对：${r.mitigation || '持续跟进'}`);
      }
    }
  }

  return lines.join('\n');
});

async function copyMarkdown(text: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
    store.pushToast('已复制汇报 Markdown 到剪贴板', 'success');
  } catch {
    store.pushToast('复制失败，请手动选中复制', 'warn');
  }
}

function downloadCsv(
  entries: Array<Worklog | ReportSnapshotEntry>,
  filename: string,
  hoursPerDayOverride?: number
): void {
  const esc = (v: unknown) => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const hpd =
    typeof hoursPerDayOverride === 'number' && Number.isFinite(hoursPerDayOverride) && hoursPerDayOverride > 0
      ? hoursPerDayOverride
      : store.hoursPerDay > 0
        ? store.hoursPerDay
        : 8;
  const header = ['日期', '执行人', '项目', '关联事项', '关联会议', '会议场次', '原场次键', '工作类别', '记录性质', '工时(h)', `折算人天(${hpd}h/天)`, '工作内容说明'];
  const rows = entries.map((e) => {
    const frozenProj = 'projectName' in e && typeof e.projectName === 'string' && e.projectName ? e.projectName : null;
    const frozenPerson = 'personName' in e && typeof e.personName === 'string' && e.personName ? e.personName : null;
    const pName = frozenProj ?? (e.projectId ? store.getProject(e.projectId)?.name ?? e.projectId : '日常跨项目协调');
    const personName = frozenPerson ?? store.getPerson(e.personId).name;
    const hrs = e.hours !== null ? e.hours.toFixed(1) : '';
    const days = e.hours !== null ? (e.hours / hpd).toFixed(2) : '';
    const cat = e.workCategory?.trim() ? e.workCategory.trim() : '未分类';
    const eType = entryTypeLabel(e.entryType);
    const meeting = hasMeetingInfo(e) ? resolveMeetingWorklog(e, store.meetings) : null;
    const meetingDate = meeting ? (meeting.date ? `${meeting.dateLabel} ${meeting.date}` : meeting.dateLabel) : '';
    return [e.date, personName, pName, e.itemId || e.itemTitle || '', meeting?.title || '', meetingDate, e.meetingOccurrenceDate || '', cat, eType, hrs, days, displayMentionText(e.note, store.people)].map(esc).join(',');
  });
  const csv = `\uFEFF${[header.map(esc).join(','), ...rows].join('\r\n')}`;
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
  store.pushToast(`已导出 ${filename}（Excel UTF-8 兼容）`, 'success');
}

const csvFilename = computed<string>(() => {
  const periodPart = tabMode.value === 'weekly' ? activeWeek.value.label : activeMonth.value;
  const personPart = personFilter.value
    ? `_${(personFilter.value === 'U-ME' ? '仅我自己' : store.getPerson(personFilter.value).name).replace(/[\\/:*?"<>|]/g, '_')}`
    : '';
  return `PMBook_${periodPart}${personPart}_工时明细.csv`;
});

function saveReport(): void {
  const title = tabMode.value === 'weekly' ? `周报 ${activeWeek.value.label}` : `月报 ${activeMonth.value}`;
  const entries = periodLogs.value.map((log) => {
    const meeting = hasMeetingInfo(log) ? resolveMeetingWorklog(log, store.meetings) : null;
    return {
      worklogId: log.id,
      ...(log.meetingId ? { meetingId: log.meetingId } : {}),
      ...(meeting ? { meetingTitle: meeting.title } : {}),
      ...(log.meetingOccurrenceDate ? { meetingOccurrenceDate: log.meetingOccurrenceDate } : {}),
      ...(meeting?.dateLabel === '场次' && meeting.date ? { meetingActualDate: meeting.date } : {}),
      date: log.date,
      personId: log.personId,
      personName: store.getPerson(log.personId).name,
      projectId: log.projectId,
      projectName: log.projectId ? store.getProject(log.projectId)?.name ?? log.projectId : '跨项目日常',
      itemId: log.itemId,
      ...(log.itemTitle ? { itemTitle: log.itemTitle } : {}),
      hours: log.hours,
      ...(log.workCategory ? { workCategory: log.workCategory } : {}),
      ...(log.entryType ? { entryType: log.entryType } : {}),
      note: log.note,
    };
  });
  const report = store.createReport({
    title,
    kind: tabMode.value,
    projectId: projectFilter.value,
    contentText: markdownDraft.value,
    source: {
      period: title,
      markdown: markdownDraft.value,
      summary: `实际工时 ${totalHours.value.toFixed(1)}h；计划/预填工时 ${plannedMarkedHours.value.toFixed(1)}h。`,
      totalHours: totalHours.value,
      totalDays: store.hoursToManDays(totalHours.value),
      hoursPerDay: store.hoursPerDay,
      entries,
      referenceIds: {
        projectIds: [...new Set(entries.map((entry) => entry.projectId).filter(Boolean))],
        personIds: [...new Set(entries.map((entry) => entry.personId).filter(Boolean))],
        itemIds: [...new Set([...entries.map((entry) => entry.itemId), ...(includeCurrentSnapshot.value ? currentBlockedItems.value.map((item) => item.id) : [])].filter(Boolean))],
        milestoneIds: periodMilestones.value.map((milestone) => milestone.id),
        riskIds: includeCurrentSnapshot.value ? currentOpenRisks.value.map((risk) => risk.id) : [],
      },
    },
  });
  if (report) emit('created', report.id);
}
</script>

<template>
  <div>
    <div class="view-header">
      <div>
        <div class="view-title-row">
          <h1 class="view-title">周期统计预览</h1>
          <span class="pill ok">同源 SQLite 实时生成</span>
        </div>
        <p class="view-subtitle">
          按周期查看工作流水、里程碑与风险，可选择将预览保存为可继续编辑的报告。
        </p>
      </div>
      <div class="view-toolbar">
        <div class="seg-group">
          <button type="button" class="seg-btn" :class="{ active: tabMode === 'weekly' }" @click="tabMode = 'weekly'">周报生成</button>
          <button type="button" class="seg-btn" :class="{ active: tabMode === 'monthly' }" @click="tabMode = 'monthly'">月报生成</button>
        </div>
      </div>
    </div>

    <!-- Live Weekly / Monthly Report Generator -->
    <div class="panel-card">
      <div class="panel-head">
        <div class="stats-controls-group">
          <select v-model="projectFilter" class="mini-select" aria-label="汇报项目范围">
            <option value="">全部项目汇总</option>
            <option v-for="p in store.projects" :key="p.id" :value="p.id">{{ p.name }}</option>
          </select>
          <select v-model="personFilter" class="mini-select" aria-label="汇报成员范围">
            <option value="">全部成员</option>
            <option value="U-ME">
              {{ store.getPerson('U-ME').name !== '我自己' ? `仅我自己 (${store.getPerson('U-ME').name})` : '仅我自己' }}
            </option>
            <option v-for="p in otherPeople" :key="p.id" :value="p.id">
              {{ p.name }}{{ p.archived ? ' (已停用)' : '' }}
            </option>
          </select>
          <input
            v-if="tabMode === 'weekly'"
            v-model="weekRefDate"
            type="date"
            class="mini-input mono"
            title="选择所在周任意一天"
          />
          <input
            v-else
            v-model="selectedMonth"
            type="month"
            class="mini-input mono"
          />
          <span class="mono stats-range-label">
            {{ tabMode === 'weekly' ? `${activeWeek.start} ~ ${activeWeek.end}` : `${activeMonth} 全月` }}
          </span>
          <span class="pill" :class="isCurrentPeriod ? 'accent' : 'slate'">
            {{ isCurrentPeriod ? '当前周期' : '历史周期' }}
          </span>
        </div>

        <div class="stats-actions-group">
          <button type="button" class="btn-secondary" @click="copyMarkdown(markdownDraft)">
            <Copy :size="13" />
            <span>复制 Markdown</span>
          </button>
          <button
            type="button"
            class="btn-secondary"
            @click="downloadCsv(periodLogs, csvFilename)"
          >
            <Download :size="13" />
            <span>导出 Excel CSV</span>
          </button>
          <button type="button" class="btn-primary" @click="saveReport">
            <FilePlus2 :size="13" />
            <span>保存为可编辑报告</span>
          </button>
        </div>
      </div>
      <div class="stats-snapshot-bar">
        <label class="stats-snapshot-label">
          <input v-model="includeCurrentSnapshot" type="checkbox" />
          <span>附加截至今日 ({{ today }}) 的当前实时阻塞与开放风险</span>
        </label>
        <span class="stats-hint-sm">
          {{
            isCurrentPeriod
              ? '一、二节反映本周期事实；第三节为截至今日实时状态快照'
              : '历史周期默认仅基于当时工时与里程碑事实生成，不混入当前状态'
          }}
        </span>
      </div>
    </div>

    <div class="metric-strip">
      <div class="metric-tile">
        <div class="metric-label"><span>本周期实际记录</span></div>
        <div class="metric-value">{{ actualPeriodLogs.length }} 条</div>
        <div class="metric-sub">
          <template v-if="actualPeriodLogs.length === 0">
            {{ plannedPeriodLogs.length > 0 ? `暂无实际记录 · 另含 ${plannedPeriodLogs.length} 条计划/预填` : '暂无实际工时记录' }}
          </template>
          <template v-else>
            {{ pendingCount > 0 ? `含 ${pendingCount} 条待补工时` : '实际工时均已填写' }}{{ plannedPeriodLogs.length > 0 ? ` · 另含 ${plannedPeriodLogs.length} 条计划/预填` : '' }}
          </template>
        </div>
      </div>
      <div class="metric-tile">
        <div class="metric-label">
          <span>实际已投入工时（整周期）</span>
          <span v-if="futureDateHours > 0" class="pill violet pill-xs">含未来实际</span>
          <span v-if="plannedMarkedHours > 0" class="pill warn pill-xs">
            另含计划/预填 {{ plannedMarkedHours.toFixed(1) }}h
          </span>
        </div>
        <div class="metric-value">{{ totalHours.toFixed(1) }}h</div>
        <div class="metric-sub">
          {{ store.hoursToManDays(totalHours).toFixed(2) }} 人天（按 {{ store.hoursPerDay }}h/天）
          <template v-if="futureDateHours > 0">
            · 实际按日期：截至今日 {{ upToTodayHours.toFixed(1) }}h + 未来日期 {{ futureDateHours.toFixed(1) }}h
          </template>
          <template v-if="plannedMarkedHours > 0">
            · 另含计划/预填 {{ plannedMarkedHours.toFixed(1) }}h（不计入实际）
          </template>
        </div>
      </div>
      <div class="metric-tile">
        <div class="metric-label"><span>周期里程碑</span></div>
        <div class="metric-value">{{ periodMilestones.length }}</div>
        <div class="metric-sub">自动附带编号与状态</div>
      </div>
      <div class="metric-tile">
        <div class="metric-label">
          <span>当前实时阻塞/风险</span>
          <span class="pill pill-xs" :class="includeCurrentSnapshot ? 'accent' : 'slate'">
            {{ includeCurrentSnapshot ? '已附入正文' : '未附入' }}
          </span>
        </div>
        <div class="metric-value">{{ currentBlockedItems.length + currentOpenRisks.length }}</div>
        <div class="metric-sub">
          截至 {{ today }} · 阻塞/待反馈 {{ currentBlockedItems.length }} · 风险 {{ currentOpenRisks.length }}
        </div>
      </div>
    </div>

    <div class="panel-card">
      <div class="panel-head">
        <div class="panel-title">合同内外与功能模块投入汇总（去重口径）</div>
        <div class="stats-actions-group">
          <span class="pill ok tabular">
            合同内 {{ periodRollup.inContractHours.toFixed(1) }}h ({{ store.hoursToManDays(periodRollup.inContractHours).toFixed(2) }} 人天)
          </span>
          <span class="pill warn tabular">
            合同外 {{ periodRollup.outContractHours.toFixed(1) }}h ({{ store.hoursToManDays(periodRollup.outContractHours).toFixed(2) }} 人天)
          </span>
          <span class="pill slate tabular">
            未关联模块 {{ periodRollup.unassignedModuleHours.toFixed(1) }}h ({{ store.hoursToManDays(periodRollup.unassignedModuleHours).toFixed(2) }} 人天)
          </span>
        </div>
      </div>
      <div v-if="periodModuleSummaries.length > 0" class="panel-body padded stats-module-chips">
        <span
          v-for="m in periodModuleSummaries"
          :key="m.moduleId"
          class="pill slate tabular pill-module-summary"
        >
          {{ m.contractName }} · {{ m.label }}（{{ m.scope === 'in' ? '合同内' : '合同外' }}）：{{ m.cumulativeHours.toFixed(1) }}h
        </span>
      </div>
    </div>

    <div class="panel-card">
      <div class="panel-head">
        <div class="panel-title">汇报正文预览（Markdown）</div>
        <span class="stats-hint-sm">可直接粘贴至飞书 / 钉钉 / 企业微信 / 邮件</span>
      </div>
      <pre class="report-paper">{{ markdownDraft }}</pre>
    </div>
  </div>
</template>

<style scoped>
.stats-controls-group {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.stats-actions-group {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}

.stats-range-label {
  font-size: 11.5px;
  color: var(--text-muted);
}

.stats-snapshot-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
  padding: 8px 13px;
  background: var(--bg-surface);
}

.stats-snapshot-label {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  color: var(--text-secondary);
  cursor: pointer;
}

.stats-hint-sm {
  font-size: 11px;
  color: var(--text-muted);
}

.pill-xs {
  font-size: 10px;
}

.stats-module-chips {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.pill-module-summary {
  font-size: 11px;
}

.report-paper {
  margin: 0;
  padding: 16px 18px;
  font-family: var(--font-mono);
  font-size: 12px;
  line-height: 1.7;
  white-space: pre-wrap;
  word-break: break-word;
  color: var(--text-primary);
  background: var(--bg-surface);
}
</style>
