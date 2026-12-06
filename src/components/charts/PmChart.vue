<script setup lang="ts">
import { nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import Highcharts from 'highcharts';
import 'highcharts/modules/treemap';
import { createBaseChartOptions } from '@/utils/chartTheme';
import { usePmBookStore } from '@/stores/pmbook';

const props = withDefaults(
  defineProps<{
    options: Highcharts.Options;
    height?: number;
    emptyText?: string;
    isEmpty?: boolean;
  }>(),
  {
    height: 240,
    emptyText: '暂无统计数据',
    isEmpty: false,
  }
);

const store = usePmBookStore();
const containerRef = ref<HTMLElement | null>(null);
let chartInstance: Highcharts.Chart | null = null;
let resizeObserver: ResizeObserver | null = null;
let observedEl: HTMLElement | null = null;

function detachObserver(): void {
  if (resizeObserver) {
    resizeObserver.disconnect();
    resizeObserver = null;
  }
  observedEl = null;
}

function attachObserver(el: HTMLElement): void {
  if (observedEl === el && resizeObserver) return;
  detachObserver();
  if (typeof ResizeObserver !== 'undefined') {
    resizeObserver = new ResizeObserver(() => {
      if (chartInstance) {
        chartInstance.reflow();
      }
    });
    resizeObserver.observe(el);
    observedEl = el;
  }
}

function renderChart(): void {
  if (props.isEmpty || !containerRef.value) {
    if (chartInstance) {
      chartInstance.destroy();
      chartInstance = null;
    }
    if (props.isEmpty) detachObserver();
    return;
  }

  attachObserver(containerRef.value);
  const base = createBaseChartOptions(store.theme, props.height);
  const merged = Highcharts.merge(base, props.options);

  if (chartInstance) {
    chartInstance.destroy();
    chartInstance = null;
  }
  chartInstance = Highcharts.chart(containerRef.value, merged);
}

onMounted(() => {
  renderChart();
});

watch(
  () => [props.options, props.height, props.isEmpty, store.theme, containerRef.value],
  async () => {
    await nextTick();
    renderChart();
  },
  { deep: true, flush: 'post' }
);

onBeforeUnmount(() => {
  detachObserver();
  if (chartInstance) {
    chartInstance.destroy();
    chartInstance = null;
  }
});
</script>

<template>
  <div style="width: 100%; min-width: 0">
    <div
      v-if="isEmpty"
      style="display: grid; place-items: center; color: var(--text-muted); font-size: 12px"
      :style="{ height: `${height}px` }"
    >
      {{ emptyText }}
    </div>
    <div v-else ref="containerRef" style="width: 100%" />
  </div>
</template>
