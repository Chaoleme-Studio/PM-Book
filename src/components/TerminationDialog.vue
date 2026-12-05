<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue';
import { usePmBookStore } from '@/stores/pmbook';

const store = usePmBookStore();
const reason = ref('');
const inputRef = ref<HTMLInputElement | null>(null);

const presetReasons = [
  '甲方预算调整取消本需求',
  '存在税务或安全合规风险，决策不再实施',
  '已有替代方案覆盖，无需重复建设',
  '试点期业务价值未达预期，正式终止',
];

const targetItem = computed(() =>
  store.terminatingItemId
    ? store.workItems.find((w) => w.id === store.terminatingItemId) ?? null
    : null
);

watch(
  () => store.terminatingItemId,
  async (val) => {
    if (val) {
      reason.value = '';
      await nextTick();
      inputRef.value?.focus();
    }
  }
);

function cancel(): void {
  store.terminatingItemId = null;
}

function submit(): void {
  if (!targetItem.value || !reason.value.trim()) return;
  store.confirmTerminateWorkItem(targetItem.value.id, reason.value.trim());
}
</script>

<template>
  <div
    v-if="targetItem"
    class="modal-backdrop"
    role="dialog"
    aria-modal="true"
    aria-labelledby="terminate-title"
    @click.self="cancel"
    @keydown.esc.prevent="cancel"
  >
    <div class="action-modal-card" style="display: flex; flex-direction: column; gap: 12px">
      <div style="display: flex; align-items: flex-start; justify-content: space-between; gap: 10px">
        <div>
          <h3 id="terminate-title" style="margin: 0; font-size: 14.5px; font-weight: 650">
            终止事项 {{ targetItem.id }} · 留一句决策原因
          </h3>
          <p style="margin: 4px 0 0; font-size: 12px; color: var(--text-muted)">
            终止后的事项不再每天提醒，但会永久保留全部会议、文件与工时记录。
          </p>
        </div>
        <button
          type="button"
          class="icon-btn"
          title="取消"
          aria-label="取消"
          @click="cancel"
        >
          ✕
        </button>
      </div>

      <div
        style="
          padding: 8px 10px;
          border-radius: var(--radius-sm);
          background: var(--bg-surface-2);
          border: 1px solid var(--border-hairline);
          font-size: 12.5px;
          font-weight: 550;
        "
      >
        {{ targetItem.title }}
      </div>

      <div class="field-group">
        <label for="termReasonInput" class="field-label">
          终止原因 <span style="color: var(--danger)">*</span>
        </label>
        <input
          id="termReasonInput"
          ref="inputRef"
          v-model="reason"
          type="text"
          class="field-input"
          placeholder="例如：合规评估未通过 / 领导口头确认取消..."
          @keydown.enter.prevent="submit"
        />
        <div style="display: flex; flex-wrap: wrap; gap: 6px; margin-top: 6px">
          <button
            v-for="preset in presetReasons"
            :key="preset"
            type="button"
            class="btn-secondary"
            style="height: 24px; font-size: 11px; padding: 0 8px"
            @click="reason = preset"
          >
            {{ preset }}
          </button>
        </div>
      </div>

      <div style="display: flex; align-items: center; justify-content: flex-end; gap: 8px; margin-top: 4px">
        <button type="button" class="btn-ghost" @click="cancel">取消</button>
        <button
          type="button"
          class="btn-primary"
          style="background: var(--danger)"
          :disabled="!reason.trim()"
          @click="submit"
        >
          确认终止并留档
        </button>
      </div>
    </div>
  </div>
</template>
