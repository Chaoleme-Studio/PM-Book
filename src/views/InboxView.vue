<script setup lang="ts">
import { ref, watch } from 'vue';
import { Zap } from 'lucide-vue-next';
import MentionEditor from '@/components/MentionEditor.vue';
import { usePmBookStore } from '@/stores/pmbook';
import { splitMentionText } from '@/utils/mentions';
import { extractMentionedPersonIds } from '@/utils/v2Migration';
import { isActiveWorkItem, workItemStatusLabel } from '@/utils/workItemDisplay';
import type { CanonicalWorkItemType, SignalCapture, WorkItem } from '@/types/pmbook';

interface RichSegment {
  type: 'text' | 'mention' | 'itemRef';
  text: string;
  id?: string;
}

const store = usePmBookStore();
const inlineInput = ref('');
const mergingSignalId = ref<string | null>(null);
const mergeTargetId = ref<string>('');
const mergeSearch = ref<string>('');

interface MergeCandidateGroups {
  sameProject: WorkItem[];
  otherProject: WorkItem[];
}

function getMergeCandidateGroups(sig: SignalCapture): MergeCandidateGroups {
  const q = mergeSearch.value.trim().toLowerCase();
  const eligible = store.workItems.filter((w) => {
    if (!w.recurrence && w.status === '已终止') return false;
    if (!q) return true;
    const projName = store.getProject(w.projectId)?.name.toLowerCase() ?? '';
    return (
      w.id.toLowerCase().includes(q) ||
      w.title.toLowerCase().includes(q) ||
      workItemStatusLabel(w).toLowerCase().includes(q) ||
      projName.includes(q)
    );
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

  return { sameProject, otherProject };
}

function openMergePicker(sig: SignalCapture): void {
  if (store.workItems.length === 0) return;
  if (mergingSignalId.value === sig.id) {
    cancelMerge();
    return;
  }
  mergingSignalId.value = sig.id;
  mergeSearch.value = '';
  const firstSameActive = sig.projectId
    ? store.workItems.find(
        (w) =>
          isActiveWorkItem(w, store.currentDate) &&
          (w.projectId === sig.projectId || w.relatedProjectIds.includes(sig.projectId))
      )
    : undefined;
  mergeTargetId.value = firstSameActive ? firstSameActive.id : '';
}

function cancelMerge(): void {
  mergingSignalId.value = null;
  mergeTargetId.value = '';
  mergeSearch.value = '';
}

function confirmMerge(signalId: string): void {
  if (!mergeTargetId.value) return;
  const merged = store.appendSignalToExistingItem(signalId, mergeTargetId.value);
  if (merged) {
    cancelMerge();
  }
}

function promoteSignal(sig: SignalCapture, targetType: CanonicalWorkItemType): void {
  store.convertSignalToWorkItem(sig.id, targetType);
}

function formatMergeOption(w: WorkItem): string {
  const projName = store.getProject(w.projectId)?.name;
  const projSuffix = projName ? ` · ${projName}` : '';
  return `[${workItemStatusLabel(w)}] ${w.id} · ${w.title}${projSuffix}`;
}

watch(mergeSearch, () => {
  if (!mergingSignalId.value || !mergeTargetId.value) return;
  const sig = store.signals.find((s) => s.id === mergingSignalId.value);
  if (!sig) return;
  const groups = getMergeCandidateGroups(sig);
  const allVisible = [...groups.sameProject, ...groups.otherProject];
  if (!allVisible.some((w) => w.id === mergeTargetId.value)) {
    mergeTargetId.value = '';
  }
});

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
                    选择要并入的目标需求/任务（将作为推进记录与来源原文追加）
                  </span>
                  <input
                    v-if="store.workItems.length >= 4"
                    v-model="mergeSearch"
                    type="text"
                    class="mini-input signal-merge-search"
                    placeholder="筛选编号 / 标题 / 项目..."
                    aria-label="筛选目标需求与任务"
                  />
                </div>
                <div class="signal-merge-controls">
                  <select
                    v-model="mergeTargetId"
                    class="mini-select signal-merge-select"
                    aria-label="选择目标需求与任务"
                  >
                    <option value="">-- 请选择要并入的目标需求或任务 --</option>
                    <optgroup
                      v-if="getMergeCandidateGroups(sig).sameProject.length > 0"
                      label="同项目需求与任务"
                    >
                      <option
                        v-for="w in getMergeCandidateGroups(sig).sameProject"
                        :key="w.id"
                        :value="w.id"
                      >
                        {{ formatMergeOption(w) }}
                      </option>
                    </optgroup>
                    <optgroup
                      v-if="getMergeCandidateGroups(sig).otherProject.length > 0"
                      label="其他项目需求与任务"
                    >
                      <option
                        v-for="w in getMergeCandidateGroups(sig).otherProject"
                        :key="w.id"
                        :value="w.id"
                      >
                        {{ formatMergeOption(w) }}
                      </option>
                    </optgroup>
                  </select>
                  <button
                    type="button"
                    class="btn-primary btn-merge-action"
                    :disabled="!mergeTargetId"
                    @click="confirmMerge(sig.id)"
                  >
                    确认并入
                  </button>
                  <button
                    type="button"
                    class="btn-ghost btn-merge-action"
                    @click="cancelMerge"
                  >
                    取消
                  </button>
                </div>
              </div>
            </div>

            <div class="signal-actions-col">
              <div class="signal-promote-row">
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
              </div>
              <button
                type="button"
                class="btn-secondary btn-signal-action"
                :class="{ 'is-active-merge': mergingSignalId === sig.id }"
                :disabled="store.workItems.length === 0"
                :title="store.workItems.length === 0 ? '暂无已有需求或任务，请先「转为任务」或「转为需求」' : '选择已有需求或任务并入记录'"
                @click="openMergePicker(sig)"
              >
                {{ mergingSignalId === sig.id ? '收起选择' : '并入已有需求与任务' }}
              </button>
              <button
                type="button"
                class="btn-ghost btn-signal-drop"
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
  padding: 10px 12px;
  border-radius: var(--radius-sm);
  background: var(--bg-surface-2);
  border: 1px solid var(--border-strong);
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.signal-merge-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
}

.signal-merge-title {
  font-size: 11.5px;
  font-weight: 600;
  color: var(--text-secondary);
}

.signal-merge-search {
  width: 200px;
  height: 26px;
  font-size: 11.5px;
}

.signal-merge-controls {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.signal-merge-select {
  flex: 1 1 280px;
  min-width: 240px;
}

.btn-merge-action {
  height: 28px;
  font-size: 11.5px;
}

.signal-actions-col {
  display: flex;
  flex-direction: column;
  gap: 6px;
  flex-shrink: 0;
}

.signal-promote-row {
  display: flex;
  align-items: center;
  gap: 5px;
}

.btn-signal-action {
  height: 26px;
  font-size: 11.5px;
}

.is-active-merge {
  border-color: var(--accent);
  color: var(--accent);
}

.btn-signal-drop {
  height: 24px;
  font-size: 11px;
}

.empty-inbox {
  padding: 36px;
  text-align: center;
  color: var(--text-muted);
}
</style>
