<script setup lang="ts">
import { computed, ref } from 'vue';

export interface PieSlice {
  key: string;
  label: string;
  value: number;
  color: string;
}

const props = withDefaults(
  defineProps<{
    slices: PieSlice[];
    size?: number;
    unit?: string;
    centerLabel?: string;
    clickable?: boolean;
  }>(),
  {
    size: 164,
    unit: '',
    centerLabel: '合计',
    clickable: false,
  }
);

const emit = defineEmits<{
  (e: 'select', slice: PieSlice): void;
}>();

const hoveredKey = ref<string | null>(null);

const total = computed(() => props.slices.reduce((sum, s) => sum + Math.max(0, s.value), 0));

const radius = computed(() => props.size / 2 - 14);
const circumference = computed(() => 2 * Math.PI * radius.value);

const segments = computed(() => {
  const sum = total.value || 1;
  let offset = 0;
  return props.slices
    .filter((s) => s.value > 0)
    .map((slice) => {
      const ratio = slice.value / sum;
      const len = ratio * circumference.value;
      const seg = {
        slice,
        ratio,
        percent: Math.round(ratio * 100),
        dasharray: `${Math.max(len - 1.5, 0.5)} ${circumference.value}`,
        dashoffset: -offset,
      };
      offset += len;
      return seg;
    });
});
</script>

<template>
  <div
    v-if="segments.length === 0"
    style="padding: 28px 0; text-align: center; font-size: 12px; color: var(--text-muted)"
  >
    暂无占比数据
  </div>
  <div v-else style="display: flex; align-items: center; gap: 18px; flex-wrap: wrap">
    <svg :width="size" :height="size" :viewBox="`0 0 ${size} ${size}`" style="flex-shrink: 0">
      <circle
        :cx="size / 2"
        :cy="size / 2"
        :r="radius"
        fill="none"
        stroke="var(--bg-code)"
        stroke-width="20"
      />
      <circle
        v-for="seg in segments"
        :key="seg.slice.key"
        :cx="size / 2"
        :cy="size / 2"
        :r="radius"
        fill="none"
        :stroke="seg.slice.color"
        :stroke-width="hoveredKey === seg.slice.key ? 24 : 20"
        :stroke-dasharray="seg.dasharray"
        :stroke-dashoffset="seg.dashoffset"
        :transform="`rotate(-90 ${size / 2} ${size / 2})`"
        :opacity="hoveredKey && hoveredKey !== seg.slice.key ? 0.45 : 1"
        :style="{ cursor: clickable ? 'pointer' : 'default', transition: 'stroke-width 0.12s, opacity 0.12s' }"
        @mouseenter="hoveredKey = seg.slice.key"
        @mouseleave="hoveredKey = null"
        @click="clickable && emit('select', seg.slice)"
      />
      <text
        :x="size / 2"
        :y="size / 2 - 4"
        text-anchor="middle"
        fill="var(--text-primary)"
        font-size="16"
        font-weight="700"
        class="mono"
      >
        {{ Number(total.toFixed(1)) }}{{ unit }}
      </text>
      <text
        :x="size / 2"
        :y="size / 2 + 14"
        text-anchor="middle"
        fill="var(--text-muted)"
        font-size="10.5"
      >
        {{ centerLabel }}
      </text>
    </svg>

    <div style="flex: 1; min-width: 150px; display: flex; flex-direction: column; gap: 6px">
      <div
        v-for="seg in segments"
        :key="seg.slice.key"
        style="display: flex; align-items: center; justify-content: space-between; gap: 8px; font-size: 12px; padding: 3px 6px; border-radius: var(--radius-xs)"
        :style="{
          cursor: clickable ? 'pointer' : 'default',
          background: hoveredKey === seg.slice.key ? 'var(--bg-hover)' : 'transparent',
        }"
        @mouseenter="hoveredKey = seg.slice.key"
        @mouseleave="hoveredKey = null"
        @click="clickable && emit('select', seg.slice)"
      >
        <div style="display: flex; align-items: center; gap: 7px; min-width: 0">
          <span
            style="width: 9px; height: 9px; border-radius: 3px; flex-shrink: 0"
            :style="{ background: seg.slice.color }"
          />
          <span style="overflow: hidden; text-overflow: ellipsis; white-space: nowrap">
            {{ seg.slice.label }}
          </span>
        </div>
        <span class="mono tabular" style="color: var(--text-secondary); flex-shrink: 0">
          {{ Number(seg.slice.value.toFixed(1)) }}{{ unit }} · {{ seg.percent }}%
        </span>
      </div>
    </div>
  </div>
</template>
