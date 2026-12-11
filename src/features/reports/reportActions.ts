import type { Ref } from 'vue';
import type { FreeNote, NotificationLevel, Person, Project, ReportSnapshot, ReportSnapshotEntry, ReportSnapshotReferences, Worklog } from '@/types/pmbook';
import { getWeekRange } from '@core/week';
import { isPlannedWorklog } from '@core/itemActivity';
import { deriveReportSourceProject, reportKindLabels, reportTextToHtml, type ReportKind } from '@core/reports';

type SnapshotOverride = {
  markdown?: string;
  summary?: string;
  periodLabel?: string;
  personId?: string | null;
  itemIds?: string[];
  milestoneIds?: string[];
  riskIds?: string[];
};

type Dependencies = {
  reportSnapshots: Ref<ReportSnapshot[]>;
  worklogs: Ref<Worklog[]>;
  hoursPerDay: Ref<number>;
  ensureWorkspaceWritable: () => boolean;
  getCurrentWeekWorklogs: (projectId: string | null, refDate: string) => Worklog[];
  getProject: (id: string | null | undefined) => Project | null;
  getPerson: (id: string) => Person;
  hoursToManDays: (hours: number) => number;
  todayStr: () => string;
  persist: () => void;
  pushToast: (message: string, level?: NotificationLevel) => void;
  registerTemporaryMentions: (text: string) => void;
  noteMentionText: (html: string) => string;
};

