<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue';
import { usePmBookStore } from '@/stores/pmbook';
import { clearFormDraft, guardDirtyFormClose, loadFormDraft, saveFormDraft } from '@/utils/drafts';

const store = usePmBookStore();
const reason = ref('');
const inputRef = ref<HTMLInputElement | null>(null);

function terminateDraftKey(itemId: string): string {
  return `terminate-item:${itemId}`;
}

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
      const draft = loadFormDraft<{ reason: string }>(terminateDraftKey(val));
      reason.value = draft?.reason ?? '';
      await nextTick();
      inputRef.value?.focus();
    }
  }
);

watch([() => store.terminatingItemId, reason], ([itemId, nextReason]) => {
  if (!itemId) return;
  const key = terminateDraftKey(itemId);
  if (nextReason.trim()) {
    saveFormDraft(key, { reason: nextReason });
  } else {
    clearFormDraft(key);
  }
});

function forceCancel(): void {
  store.terminatingItemId = null;
}

function cancel(): void {
  guardDirtyFormClose({
    isDirty: Boolean(reason.value.trim()),
    openConfirmDialog: store.openConfirmDialog,
    onDiscardAndClose: forceCancel,
    title: '放弃未提交的终止原因？',
    message: '当前已输入终止原因，已自动为你暂存草稿。确定现在关闭弹窗吗？',
  });
}

function submit(): void {
  if (!targetItem.value || !reason.value.trim()) return;
  const itemId = targetItem.value.id;
  const trimmed = reason.value.trim();
  clearFormDraft(terminateDraftKey(itemId));
  reason.value = '';
  store.confirmTerminateWorkItem(itemId, trimmed);
}
</script>

<template>
  <div
    v-if="targetItem"
    class="modal-backdrop"
    role="dialog"
    aria-modal="true"
    aria-labelledby="terminate-title"
    @keydown.esc.prevent.stop="cancel"
  >
    <div class="action-modal-card termination-card">
      <div class="term-head">
        <div>
          <h3 id="terminate-title" class="term-title">
            终止事项 {{ targetItem.id }} · 留一句决策原因
          </h3>
          <p class="term-subtitle">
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

      <div class="term-item-preview">
        {{ targetItem.title }}
      </div>

      <div class="field-group">
        <label for="termReasonInput" class="field-label">
          终止原因 <span class="required-mark">*</span>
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
        <div class="term-presets">
          <button
            v-for="preset in presetReasons"
            :key="preset"
            type="button"
            class="btn-secondary term-preset-btn"
            @click="reason = preset"
          >
            {{ preset }}
          </button>
        </div>
      </div>

      <div class="term-footer">
        <button type="button" class="btn-ghost" @click="cancel">取消</button>
        <button
          type="button"
          class="btn-primary term-confirm-btn"
          :disabled="!reason.trim()"
          @click="submit"
        >
          确认终止并留档
        </button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.termination-card {
  width: min(560px, 92vw);
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.term-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 10px;
}

.term-title {
  margin: 0;
  font-size: 14.5px;
  font-weight: 650;
}

.term-subtitle {
  margin: 4px 0 0;
  font-size: 12px;
  color: var(--text-muted);
}

.term-item-preview {
  padding: 8px 10px;
  border-radius: var(--radius-sm);
  background: var(--bg-surface-2);
  border: 1px solid var(--border-hairline);
  font-size: 12.5px;
  font-weight: 550;
}

.required-mark {
  color: var(--danger);
}

.term-presets {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin-top: 6px;
}

.term-preset-btn {
  height: 24px;
  font-size: 11px;
  padding: 0 8px;
}

.term-footer {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 8px;
  margin-top: 4px;
}

.term-confirm-btn {
  background: var(--danger);
}

.term-confirm-btn:hover:not(:disabled) {
  background: var(--danger);
  filter: brightness(0.92);
}
</style>
