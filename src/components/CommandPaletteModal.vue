<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue';
import { Search } from 'lucide-vue-next';
import { usePmBookStore } from '@/stores/pmbook';
import { workItemStatusLabel } from '@/utils/workItemDisplay';
import type { RouteKey } from '@/types/pmbook';
import type { FtsSearchHit } from '../../electron/db';

const store = usePmBookStore();
const query = ref('');
const selectedIndex = ref(0);
const inputRef = ref<HTMLInputElement | null>(null);
const resultsWrapRef = ref<HTMLDivElement | null>(null);
const ftsHits = ref<FtsSearchHit[]>([]);
const ftsLoading = ref(false);
let ftsRequestSeq = 0;
let ftsDebounceTimer: ReturnType<typeof setTimeout> | null = null;

type PillTone = 'accent' | 'ok' | 'warn' | 'danger' | 'violet' | 'slate';

interface CmdRowEntry {
  key: string;
  group: string;
  badge: string;
  tone: PillTone;
  title: string;
  snippet?: string;
  meta: string;
  action: () => void;
}

interface CmdGroup {
  label: string;
  items: Array<CmdRowEntry & { flatIdx: number }>;
}

function normalizeTone(tone: string): PillTone {
  if (tone === 'indigo') return 'violet';
  if (tone === 'accent' || tone === 'ok' || tone === 'warn' || tone === 'danger' || tone === 'violet') {
    return tone;
  }
  return 'slate';
}

function stripHtml(html: string): string {
  if (!html) return '';
  return html
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/\s+/g, ' ')
    .trim();
}

function buildSnippet(raw: string, qLower: string, label?: string): string {
  const clean = raw.replace(/\s+/g, ' ').trim();
  const idx = clean.toLowerCase().indexOf(qLower);
  if (idx < 0) return '';
  const start = Math.max(0, idx - 26);
  const end = Math.min(clean.length, idx + qLower.length + 54);
  const excerpt = `${start > 0 ? '…' : ''}${clean.slice(start, end)}${end < clean.length ? '…' : ''}`;
  return label ? `${label}: ${excerpt}` : excerpt;
}

function findSnippet(fields: Array<{ label?: string; text: string }>, qLower: string): string | null {
  for (const f of fields) {
    if (!f.text) continue;
    if (f.text.toLowerCase().includes(qLower)) {
      return buildSnippet(f.text, qLower, f.label);
    }
  }
  return null;
}

function navigateSafely(route: RouteKey, entityProjectId?: string): void {
  const currentScope = store.activeTab.projectId;
  if (currentScope && currentScope !== (entityProjectId || '')) {
    store.navigate(route, null);
  } else {
    store.navigate(route);
  }
}

const routeEntries: { route: RouteKey; title: string; meta: string; badge: string }[] = [
  { route: 'cockpit', title: '指挥中心', meta: '全局态势', badge: '全局' },
  { route: 'projects', title: '项目矩阵', meta: '项目组合', badge: '全局' },
  { route: 'inbox', title: '信息收件箱', meta: '待梳理线索', badge: '全局' },
  { route: 'notes', title: '自由笔记', meta: '富文本草稿', badge: '全局' },
  { route: 'items', title: '需求与任务', meta: '滚动需求与任务', badge: '台账' },
  { route: 'milestones', title: '里程碑与阶段', meta: '阶段时间轴', badge: '台账' },
  { route: 'risks', title: '风险与问题', meta: 'RAID 台账', badge: '台账' },
  { route: 'meetings', title: '会议与纪要', meta: '行动项提取', badge: '台账' },
  { route: 'people', title: '共享人员池', meta: '跨项目人员', badge: '台账' },
  { route: 'calendar', title: '个人日历视图', meta: '排期与节假日', badge: '分析' },
  { route: 'hours-dashboard', title: '工时数据看板', meta: '负荷与趋势', badge: '分析' },
  { route: 'project-analytics', title: '项目多维分析', meta: '投入与健康度', badge: '分析' },
  { route: 'reports', title: '工作报告', meta: '报告与历史来源', badge: '分析' },
  { route: 'files', title: '本地资料映射', meta: '目录与验收', badge: '履约' },
  { route: 'contracts', title: '合同与付款', meta: '条款与节点', badge: '履约' },
  { route: 'worklogs', title: '工作与工时', meta: '工时录入', badge: '履约' },
  { route: 'settings', title: '系统设置', meta: '偏好与存储', badge: '设置' },
];

