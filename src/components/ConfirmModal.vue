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
        <div
          style="display: flex; align-items: flex-start; justify-content: space-between; gap: 10px; margin-bottom: 10px"
        >
          <div style="display: flex; align-items: center; gap: 8px">
            <AlertTriangle
              :size="18"
              :style="{ color: store.confirmDialog.danger !== false ? 'var(--danger)' : 'var(--warn)', flexShrink: 0 }"
            />
            <h3 style="margin: 0; font-size: 14.5px; font-weight: 650">
              {{ store.confirmDialog.title }}
            </h3>
          </div>
          <button
            type="button"
            class="icon-btn"
            style="width: 24px; height: 24px"
            aria-label="关闭"
            @click="store.closeConfirmDialog()"
          >
            <X :size="14" />
          </button>
        </div>

        <p style="margin: 0 0 16px; font-size: 12.5px; line-height: 1.6; color: var(--text-secondary)">
          {{ store.confirmDialog.message }}
        </p>

        <div style="display: flex; justify-content: flex-end; gap: 8px">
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
