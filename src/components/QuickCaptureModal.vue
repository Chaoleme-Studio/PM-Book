<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue';
import { usePmBookStore } from '@/stores/pmbook';
import type { Person, Project, WorkItemType } from '@/types/pmbook';

const store = usePmBookStore();

type CaptureMode = 'signal' | WorkItemType;

const rawText = ref('');
const selectedProjectId = ref<string>('');
const mode = ref<CaptureMode>('signal');
const textareaRef = ref<HTMLTextAreaElement | null>(null);

watch(
  () => store.quickCaptureOpen,
  async (open) => {
    if (open) {
      rawText.value = '';
      selectedProjectId.value = store.activeTab.projectId ?? '';
      mode.value = 'signal';
      await nextTick();
      textareaRef.value?.focus();
    }
  }
);

const detectedMentionStrings = computed<string[]>(() => {
  return rawText.value.match(/@([^\s，。；@#,.]+)/g) ?? [];
});

const detectedHashStrings = computed<string[]>(() => {
  return rawText.value.match(/#([^\s，。；@#,.]+)/g) ?? [];
});

function matchPersonToken(rawToken: string): Person | undefined {
  const token = rawToken.trim();
  if (!token) return undefined;
  const lower = token.toLowerCase();
  const isExact = (p: Person): boolean =>
    p.name.toLowerCase() === lower ||
    p.short.toLowerCase() === lower ||
    p.id.toLowerCase() === lower ||
    p.name.split(/[\s(（]/)[0].toLowerCase() === lower;
  const isFuzzy = (p: Person): boolean => p.name.toLowerCase().includes(lower);

  return (
    store.activePeople.find(isExact) ??
    store.archivedPeople.find(isExact) ??
    store.activePeople.find(isFuzzy) ??
    store.archivedPeople.find(isFuzzy)
  );
}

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
  const matches = [...rawText.value.matchAll(/@([^\s@#，。,.]+)/g)];
  const found: Person[] = [];
  const seen = new Set<string>();
  for (const m of matches) {
    const person = matchPersonToken(m[1]);
    if (person && !seen.has(person.id)) {
      seen.add(person.id);
      found.push(person);
    }
  }
  return found;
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

watch(parsedProject, (proj) => {
  if (proj) {
    selectedProjectId.value = proj.id;
  }
});

function close(): void {
  store.quickCaptureOpen = false;
}

function submitToInbox(): void {
  const text = rawText.value.trim();
  if (!text) return;
  const mentions = parsedMentions.value.map((p) => p.id);
  store.addSignal(text, selectedProjectId.value, mentions);
  close();
}

function submitDirectWorkItem(): void {
  const text = rawText.value.trim();
  if (!text) return;
  const cleanTitle = text.replace(/#\S+/g, '').replace(/@\S+/g, '').trim() || text;
  const itemType: WorkItemType = mode.value === 'signal' ? '专项' : mode.value;
  const ownerId = parsedMentions.value[0]?.id ?? 'U-ME';
  store.quickCreateWorkItem(cleanTitle, itemType, selectedProjectId.value || null, ownerId);
  close();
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
    @click.self="close"
    @keydown.esc.prevent="close"
  >
    <div class="quick-capture-card">
      <div class="qc-header">
        <span class="qc-title">⚡ 随手记 · 先记录事实，再结构化</span>
        <span class="qc-hint">
          支持输入 <code>@姓名</code> 关联人员、<code>#项目名</code> 归类项目 ·
          <kbd>Enter</kbd> 入收件箱 / <kbd>⌘Enter</kbd> 直接建事项
        </span>
      </div>

      <textarea
        id="qcInput"
        ref="textareaRef"
        v-model="rawText"
        rows="3"
        placeholder="例如：领导刚才在沟通会上说外部数据采购要再补两家比选报价，下周二找 @李薇 过一下 #项目名"
        @keydown.enter.exact.prevent="handleEnter"
        @keydown.meta.enter.prevent="submitDirectWorkItem"
        @keydown.ctrl.enter.prevent="submitDirectWorkItem"
      />

      <div class="qc-detected">
        <span
          v-for="mention in detectedMentionStrings"
          :key="`m-${mention}`"
          class="pill accent"
        >
          识别人员 {{ mention }}
        </span>
        <span
          v-for="tag in detectedHashStrings"
          :key="`h-${tag}`"
          class="pill ok"
        >
          识别项目 {{ tag }}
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
            <option value="专项">直接建为 · 专项事项</option>
            <option value="需求">直接建为 · 需求</option>
            <option value="任务">直接建为 · 任务</option>
            <option value="问题">直接建为 · 问题/风险</option>
            <option value="行动项">直接建为 · 会议行动</option>
          </select>
        </div>

        <div class="qc-btns">
          <button type="button" class="btn-ghost" @click="close">取消 (Esc)</button>
          <button
            type="button"
            class="btn-primary"
            :disabled="!rawText.trim()"
            @click="handlePrimaryClick"
          >
            保存记录
          </button>
        </div>
      </div>
    </div>
  </div>
</template>
