<script setup lang="ts">
import { nextTick, ref, watch } from 'vue';
import { usePmBookStore } from '@/stores/pmbook';
import type { AiCitation } from '@/types/pmbook';

const store = usePmBookStore();
const draft = ref('');
const messagesEl = ref<HTMLElement | null>(null);

const presetPrompts = [
  { label: '查已搁置/终止脉络', prompt: '领导提过但搁置或已终止的历史想法有哪些？' },
  { label: '查14天停滞事项', prompt: '目前有哪些超过14天停滞未推进的事项？' },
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

function submitQuestion(q?: string): void {
  const text = (q ?? draft.value).trim();
  if (!text) return;
  store.askAi(text);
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
      <div style="min-width: 0; flex: 1">
        <div class="panel-title" style="color: var(--violet)">✦ AI 项目记忆与历史追溯助手</div>
        <div style="font-size: 11px; color: var(--text-muted); margin-top: 2px; line-height: 1.35">
          本地规则检索助理（尚未接入大模型 API · 仅基于本地字段汇总）
        </div>
      </div>
      <button
        type="button"
        class="icon-btn"
        style="flex-shrink: 0"
        title="关闭 AI 记忆抽屉"
        aria-label="关闭 AI 记忆抽屉"
        @click="store.aiOpen = false"
      >
        ✕
      </button>
    </div>

    <div
      style="
        padding: 8px 12px;
        border-bottom: 1px solid var(--border-hairline);
        display: flex;
        gap: 5px;
        flex-wrap: wrap;
        background: var(--bg-surface);
      "
    >
      <button
        v-for="item in presetPrompts"
        :key="item.label"
        type="button"
        class="btn-secondary"
        style="height: 24px; font-size: 11px"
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
        style="white-space: pre-line"
      >
        <div>{{ msg.text }}</div>
        <div
          v-if="msg.cites && msg.cites.length > 0"
          style="
            margin-top: 8px;
            padding-top: 6px;
            border-top: 1px solid var(--border-hairline);
            display: flex;
            flex-wrap: wrap;
            gap: 5px;
          "
        >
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

    <form
      style="
        padding: 10px 12px;
        border-top: 1px solid var(--border-hairline);
        background: var(--bg-surface);
        display: flex;
        gap: 6px;
      "
      @submit.prevent="submitQuestion()"
    >
      <input
        v-model="draft"
        type="text"
        class="mini-input"
        style="flex: 1"
        placeholder="提问任意项目、会议决策、领导要求或缺口..."
      />
      <button type="submit" class="btn-primary" :disabled="!draft.trim()">询问</button>
    </form>
  </aside>
</template>
