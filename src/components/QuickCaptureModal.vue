<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue';
import MentionEditor from '@/components/MentionEditor.vue';
import SearchableSelect, { type SearchableSelectOption } from '@/components/SearchableSelect';
import { usePmBookStore } from '@/stores/pmbook';
import { clearFormDraft, getActiveDraftNamespace, guardDirtyFormClose, loadFormDraft, saveFormDraft } from '@/utils/drafts';
import { findContractAndModule, flattenHierarchyTree } from '@core/hierarchyRollup';
import { temporaryMentionsInText } from '@/utils/mentions';
import { splitQuickCapture } from '@/utils/quickCapture';
import { extractMentionedPersonIds } from '@core/mentions';
import type { CanonicalWorkItemType, Meeting, Person, Project, SignalCapture, WorkItem } from '@/types/pmbook';

type CaptureMode = 'signal' | CanonicalWorkItemType;

interface QuickCaptureDraft {
  rawText: string;
  selectedProjectId: string;
  mode: CaptureMode;
  dueDate: string;
  selectedModuleId: string;
}

type TaggedQuickCaptureRecord = (SignalCapture | WorkItem | Meeting) & { __quickCaptureToken?: string };

const QUICK_CAPTURE_DRAFT_KEY = 'quick-capture';

const store = usePmBookStore();

const rawText = ref('');
const selectedProjectId = ref<string>('');
const mode = ref<CaptureMode>('signal');
const dueDate = ref<string>('');
const selectedModuleId = ref<string>('');
const textareaRef = ref<{ focus: () => void } | null>(null);
const submitting = ref(false);
let captureSession = 0;
let captureTokenCounter = 0;
let pendingSubmission: {
  namespace: string;
  token: string;
  kind: 'signal' | 'item';
  recordId: string;
  draft: QuickCaptureDraft;
  session: number;
} | null = null;
let captureNamespace = getActiveDraftNamespace();
let restoringDraft = false;

function nextCaptureToken(): string {
  captureTokenCounter += 1;
  return `qc-${Date.now()}-${captureTokenCounter}`;
}

function findPendingCaptureRecord(pending: NonNullable<typeof pendingSubmission>): SignalCapture | WorkItem | undefined {
  if (pending.kind === 'signal') {
    return (
      store.signals.find((s) => (s as TaggedQuickCaptureRecord).__quickCaptureToken === pending.token) ??
      store.signals.find((s) => s.id === pending.recordId)
    );
  }
  return (
    store.workItems.find((w) => (w as TaggedQuickCaptureRecord).__quickCaptureToken === pending.token) ??
    store.workItems.find((w) => w.id === pending.recordId)
  );
}

function restoreCaptureDraft(): void {
  restoringDraft = true;
  try {
    const draft = loadFormDraft<QuickCaptureDraft>(QUICK_CAPTURE_DRAFT_KEY);
    if (draft && (draft.rawText || draft.dueDate || draft.selectedModuleId)) {
      rawText.value = draft.rawText ?? '';
      selectedProjectId.value = draft.selectedProjectId ?? store.activeTab.projectId ?? '';
      mode.value = draft.mode === '需求' || draft.mode === '任务' || draft.mode === 'signal' ? draft.mode : 'signal';
      dueDate.value = draft.dueDate ?? '';
      selectedModuleId.value = draft.selectedModuleId ?? '';
    } else {
      rawText.value = '';
      selectedProjectId.value = store.activeTab.projectId ?? '';
      mode.value = 'signal';
      dueDate.value = '';
      selectedModuleId.value = '';
    }
  } finally {
    restoringDraft = false;
  }
}

watch(
  () => store.quickCaptureOpen,
  async (open) => {
    if (open) {
      captureSession += 1;
      captureNamespace = getActiveDraftNamespace();
      if (pendingSubmission && (!store.hasUnsavedLocalChanges() || pendingSubmission.namespace !== captureNamespace)) {
        pendingSubmission = null;
      }
      restoreCaptureDraft();
      await nextTick();
      textareaRef.value?.focus();
    }
  }
);

