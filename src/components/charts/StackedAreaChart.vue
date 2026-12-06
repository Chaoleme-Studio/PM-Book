<script setup lang="ts">
import { computed, ref } from 'vue';

export interface AreaSeries {
  key: string;
  label: string;
  color: string;
  values: number[];
}

const props = withDefaults(
  defineProps<{
    labels: string[];
    series: AreaSeries[];
    height?: number;
    unit?: string;
    stacked?: boolean;
  }>(),
  {
    height: 210,
    unit: '',
    stacked: true,
  }
);

const hoverIdx = ref<number | null>(null);

const width = 560;
const padTop = 18;
const padBottom = 30;
const padLeft = 36;
const padRight = 14;
const plotW = width - padLeft - padRight;
const plotH = computed(() => Math.max(90, props.height - padTop - padBottom));

const pointCount = computed(() => props.labels.length);

const stackedTotals = computed(() => {
  const n = pointCount.value;
  if (n === 0 || props.series.length === 0) return [];
  const layers: Array<{ series: AreaSeries; top: number[]; bottom: number[] }> = [];
  const running = new Array<number>(n).fill(0);
  for (const s of props.series) {
    const bottom = props.stacked ? [...running] : new Array<number>(n).fill(0);
    const top = bottom.map((b, idx) => b + Math.max(0, s.values[idx] ?? 0));
    if (props.stacked) {
      for (let i = 0; i < n; i += 1) running[i] = top[i];
    }
    layers.push({ series: s, top, bottom });
  }
  return layers;
});

const maxY = computed(() => {
  let max = 1;
  for (const l of stackedTotals.value) {
    for (const v of l.top) {
      if (v > max) max = v;
    }
  }
  return max;
});

function xPos(idx: number): number {
  const n = pointCount.value;
  if (n <= 1) return padLeft + plotW / 2;
  return padLeft + (idx / (n - 1)) * plotW;
}

function yPos(val: number): number {
  return padTop + plotH.value - (val / maxY.value) * plotH.value;
}

const paths = computed(() =>
  stackedTotals.value.map((layer) => {
    const n = pointCount.value;
    const linePts = layer.top.map((v, i) => `${xPos(i).toFixed(1)},${yPos(v).toFixed(1)}`);
    const basePts = [...layer.bottom]
      .reverse()
      .map((v, revIdx) => `${xPos(n - 1 - revIdx).toFixed(1)},${yPos(v).toFixed(1)}`);
    return {
      series: layer.series,
      linePath: `M ${linePts.join(' L ')}`,
      areaPath: `M ${linePts.join(' L ')} L ${basePts.join(' L ')} Z`,
      topPoints: layer.top.map((v, i) => ({ x: xPos(i), y: yPos(v), val: v })),
    };
  })
);

const yTicks = computed(() =>
  [0, 0.5, 1].map((r) => ({
    val: Number((maxY.value * r).toFixed(maxY.value < 10 ? 1 : 0)),
    y: padTop + plotH.value - plotH.value * r,
  }))
);

const labelStep = computed(() => Math.max(1, Math.ceil(pointCount.value / 7)));
</script>

<template>
  <div>
    <div
      v-if="labels.length === 0 || series.length === 0"
      style="padding: 28px 0; text-align: center; font-size: 12px; color: var(--text-muted)"
    >
      暂无趋势数据
    </div>
    <template v-else>
      <!-- Legend -->
      <div style="display: flex; align-items: center; justify-content: space-between; gap: 10px; flex-wrap: wrap; margin-bottom: 6px">
        <div style="display: flex; align-items: center; gap: 12px; flex-wrap: wrap">
          <span
            v-for="s in series"
            :key="s.key"
            style="display: inline-flex; align-items: center; gap: 5px; font-size: 11px; color: var(--text-secondary)"
          >
            <span style="width: 9px; height: 9px; border-radius: 2px" :style="{ background: s.color }" />
            <span>{{ s.label }}</span>
          </span>
        </div>
        <div v-if="hoverIdx !== null" class="mono tabular" style="font-size: 11px; color: var(--text-primary)">
          {{ labels[hoverIdx] }}：
          <span v-for="(s, idx) in series" :key="s.key" style="margin-left: 6px" :style="{ color: s.color }">
            {{ s.label }} {{ Number((s.values[hoverIdx] ?? 0).toFixed(1)) }}{{ unit }}<template v-if="idx < series.length - 1"> ·</template>
          </span>
        </div>
      </div>

      <svg
        :viewBox="`0 0 ${width} ${height}`"
        style="width: 100%; height: auto; display: block; overflow: visible"
        @mouseleave="hoverIdx = null"
      >
        <defs>
          <linearGradient
            v-for="(s, idx) in series"
            :key="s.key"
            :id="`pmbook-area-grad-${idx}-${s.key.replace(/[^a-zA-Z0-9]/g, '')}`"
            x1="0"
            y1="0"
            x2="0"
            y2="1"
          >
            <stop offset="0%" :stop-color="s.color" stop-opacity="0.38" />
            <stop offset="100%" :stop-color="s.color" stop-opacity="0.06" />
          </linearGradient>
        </defs>

        <!-- Horizontal Grid -->
        <g v-for="t in yTicks" :key="t.val">
          <line
            :x1="padLeft"
            :x2="width - padRight"
            :y1="t.y"
            :y2="t.y"
            stroke="var(--border-hairline)"
            stroke-dasharray="3 3"
          />
          <text :x="padLeft - 6" :y="t.y + 4" text-anchor="end" fill="var(--text-faint)" font-size="10" class="mono">
            {{ t.val }}
          </text>
        </g>

        <!-- Areas & Lines -->
        <g v-for="(p, idx) in paths" :key="p.series.key">
          <path
            :d="p.areaPath"
            :fill="`url(#pmbook-area-grad-${idx}-${p.series.key.replace(/[^a-zA-Z0-9]/g, '')})`"
          />
          <path
            :d="p.linePath"
            fill="none"
            :stroke="p.series.color"
            stroke-width="2"
            stroke-linejoin="round"
          />
        </g>

        <!-- Hover Crosshair -->
        <line
          v-if="hoverIdx !== null"
          :x1="xPos(hoverIdx)"
          :x2="xPos(hoverIdx)"
          :y1="padTop"
          :y2="padTop + plotH"
          stroke="var(--border-strong)"
          stroke-dasharray="3 2"
        />

        <!-- Interactive Columns & X Labels -->
        <g v-for="(lbl, idx) in labels" :key="`${lbl}-${idx}`">
          <rect
            :x="xPos(idx) - plotW / Math.max(labels.length * 2, 2)"
            :y="padTop"
            :width="plotW / Math.max(labels.length, 1)"
            :height="plotH"
            fill="transparent"
            style="cursor: crosshair"
            @mouseenter="hoverIdx = idx"
          />
          <text
            v-if="idx % labelStep === 0 || idx === labels.length - 1"
            :x="xPos(idx)"
            :y="height - 10"
            text-anchor="middle"
            fill="var(--text-muted)"
            font-size="10"
            class="mono"
          >
            {{ lbl }}
          </text>
        </g>
      </svg>
    </template>
  </div>
</template>
