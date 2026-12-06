<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { Copy, Download, Lock } from 'lucide-vue-next';
import { usePmBookStore } from '@/stores/pmbook';
import { getWeekRange, isDateInWeek } from '@/utils/week';
import type { ReportSnapshotEntry, Worklog } from '@/types/pmbook';

type TabMode = 'weekly' | 'monthly' | 'snapshots';

const store = usePmBookStore();
const today = computed(() => store.currentDate);

const tabMode = ref<TabMode>('weekly');
const projectFilter = ref<string>(store.scopedProject?.id ?? '');
const personFilter = ref<string>('');
const weekRefDate = ref<string>(today.value);
const selectedMonth = ref<string>(today.value.slice(0, 7));
const expandedIds = ref<string[]>([]);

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
    if (mode === 'snapshots') return;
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
      return wl.date.startsWith(activeMonth.value);
    })
    .sort((a, b) => b.date.localeCompare(a.date));
});

const totalHours = computed(() => periodLogs.value.reduce((s, l) => s + (l.hours ?? 0), 0));
const pendingCount = computed(() => periodLogs.value.filter((l) => l.hours === null).length);
// Mutually exclusive date partition: upToTodayHours + futureDateHours === totalHours
const upToTodayHours = computed(() =>
  periodLogs.value.filter((l) => l.date <= today.value).reduce((s, l) => s + (l.hours ?? 0), 0)
);
const futureDateHours = computed(() =>
  periodLogs.value.filter((l) => l.date > today.value).reduce((s, l) => s + (l.hours ?? 0), 0)
);
// Orthogonal entryType breakdown (separate from date partition so totals never double-count)
const plannedMarkedHours = computed(() =>
  periodLogs.value
    .filter((l) => l.entryType === 'planned' || l.entryType === 'prefill')
    .reduce((s, l) => s + (l.hours ?? 0), 0)
);

