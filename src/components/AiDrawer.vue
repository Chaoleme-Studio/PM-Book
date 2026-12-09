<script setup lang="ts">
import { nextTick, ref, watch } from 'vue';
import { usePmBookStore } from '@/stores/pmbook';
import { flattenHierarchyTree } from '@/utils/hierarchyRollup';
import { classifyTodoTimeBucket } from '@/utils/v2Migration';
import { splitMentionText } from '@/utils/mentions';
import { isActiveWorkItem } from '@/utils/workItemDisplay';
import type { AiCitation, MentionTodo, WorkItem } from '@/types/pmbook';

const store = usePmBookStore();
const draft = ref('');
const messagesEl = ref<HTMLElement | null>(null);

const presetPrompts = [
  { label: '合同模块与人天', prompt: '盘点合同功能模块清单、各模块投入工时及合同内外人天统计' },
  { label: '未处理历史 @待办', prompt: '目前谁还有哪些未处理的 @待办？' },
  { label: '截止与超期事项', prompt: '查询已超期或临近截止日期的多级需求与任务' },
  { label: '查14天停滞事项', prompt: '目前有哪些超过14天停滞未推进的事项？' },
  { label: '查已搁置/终止脉络', prompt: '领导提过但搁置或已终止的历史想法有哪些？' },
  { label: '全局项目与工时盘点', prompt: '汇总当前所有项目、工时与失联资料概况' },
];

watch(
  () => store.aiHistory.length,
  async () => {
    await nextTick();
    if (messagesEl.value) {
      messagesEl.value.scrollTop = messagesEl.value.scrollHeight;
    }
  }
);

watch(
  () => store.aiOpen,
  async (open) => {
    if (open) {
      await nextTick();
      if (messagesEl.value) {
        messagesEl.value.scrollTop = messagesEl.value.scrollHeight;
      }
    }
  }
);

function buildItemPathLabel(item: WorkItem, itemById: ReadonlyMap<string, WorkItem>): string {
  const names: string[] = [];
  const seen = new Set<string>();
  let cur: WorkItem | undefined = item;
  while (cur && !seen.has(cur.id)) {
    seen.add(cur.id);
    names.unshift(cur.title);
    cur = cur.parentId ? itemById.get(cur.parentId) : undefined;
  }
  return names.join(' › ');
}

