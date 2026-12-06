<script setup lang="ts">
import { computed, ref } from 'vue';

export interface BarChartItem {
  key: string;
  label: string;
  value: number;
  subLabel?: string;
  color?: string;
}

const props = withDefaults(
  defineProps<{
    items: BarChartItem[];
    height?: number;
    unit?: string;
    referenceLine?: number;
    clickable?: boolean;
    orientation?: 'vertical' | 'horizontal';
  }>(),
  {
    height: 190,
    unit: '',
    clickable: false,
    orientation: 'vertical',
  }
);

const emit = defineEmits<{
  (e: 'select', item: BarChartItem): void;
}>();

const hoveredKey = ref<string | null>(null);

const maxVal = computed(() => {
  const vals = props.items.map((i) => i.value);
  if (props.referenceLine) vals.push(props.referenceLine);
  return Math.max(...vals, 1);
});

const chartWidth = computed(() => Math.max(360, props.items.length * 52));
const padTop = 20;
const padBottom = 34;
const padLeft = 36;
const padRight = 14;
const plotHeight = computed(() => Math.max(80, props.height - padTop - padBottom));
const plotWidth = computed(() => chartWidth.value - padLeft - padRight);

const bars = computed(() => {
  const n = Math.max(props.items.length, 1);
  const slot = plotWidth.value / n;
  const barW = Math.min(34, Math.max(12, slot * 0.56));
  return props.items.map((item, idx) => {
    const h = (item.value / maxVal.value) * plotHeight.value;
    const x = padLeft + idx * slot + (slot - barW) / 2;
    const y = padTop + (plotHeight.value - h);
    return {
      item,
      x,
      y,
      w: barW,
      h: Math.max(h, item.value > 0 ? 3 : 0),
      cx: padLeft + idx * slot + slot / 2,
      color: item.color || 'var(--accent)',
    };
  });
});

const refLineY = computed(() => {
  if (!props.referenceLine) return null;
  return padTop + plotHeight.value - (props.referenceLine / maxVal.value) * plotHeight.value;
});

const yTicks = computed(() => {
  const max = maxVal.value;
  return [0, 0.5, 1].map((r) => ({
    val: Number((max * r).toFixed(max < 10 ? 1 : 0)),
    y: padTop + plotHeight.value - plotHeight.value * r,
  }));
});
</script>

<template>
  <div style="width: 100%; overflow-x: auto">
    <div
      v-if="items.length === 0"
      style="padding: 28px 0; text-align: center; font-size: 12px; color: var(--text-muted)"
    >
      暂无统计数据
    </div>
    <div
      v-else-if="orientation === 'horizontal'"
      style="display: flex; flex-direction: column; gap: 6px; width: 100%"
    >
      <div
        v-for="item in items"
        :key="item.key"
        :title="`${item.label}${item.subLabel ? ` (${item.subLabel})` : ''} · ${Number(item.value.toFixed(1))}${unit}`"
        style="display: flex; align-items: center; gap: 10px; padding: 3px 6px; border-radius: var(--radius-xs); transition: background 0.12s"
        :style="{
          cursor: clickable ? 'pointer' : 'default',
          background: hoveredKey === item.key ? 'var(--bg-hover)' : 'transparent',
        }"
        @mouseenter="hoveredKey = item.key"
        @mouseleave="hoveredKey = null"
        @click="clickable && emit('select', item)"
      >
        <span
          style="width: 130px; flex-shrink: 0; font-size: 12px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap"
          :style="{
            color: hoveredKey === item.key ? 'var(--text-primary)' : 'var(--text-secondary)',
            fontWeight: hoveredKey === item.key ? 600 : 500,
          }"
        >
          {{ item.label }}
        </span>
        <div
          style="flex: 1; min-width: 60px; height: 10px; border-radius: 99px; background: var(--bg-code); overflow: hidden"
        >
          <div
            style="height: 100%; border-radius: 99px; transition: width 0.2s ease, opacity 0.12s ease"
            :style="{
              width: item.value > 0 ? `${Math.max(2, (item.value / maxVal) * 100)}%` : '0%',
              background: item.color || 'var(--accent)',
              opacity: hoveredKey && hoveredKey !== item.key ? 0.48 : 0.92,
            }"
          />
        </div>
        <span
          class="mono tabular"
          style="width: 58px; flex-shrink: 0; text-align: right; font-size: 11.5px; font-weight: 600; color: var(--text-secondary)"
        >
          {{ Number(item.value.toFixed(1)) }}{{ unit }}
        </span>
      </div>
    </div>
    <svg
      v-else
      :viewBox="`0 0 ${chartWidth} ${height}`"
      style="width: 100%; min-width: 300px; height: auto; display: block; overflow: visible"
    >
      <!-- Grid lines -->
      <g v-for="t in yTicks" :key="t.val">
        <line
          :x1="padLeft"
          :x2="chartWidth - padRight"
          :y1="t.y"
          :y2="t.y"
          stroke="var(--border-hairline)"
          stroke-dasharray="3 3"
        />
        <text
          :x="padLeft - 6"
          :y="t.y + 4"
          text-anchor="end"
          fill="var(--text-faint)"
          font-size="10"
          class="mono"
        >
          {{ t.val }}
        </text>
      </g>

      <!-- Reference line (e.g. 8h benchmark) -->
      <g v-if="refLineY !== null">
        <line
          :x1="padLeft"
          :x2="chartWidth - padRight"
          :y1="refLineY"
          :y2="refLineY"
          stroke="var(--warn)"
          stroke-width="1.2"
          stroke-dasharray="4 3"
        />
        <text
          :x="chartWidth - padRight"
          :y="refLineY - 4"
          text-anchor="end"
          fill="var(--warn)"
          font-size="9.5"
        >
          基准 {{ referenceLine }}{{ unit }}
        </text>
      </g>

      <!-- Bars -->
      <g
        v-for="b in bars"
        :key="b.item.key"
        :style="{ cursor: clickable ? 'pointer' : 'default' }"
        @mouseenter="hoveredKey = b.item.key"
        @mouseleave="hoveredKey = null"
        @click="clickable && emit('select', b.item)"
      >
        <rect
          :x="b.x"
          :y="b.y"
          :width="b.w"
          :height="b.h"
          rx="4"
          :fill="b.color"
          :opacity="hoveredKey && hoveredKey !== b.item.key ? 0.48 : 0.92"
        />
        <text
          v-if="b.item.value > 0"
          :x="b.cx"
          :y="Math.max(12, b.y - 5)"
          text-anchor="middle"
          fill="var(--text-secondary)"
          font-size="10.5"
          font-weight="600"
          class="mono"
        >
          {{ Number(b.item.value.toFixed(1)) }}{{ unit }}
        </text>
        <text
          :x="b.cx"
          :y="height - 12"
          text-anchor="middle"
          fill="var(--text-muted)"
          font-size="10.5"
        >
          {{ b.item.label.length > 7 ? `${b.item.label.slice(0, 6)}…` : b.item.label }}
        </text>
      </g>
    </svg>
  </div>
</template>