const results = computed<CmdRowEntry[]>(() => {
  const rawQ = query.value.trim();
  const q = rawQ.toLowerCase();
  const rows: CmdRowEntry[] = [];

  // Empty query: Quick navigation + project scope switcher
  if (!q) {
    rows.push({
      key: 'cmd-global',
      group: '视角与页面快捷跳转',
      badge: '视角',
      tone: 'accent',
      title: `回到全部项目全局视角 (${store.projects.length} 个项目)`,
      meta: '指挥中心',
      action: () => store.navigate('cockpit', null),
    });

    routeEntries.forEach((r) => {
      rows.push({
        key: `route-${r.route}`,
        group: '视角与页面快捷跳转',
        badge: r.badge,
        tone: 'ok',
        title: r.title,
        meta: r.meta,
        action: () => store.navigate(r.route),
      });
    });

    store.projects.slice(0, 12).forEach((p) => {
      rows.push({
        key: `proj-${p.id}`,
        group: '项目快速切换',
        badge: p.id,
        tone: 'slate',
        title: `${p.name} (${p.myRole})`,
        meta: `${p.code} · ${p.phase}`,
        action: () => store.openInNewTab('items', p.id),
      });
    });

    return rows;
  }

  // Non-empty query: Full-text search across all 9 domains (+ pages & people)

  // 1. Projects
  store.projects.forEach((p) => {
    const snippet = findSnippet(
      [
        { text: p.name },
        { label: '编号', text: `${p.id} ${p.code}` },
        { label: '甲方', text: p.client },
        { label: '角色/阶段', text: `${p.myRole} ${p.phase}` },
        { label: '目录', text: p.rootPath },
      ],
      q
    );
    if (!snippet) return;
    rows.push({
      key: `proj-${p.id}`,
      group: '项目',
      badge: '项目',
      tone: 'accent',
      title: `${p.name} (${p.myRole})`,
      snippet,
      meta: `${p.code} · ${p.phase}`,
      action: () => store.openInNewTab('items', p.id),
    });
  });

  // 2. WorkItems (title, summary, activities, id)
  store.workItems.forEach((w) => {
    const actText = w.activities.map((a) => `${a.date} ${a.actor} ${a.text}`).join(' | ');
    const srcText = w.sources.map((s) => `${s.label} ${s.quote}`).join(' | ');
    const snippet = findSnippet(
      [
        { text: w.title },
        { label: '编号', text: w.id },
        { label: '摘要', text: w.summary },
        { label: '推进记录', text: actText },
        { label: '来源依据', text: srcText },
      ],
      q
    );
    if (!snippet) return;
    const projName = store.getProject(w.projectId)?.name;
    rows.push({
      key: `item-${w.id}`,
      group: '需求与任务',
      badge: w.id,
      tone: w.recurrence ? 'slate' : normalizeTone(store.getStatusMeta(w.status).tone),
      title: w.title,
      snippet,
      meta: projName ? `${projName} · ${workItemStatusLabel(w)}` : workItemStatusLabel(w),
      action: () => store.openInspector('item', w.id),
    });
  });

  // 3. FreeNotes (title, tags, plain text stripped from contentHtml)
  store.notes.forEach((n) => {
    const plain = stripHtml(n.contentHtml);
    const snippet = findSnippet(
      [
        { text: n.title },
        { label: '标签', text: n.tags.join(' ') },
        { label: '正文', text: plain },
        { label: '编号', text: n.id },
      ],
      q
    );
    if (!snippet) return;
    const projName = store.getProject(n.projectId)?.name;
    rows.push({
      key: `note-${n.id}`,
      group: '自由笔记',
      badge: '笔记',
      tone: 'violet',
      title: n.title,
      snippet,
      meta: projName ? `${projName} · ${n.updatedAt}` : n.updatedAt,
      action: () => navigateSafely('notes', n.projectId),
    });
  });

  // 4. Meetings (title, notesHtml, transcriptSnippet, candidates)
  store.meetings.forEach((m) => {
    const notesText = m.notesHtml.join(' ');
    const candText = m.candidates.map((c) => c.text).join(' | ');
    const snippet = findSnippet(
      [
        { text: m.title },
        { label: '纪要', text: notesText },
        { label: '转写', text: m.transcriptSnippet },
        { label: '行动项', text: candText },
        { label: '编号', text: `${m.id} ${m.location}` },
      ],
      q
    );
    if (!snippet) return;
    rows.push({
      key: `mtg-${m.id}`,
      group: '会议纪要',
      badge: '会议',
      tone: 'violet',
      title: m.title,
      snippet,
      meta: m.date,
      action: () => {
        store.selectedMeetingId = m.id;
        navigateSafely('meetings', m.projectId);
      },
    });
  });

  // 5. Milestones (title, phase, deliverables, note)
  store.milestones.forEach((ms) => {
    const snippet = findSnippet(
      [
        { text: ms.title },
        { label: '阶段', text: ms.phase },
        { label: '交付物', text: ms.deliverables },
        { label: '备注', text: ms.note },
        { label: '编号', text: `${ms.id} ${ms.targetDate}` },
      ],
      q
    );
    if (!snippet) return;
    const projName = store.getProject(ms.projectId)?.name;
    rows.push({
      key: `ms-${ms.id}`,
      group: '里程碑',
      badge: '里程碑',
      tone: ms.status === '已完成' ? 'ok' : ms.status === '已延期' ? 'danger' : 'accent',
      title: ms.title,
      snippet,
      meta: `${projName ? `${projName} · ` : ''}${ms.targetDate} (${ms.status})`,
      action: () => navigateSafely('milestones', ms.projectId),
    });
  });

  // 6. Risks (title, mitigation)
  store.risks.forEach((r) => {
    const snippet = findSnippet(
      [
        { text: r.title },
        { label: '应对', text: r.mitigation },
        { label: '编号', text: `${r.id} ${r.kind} ${r.level}` },
      ],
      q
    );
    if (!snippet) return;
    const projName = store.getProject(r.projectId)?.name;
    rows.push({
      key: `risk-${r.id}`,
      group: '风险与问题',
      badge: r.kind,
      tone: r.kind === '风险' ? 'danger' : r.kind === '问题' ? 'warn' : 'violet',
      title: r.title,
      snippet,
      meta: `${projName ? `${projName} · ` : ''}${r.level} · ${r.status}`,
      action: () => navigateSafely('risks', r.projectId),
    });
  });

  // 7. Contracts (name, code, vendor, clauses, installments)
  store.contracts.forEach((c) => {
    const clauseText = c.clauses.map((cl) => `${cl.no} ${cl.title}`).join(' | ');
    const insText = c.installments
      .map(
        (ins) =>
          `${ins.name} ${ins.teamName ?? ''} ${ins.conditions.map((x) => x.text).join(' ')} ${ins.applyMaterials.map((x) => x.name).join(' ')}`
      )
      .join(' | ');
    const snippet = findSnippet(
      [
        { text: c.name },
        { label: '编号', text: `${c.id} ${c.code}` },
        { label: '对方', text: c.vendor },
        { label: '条款', text: clauseText },
        { label: '付款批次', text: insText },
      ],
      q
    );
    if (snippet) rows.push({
      key: `ct-${c.id}`,
      group: '合同与付款',
      badge: '合同',
      tone: 'ok',
      title: c.name,
      snippet,
      meta: `${c.code} · ${c.vendor}`,
      action: () => {
        store.selectedContractId = c.id;
        navigateSafely('contracts', c.projectId);
      },
    });

    (c.modules ?? []).forEach((mod) => {
      const modSnippet = findSnippet(
        [
          { text: mod.name },
          { label: '编码', text: mod.code },
          { label: '说明', text: mod.description ?? '' },
          { label: '归属合同', text: `${c.name} ${c.code}` },
        ],
        q
      );
      if (!modSnippet) return;
      const projName = store.getProject(c.projectId)?.name;
      rows.push({
        key: `ct-mod-${c.id}-${mod.id}`,
        group: '合同功能模块',
        badge: mod.scope === 'out' ? '合同外' : '模块',
        tone: mod.scope === 'out' ? 'warn' : 'ok',
        title: mod.code ? `${mod.code} ${mod.name}` : mod.name,
        snippet: modSnippet,
        meta: `${c.name}${projName ? ` · ${projName}` : ''}`,
        action: () => {
          store.selectedContractId = c.id;
          navigateSafely('contracts', c.projectId);
        },
      });
    });
  });

  // 7.5 Personal @Todos (mentionTodos)
  store.mentionTodos.forEach((todo) => {
    const person = store.getPerson(todo.personId);
    const targetItem = todo.targetItemId
      ? store.workItems.find((w) => w.id === todo.targetItemId)
      : undefined;
    const snippet = findSnippet(
      [
        { text: todo.text },
        { label: '@成员', text: person.name },
        { label: '编号', text: `${todo.id} ${todo.targetItemId ?? ''}` },
        { label: '截止', text: todo.dueDate ?? '' },
      ],
      q
    );
    if (!snippet) return;
    const projName = store.getProject(todo.projectId)?.name;
    rows.push({
      key: `todo-${todo.id}`,
      group: '历史 @待办',
      badge: todo.status === 'done' ? '已办' : '历史 @待办',
      tone: todo.status === 'done' ? 'ok' : 'accent',
      title: `@${person.name} · ${todo.text}`,
      snippet,
      meta: `${projName ? `${projName} · ` : ''}${todo.status === 'done' ? '已完成' : '待办'}`,
      action: () => {
        if (targetItem) {
          store.openInspector('item', targetItem.id);
        } else {
          navigateSafely('items', todo.projectId);
        }
      },
    });
  });

  // 8. Files (name, relativePath, preview)
  store.files.forEach((f) => {
    const snippet = findSnippet(
      [
        { text: f.name },
        { label: '路径', text: f.relativePath || f.folder },
        { label: '预览', text: f.preview },
        { label: '编号', text: f.id },
      ],
      q
    );
    if (!snippet) return;
    const projName = store.getProject(f.projectId)?.name;
    rows.push({
      key: `file-${f.id}`,
      group: '本地资料',
      badge: '资料',
      tone: f.status === 'missing' ? 'danger' : 'slate',
      title: f.name,
      snippet,
      meta: `${projName ? `${projName} · ` : ''}${f.folder}`,
      action: () => store.openInspector('file', f.id),
    });
  });

  // 9. Worklogs (note, date)
  store.worklogs.forEach((wl) => {
    const snippet = findSnippet(
      [
        { text: wl.note },
        { label: '日期', text: wl.date },
        { label: '编号', text: wl.id },
      ],
      q
    );
    if (!snippet) return;
    const projName = store.getProject(wl.projectId)?.name;
    const personName = store.getPerson(wl.personId).name;
    rows.push({
      key: `wl-${wl.id}`,
      group: '工作与工时',
      badge: '工时',
      tone: 'slate',
      title: wl.note,
      snippet,
      meta: `${wl.date} · ${personName}${projName ? ` · ${projName}` : ''}${wl.hours !== null ? ` · ${wl.hours}h` : ''}`,
      action: () => navigateSafely('worklogs', wl.projectId),
    });
  });

  // Bonus: People & Routes matching
  store.people.forEach((u) => {
    const snippet = findSnippet(
      [
        { text: u.name },
        { label: '岗位', text: `${u.title} ${u.dept}` },
        { label: '标签', text: u.tags.join(' ') },
      ],
      q
    );
    if (!snippet) return;
    rows.push({
      key: `person-${u.id}`,
      group: '人员池',
      badge: '人员',
      tone: 'violet',
      title: u.name,
      snippet,
      meta: `${u.dept} · ${u.title}`,
      action: () => store.openInspector('person', u.id),
    });
  });

  routeEntries.forEach((r) => {
    if (
      r.title.toLowerCase().includes(q) ||
      r.meta.toLowerCase().includes(q) ||
      r.route.toLowerCase().includes(q)
    ) {
      rows.push({
        key: `route-${r.route}`,
        group: '功能页面',
        badge: '页面',
        tone: 'ok',
        title: r.title,
        meta: r.meta,
        action: () => store.navigate(r.route),
      });
    }
  });

  if (rawQ.length >= 2) {
    const existing = new Set(rows.map((row) => row.key));
    const localPrefix: Record<string, string> = {
      work_item: 'item', note: 'note', meeting: 'mtg', milestone: 'ms',
      risk: 'risk', contract: 'ct', file: 'file',
    };
    for (const hit of ftsHits.value) {
      const prefix = localPrefix[hit.entityType];
      if (prefix && existing.has(`${prefix}-${hit.entityId}`)) continue;
      rows.push(ftsEntryFromHit(hit));
    }
  }

  return rows;
});