const isDirty = computed<boolean>(() =>
  Boolean(rawText.value.trim() || dueDate.value.trim() || selectedModuleId.value)
);

watch([rawText, selectedProjectId, mode, dueDate, selectedModuleId], () => {
  if (!store.quickCaptureOpen || restoringDraft || captureNamespace !== getActiveDraftNamespace()) return;
  if (isDirty.value) {
    saveFormDraft<QuickCaptureDraft>(QUICK_CAPTURE_DRAFT_KEY, {
      rawText: rawText.value,
      selectedProjectId: selectedProjectId.value,
      mode: mode.value,
      dueDate: dueDate.value,
      selectedModuleId: selectedModuleId.value,
    });
  } else {
    clearFormDraft(QUICK_CAPTURE_DRAFT_KEY);
  }
}, { flush: 'sync' });

watch(() => store.workspaceTransitionLabel, (label, previous) => {
  if (label || !previous || !store.quickCaptureOpen) return;
  const nextNamespace = getActiveDraftNamespace();
  if (nextNamespace === captureNamespace) return;
  captureNamespace = nextNamespace;
  captureSession += 1;
  restoreCaptureDraft();
});

const detectedHashStrings = computed<string[]>(() => {
  return rawText.value.match(/#([^\s，。；@#,.]+)/g) ?? [];
});

function matchProjectToken(rawToken: string): Project | undefined {
  const token = rawToken.trim();
  if (!token) return undefined;
  const lower = token.toLowerCase();
  const isExact = (p: Project): boolean =>
    p.name.toLowerCase() === lower ||
    p.code.toLowerCase() === lower ||
    p.id.toLowerCase() === lower;
  const isFuzzy = (p: Project): boolean =>
    p.name.toLowerCase().includes(lower) || p.code.toLowerCase().includes(lower);

  return (
    store.activeProjects.find(isExact) ??
    store.archivedProjects.find(isExact) ??
    store.activeProjects.find(isFuzzy) ??
    store.archivedProjects.find(isFuzzy)
  );
}

const parsedMentions = computed<Person[]>(() => {
  const ids = extractMentionedPersonIds(rawText.value, store.activePeople);
  const found = ids.map((id) => store.getPerson(id));
  for (const { id, name } of temporaryMentionsInText(rawText.value)) {
    if (found.some((person) => person.id === id)) continue;
    found.push(store.people.find((person) => person.id === id) ?? {
      id, name, short: name.slice(0, 1), title: '', dept: '', capacityHours: 0, external: true, temporary: true, tags: [],
    });
  }
  return found;
});

const defaultDirectOwner = computed<Person>(() => {
  return store.getPerson('U-ME');
});

const parsedProject = computed<Project | null>(() => {
  const matches = [...rawText.value.matchAll(/#([^\s@#，。,.]+)/g)];
  for (const m of matches) {
    const proj = matchProjectToken(m[1]);
    if (proj) return proj;
  }
  return null;
});

const selectedArchivedProject = computed<Project | null>(() => {
  if (!selectedProjectId.value) return null;
  const proj = store.getProject(selectedProjectId.value);
  return proj?.archived ? proj : null;
});

const selectableModules = computed<Array<{ id: string; label: string }>>(() => {
  const pid = selectedProjectId.value;
  const targetContracts = pid
    ? store.contracts.filter((c) => c.projectId === pid)
    : store.contracts;
  const list: Array<{ id: string; label: string }> = [];
  for (const ct of targetContracts) {
    const flat = flattenHierarchyTree(ct.modules ?? [], (m) => m.name);
    for (const { node, depth } of flat) {
      const indent = depth > 0 ? '· '.repeat(depth) : '';
      const code = node.code ? `${node.code} ` : '';
      const prefix = !pid && ct.name ? `[${ct.name.slice(0, 8)}] ` : '';
      list.push({
        id: node.id,
        label: `${prefix}${indent}${code}${node.name}${node.scope === 'out' ? ' (合同外)' : ''}`,
      });
    }
  }
  return list;
});

const selectableModuleOptions = computed<SearchableSelectOption[]>(() =>
  selectableModules.value.map((m) => ({ value: m.id, label: m.label }))
);

watch(parsedProject, (proj) => {
  if (proj) {
    selectedProjectId.value = proj.id;
  }
});

watch(selectedProjectId, () => {
  if (selectedModuleId.value && !selectableModules.value.some((m) => m.id === selectedModuleId.value)) {
    selectedModuleId.value = '';
  }
});

function forceClose(): void {
  store.quickCaptureOpen = false;
}

function requestClose(): void {
  if (submitting.value) return;
  guardDirtyFormClose({
    isDirty: isDirty.value,
    openConfirmDialog: store.openConfirmDialog,
    onDiscardAndClose: forceClose,
  });
}

function resetAndCloseAfterSubmit(): void {
  restoringDraft = true;
  try {
    clearFormDraft(QUICK_CAPTURE_DRAFT_KEY);
    rawText.value = '';
    dueDate.value = '';
    selectedModuleId.value = '';
    forceClose();
  } finally {
    restoringDraft = false;
  }
}

function currentDraft(): QuickCaptureDraft {
  return {
    rawText: rawText.value,
    selectedProjectId: selectedProjectId.value,
    mode: mode.value,
    dueDate: dueDate.value,
    selectedModuleId: selectedModuleId.value,
  };
}

async function finishSubmission(pending: NonNullable<typeof pendingSubmission>): Promise<void> {
  submitting.value = true;
  try {
    const saved = await store.flushPendingPersistence();
    if (!saved) {
      store.pushToast('保存未成功，速记内容已保留；请检查存储后重试', 'error');
      return;
    }
    if (pendingSubmission === pending) pendingSubmission = null;
    if (getActiveDraftNamespace() !== pending.namespace || !store.quickCaptureOpen || captureSession !== pending.session) return;
    if (JSON.stringify(currentDraft()) !== JSON.stringify(pending.draft)) {
      store.pushToast('上一条速记已保存，继续编辑的内容已保留', 'info');
      return;
    }
    resetAndCloseAfterSubmit();
  } catch {
    store.pushToast('保存未成功，速记内容已保留；请检查存储后重试', 'error');
  } finally {
    submitting.value = false;
  }
}

function submitCapture(asSignal: boolean): void {
  if (submitting.value) return;
  const namespace = getActiveDraftNamespace();
  const text = rawText.value.trim();
  const targetKind: 'signal' | 'item' = asSignal ? 'signal' : 'item';
  const nextDraft = currentDraft();
  const pending = pendingSubmission && pendingSubmission.namespace === namespace ? pendingSubmission : null;
  const existing = pending ? findPendingCaptureRecord(pending) : undefined;

  if (pending && existing) {
    if (!text) return;
    if (pending.kind === targetKind && JSON.stringify(nextDraft) === JSON.stringify(pending.draft)) {
      // Exact retry of the existing unpersisted save, without creating a duplicate.
      pending.session = captureSession;
      void finishSubmission(pending);
      return;
    }
    if (pending.kind === targetKind) {
      let updated: SignalCapture | WorkItem | null;
      if (asSignal) {
        updated = store.updatePendingSignal(existing.id, text, selectedProjectId.value, parsedMentions.value.map((p) => p.id));
      } else {
        const { title, summary } = splitQuickCapture(text);
        const itemType: CanonicalWorkItemType = mode.value === '需求' ? '需求' : '任务';
        const modLookup = selectedModuleId.value
          ? findContractAndModule(store.contracts, undefined, selectedModuleId.value)
          : { contract: null, module: null, moduleAncestors: [] };
        updated = store.updatePendingQuickCaptureItem(existing.id, {
          title,
          summary,
          type: itemType,
          projectId: selectedProjectId.value || modLookup.contract?.projectId || '',
          dueDate: dueDate.value.trim(),
          contractId: modLookup.contract?.id ?? '',
          contractModuleId: modLookup.module?.id ?? '',
          contractScope: modLookup.module?.scope,
          rawText: text,
          sourceLabel: `速记 · ${store.currentDate}`,
        });
      }
      if (!updated) return;
      pending.recordId = updated.id;
      pending.draft = nextDraft;
      pending.session = captureSession;
      void finishSubmission(pending);
      return;
    }
    if (!store.discardPendingQuickCapture(pending.kind, existing.id)) return;
  }

  pendingSubmission = null;
  if (!text) return;
  const token = nextCaptureToken();
  if (asSignal) {
    const created = store.addSignal(text, selectedProjectId.value, parsedMentions.value.map((p) => p.id));
    if (!created) return;
    (created as TaggedQuickCaptureRecord).__quickCaptureToken = token;
    pendingSubmission = { namespace, token, kind: 'signal', recordId: created.id, draft: nextDraft, session: captureSession };
    void finishSubmission(pendingSubmission);
    return;
  }
  const { title, summary } = splitQuickCapture(text);
  const itemType: CanonicalWorkItemType = mode.value === '需求' ? '需求' : '任务';
  const ownerId = defaultDirectOwner.value.id || 'U-ME';
  const modLookup = selectedModuleId.value
    ? findContractAndModule(store.contracts, undefined, selectedModuleId.value)
    : { contract: null, module: null, moduleAncestors: [] };

  const created = store.createWorkItem({
    title,
    type: itemType,
    projectId: selectedProjectId.value || modLookup.contract?.projectId || '',
    ownerId,
    dueDate: dueDate.value.trim() || undefined,
    contractId: modLookup.contract?.id || undefined,
    contractModuleId: modLookup.module?.id || undefined,
    contractScope: modLookup.module?.scope,
    summary,
    sources: [{ type: '手工记录', refId: '', label: `速记 · ${store.currentDate}`, quote: text }],
  });
  if (!created) return;
  (created as TaggedQuickCaptureRecord).__quickCaptureToken = token;
  pendingSubmission = { namespace, token, kind: 'item', recordId: created.id, draft: nextDraft, session: captureSession };
  void finishSubmission(pendingSubmission);
}

function submitToInbox(): void { submitCapture(true); }
function submitDirectWorkItem(): void { submitCapture(false); }

function handleEnter(event: KeyboardEvent): void {
  if (event.metaKey || event.ctrlKey) {
    submitDirectWorkItem();
    return;
  }
  if (mode.value === 'signal') {
    submitToInbox();
  } else {
    submitDirectWorkItem();
  }
}

function handlePrimaryClick(): void {
  if (mode.value === 'signal') {
    submitToInbox();
  } else {
    submitDirectWorkItem();
  }
}
</script>

<template>
  <div
    v-if="store.quickCaptureOpen"
    class="modal-backdrop"
    role="dialog"
    aria-modal="true"
    aria-label="全局随手记"
    @keydown.esc.prevent.stop="requestClose"
  >
    <div class="quick-capture-card">
      <div class="qc-header">
        <span class="qc-title">⚡ 随手记 · 先记录事实，再结构化</span>
        <span class="qc-hint">
          支持输入 <code>@姓名</code>（转为任务时加入参与人）、<code>#项目名</code> ·
          <kbd>Enter</kbd> 提交 · <kbd>Shift+Enter</kbd> 换行 · 首行标题、后续为摘要
        </span>
      </div>

      <MentionEditor
        id="qcInput"
        ref="textareaRef"
        v-model="rawText"
        rows="3"
        placeholder="例如：领导刚才在沟通会上说外部数据采购要再补两家比选报价，下周二找 @李薇 @张总 过一下 #项目名"
        @keydown.enter.exact.prevent="handleEnter"
        @keydown.meta.enter.prevent="submitDirectWorkItem"
        @keydown.ctrl.enter.prevent="submitDirectWorkItem"
      />

      <div v-if="parsedMentions.length > 0 || detectedHashStrings.length > 0" class="qc-detected">
        <span
          v-for="person in parsedMentions"
          :key="`m-${person.id}`"
          class="pill"
          :class="person.external ? 'violet' : 'accent'"
        >
          @{{ person.name }}{{ person.temporary ? ' (临时)' : person.external ? ' (外部)' : '' }}
        </span>
        <span
          v-for="tag in detectedHashStrings"
          :key="`h-${tag}`"
          class="pill ok"
        >
          识别项目 {{ tag }}
        </span>
        <span
          v-if="parsedMentions.length > 0 && mode !== 'signal'"
          class="qc-mention-note"
        >
          仅创建 1 条{{ mode }}（负责人：{{ defaultDirectOwner.name }}），并将 {{ parsedMentions.length }} 位加入参与人
        </span>
      </div>

      <div class="qc-footer">
        <div class="qc-options">
          <select v-model="selectedProjectId" class="mini-select" aria-label="选择归属项目">
            <option value="">暂不指定项目 (自动识别)</option>
            <option v-for="proj in store.activeProjects" :key="proj.id" :value="proj.id">
              {{ proj.name }}
            </option>
            <option v-if="selectedArchivedProject" :value="selectedArchivedProject.id">
              {{ selectedArchivedProject.name }}（已归档）
            </option>
          </select>

          <select v-model="mode" class="mini-select" aria-label="选择录入类型">
            <option value="signal">先放收件箱 (待梳理)</option>
            <option value="任务">直接建为 · 任务 (默认)</option>
            <option value="需求">直接建为 · 需求</option>
          </select>

          <template v-if="mode !== 'signal'">
            <input
              v-model="dueDate"
              type="date"
              class="mini-input mono tabular qc-due-input"
              title="可选截止日期（可留空）"
              aria-label="截止日期（可选）"
            />
            <SearchableSelect
              v-model="selectedModuleId"
              class="qc-module-select"
              aria-label="关联合同功能模块（可选）"
              search-placeholder="搜索模块编码或名称..."
              :empty-option="{ value: '', label: '合同模块（可选/不绑定）' }"
              :options="selectableModuleOptions"
            />
          </template>
        </div>

        <div class="qc-btns">
          <button type="button" class="btn-ghost" @click="requestClose">取消 (Esc)</button>
          <button
            type="button"
            class="btn-primary"
            :disabled="submitting || !rawText.trim()"
            @click="handlePrimaryClick"
          >
            {{ submitting ? '正在保存…' : mode === 'signal' ? '存入收件箱' : `创建${mode}` }}
          </button>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.quick-capture-card {
  width: min(640px, 92vw);
  background: var(--bg-surface);
  border-radius: var(--radius-lg);
  box-shadow: var(--shadow-float);
  overflow: hidden;
}

.qc-header {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 12px 14px 10px;
  background: var(--bg-surface-2);
  border-bottom: 1px solid var(--border-hairline);
}

.qc-title {
  font-size: 13.5px;
  font-weight: 650;
  color: var(--text-primary);
}

.qc-hint {
  font-size: 11.5px;
  color: var(--text-muted);
  line-height: 1.45;
}

.quick-capture-card :deep(textarea) {
  width: 100%;
  border: none;
  background: transparent;
  padding: 12px 14px;
  font-size: 13.5px;
  line-height: 1.5;
  resize: none;
  outline: none;
  color: var(--text-primary);
}

.qc-detected {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
  padding: 6px 14px 10px;
}

.qc-mention-note {
  font-size: 11px;
  color: var(--text-muted);
  margin-left: 4px;
}

.qc-footer {
  display: flex;
  flex-direction: column;
  align-items: stretch;
  flex-wrap: wrap;
  gap: 8px;
  padding: 10px 14px;
  background: var(--bg-surface-2);
  border-top: 1px solid var(--border-hairline);
}

.qc-options {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
}

.qc-due-input {
  width: 132px;
}

.qc-module-select {
  max-width: 210px;
}

.qc-btns {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 8px;
}
</style>
