<script setup lang="ts">
import { usePmBookStore } from '@/stores/pmbook';

const store = usePmBookStore();

function dismiss(id: string): void {
  store.toasts = store.toasts.filter((t) => t.id !== id);
}
</script>

<template>
  <div class="toast-stack" aria-live="polite">
    <div
      v-for="toast in store.toasts"
      :key="toast.id"
      class="toast toast-item"
      @click="dismiss(toast.id)"
    >
      <span>{{ toast.message }}</span>
    </div>
  </div>
</template>

<style scoped>
.toast-stack {
  position: fixed;
  right: 18px;
  bottom: 18px;
  z-index: 650;
  display: flex;
  flex-direction: column;
  gap: 8px;
  max-width: min(380px, 90vw);
  pointer-events: none;
}

.toast {
  pointer-events: auto;
  cursor: pointer;
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 9px 13px;
  border-radius: var(--radius-md);
  background: var(--text-primary);
  color: var(--bg-surface);
  box-shadow: var(--shadow-popover);
  font-size: 12px;
  line-height: 1.45;
  word-break: break-word;
}
</style>