function ftsEntryFromHit(hit: FtsSearchHit): CmdRowEntry {
  const projName = hit.projectId ? store.getProject(hit.projectId)?.name : '';
  const meta = [projName, hit.entityId].filter(Boolean).join(' · ');

  let badge = hit.entityType;
  let tone: PillTone = 'slate';
  let action = () => navigateSafely('cockpit', hit.projectId);

  switch (hit.entityType) {
    case 'work_item':
      badge = '事项';
      tone = 'accent';
      action = () => store.openInspector('item', hit.entityId);
      break;
    case 'meeting':
      badge = '会议';
      tone = 'violet';
      action = () => {
        store.selectedMeetingId = hit.entityId;
        navigateSafely('meetings', hit.projectId);
      };
      break;
    case 'note':
      badge = '笔记';
      tone = 'violet';
      action = () => {
        store.selectedNoteId = hit.entityId;
        navigateSafely('notes', hit.projectId);
      };
      break;
    case 'signal':
      badge = '速记';
      tone = 'warn';
      action = () => navigateSafely('inbox', hit.projectId);
      break;
    case 'contract':
      badge = '合同';
      tone = 'ok';
      action = () => {
        store.selectedContractId = hit.entityId;
        navigateSafely('contracts', hit.projectId);
      };
      break;
    case 'file':
      badge = '资料';
      tone = 'slate';
      action = () => store.openInspector('file', hit.entityId);
      break;
    case 'milestone':
      badge = '里程碑';
      tone = 'accent';
      action = () => navigateSafely('milestones', hit.projectId);
      break;
    case 'risk':
      badge = '风险';
      tone = 'danger';
      action = () => navigateSafely('risks', hit.projectId);
      break;
  }

  return {
    key: `fts-${hit.entityType}-${hit.entityId}`,
    group: '其他匹配',
    badge,
    tone,
    title: hit.title || hit.entityId,
    snippet: hit.snippet || undefined,
    meta,
    action,
  };
}

