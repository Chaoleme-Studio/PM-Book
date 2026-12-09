<script setup lang="ts">
import { AlertTriangle, X } from 'lucide-vue-next';
import { usePmBookStore } from '@/stores/pmbook';

const store = usePmBookStore();
</script>

<template>
  <Teleport to="body">
    <div
      v-if="store.confirmDialog"
      class="modal-backdrop"
      @click.self="store.closeConfirmDialog()"
    >
      <div class="action-modal-card" role="alertdialog" aria-modal="true">
        <div class="confirm-head">
          <div class="confirm-title-wrap">
            <AlertTriangle
              :size="18"
              class="confirm-icon"
              :class="store.confirmDialog.danger !== false ? 'is-danger' : 'is-warn'"
            />
            <h3 class="confirm-title">
              {{ store.confirmDialog.title }}
            </h3>
          </div>
          <button
            type="button"
            class="icon-btn confirm-close-btn"
            aria-label="关闭"
            @click="store.closeConfirmDialog()"
          >
            <X :size="14" />
          </button>
        </div>

        <p class="confirm-message">
          {{ store.confirmDialog.message }}
        </p>

        <div class="confirm-actions">
          <button
            type="button"
            class="btn-secondary"
            @click="store.closeConfirmDialog()"
          >
            取消
          </button>
          <button
            type="button"
            :class="store.confirmDialog.danger !== false ? 'btn-danger' : 'btn-primary'"
            @click="store.confirmActiveDialog()"
          >
            {{ store.confirmDialog.confirmText || '确认删除' }}
          </button>
        </div>
      </div>
    </div>
  </Teleport>
</template>

<style scoped>
.confirm-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 10px;
  margin-bottom: 10px;
}

.confirm-title-wrap {
  display: flex;
  align-items: center;
  gap: 8px;
}

.confirm-icon {
  flex-shrink: 0;
}

.confirm-icon.is-danger {
  color: var(--danger);
}

.confirm-icon.is-warn {
  color: var(--warn);
}

.confirm-title {
  margin: 0;
  font-size: 14.5px;
  font-weight: 650;
}

.confirm-close-btn {
  width: 24px;
  height: 24px;
}

.confirm-message {
  margin: 0 0 16px;
  font-size: 12.5px;
  line-height: 1.6;
  color: var(--text-secondary);
}

.confirm-actions {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
}
</style>
