<script setup lang="ts">
import { ref, watch } from 'vue';
import { Search, Zap } from 'lucide-vue-next';
import MentionEditor from '@/components/MentionEditor.vue';
import { usePmBookStore } from '@/stores/pmbook';
import { splitMentionText } from '@/utils/mentions';
import { extractMentionedPersonIds } from '@core/mentions';
import { workItemStatusLabel } from '@/utils/workItemDisplay';
import type { CanonicalWorkItemType, SignalCapture, WorkItem } from '@/types/pmbook';

interface RichSegment {
  type: 'text' | 'mention' | 'itemRef';
  text: string;
  id?: string;
}

const store = usePmBookStore();
const inlineInput = ref('');
const mergingSignalId = ref<string | null>(null);
const mergeSearch = ref<string>('');

interface MergeCandidateSection {
  label: string;
  items: WorkItem[];
}

function getMergeCandidateSections(sig: SignalCapture): {
  sections: MergeCandidateSection[];
  totalCount: number;
  truncatedCount: number;
} {
  const terms = mergeSearch.value.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const eligible = store.workItems.filter((w) => {
    if (!w.recurrence && w.status === '已终止') return false;
    if (terms.length === 0) return true;
    const projName = store.getProject(w.projectId)?.name.toLowerCase() ?? '';
    const hay = `${w.id} ${w.title} ${w.type} ${workItemStatusLabel(w)} ${projName}`.toLowerCase();
    return terms.every((t) => hay.includes(t));
  });

  const sameProject: WorkItem[] = [];
  const otherProject: WorkItem[] = [];

  for (const w of eligible) {
    if (sig.projectId && (w.projectId === sig.projectId || w.relatedProjectIds.includes(sig.projectId))) {
      sameProject.push(w);
    } else {
      otherProject.push(w);
    }
  }

  const totalCount = sameProject.length + otherProject.length;
  const cap = 100;
  let remaining = cap;
  const sections: MergeCandidateSection[] = [];
  if (sameProject.length > 0 && remaining > 0) {
    const slice = sameProject.slice(0, remaining);
    remaining -= slice.length;
    sections.push({ label: '同项目需求与任务', items: slice });
  }
  if (otherProject.length > 0 && remaining > 0) {
    const slice = otherProject.slice(0, remaining);
    sections.push({ label: '其他项目需求与任务', items: slice });
  }
  const shownCount = sections.reduce((sum, s) => sum + s.items.length, 0);
  return { sections, totalCount, truncatedCount: Math.max(0, totalCount - shownCount) };
}

function openMergePicker(sig: SignalCapture): void {
  if (store.workItems.length === 0) return;
  if (mergingSignalId.value === sig.id) {
    cancelMerge();
    return;
  }
  mergingSignalId.value = sig.id;
  mergeSearch.value = '';
}

function cancelMerge(): void {
  mergingSignalId.value = null;
  mergeSearch.value = '';
}

function mergeSignalIntoItem(signalId: string, targetItemId: string): void {
  if (!targetItemId) return;
  const merged = store.appendSignalToExistingItem(signalId, targetItemId);
  if (merged) {
    cancelMerge();
  }
}

function promoteSignal(sig: SignalCapture, targetType: CanonicalWorkItemType): void {
  store.convertSignalToWorkItem(sig.id, targetType);
}

watch(
  () => store.activeWorkspaceNamespace,
  () => {
    cancelMerge();
  }
);