const groupedResults = computed<CmdGroup[]>(() => {
  const groups: CmdGroup[] = [];
  const map = new Map<string, CmdGroup>();
  results.value.forEach((item, flatIdx) => {
    let grp = map.get(item.group);
    if (!grp) {
      grp = { label: item.group, items: [] };
      map.set(item.group, grp);
      groups.push(grp);
    }
    grp.items.push({ ...item, flatIdx });
  });
  return groups;
});

watch(query, () => {
  selectedIndex.value = 0;
});

watch(results, (next) => {
  if (selectedIndex.value >= next.length) {
    selectedIndex.value = 0;
  }
});

watch(
  [query, () => store.cmdPaletteOpen],
  ([rawQuery, open]) => {
    if (ftsDebounceTimer) {
      clearTimeout(ftsDebounceTimer);
      ftsDebounceTimer = null;
    }
    const seq = ++ftsRequestSeq;
    const trimmed = rawQuery.trim();
    if (!open || trimmed.length < 2 || !window.desktop?.searchWorkspaceFts) {
      ftsHits.value = [];
      ftsLoading.value = false;
      return;
    }
    ftsLoading.value = true;
    ftsDebounceTimer = setTimeout(async () => {
      ftsDebounceTimer = null;
      try {
        const hits = await store.searchFts(trimmed, undefined, 30);
        if (seq !== ftsRequestSeq) return;
        ftsHits.value = Array.isArray(hits) ? hits : [];
      } catch {
        if (seq !== ftsRequestSeq) return;
        ftsHits.value = [];
      } finally {
        if (seq === ftsRequestSeq) {
          ftsLoading.value = false;
        }
      }
    }, 80);
  }
);

