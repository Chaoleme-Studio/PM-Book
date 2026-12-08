<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue';
import MentionEditor from '@/components/MentionEditor.vue';
import { usePmBookStore } from '@/stores/pmbook';
import { clearFormDraft, guardDirtyFormClose, loadFormDraft, saveFormDraft } from '@/utils/drafts';
import { findContractAndModule, flattenHierarchyTree } from '@/utils/hierarchyRollup';
import { temporaryMentionsInText } from '@/utils/mentions';
import { extractMentionedPersonIds } from '@/utils/v2Migration';
import type { CanonicalWorkItemType, Person, Project } from '@/types/pmbook';

type CaptureMode = 'signal' | CanonicalWorkItemType;

interface QuickCaptureDraft {
  rawText: string;
  selectedProjectId: string;
  mode: CaptureMode;
  dueDate: string;
  selectedModuleId: string;
}

const QUICK_CAPTURE_DRAFT_KEY = 'quick-capture';

const store = usePmBookStore();

const rawText = ref('');
const selectedProjectId = ref<string>('');
const mode = ref<CaptureMode>('signal');
const dueDate = ref<string>('');
const selectedModuleId = ref<string>('');
const textareaRef = ref<{ focus: () => void } | null>(null);

watch(
  () => store.quickCaptureOpen,
  async (open) => {
    if (open) {
      const draft = loadFormDraft<QuickCaptureDraft>(QUICK_CAPTURE_DRAFT_KEY);
      if (draft && (draft.rawText || draft.dueDate || draft.selectedModuleId)) {
        rawText.value = draft.rawText ?? '';
        selectedProjectId.value = draft.selectedProjectId ?? store.activeTab.projectId ?? '';
        mode.value =
          draft.mode === '需求' || draft.mode === '任务' || draft.mode === 'signal'
            ? draft.mode
            : 'signal';
        dueDate.value = draft.dueDate ?? '';
        selectedModuleId.value = draft.selectedModuleId ?? '';
      } else {
        rawText.value = '';
        selectedProjectId.value = store.activeTab.projectId ?? '';
        mode.value = 'signal';
        dueDate.value = '';
        selectedModuleId.value = '';
      }
      await nextTick();
      textareaRef.value?.focus();
    }
  }
);

const isDirty = computed<boolean>(() =>
  Boolean(rawText.value.trim() || dueDate.value.trim() || selectedModuleId.value)
);

watch([rawText, selectedProjectId, mode, dueDate, selectedModuleId], () => {
  if (!store.quickCaptureOpen) return;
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
  guardDirtyFormClose({
    isDirty: isDirty.value,
    openConfirmDialog: store.openConfirmDialog,
    onDiscardAndClose: forceClose,
  });
}

function resetAndCloseAfterSubmit(): void {
  clearFormDraft(QUICK_CAPTURE_DRAFT_KEY);
  rawText.value = '';
  dueDate.value = '';
  selectedModuleId.value = '';
  forceClose();
}

function submitToInbox(): void {
  const text = rawText.value.trim();
  if (!text) return;
  const mentions = parsedMentions.value.map((p) => p.id);
  store.addSignal(text, selectedProjectId.value, mentions);
  resetAndCloseAfterSubmit();
}

function submitDirectWorkItem(): void {
  const text = rawText.value.trim();
  if (!text) return;
  const cleanTitle = text.replace(/#\S+/g, '').replace(/@\S+/g, '').trim() || text;
  const itemType: CanonicalWorkItemType = mode.value === '需求' ? '需求' : '任务';
  const ownerId = defaultDirectOwner.value.id || 'U-ME';
  const modLookup = selectedModuleId.value
    ? findContractAndModule(store.contracts, undefined, selectedModuleId.value)
    : { contract: null, module: null, moduleAncestors: [] };

  store.createWorkItem({
    title: cleanTitle,
    type: itemType,
    projectId: selectedProjectId.value || modLookup.contract?.projectId || '',
    ownerId,
    dueDate: dueDate.value.trim() || undefined,
    contractId: modLookup.contract?.id || undefined,
    contractModuleId: modLookup.module?.id || undefined,
    contractScope: modLookup.module?.scope,
    summary: text,
  });
  resetAndCloseAfterSubmit();
}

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
          <kbd>Enter</kbd> 入收件箱 / <kbd>⌘Enter</kbd> 直接建任务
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
          style="font-size: 11px; color: var(--text-muted); margin-left: 4px"
        >
          仅创建 1 条{{ mode }}（负责人：{{ defaultDirectOwner.name }}），并将 {{ parsedMentions.length }} 位加入参与人
        </span>
      </div>

      <div class="qc-footer" style="flex-direction: column; align-items: stretch; gap: 8px">
        <div class="qc-options" style="flex-wrap: wrap">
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
              class="mini-input mono tabular"
              style="width: 132px"
              title="可选截止日期（可留空）"
              aria-label="截止日期（可选）"
            />
            <select
              v-model="selectedModuleId"
              class="mini-select"
              style="max-width: 210px"
              aria-label="关联合同功能模块（可选）"
            >
              <option value="">合同模块（可选/不绑定）</option>
              <option v-for="m in selectableModules" :key="m.id" :value="m.id">
                {{ m.label }}
              </option>
            </select>
          </template>
        </div>

        <div class="qc-btns" style="justify-content: flex-end">
          <button type="button" class="btn-ghost" @click="requestClose">取消 (Esc)</button>
          <button
            type="button"
            class="btn-primary"
            :disabled="!rawText.trim()"
            @click="handlePrimaryClick"
          >
            {{ mode === 'signal' ? '存入收件箱' : `创建${mode}` }}
          </button>
        </div>
      </div>
    </div>
  </div>
</template>