function dedupeCites(cites: AiCitation[], limit = 10): AiCitation[] {
  const seen = new Set<string>();
  const out: AiCitation[] = [];
  for (const c of cites) {
    const key = `${c.type}:${c.id}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(c);
    if (out.length >= limit) break;
  }
  return out;
}

function answerContractModulesAndManDays(q: string): { text: string; cites: AiCitation[] } {
  const rollup = store.workspaceRollup;
  const totalDays = store.hoursToManDays(rollup.totalHours);
  const inDays = store.hoursToManDays(rollup.inContractHours);
  const outDays = store.hoursToManDays(rollup.outContractHours);
  const unassignedDays = store.hoursToManDays(rollup.unassignedModuleHours);

  const lines: string[] = [
    `【合同与功能模块人天统计】（按 ${store.hoursPerDay}h/人天折算）：`,
    `• 全部已登记工时：${rollup.totalHours.toFixed(1)}h（${totalDays.toFixed(2)} 人天）`,
    `• 合同内工作：${rollup.inContractHours.toFixed(1)}h（${inDays.toFixed(2)} 人天）`,
    `• 合同外工作：${rollup.outContractHours.toFixed(1)}h（${outDays.toFixed(2)} 人天）`,
    `• 未关联合同模块的工作：${rollup.unassignedModuleHours.toFixed(1)}h（${unassignedDays.toFixed(2)} 人天）`,
  ];

  const matchedContracts = store.contracts.filter((c) => {
    const projName = store.getProject(c.projectId)?.name ?? '';
    return q.includes(c.name) || q.includes(c.code) || (projName && q.includes(projName));
  });
  const targetContracts = matchedContracts.length > 0 ? matchedContracts : store.contracts;

  if (targetContracts.length === 0) {
    lines.push('\n当前暂未录入合同台账与功能模块，可在「合同付款」模块新增合同并维护功能模块树。');
  } else {
    lines.push(`\n【合同功能模块清单（共 ${targetContracts.length} 份合同）】：`);
    for (const ct of targetContracts) {
      const cStat = rollup.byContractId.get(ct.id) ?? { totalHours: 0, unassignedToModuleHours: 0 };
      const projName = store.getProject(ct.projectId)?.name || '未关联项目';
      lines.push(
        `▸ ${ct.name}（${ct.code} · ${projName}）：累计 ${cStat.totalHours.toFixed(1)}h / ${store.hoursToManDays(cStat.totalHours).toFixed(2)} 人天` +
          (cStat.unassignedToModuleHours > 0
            ? `（其中未归口模块 ${cStat.unassignedToModuleHours.toFixed(1)}h）`
            : '')
      );
      const mods = ct.modules ?? [];
      if (mods.length === 0) {
        lines.push('  （该合同尚未拆分功能模块）');
      } else {
        const flat = flattenHierarchyTree(mods, (m) => m.name);
        for (const { node, depth } of flat) {
          const bucket = rollup.byModuleId.get(node.id);
          const cumH = bucket?.cumulativeHours ?? 0;
          const cumDays = store.hoursToManDays(cumH);
          const indent = '  '.repeat(depth + 1);
          const codePart = node.code ? `${node.code} ` : '';
          const scopeTag = node.scope === 'out' ? '合同外' : '合同内';
          const descSuffix =
            bucket && bucket.descendantHours > 0 ? `，含下级 ${bucket.descendantHours.toFixed(1)}h` : '';
          lines.push(
            `${indent}• ${codePart}${node.name} [${scopeTag}]：${cumH.toFixed(1)}h（${cumDays.toFixed(2)} 人天${descSuffix}）`
          );
        }
      }
    }
  }

  const modItemCites: AiCitation[] = [];
  for (const w of store.workItems) {
    if (w.contractModuleId || (!w.contractModuleId && q.includes('未关联') && isActiveWorkItem(w, store.currentDate))) {
      modItemCites.push({ type: 'item', id: w.id, label: `${w.id} ${w.title.slice(0, 14)}` });
    }
  }

  return { text: lines.join('\n'), cites: dedupeCites(modItemCites, 6) };
}

function sourceKindLabel(kind: MentionTodo['sourceKind']): string {
  if (kind === 'meeting') return '会议';
  if (kind === 'activity') return '推进记录';
  if (kind === 'note') return '笔记';
  if (kind === 'risk') return '风险';
  if (kind === 'signal') return '收件箱';
  return '事项正文';
}

function answerMentionTodos(q: string): { text: string; cites: AiCitation[] } {
  const namedPerson = store.people.find((p) => q.includes(p.name));
  const pendingAll = store.mentionTodos.filter((t) => t.status === 'pending');
  const doneCount = store.mentionTodos.filter((t) => t.status === 'done').length;
  const scopedPending = namedPerson
    ? pendingAll.filter((t) => t.personId === namedPerson.id)
    : pendingAll;

  if (scopedPending.length === 0) {
    const scopeHint = namedPerson ? `「${namedPerson.name}」当前` : '当前';
    return {
      text: `${scopeHint}暂无未处理的历史 @待办（历史已处理共 ${doneCount} 条）。`,
      cites: [],
    };
  }

  const byPerson = new Map<string, MentionTodo[]>();
  for (const todo of scopedPending) {
    const arr = byPerson.get(todo.personId) ?? [];
    arr.push(todo);
    byPerson.set(todo.personId, arr);
  }

  const lines: string[] = [
    `【未处理历史 @待办汇总】共 ${scopedPending.length} 条待处理（另有 ${doneCount} 条已处理）：`,
  ];
  const cites: AiCitation[] = [];

  for (const [personId, todos] of byPerson.entries()) {
    const person = store.getPerson(personId);
    const extTag = person.external ? ' · 外部/客户' : '';
    lines.push(`\n▸ @${person.name}${extTag}（${todos.length} 条待处理）：`);
    for (const todo of todos) {
      const projName = store.getProject(todo.projectId)?.name || '跨项目';
      const dueStr = todo.dueDate ? ` · 截止 ${todo.dueDate}` : '';
      const itemTag = todo.targetItemId ? ` [${todo.targetItemId}]` : '';
      const displayText = splitMentionText(todo.text, store.people).map((part) => part.display || part.text).join('');
      lines.push(
        `  • [${projName} · ${sourceKindLabel(todo.sourceKind)}${dueStr}]${itemTag} ${displayText.slice(0, 56)}${displayText.length > 56 ? '…' : ''}`
      );
      if (todo.targetItemId) {
        cites.push({
          type: 'item',
          id: todo.targetItemId,
          label: `${todo.targetItemId} · @${person.name}`,
        });
      }
    }
  }

  return { text: lines.join('\n'), cites: dedupeCites(cites, 8) };
}

function answerDueDatesAndHierarchy(q: string): { text: string; cites: AiCitation[] } {
  const today = store.currentDate;
  const week = store.getWeekRange(today);
  const itemById = new Map<string, WorkItem>(store.workItems.map((w) => [w.id, w]));

  const namedPerson = store.people.find((p) => q.includes(p.name));
  const namedProject = store.projects.find((p) => q.includes(p.name));

  const activeItems = store.workItems.filter((w) => {
    if (!isActiveWorkItem(w, today)) return false;
    if (namedPerson && w.ownerId !== namedPerson.id && !w.participantIds?.includes(namedPerson.id)) {
      return false;
    }
    if (namedProject && w.projectId !== namedProject.id && !w.relatedProjectIds.includes(namedProject.id)) {
      return false;
    }
    return true;
  });

  const overdue: WorkItem[] = [];
  const dueToday: WorkItem[] = [];
  const dueThisWeek: WorkItem[] = [];
  const future: WorkItem[] = [];
  const unscheduled: WorkItem[] = [];

  // A repeat rule supplies occurrence dates, not an ordinary deadline.
  // Keep those series out of ordinary overdue/unscheduled buckets.
  const recurring = activeItems.filter((w) => w.recurrence);
  for (const w of activeItems.filter((item) => !item.recurrence)) {
    const bucket = classifyTodoTimeBucket(w.dueDate, w.status, today, week.start, week.end);
    if (bucket === 'overdue') overdue.push(w);
    else if (bucket === 'today') dueToday.push(w);
    else if (bucket === 'this_week') dueThisWeek.push(w);
    else if (bucket === 'future') future.push(w);
    else if (bucket === 'unscheduled') unscheduled.push(w);
  }

  overdue.sort((a, b) => (a.dueDate ?? '').localeCompare(b.dueDate ?? ''));
  dueThisWeek.sort((a, b) => (a.dueDate ?? '').localeCompare(b.dueDate ?? ''));
  future.sort((a, b) => (a.dueDate ?? '').localeCompare(b.dueDate ?? ''));

  const formatItemLine = (w: WorkItem): string => {
    const pathLabel = buildItemPathLabel(w, itemById);
    const owner = store.getPerson(w.ownerId).name;
    const dueLabel = w.dueDate ? `截止 ${w.dueDate}` : '未安排截止时间';
    return `  • ${w.id} [${w.type}] ${pathLabel}（${dueLabel} · @${owner} · ${w.status}）`;
  };

  const lines: string[] = [
    `【多级需求与任务截止日期盘点（基准日 ${today}）】：`,
    `已超期 ${overdue.length} 项 · 今日截止 ${dueToday.length} 项 · 本周截止 ${dueThisWeek.length} 项 · 后续排期 ${future.length} 项 · 未安排时间 ${unscheduled.length} 项`,
  ];

  if (overdue.length > 0) {
    lines.push(`\n▸ 已超期（${overdue.length}）：`);
    overdue.slice(0, 8).forEach((w) => lines.push(formatItemLine(w)));
  }
  if (dueToday.length > 0) {
    lines.push(`\n▸ 今日截止（${dueToday.length}）：`);
    dueToday.slice(0, 6).forEach((w) => lines.push(formatItemLine(w)));
  }
  if (dueThisWeek.length > 0) {
    lines.push(`\n▸ 本周待完成（${dueThisWeek.length}）：`);
    dueThisWeek.slice(0, 8).forEach((w) => lines.push(formatItemLine(w)));
  }
  if (future.length > 0 && overdue.length + dueToday.length + dueThisWeek.length === 0) {
    lines.push(`\n▸ 后续已设截止日期（${future.length}）：`);
    future.slice(0, 6).forEach((w) => lines.push(formatItemLine(w)));
  }
  if (unscheduled.length > 0) {
    lines.push(`\n另有 ${unscheduled.length} 项活跃需求/任务未设截止日期（归入「未安排时间」）。`);
  }
  if (recurring.length > 0) {
    lines.push(`\n另有 ${recurring.length} 个周期任务，按期次在个人日历的「本周固定事项」查看。`);
  }

  const citePool = [...overdue, ...dueToday, ...dueThisWeek, ...future];
  const cites = dedupeCites(
    citePool.map((w) => ({
      type: 'item' as const,
      id: w.id,
      label: `${w.id} ${w.title.slice(0, 12)}${w.dueDate ? ` (${w.dueDate})` : ''}`,
    })),
    10
  );

  return { text: lines.join('\n'), cites };
}

function submitQuestion(q?: string): void {
  const text = (q ?? draft.value).trim();
  if (!text) return;

  const isWorkspaceEmpty =
    store.workItems.length === 0 &&
    store.projects.length === 0 &&
    store.contracts.length === 0 &&
    store.mentionTodos.length === 0;

  if (isWorkspaceEmpty) {
    store.askAi(text);
    if (!q) draft.value = '';
    return;
  }

  const isMentionQuery =
    text.includes('@待办') ||
    text.includes('@') ||
    (text.includes('待办') && !text.includes('截止') && !text.includes('超期') && !text.includes('逾期')) ||
    text.includes('提及');

  const isContractQuery =
    text.includes('合同') ||
    text.includes('模块') ||
    text.includes('人天') ||
    text.includes('未关联');

  const isDueQuery =
    text.includes('截止') ||
    text.includes('超期') ||
    text.includes('逾期') ||
    text.includes('到期') ||
    text.includes('多级') ||
    text.includes('层级') ||
    text.includes('子任务');

  if (isMentionQuery) {
    store.aiHistory.push({ role: 'user', text });
    const res = answerMentionTodos(text);
    store.aiHistory.push({ role: 'assistant', text: res.text, cites: res.cites });
  } else if (isContractQuery) {
    store.aiHistory.push({ role: 'user', text });
    const res = answerContractModulesAndManDays(text);
    store.aiHistory.push({ role: 'assistant', text: res.text, cites: res.cites });
  } else if (isDueQuery) {
    store.aiHistory.push({ role: 'user', text });
    const res = answerDueDatesAndHierarchy(text);
    store.aiHistory.push({ role: 'assistant', text: res.text, cites: res.cites });
  } else {
    store.askAi(text);
  }

  if (!q) draft.value = '';
}

function openCitation(cite: AiCitation): void {
  if (cite.type === 'item') {
    store.openInspector('item', cite.id);
  } else {
    store.openInspector('file', cite.id);
  }
}
</script>

<template>
  <aside v-if="store.aiOpen" class="ai-drawer" aria-label="AI 项目记忆助手">
    <div class="panel-head">
      <div class="ai-head-info">
        <div class="panel-title ai-head-title">✦ AI 项目记忆与历史追溯助手</div>
        <div class="ai-head-sub">
          本地规则检索助理（跨页面保持记忆 · 支持合同模块/人天/@待办/截止日期检索）
        </div>
      </div>
      <button
        type="button"
        class="icon-btn ai-close-btn"
        title="关闭 AI 记忆抽屉"
        aria-label="关闭 AI 记忆抽屉"
        @click="store.aiOpen = false"
      >
        ✕
      </button>
    </div>

    <div class="ai-presets">
      <button
        v-for="item in presetPrompts"
        :key="item.label"
        type="button"
        class="btn-secondary ai-preset-btn"
        @click="submitQuestion(item.prompt)"
      >
        {{ item.label }}
      </button>
    </div>

    <div ref="messagesEl" class="ai-messages">
      <div
        v-for="(msg, idx) in store.aiHistory"
        :key="idx"
        class="ai-bubble"
        :class="msg.role"
      >
        <div class="ai-bubble-text">{{ msg.text }}</div>
        <div v-if="msg.cites && msg.cites.length > 0" class="ai-cites">
          <span
            v-for="cite in msg.cites"
            :key="`${cite.type}-${cite.id}`"
            class="item-ref-tag"
            @click="openCitation(cite)"
          >
            {{ cite.label }}
          </span>
        </div>
      </div>
    </div>

    <form class="ai-input-form" @submit.prevent="submitQuestion()">
      <input
        v-model="draft"
        type="text"
        class="mini-input ai-input"
        placeholder="提问合同模块、人天、@待办、超期事项..."
      />
      <button type="submit" class="btn-primary" :disabled="!draft.trim()">询问</button>
    </form>
  </aside>
</template>

<style scoped>
.ai-drawer {
  width: 340px;
  flex-shrink: 0;
  border-left: 1px solid var(--border-hairline);
  background: var(--bg-shell);
  display: flex;
  flex-direction: column;
  height: 100%;
}

.ai-head-info {
  min-width: 0;
  flex: 1;
}

.ai-head-title {
  color: var(--violet);
}

.ai-head-sub {
  font-size: 11px;
  color: var(--text-muted);
  margin-top: 2px;
  line-height: 1.35;
}

.ai-close-btn {
  flex-shrink: 0;
}

.ai-presets {
  padding: 8px 12px;
  border-bottom: 1px solid var(--border-hairline);
  display: flex;
  gap: 5px;
  flex-wrap: wrap;
  background: var(--bg-surface);
}

.ai-preset-btn {
  height: 24px;
  font-size: 11px;
}

.ai-messages {
  flex: 1;
  overflow-y: auto;
  padding: 12px;
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.ai-bubble {
  padding: 10px 11px;
  border-radius: var(--radius-md);
  font-size: 12.5px;
  line-height: 1.5;
  border: 1px solid var(--border-hairline);
  background: var(--bg-surface);
}

.ai-bubble-text {
  white-space: pre-line;
  word-break: break-word;
}

.ai-bubble.user {
  background: var(--accent-soft);
  border-color: rgba(59, 91, 219, 0.22);
  align-self: flex-end;
  max-width: 90%;
}

.ai-cites {
  margin-top: 8px;
  padding-top: 6px;
  border-top: 1px solid var(--border-hairline);
  display: flex;
  flex-wrap: wrap;
  gap: 5px;
}

.ai-input-form {
  padding: 10px 12px;
  border-top: 1px solid var(--border-hairline);
  background: var(--bg-surface);
  display: flex;
  gap: 6px;
}

.ai-input {
  flex: 1;
}
</style>
