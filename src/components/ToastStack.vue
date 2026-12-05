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