function parseRichText(text: string): RichSegment[] {
  const segments: RichSegment[] = [];
  for (const part of splitMentionText(text, store.people)) {
    if (part.mentioned) {
      segments.push({ type: 'mention', text: part.display || part.text, id: extractMentionedPersonIds(part.text, store.people)[0] });
      continue;
    }
    let last = 0;
    for (const match of part.text.matchAll(/#(WI-\d+)/g)) {
      if (match.index > last) segments.push({ type: 'text', text: part.text.slice(last, match.index) });
      segments.push({ type: 'itemRef', text: match[0], id: match[1] });
      last = match.index + match[0].length;
    }
    if (last < part.text.length) segments.push({ type: 'text', text: part.text.slice(last) });
  }
  return segments;
}

function submitInlineSignal(): void {
  const raw = inlineInput.value.trim();
  if (!raw) return;

  // Detect #project tag
  let detectedProjectId = store.activeTab.projectId || '';
  const hashMatches = raw.match(/#([^\s#]+)/g) || [];
  for (const hm of hashMatches) {
    const key = hm.slice(1).toLowerCase();
    const matchedProj = store.projects.find(
      (p) => p.name.toLowerCase().includes(key) || p.code.toLowerCase().includes(key)
    );
    if (matchedProj) {
      detectedProjectId = matchedProj.id;
      break;
    }
  }

  // Detect @mentions
  const mentions = extractMentionedPersonIds(raw, store.activePeople);

  store.addSignal(raw, detectedProjectId, mentions);
  inlineInput.value = '';
}
</script>

<template>
  <div>
    <div class="view-header">
      <div>
        <div class="view-title-row">
          <h1 class="view-title">信息收件箱 · 待梳理信号</h1>
          <span class="pill accent">{{ store.signals.length }} 条待整理</span>
        </div>
        <p class="view-subtitle">
          领导随口提的想法、群聊截图、临时灵感先全部扔进这里，不强迫当场填表；梳理时再决定转为任务/需求、并入已有需求与任务，或搁置。
        </p>
      </div>
      <div class="view-toolbar">
        <button type="button" class="btn-primary" @click="store.quickCaptureOpen = true">
          <Zap :size="13" />
          <span>随手记一条 (⌃Space)</span>
        </button>
      </div>
    </div>

    <div class="panel-card">
      <div class="inline-add-bar">
        <span>⚡</span>
        <MentionEditor
          v-model="inlineInput"
          compact
          rows="1"
          class="inline-add-input"
          placeholder="直接输入一句话灵感、领导要求或待跟进原话（支持 @姓名 #项目），按 Enter 立即入箱..."
          @keydown.enter.prevent="submitInlineSignal"
        />
        <span class="inline-save-hint">
          <kbd>Enter</kbd> 保存
        </span>
      </div>

      <div class="panel-body">
        <template v-if="store.signals.length">
          <div
            v-for="sig in store.signals"
            :key="sig.id"
            class="radar-item signal-item"
          >
            <div class="signal-main">
              <div class="signal-meta-row">
                <span class="mono">{{ sig.id }}</span>
                <span class="pill slate pill-square">{{ sig.sourceHint }}</span>
                <span>{{ sig.createdAt }}</span>
                <span v-if="store.getProject(sig.projectId)" class="pill accent">
                  归属建议：{{ store.getProject(sig.projectId)?.name }}
                </span>
              </div>

              <div class="signal-raw-body">
                <template v-for="(seg, idx) in parseRichText(sig.raw)" :key="idx">
                  <span
                    v-if="seg.type === 'mention'"
                    class="mention-tag"
                    @click.stop="seg.id && store.openInspector('person', seg.id)"
                  >{{ seg.text }}</span>
                  <span
                    v-else-if="seg.type === 'itemRef'"
                    class="item-ref-tag"
                    @click.stop="seg.id && store.openInspector('item', seg.id)"
                  >{{ seg.text }}</span>
                  <template v-else>{{ seg.text }}</template>
                </template>
              </div>

              <div
                v-if="sig.aiSuggestion"
                class="signal-ai-suggestion"
              >
                <span>✦ {{ sig.aiSuggestion }}</span>
              </div>

              <!-- Inline Target Picker for Merging into an Existing Work Item -->
              <div
                v-if="mergingSignalId === sig.id"
                class="signal-merge-box"
              >
                <div class="signal-merge-head">
                  <span class="signal-merge-title">
                    选择要并入的目标需求/任务（点击即可作为推进记录与来源原文追加）
                  </span>
                  <button
                    type="button"
                    class="btn-ghost btn-merge-close"
                    @click="cancelMerge"
                  >
                    收起
                  </button>
                </div>
                <div class="signal-merge-bar">
                  <Search :size="12" class="signal-merge-bar__icon" />
                  <input
                    v-model="mergeSearch"
                    type="search"
                    class="mini-input signal-merge-bar__search"
                    placeholder="输入编号、标题、状态或项目筛选，点击下方事项即可并入..."
                    aria-label="搜索目标需求与任务"
                  />
                  <span class="signal-merge-bar__count mono tabular">
                    可选 {{ getMergeCandidateSections(sig).totalCount }} 项
                  </span>
                </div>
                <div
                  v-if="getMergeCandidateSections(sig).sections.length > 0"
                  class="signal-merge-list"
                >
                  <template
                    v-for="sec in getMergeCandidateSections(sig).sections"
                    :key="sec.label"
                  >
                    <div class="signal-merge-list__group">{{ sec.label }}</div>
                    <button
                      v-for="w in sec.items"
                      :key="w.id"
                      type="button"
                      class="signal-merge-list__row"
                      @click="mergeSignalIntoItem(sig.id, w.id)"
                    >
                      <span
                        class="pill pill-square signal-merge-list__type"
                        :class="w.type === '需求' ? 'accent' : 'slate'"
                      >
                        {{ w.type }}
                      </span>
                      <span class="pill slate pill-square signal-merge-list__status">
                        {{ workItemStatusLabel(w) }}
                      </span>
                      <span class="mono signal-merge-list__id">{{ w.id }}</span>
                      <span class="signal-merge-list__title">{{ w.title }}</span>
                      <span v-if="store.getProject(w.projectId)?.name" class="signal-merge-list__proj">
                        {{ store.getProject(w.projectId)?.name }}
                      </span>
                      <span class="signal-merge-list__action">并入此项</span>
                    </button>
                  </template>
                  <div
                    v-if="getMergeCandidateSections(sig).truncatedCount > 0"
                    class="signal-merge-list__hint"
                  >
                    还有 {{ getMergeCandidateSections(sig).truncatedCount }} 项未显示，请输入关键字缩小范围
                  </div>
                </div>
                <div v-else class="signal-merge-list__empty">
                  {{
                    mergeSearch.trim()
                      ? `没有匹配「${mergeSearch}」的活跃需求或任务`
                      : '当前暂无可并入的活跃需求或任务'
                  }}
                </div>
              </div>
            </div>

            <div class="signal-actions-grid">
              <button
                type="button"
                class="btn-primary btn-signal-action"
                title="转为任务并入需求与任务台账（默认）"
                @click="promoteSignal(sig, '任务')"
              >
                转为任务
              </button>
              <button
                type="button"
                class="btn-secondary btn-signal-action"
                title="转为需求并入需求与任务台账"
                @click="promoteSignal(sig, '需求')"
              >
                转为需求
              </button>
              <button
                type="button"
                class="btn-secondary btn-signal-action"
                :class="{ 'is-active-merge': mergingSignalId === sig.id }"
                :disabled="store.workItems.length === 0"
                :title="store.workItems.length === 0 ? '暂无已有需求或任务，请先「转为任务」或「转为需求」' : '选择已有需求或任务并入记录'"
                @click="openMergePicker(sig)"
              >
                {{ mergingSignalId === sig.id ? '收起选择' : '并入已有' }}
              </button>
              <button
                type="button"
                class="btn-ghost btn-signal-action btn-signal-drop"
                @click="store.dropSignal(sig.id)"
              >
                忽略归档
              </button>
            </div>
          </div>
        </template>
        <div v-else class="empty-inbox">
          收件箱已清空，所有原始信息均已结构化入账。
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.inline-save-hint {
  font-size: 11px;
  color: var(--text-muted);
  white-space: nowrap;
}

.radar-item {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
  padding: 13px 15px;
  border-bottom: 1px solid var(--border-hairline);
}

.radar-item:last-child {
  border-bottom: none;
}

.signal-item {
  cursor: default;
}

.signal-main {
  flex: 1;
  min-width: 0;
}

.signal-meta-row {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 5px;
  font-size: 11.5px;
  color: var(--text-muted);
  flex-wrap: wrap;
}

.signal-raw-body {
  font-size: 13.5px;
  line-height: 1.55;
  margin-bottom: 7px;
  word-break: break-word;
}

.signal-ai-suggestion {
  font-size: 11.5px;
  color: var(--violet);
  background: var(--violet-soft);
  padding: 5px 9px;
  border-radius: var(--radius-sm);
  display: inline-flex;
  align-items: center;
  gap: 6px;
}

.signal-merge-box {
  margin-top: 10px;
  border-radius: var(--radius-sm);
  background: var(--bg-surface);
  border: 1px solid var(--border-strong);
  display: flex;
  flex-direction: column;
  overflow: hidden;
}

.signal-merge-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 7px 10px;
  background: var(--bg-surface-2);
  border-bottom: 1px solid var(--border-hairline);
}

.signal-merge-title {
  font-size: 11.5px;
  font-weight: 600;
  color: var(--text-secondary);
}

.btn-merge-close {
  height: 22px;
  padding: 0 7px;
  font-size: 11px;
}

.signal-merge-bar {
  position: relative;
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 6px 8px;
  background: var(--bg-surface-2);
  border-bottom: 1px solid var(--border-hairline);
}

.signal-merge-bar__icon {
  position: absolute;
  left: 16px;
  color: var(--text-muted);
  pointer-events: none;
}

.signal-merge-bar__search {
  flex: 1 1 auto;
  min-width: 0;
  height: 27px;
  padding-left: 26px;
  font-size: 11.5px;
}

.signal-merge-bar__count {
  flex-shrink: 0;
  font-size: 11px;
  color: var(--text-muted);
}

.signal-merge-list {
  max-height: 220px;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
}

.signal-merge-list__group {
  padding: 5px 10px;
  font-size: 11px;
  font-weight: 650;
  color: var(--text-secondary);
  background: var(--bg-surface-2);
  border-bottom: 1px solid var(--border-hairline);
}

.signal-merge-list__row {
  display: flex;
  align-items: center;
  gap: 7px;
  width: 100%;
  padding: 7px 10px;
  border: none;
  border-bottom: 1px solid var(--border-hairline);
  background: transparent;
  text-align: left;
  font-size: 12px;
  color: var(--text-primary);
  cursor: pointer;
}

.signal-merge-list__row:last-child {
  border-bottom: none;
}

.signal-merge-list__row:hover {
  background: var(--bg-hover);
  box-shadow: inset 3px 0 0 var(--accent);
}

.signal-merge-list__type,
.signal-merge-list__status {
  flex-shrink: 0;
  font-size: 10px;
  padding: 0 5px;
}

.signal-merge-list__id {
  flex-shrink: 0;
  font-size: 11px;
  color: var(--text-secondary);
}

.signal-merge-list__title {
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.signal-merge-list__proj {
  flex-shrink: 0;
  font-size: 11px;
  color: var(--text-muted);
}

.signal-merge-list__action {
  flex-shrink: 0;
  font-size: 11px;
  font-weight: 600;
  color: var(--accent);
}

.signal-merge-list__hint,
.signal-merge-list__empty {
  padding: 9px 10px;
  font-size: 11.5px;
  color: var(--text-muted);
  text-align: center;
}

.signal-actions-grid {
  display: grid;
  grid-template-columns: repeat(2, 88px);
  gap: 6px;
  flex-shrink: 0;
  align-self: flex-start;
}

.btn-signal-action {
  width: 100%;
  height: 28px;
  padding: 0 8px;
  font-size: 11.5px;
  justify-content: center;
  white-space: nowrap;
}

.is-active-merge {
  border-color: var(--accent);
  color: var(--accent);
}

.btn-signal-drop {
  color: var(--text-muted);
  border: 1px solid var(--border-hairline);
}

.empty-inbox {
  padding: 36px;
  text-align: center;
  color: var(--text-muted);
}
</style>
