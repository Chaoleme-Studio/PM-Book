<script setup lang="ts">
import { ref } from 'vue';
import NotesView from '@/views/NotesView.vue';
import ReportStatistics from '@/components/ReportStatistics.vue';

const showStatistics = ref(false);
const selectedReportId = ref('');

function openCreatedReport(id: string): void {
  selectedReportId.value = id;
  showStatistics.value = false;
}
</script>

<template>
  <div>
    <div class="seg-group reports-mode-switch" aria-label="报告视图">
      <button type="button" class="seg-btn" :class="{ active: !showStatistics }" @click="showStatistics = false">报告编辑</button>
      <button type="button" class="seg-btn" :class="{ active: showStatistics }" @click="showStatistics = true">周期统计</button>
    </div>
    <ReportStatistics v-if="showStatistics" @created="openCreatedReport" />
    <NotesView v-else reports :selected-report-id="selectedReportId" />
  </div>
</template>

<style scoped>
.reports-mode-switch {
  margin-bottom: 12px;
}
</style>
