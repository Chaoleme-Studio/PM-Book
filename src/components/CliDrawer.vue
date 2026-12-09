<script setup lang="ts">
import { nextTick, ref, watch } from 'vue';
import { usePmBookStore } from '@/stores/pmbook';

const store = usePmBookStore();
const cmdInput = ref('');
const history = ref<string[]>([]);
const historyIdx = ref(-1);
const outputEl = ref<HTMLElement | null>(null);
const inputRef = ref<HTMLInputElement | null>(null);

const quickCommands = [
  { label: 'items stale', cmd: 'pmbook items stale --days 14' },
  { label: 'resources inventory', cmd: 'pmbook resources inventory' },
  { label: 'people load', cmd: 'pmbook people load' },
  { label: 'reports preview', cmd: 'pmbook reports preview' },
];

watch(
  () => store.cliLines.length,
  async () => {
    await nextTick();
    if (outputEl.value) {
      outputEl.value.scrollTop = outputEl.value.scrollHeight;
    }
  }
);

watch(
  () => store.cliOpen,
  async (open) => {
    if (open) {
      await nextTick();
      inputRef.value?.focus();
      if (outputEl.value) {
        outputEl.value.scrollTop = outputEl.value.scrollHeight;
      }
    }
  }
);

function execute(raw?: string): void {
  const cmd = (raw ?? cmdInput.value).trim();
  if (!cmd) return;
  history.value.unshift(cmd);
  historyIdx.value = -1;
  store.runCliCommand(cmd);
  if (!raw) cmdInput.value = '';
}

function cycleHistory(dir: 1 | -1): void {
  if (history.value.length === 0) return;
  const next = historyIdx.value + dir;
  if (next < 0) {
    historyIdx.value = -1;
    cmdInput.value = '';
    return;
  }
  if (next < history.value.length) {
    historyIdx.value = next;
    cmdInput.value = history.value[next];
  }
}
</script>

<template>
  <section v-if="store.cliOpen" class="cli-drawer" aria-label="PM Book 本地 CLI 控制台">
    <div class="cli-head">
      <div class="cli-head-info">
        <span class="cli-brand"><strong>pmbook-cli</strong></span>
        <span class="cli-hint">
          内置快捷查询面板（只读预览 · 完整写入与批处理请在终端运行 <code class="cli-hint-code">pnpm run pmbook</code>）
        </span>
      </div>
      <div class="cli-head-actions">
        <button
          v-for="item in quickCommands"
          :key="item.cmd"
          type="button"
          class="text-btn cli-quick-btn"
          @click="execute(item.cmd)"
        >
          {{ item.label }}
        </button>
        <button
          type="button"
          class="text-btn cli-ctrl-btn"
          @click="store.runCliCommand('clear')"
        >
          clear
        </button>
        <button
          type="button"
          class="text-btn cli-ctrl-btn"
          @click="store.cliOpen = false"
        >
          隐藏 ✕
        </button>
      </div>
    </div>

    <div ref="outputEl" class="cli-output">{{ store.cliLines.join('\n') }}</div>

    <form class="cli-input-row" @submit.prevent="execute()">
      <span class="cli-prompt">pmbook&gt;</span>
      <input
        ref="inputRef"
        v-model="cmdInput"
        type="text"
        placeholder="输入命令如: pmbook items stale --days 14 或 help"
        @keydown.up.prevent="cycleHistory(1)"
        @keydown.down.prevent="cycleHistory(-1)"
      />
    </form>
  </section>
</template>

<style scoped>
.cli-drawer {
  height: 220px;
  flex-shrink: 0;
  display: flex;
  flex-direction: column;
  background: #0f172a;
  color: #e2e8f0;
  border-top: 1px solid var(--border-strong);
  font-family: var(--font-mono);
  font-size: 12px;
}

.cli-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  row-gap: 4px;
  column-gap: 10px;
  padding: 6px 12px;
  background: #1e293b;
  border-bottom: 1px solid rgba(148, 163, 184, 0.16);
  font-size: 11.5px;
}

.cli-head-info {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  min-width: 0;
}

.cli-brand {
  color: #f8fafc;
}

.cli-hint {
  color: #94a3b8;
}

.cli-hint-code {
  color: #bae6fd;
  background: rgba(15, 23, 42, 0.55);
}

.cli-head-actions {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-shrink: 0;
  overflow-x: auto;
}

.cli-quick-btn {
  color: #93c5fd;
}

.cli-ctrl-btn {
  color: #94a3b8;
}

.cli-output {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 8px 12px;
  white-space: pre-wrap;
  word-break: break-word;
  line-height: 1.5;
  color: #e2e8f0;
  font-size: 12px;
}

.cli-input-row {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 6px 12px;
  border-top: 1px solid rgba(148, 163, 184, 0.16);
  background: #0b1120;
}

.cli-prompt {
  color: #38bdf8;
  flex-shrink: 0;
}

.cli-input-row input {
  flex: 1;
  min-width: 0;
  border: none;
  background: transparent;
  color: #f8fafc;
  font-family: inherit;
  font-size: 12px;
  outline: none;
}
</style>
