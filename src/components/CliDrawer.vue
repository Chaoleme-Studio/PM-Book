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
    <div class="cli-head" style="flex-wrap: wrap; row-gap: 4px; column-gap: 10px">
      <div style="display: flex; align-items: center; gap: 8px; flex-wrap: wrap; min-width: 0">
        <span style="color: #f8fafc"><strong>pmbook-cli</strong></span>
        <span style="color: #94a3b8">
          内置快捷查询面板（只读预览 · 完整写入与批处理请在终端运行 <code style="color: #bae6fd">pnpm run pmbook</code>）
        </span>
      </div>
      <div style="display: flex; align-items: center; gap: 10px; flex-shrink: 0; overflow-x: auto">
        <button
          v-for="item in quickCommands"
          :key="item.cmd"
          type="button"
          class="text-btn"
          style="color: #93c5fd"
          @click="execute(item.cmd)"
        >
          {{ item.label }}
        </button>
        <button
          type="button"
          class="text-btn"
          style="color: #94a3b8"
          @click="store.runCliCommand('clear')"
        >
          clear
        </button>
        <button
          type="button"
          class="text-btn"
          style="color: #94a3b8"
          @click="store.cliOpen = false"
        >
          隐藏 ✕
        </button>
      </div>
    </div>

    <div ref="outputEl" class="cli-output">{{ store.cliLines.join('\n') }}</div>

    <form class="cli-input-row" @submit.prevent="execute()">
      <span style="color: #38bdf8">pmbook&gt;</span>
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