/** Report actions operate on the existing Store refs and persistence gates. */
export function createReportActions(deps: Dependencies) {
  const { reportSnapshots, worklogs, hoursPerDay, ensureWorkspaceWritable, getCurrentWeekWorklogs,
    getProject, getPerson, hoursToManDays, todayStr, persist, pushToast, registerTemporaryMentions, noteMentionText } = deps;

  function snapshotEntries(logs: Worklog[]): ReportSnapshotEntry[] {
    return logs.map((log) => ({
      date: log.date,
      personId: log.personId,
      personName: getPerson(log.personId).name,
      projectId: log.projectId,
      projectName: log.projectId ? getProject(log.projectId)?.name ?? log.projectId : '日常跨项目协调',
      itemId: log.itemId,
      ...(log.itemTitle ? { itemTitle: log.itemTitle } : {}),
      hours: log.hours,
      ...(log.workCategory ? { workCategory: log.workCategory } : {}),
      ...(log.entryType ? { entryType: log.entryType } : {}),
      note: log.note,
    }));
  }

  function snapshotReferences(entries: ReportSnapshotEntry[], projectId: string | null, override?: SnapshotOverride): ReportSnapshotReferences {
    return {
      projectIds: [...new Set([projectId, ...entries.map((entry) => entry.projectId)].filter((value): value is string => Boolean(value)))],
      personIds: [...new Set([override?.personId, ...entries.map((entry) => entry.personId)].filter((value): value is string => Boolean(value)))],
      itemIds: [...new Set([...entries.map((entry) => entry.itemId), ...(override?.itemIds ?? [])].filter(Boolean))],
      ...(override?.milestoneIds?.length ? { milestoneIds: [...new Set(override.milestoneIds)] } : {}),
      ...(override?.riskIds?.length ? { riskIds: [...new Set(override.riskIds)] } : {}),
    };
  }

  function freezeWeeklySnapshot(
    projectId: string | null = null,
    refDate: string = todayStr(),
    override?: {
      markdown?: string;
      summary?: string;
      periodLabel?: string;
      personId?: string | null;
      itemIds?: string[];
      milestoneIds?: string[];
      riskIds?: string[];
    }
  ): void {
    if (!ensureWorkspaceWritable()) return;
    const week = getWeekRange(refDate);
    const weekLogs = getCurrentWeekWorklogs(projectId, refDate).filter(
      (l) => !override?.personId || l.personId === override.personId
    );
    const sumH = Number(
      weekLogs
        .filter((l) => !isPlannedWorklog(l))
        .reduce((s, l) => s + (l.hours ?? 0), 0)
        .toFixed(1)
    );
    const days = hoursToManDays(sumH);
    const projName = projectId ? getProject(projectId)?.name : null;
    const scopePrefix = projName ? `[${projName}] ` : '';

    const entries = snapshotEntries(weekLogs);
    const referenceIds = snapshotReferences(entries, projectId, override);

    const defaultMd = [
      `# ${scopePrefix}周报快照 ${week.label}`,
      `- 统计周期：${week.start} ~ ${week.end}`,
      `- 已登记工时：${sumH.toFixed(1)}h（${days.toFixed(2)} 人天，按 ${hoursPerDay.value}h/人天折算）`,
      `- 记录条数：${weekLogs.length} 条`,
      '',
      '## 工作明细与来源',
      ...(entries.length
        ? entries.map((e) => {
            const hrs = e.hours !== null ? `${e.hours.toFixed(1)}h` : '待补工时';
            const ref = e.itemId ? ` [${e.itemId}]` : e.itemTitle ? ` [已删除事项·${e.itemTitle}]` : '';
            return `- [${e.date}] ${e.personName} · ${e.projectName}${ref}（${hrs}）：${e.note}`;
          })
        : ['- 该周期暂无已登记记录']),
    ].join('\n');

    reportSnapshots.value.unshift({
      id: `SNAP-W-${week.start}-${Date.now().toString(36).slice(-4)}`,
      kind: 'weekly',
      period: override?.periodLabel || `${scopePrefix}${week.label}`,
      createdAt: `${todayStr()} ${new Date().toTimeString().slice(0, 5)}`,
      totalHours: sumH,
      totalDays: days,
      hoursPerDay: hoursPerDay.value,
      summary:
        override?.summary ||
        (weekLogs.length
          ? `按周期（${week.start} 至 ${week.end}）统计 ${weekLogs.length} 条记录，已登记 ${sumH.toFixed(1)}h（${days.toFixed(2)} 人天）。`
          : `周期（${week.start} 至 ${week.end}）暂无已填报工作记录。`),
      markdown: override?.markdown || defaultMd,
      entries,
      referenceIds,
      reportSourceProjectId: deriveReportSourceProject({ entries, referenceIds }),
    });
    persist();
    pushToast(`已冻结 ${week.label} 完整周报快照（${sumH.toFixed(1)}h）`, 'success');
  }


  function freezeMonthlySnapshot(
    yearMonth: string,
    projectId: string | null = null,
    override?: {
      markdown?: string;
      summary?: string;
      periodLabel?: string;
      personId?: string | null;
      itemIds?: string[];
      milestoneIds?: string[];
      riskIds?: string[];
    }
  ): void {
    if (!ensureWorkspaceWritable()) return;
    const monthLogs = worklogs.value.filter(
      (wl) =>
        (wl.date ?? '').startsWith(yearMonth) &&
        (!projectId || wl.projectId === projectId) &&
        (!override?.personId || wl.personId === override.personId)
    );
    const totalHours = monthLogs
      .filter((l) => !isPlannedWorklog(l))
      .reduce((s, l) => s + (l.hours ?? 0), 0);
    const totalDays = hoursToManDays(totalHours);
    const proj = getProject(projectId);
    const scopeName = proj ? proj.name : '全部项目';
    const entries = snapshotEntries(monthLogs);
    const referenceIds = snapshotReferences(entries, projectId, override);
    const defaultMd = [
      `# 月度工作汇报快照 (${yearMonth} · ${scopeName})`,
      `- 统计区间：${yearMonth} 全月`,
      `- 有效记录：${monthLogs.length} 条 · 已登记工时 ${totalHours.toFixed(1)}h（${totalDays.toFixed(2)} 人天，按 ${hoursPerDay.value}h/人天）`,
      '',
      '## 月度推进明细',
      ...entries.map((wl) => {
        const hrsText = wl.hours !== null ? `${wl.hours.toFixed(1)}h` : '待补工时';
        return `- [${wl.date}] ${wl.personName} · ${wl.projectName}${wl.itemId ? ` [${wl.itemId}]` : ''}（${hrsText}）：${wl.note}`;
      }),
    ].join('\n');
    const now = new Date();
    const snap: ReportSnapshot = {
      id: `SNAP-M-${yearMonth}-${Date.now().toString(36).slice(-4)}`,
      kind: 'monthly',
      period: override?.periodLabel || `${yearMonth} 月报${proj ? ` · ${proj.name}` : ''}`,
      createdAt: `${todayStr()} ${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`,
      totalHours,
      totalDays,
      hoursPerDay: hoursPerDay.value,
      summary:
        override?.summary ||
        `${scopeName} ${yearMonth} 共登记 ${monthLogs.length} 条记录，累计 ${totalHours.toFixed(1)}h（${totalDays.toFixed(2)} 人天）。`,
      markdown: override?.markdown || defaultMd,
      entries,
      referenceIds,
      reportSourceProjectId: deriveReportSourceProject({ entries, referenceIds }),
    };
    reportSnapshots.value.unshift(snap);
    persist();
    pushToast(`已冻结 ${yearMonth} 月报快照`, 'success');
  }


  function createReport(input: {
    kind?: ReportKind; title?: string; projectId?: string; contentText?: string; contentHtml?: string;
    preserveSourceProject?: boolean;
    source?: Pick<ReportSnapshot, 'markdown' | 'entries' | 'referenceIds' | 'reportSourceProjectId' | 'totalHours' | 'totalDays' | 'hoursPerDay' | 'summary' | 'period'>;
  } = {}): ReportSnapshot | null {
    if (!ensureWorkspaceWritable()) return null;
    const kind = input.kind ?? 'weekly';
    const stamp = new Date().toISOString();
    const title = input.title ?? `未命名${reportKindLabels[kind]}`;
    const report: ReportSnapshot = {
      id: `REPORT-${globalThis.crypto?.randomUUID?.() ?? `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`}`,
      period: input.source?.period ?? title,
      createdAt: stamp,
      totalHours: input.source?.totalHours ?? 0,
      totalDays: input.source?.totalDays ?? 0,
      summary: input.source?.summary ?? '',
      ...(input.source?.markdown !== undefined ? { markdown: input.source.markdown } : {}),
      ...(input.source?.entries ? { entries: input.source.entries } : {}),
      ...(input.source?.referenceIds ? { referenceIds: input.source.referenceIds } : {}),
      ...(input.source?.hoursPerDay ? { hoursPerDay: input.source.hoursPerDay } : {}),
      reportKind: kind,
      reportTitle: title,
      ...(input.preserveSourceProject
        ? { reportSourceProjectId: input.source?.reportSourceProjectId ?? deriveReportSourceProject(input.source ?? {}) }
        : { reportProjectId: input.projectId ?? '' }),
      reportTags: [],
      reportContentHtml: input.contentHtml ?? reportTextToHtml(input.contentText ?? ''),
      reportPinned: false,
      reportUpdatedAt: stamp,
      isFreeReport: true,
    };
    reportSnapshots.value.unshift(report);
    if (input.contentHtml !== undefined) registerTemporaryMentions(noteMentionText(input.contentHtml));
    persist();
    return report;
  }

  function updateReport(id: string, patch: Partial<Pick<FreeNote, 'title' | 'projectId' | 'tags' | 'contentHtml' | 'pinned'>> & { kind?: ReportKind }): void {
    if (!ensureWorkspaceWritable()) return;
    const report = reportSnapshots.value.find((entry) => entry.id === id);
    if (!report) return;
    if (patch.title !== undefined) report.reportTitle = patch.title;
    if (patch.projectId !== undefined) report.reportProjectId = patch.projectId;
    if (patch.tags !== undefined) report.reportTags = patch.tags;
    if (patch.contentHtml !== undefined) {
      report.reportContentHtml = patch.contentHtml;
      registerTemporaryMentions(noteMentionText(patch.contentHtml));
    }
    if (patch.pinned !== undefined) report.reportPinned = patch.pinned;
    if (patch.kind !== undefined) report.reportKind = patch.kind;
    report.reportUpdatedAt = new Date().toISOString();
    persist();
  }

  function deleteReport(id: string): void {
    if (!ensureWorkspaceWritable()) return;
    const report = reportSnapshots.value.find((entry) => entry.id === id);
    if (!report || !report.isFreeReport) return;
    reportSnapshots.value = reportSnapshots.value.filter((entry) => entry.id !== id);
    persist();
  }

  return { freezeWeeklySnapshot, freezeMonthlySnapshot, createReport, updateReport, deleteReport };
}