const categoryBreakdown = computed(() => {
  const map = new Map<string, number>();
  for (const wl of periodLogs.value) {
    if (!wl.hours || wl.hours <= 0) continue;
    const cat = wl.workCategory?.trim() || '未分类';
    map.set(cat, (map.get(cat) ?? 0) + wl.hours);
  }
  return [...map.entries()].sort((a, b) => b[1] - a[1]);
});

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
    if (w.status !== '已阻塞' && w.status !== '待反馈') return false;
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
      ? `；按日期拆分：截至今日 ${upToTodayHours.value.toFixed(1)}h + 未来日期 ${futureDateHours.value.toFixed(1)}h`
      : '';
  const plannedTagNote =
    plannedMarkedHours.value > 0
      ? `；按性质另注：其中标注为计划/预填 ${plannedMarkedHours.value.toFixed(1)}h`
      : '';
  const lines: string[] = [
    title,
    `- 统计区间：${rangeStr}（整个周期范围${dateSplitNote}${plannedTagNote}）`,
    `- 人员范围：${selectedPersonLabel.value}（基于已登记记录；工时严格按每条记录归属项目统计，不重复累计）`,
    `- 工时投入：共 ${periodLogs.value.length} 条记录，已登记 **${totalHours.value.toFixed(1)}h**（${store.hoursToManDays(totalHours.value).toFixed(2)} 人天，按 ${store.hoursPerDay}h/人天折算）${pendingCount.value > 0 ? `，另有 ${pendingCount.value} 条待补工时` : ''}`,
    ...(categoryBreakdown.value.length > 0
      ? [
          `- 工作类别分布：${categoryBreakdown.value
            .map(([cat, h]) => `${cat} ${h.toFixed(1)}h`)
            .join(' · ')}`,
        ]
      : []),
    '',
    '## 一、重点推进与工时明细（带出处）',
  ];

  if (periodLogs.value.length === 0) {
    lines.push('- 本周期暂无已登记工作流水。');
  } else {
    for (const wl of periodLogs.value) {
      const pName = wl.projectId ? store.getProject(wl.projectId)?.name ?? wl.projectId : '跨项目日常';
      const person = store.getPerson(wl.personId).name;
      const itemTag = wl.itemId ? ` [${wl.itemId}]` : '';
      const catTag = wl.workCategory ? ` [${wl.workCategory}]` : '';
      const typeLabel = entryTypeLabel(wl.entryType);
      const typeTag = typeLabel ? `(${typeLabel})` : wl.date > today.value ? '(未来日期)' : '';
      const hStr = wl.hours !== null ? `${wl.hours.toFixed(1)}h` : '待补';
      lines.push(`- [${wl.date}]${typeTag} ${person} · ${pName}${itemTag}${catTag}（${hStr}）：${wl.note}`);
    }
  }

  lines.push('', '## 二、本周期里程碑节点');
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
      `## 三、截至今日 (${today.value}) 的当前阻塞事项与开放风险（实时状态快照，非历史周期回溯）`
    );
    if (currentBlockedItems.value.length === 0 && currentOpenRisks.value.length === 0) {
      lines.push('- 当前暂无阻塞事项或开放风险。');
    } else {
      for (const w of currentBlockedItems.value) {
        const crossTag = projectFilter.value && w.projectId !== projectFilter.value ? ' [跨项目关联]' : '';
        lines.push(`- [${w.id}] (${w.status})${crossTag} ${w.title} · 负责人：${store.getPerson(w.ownerId).name}`);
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
  const header = ['日期', '执行人', '项目', '关联事项', '工作类别', '记录性质', '工时(h)', `折算人天(${hpd}h/天)`, '工作内容说明'];
  const rows = entries.map((e) => {
    const frozenProj = 'projectName' in e && typeof e.projectName === 'string' && e.projectName ? e.projectName : null;
    const frozenPerson = 'personName' in e && typeof e.personName === 'string' && e.personName ? e.personName : null;
    const pName = frozenProj ?? (e.projectId ? store.getProject(e.projectId)?.name ?? e.projectId : '日常跨项目协调');
    const personName = frozenPerson ?? store.getPerson(e.personId).name;
    const hrs = e.hours !== null ? e.hours.toFixed(1) : '';
    const days = e.hours !== null ? (e.hours / hpd).toFixed(2) : '';
    const cat = e.workCategory?.trim() ? e.workCategory.trim() : '未分类';
    const eType = entryTypeLabel(e.entryType);
    return [e.date, personName, pName, e.itemId || '', cat, eType, hrs, days, e.note].map(esc).join(',');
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

function freezeCurrent(): void {
  const pid = projectFilter.value || null;
  const uid = personFilter.value || null;
  const projName = pid ? store.getProject(pid)?.name ?? pid : null;
  const scopeName = projName || '全部项目';
  const personTag = uid ? ` · ${selectedPersonLabel.value}` : '';
  const manDays = store.hoursToManDays(totalHours.value).toFixed(2);

  if (tabMode.value === 'weekly') {
    const refDate = weekRefDate.value || today.value;
    const scopePrefix = projName ? `[${projName}] ` : '';
    const periodLabel = `${scopePrefix}${activeWeek.value.label}${personTag}`;
    const summary =
      periodLogs.value.length > 0
        ? `按周期（${activeWeek.value.start} 至 ${activeWeek.value.end}${personTag}）统计 ${periodLogs.value.length} 条记录，已登记 ${totalHours.value.toFixed(1)}h（${manDays} 人天），里程碑 ${periodMilestones.value.length} 项。`
        : `周期（${activeWeek.value.start} 至 ${activeWeek.value.end}${personTag}）暂无已填报工作记录。`;
    store.freezeWeeklySnapshot(pid, refDate, {
      markdown: markdownDraft.value,
      periodLabel,
      summary,
      personId: uid,
      itemIds: includeCurrentSnapshot.value ? currentBlockedItems.value.map((w) => w.id) : [],
      milestoneIds: periodMilestones.value.map((m) => m.id),
      riskIds: includeCurrentSnapshot.value ? currentOpenRisks.value.map((r) => r.id) : [],
    });
  } else {
    const month = activeMonth.value;
    const periodLabel = `${month} 月报${projName ? ` · ${projName}` : ''}${personTag}`;
    const summary =
      periodLogs.value.length > 0
        ? `${scopeName}${personTag} ${month} 共登记 ${periodLogs.value.length} 条记录，累计 ${totalHours.value.toFixed(1)}h（${manDays} 人天），里程碑 ${periodMilestones.value.length} 项。`
        : `${scopeName}${personTag} ${month} 暂无已填报工作记录。`;
    store.freezeMonthlySnapshot(month, pid, {
      markdown: markdownDraft.value,
      periodLabel,
      summary,
      personId: uid,
      itemIds: includeCurrentSnapshot.value ? currentBlockedItems.value.map((w) => w.id) : [],
      milestoneIds: periodMilestones.value.map((m) => m.id),
      riskIds: includeCurrentSnapshot.value ? currentOpenRisks.value.map((r) => r.id) : [],
    });
  }
}

function toggleSnap(id: string): void {
  const idx = expandedIds.value.indexOf(id);
  if (idx >= 0) expandedIds.value.splice(idx, 1);
  else expandedIds.value.push(id);
}
</script>

<template>
  <div>
    <div class="view-header">
      <div>
        <div class="view-title-row">
          <h1 class="view-title">周报与月报中心</h1>
          <span class="pill ok">同源 SQLite 实时生成</span>
        </div>
        <p class="view-subtitle">
          统一聚合工作流水、里程碑与开放风险生成带出处汇报草稿，支持导出 Excel 兼容 CSV 及永久冻结历史快照。
        </p>
      </div>
      <div class="view-toolbar">
        <div class="seg-group">
          <button type="button" class="seg-btn" :class="{ active: tabMode === 'weekly' }" @click="tabMode = 'weekly'">周报生成</button>
          <button type="button" class="seg-btn" :class="{ active: tabMode === 'monthly' }" @click="tabMode = 'monthly'">月报生成</button>
          <button type="button" class="seg-btn" :class="{ active: tabMode === 'snapshots' }" @click="tabMode = 'snapshots'">
            冻结快照 ({{ store.reportSnapshots.length }})
          </button>
        </div>
      </div>
    </div>

    <!-- Live Weekly / Monthly Report Generator -->
    <template v-if="tabMode !== 'snapshots'">
      <div class="panel-card">
        <div class="panel-head" style="flex-wrap: wrap">
          <div style="display: flex; align-items: center; gap: 8px; flex-wrap: wrap">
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
            <span class="mono" style="font-size: 11.5px; color: var(--text-muted)">
              {{ tabMode === 'weekly' ? `${activeWeek.start} ~ ${activeWeek.end}` : `${activeMonth} 全月` }}
            </span>
            <span class="pill" :class="isCurrentPeriod ? 'accent' : 'slate'">
              {{ isCurrentPeriod ? '当前周期' : '历史周期' }}
            </span>
          </div>

          <div style="display: flex; align-items: center; gap: 6px; flex-wrap: wrap">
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
            <button type="button" class="btn-primary" @click="freezeCurrent">
              <Lock :size="13" />
              <span>{{ tabMode === 'weekly' ? (isCurrentPeriod ? '冻结本周报快照' : '冻结所选周快照') : (isCurrentPeriod ? '冻结本月报快照' : '冻结所选月快照') }}</span>
            </button>
          </div>
        </div>
        <div
          style="
            display: flex;
            align-items: center;
            justify-content: space-between;
            gap: 10px;
            flex-wrap: wrap;
            padding: 8px 13px;
            background: var(--bg-surface);
          "
        >
          <label
            style="
              display: inline-flex;
              align-items: center;
              gap: 6px;
              font-size: 12px;
              color: var(--text-secondary);
              cursor: pointer;
            "
          >
            <input v-model="includeCurrentSnapshot" type="checkbox" />
            <span>附加截至今日 ({{ today }}) 的当前实时阻塞与开放风险</span>
          </label>
          <span style="font-size: 11px; color: var(--text-muted)">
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
          <div class="metric-label"><span>本周期记录</span></div>
          <div class="metric-value">{{ periodLogs.length }} 条</div>
          <div class="metric-sub">{{ pendingCount > 0 ? `含 ${pendingCount} 条待补工时` : '工时均已填写' }}</div>
        </div>
        <div class="metric-tile">
          <div class="metric-label">
            <span>已登记工时（整周期）</span>
            <span v-if="futureDateHours > 0" class="pill violet" style="font-size: 10px">含未来日期</span>
            <span v-else-if="plannedMarkedHours > 0" class="pill warn" style="font-size: 10px">含计划/预填</span>
          </div>
          <div class="metric-value">{{ totalHours.toFixed(1) }}h</div>
          <div class="metric-sub">
            {{ store.hoursToManDays(totalHours).toFixed(2) }} 人天（按 {{ store.hoursPerDay }}h/天）
            <template v-if="futureDateHours > 0">
              · 按日期：截至今日 {{ upToTodayHours.toFixed(1) }}h + 未来日期 {{ futureDateHours.toFixed(1) }}h
            </template>
            <template v-if="plannedMarkedHours > 0">
              · 其中标注计划/预填 {{ plannedMarkedHours.toFixed(1) }}h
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
            <span class="pill" :class="includeCurrentSnapshot ? 'accent' : 'slate'" style="font-size: 10px">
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
          <div class="panel-title">汇报正文预览（Markdown）</div>
          <span style="font-size: 11px; color: var(--text-muted)">可直接粘贴至飞书 / 钉钉 / 企业微信 / 邮件</span>
        </div>
        <pre class="report-paper">{{ markdownDraft }}</pre>
      </div>
    </template>

    <!-- Frozen Snapshots Archive -->
    <div v-else class="panel-card">
      <div class="panel-head">
        <div class="panel-title">已冻结历史快照 ({{ store.reportSnapshots.length }})</div>
      </div>
      <div class="panel-body padded" style="display: flex; flex-direction: column; gap: 10px">
        <div
          v-if="store.reportSnapshots.length === 0"
          style="text-align: center; padding: 28px 0; font-size: 12px; color: var(--text-muted)"
        >
          暂无已冻结快照，切换到「周报生成」或「月报生成」点击冻结即可永久归档。
        </div>
        <div v-for="snap in store.reportSnapshots" :key="snap.id" class="alloc-row">
          <div class="alloc-head" @click="toggleSnap(snap.id)">
            <div>
              <div style="display: flex; align-items: center; gap: 8px">
                <strong>{{ snap.period }}</strong>
                <span class="pill ok">已冻结</span>
              </div>
              <div class="mono" style="font-size: 11px; color: var(--text-muted); margin-top: 2px">
                冻结时间 {{ snap.createdAt }} · {{ snap.totalHours.toFixed(1) }}h ({{ snap.totalDays.toFixed(2) }} 人天)
              </div>
            </div>
            <div style="display: flex; align-items: center; gap: 8px" @click.stop>
              <button
                v-if="snap.markdown"
                type="button"
                class="btn-secondary"
                style="height: 25px; font-size: 11px"
                @click="copyMarkdown(snap.markdown)"
              >
                复制 Markdown
              </button>
              <button
                v-if="snap.entries && snap.entries.length"
                type="button"
                class="btn-secondary"
                style="height: 25px; font-size: 11px"
                @click="downloadCsv(snap.entries, `PMBook_${snap.id}.csv`, snap.hoursPerDay)"
              >
                导出 CSV
              </button>
            </div>
          </div>
          <div v-if="snap.referenceRemapWarning" role="alert" style="font-size: 12px; color: var(--warn); margin-top: 6px">
            编号发生重分配，冻结原文可能仍含旧编号，请核对；结构化工时明细已更新。
          </div>
          <div v-if="expandedIds.includes(snap.id)" class="alloc-detail">
            <pre v-if="snap.markdown" class="report-paper" style="padding: 8px">{{ snap.markdown }}</pre>
            <div v-else style="font-size: 12px; color: var(--text-secondary)">{{ snap.summary }}</div>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>