onBeforeUnmount(() => {
  if (ftsDebounceTimer) {
    clearTimeout(ftsDebounceTimer);
    ftsDebounceTimer = null;
  }
  ftsRequestSeq += 1;
});

watch(selectedIndex, async () => {
  await nextTick();
  const activeEl = resultsWrapRef.value?.querySelector<HTMLElement>('[data-selected="true"]');
  activeEl?.scrollIntoView({ block: 'nearest' });
});

watch(
  () => store.cmdPaletteOpen,
  async (open) => {
    if (open) {
      query.value = '';
      selectedIndex.value = 0;
      await nextTick();
      inputRef.value?.focus();
    }
  }
);

function close(): void {
  store.cmdPaletteOpen = false;
}

function runEntry(entry: CmdRowEntry | undefined): void {
  if (!entry) return;
  entry.action();
  close();
}

function moveSelection(delta: number): void {
  const len = results.value.length;
  if (len === 0) return;
  selectedIndex.value = (selectedIndex.value + delta + len) % len;
}
</script>

<template>
  <div
    v-if="store.cmdPaletteOpen"
    class="modal-backdrop"
    role="dialog"
    aria-modal="true"
    aria-label="全局全文检索与快捷跳转面板"
    @click.self="close"
    @keydown.esc.prevent="close"
  >
    <div class="cmd-card">
      <div class="cmd-input-wrap">
        <Search :size="16" class="cmd-search-icon" />
        <input
          ref="inputRef"
          v-model="query"
          type="text"
          autocomplete="off"
          placeholder="检索项目、需求与任务、合同模块、@待办、笔记、会议、里程碑、风险、文件名与路径..."
          @keydown.down.prevent="moveSelection(1)"
          @keydown.up.prevent="moveSelection(-1)"
          @keydown.enter.prevent="runEntry(results[selectedIndex])"
        />
        <span
          v-if="query.trim()"
          class="mono tabular cmd-hit-count"
        >
          {{ results.length }} 条命中{{ ftsLoading ? ' · FTS5 检索中…' : '' }}
        </span>
        <kbd>ESC</kbd>
      </div>

      <div ref="resultsWrapRef" class="cmd-results">
        <div
          v-if="results.length === 0"
          class="cmd-empty"
        >
          未找到匹配「{{ query }}」的内容
        </div>

        <template v-for="grp in groupedResults" :key="grp.label">
          <div class="cmd-group-header">
            <span>{{ grp.label }}</span>
            <span class="mono tabular">{{ grp.items.length }}</span>
          </div>

          <div
            v-for="r in grp.items"
            :key="r.key"
            class="cmd-row"
            :class="{ active: r.flatIdx === selectedIndex }"
            :data-selected="r.flatIdx === selectedIndex ? 'true' : 'false'"
            @mouseenter="selectedIndex = r.flatIdx"
            @click="runEntry(r)"
          >
            <div class="cmd-row-main">
              <span class="pill pill-square cmd-row-badge" :class="r.tone">
                {{ r.badge }}
              </span>
              <div class="cmd-row-text">
                <div class="cmd-row-title">
                  {{ r.title }}
                </div>
                <div
                  v-if="r.snippet"
                  class="cmd-row-snippet"
                >
                  {{ r.snippet }}
                </div>
              </div>
            </div>
            <span class="cmd-row-meta">
              {{ r.meta }}
            </span>
          </div>
        </template>
      </div>

      <div class="cmd-footer">
        <span>检索项目、需求与任务、合同模块、@待办、笔记、会议、里程碑、风险、文件名与路径（暂不检索 Word/Excel/PDF 正文）</span>
        <span class="cmd-footer-hint">↑↓ 选择 · Enter 打开</span>
      </div>
    </div>
  </div>
</template>

<style scoped>
.cmd-card {
  width: min(640px, 92vw);
  background: var(--bg-surface);
  border-radius: var(--radius-lg);
  box-shadow: var(--shadow-float);
  overflow: hidden;
}

.cmd-input-wrap {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 10px 14px;
  border-bottom: 1px solid var(--border-hairline);
}

.cmd-search-icon {
  color: var(--text-muted);
  flex-shrink: 0;
}

.cmd-input-wrap input {
  flex: 1;
  min-width: 0;
  border: none;
  background: transparent;
  font-size: 13.5px;
  color: var(--text-primary);
  outline: none;
}

.cmd-hit-count {
  font-size: 11px;
  color: var(--text-muted);
  white-space: nowrap;
}

.cmd-results {
  max-height: 440px;
  overflow-y: auto;
  padding: 6px;
}

.cmd-empty {
  padding: 28px 12px;
  text-align: center;
  font-size: 12px;
  color: var(--text-muted);
}

.cmd-group-header {
  padding: 6px 10px 3px;
  font-size: 10.5px;
  font-weight: 650;
  color: var(--text-faint);
  letter-spacing: 0.03em;
  display: flex;
  align-items: center;
  justify-content: space-between;
}

.cmd-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 7px 10px;
  border-radius: var(--radius-sm);
  cursor: pointer;
  transition: background-color 0.08s;
}

.cmd-row:hover {
  background: var(--bg-hover);
}

.cmd-row.active,
.cmd-row[data-selected="true"] {
  background: var(--bg-active);
}

.cmd-row-main {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  min-width: 0;
  flex: 1;
}

.cmd-row-badge {
  margin-top: 1px;
  flex-shrink: 0;
}

.cmd-row-text {
  min-width: 0;
  flex: 1;
}

.cmd-row-title {
  font-weight: 550;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--text-primary);
}

.cmd-row-snippet {
  font-size: 11px;
  color: var(--text-muted);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  margin-top: 1px;
}

.cmd-row-meta {
  font-size: 11px;
  color: var(--text-muted);
  flex-shrink: 0;
  white-space: nowrap;
}

.cmd-footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 7px 14px;
  background: var(--bg-surface-2);
  border-top: 1px solid var(--border-hairline);
  font-size: 11px;
  color: var(--text-muted);
}

.cmd-footer-hint {
  white-space: nowrap;
  flex-shrink: 0;
}
</style>
