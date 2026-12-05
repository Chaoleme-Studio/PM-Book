<script setup lang="ts">
import { computed, ref } from 'vue';
import { PM_STATUSES } from '@/data/seed';
import { daysBetween, todayStr, usePmBookStore } from '@/stores/pmbook';
import type { SemanticTone, WorkItem, WorkItemStatus, WorkItemType } from '@/types/pmbook';

type StatusFilterKey = 'active' | 'stale' | 'confirm' | 'paused' | 'terminated' | 'done' | 'all';
type TypeFilterValue = '全部' | WorkItemType;

const store = usePmBookStore();

const statusFilter = ref<StatusFilterKey>('active');
const typeFilter = ref<TypeFilterValue>('全部');
const searchQuery = ref('');
const newItemTitle = ref('');
const newItemType = ref<WorkItemType>('专项');

const typeOptions: TypeFilterValue[] = ['全部', '专项', '需求', '任务', '问题', '风险', '行动项'];
const createTypeOptions: WorkItemType[] = ['专项', '需求', '任务', '问题', '风险', '行动项'];

const today = computed(() => todayStr());
const scopedProj = computed(() => store.scopedProject);
const selectedItemId = computed(() => (store.inspector?.type === 'item' ? store.inspector.id : null));

function pillTone(tone: SemanticTone): string {
  return tone === 'indigo' ? 'violet' : tone;
}

function isActiveItem(w: WorkItem): boolean {
  return w.status !== '已完成' && w.status !== '已终止';
}

function getStaleDays(w: WorkItem): number {
  return daysBetween(w.lastMovedAt || w.raisedAt, today.value) ?? 0;
}

function getAgeDays(w: WorkItem): number {
  return daysBetween(w.raisedAt, today.value) ?? 0;
}

function getItemLoggedHours(itemId: string): number {
  return store.worklogs
    .filter((l) => l.itemId === itemId)
    .reduce((sum, l) => sum + (l.hours ?? 0), 0);
}

const scopedAll = computed(() => store.getScopedItems(store.activeTab.projectId));

const filterTabs = computed<Array<{ key: StatusFilterKey; label: string }>>(() => [
  { key: 'active', label: `进行与活跃 (${scopedAll.value.filter(isActiveItem).length})` },
  {
    key: 'stale',
    label: `超14天未动 (${scopedAll.value.filter((w) => isActiveItem(w) && getStaleDays(w) >= 14).length})`,
  },
  {
    key: 'confirm',
    label: `待确认 (${scopedAll.value.filter((w) => w.status === '待确认' || w.status === '待梳理').length})`,
  },
  { key: 'paused', label: `已搁置 (${scopedAll.value.filter((w) => w.status === '已搁置').length})` },
  { key: 'terminated', label: `已终止 (${scopedAll.value.filter((w) => w.status === '已终止').length})` },
  { key: 'done', label: `已完成 (${scopedAll.value.filter((w) => w.status === '已完成').length})` },
  { key: 'all', label: `全部 (${scopedAll.value.length})` },
]);

const filteredItems = computed(() => {
  const q = searchQuery.value.trim().toLowerCase();
  const f = statusFilter.value;
  return scopedAll.value.filter((w) => {
    if (f === 'active' && !isActiveItem(w)) return false;
    if (f === 'stale' && !(isActiveItem(w) && getStaleDays(w) >= 14)) return false;
    if (f === 'confirm' && w.status !== '待确认' && w.status !== '待梳理') return false;
    if (f === 'paused' && w.status !== '已搁置') return false;
    if (f === 'terminated' && w.status !== '已终止') return false;
    if (f === 'done' && w.status !== '已完成') return false;

    if (typeFilter.value !== '全部' && w.type !== typeFilter.value) return false;
    if (q && !(w.id + w.title + w.summary).toLowerCase().includes(q)) return false;
    return true;
  });
});

const defaultProjectPlaceholder = computed(() => {
  if (scopedProj.value) return scopedProj.value.name;
  if (store.projects[0]) return `默认：${store.projects[0].name}`;
  return '暂未绑定项目，可先创建事项';
});

function submitQuickCreate(): void {
  const title = newItemTitle.value.trim();
  if (!title) return;
  const item = store.quickCreateWorkItem(title, newItemType.value, store.activeTab.projectId);
  item.status = '待确认';
  newItemTitle.value = '';
}

function handleStatusChange(item: WorkItem, event: Event): void {
  const select = event.target as HTMLSelectElement;
  const nextStatus = select.value as WorkItemStatus;
  if (nextStatus === '已终止') {
    // Reset select display until termination dialog is confirmed
    select.value = item.status;
  }
  store.updateWorkItemStatus(item.id, nextStatus);
}
</script>

<template>
  <div>
    <div class="view-header">
      <div>
        <div class="view-title-row">
          <h1 class="view-title">
            {{ scopedProj ? `${scopedProj.name} · 事项台账` : '跨项目滚动事项台账 (RAIL)' }}
          </h1>
          <button
            v-if="scopedProj"
            type="button"
            class="text-btn"
            @click="store.navigate('items', null)"
          >
            切回全部项目
          </button>
        </div>
        <p class="view-subtitle">
          一个事项可跨月持续推进、关联多项目及具体合同条款；列表支持内联切换状态，输入标题按回车即建，不弹20个必填框。
        </p>
      </div>
      <div class="view-toolbar">
        <input
          v-model="searchQuery"
          type="text"
          class="mini-input"
          style="width: 200px"
          placeholder="搜索编号 / 标题 / 摘要..."
        />
        <select v-model="typeFilter" class="mini-select">
          <option v-for="t in typeOptions" :key="t" :value="t">类型：{{ t }}</option>
        </select>
      </div>
    </div>

    <div
      style="display: flex; align-items: center; justify-content: space-between; margin-bottom: 10px; gap: 8px; flex-wrap: wrap"
    >
      <div class="seg-group">
        <button
          v-for="ft in filterTabs"
          :key="ft.key"
          type="button"
          class="seg-btn"
          :class="{ active: statusFilter === ft.key }"
          @click="statusFilter = ft.key"
        >
          {{ ft.label }}
        </button>
      </div>
    </div>

    <div class="panel-card">
      <div class="inline-add-bar">
        <span class="pill accent pill-square">+ 一句话快建</span>
        <select v-model="newItemType" class="mini-select" style="height: 24px; font-size: 11.5px">
          <option v-for="t in createTypeOptions" :key="t" :value="t">{{ t }}</option>
        </select>
        <input
          v-model="newItemTitle"
          type="text"
          class="inline-add-input"
          :placeholder="`在当前上下文（${defaultProjectPlaceholder}）直接输入事项标题，按 Enter 立即创建…`"
          @keydown.enter.prevent="submitQuickCreate"
        />
        <span style="font-size: 11px; color: var(--text-muted); white-space: nowrap">
          自动继承项目 · 默认待确认
        </span>
      </div>

      <div class="dense-table-wrap">
        <table class="dense-table">
          <thead>
            <tr>
              <th style="width: 76px">编号</th>
              <th>事项名称与跨项目关联</th>
              <th>类型</th>
              <th>状态 (可内联切换)</th>
              <th>主责人</th>
              <th>提出 / 存续</th>
              <th>停滞天数</th>
              <th>下次跟进</th>
              <th>工时</th>
            </tr>
          </thead>
          <tbody>
            <template v-if="filteredItems.length">
              <tr
                v-for="w in filteredItems"
                :key="w.id"
                :class="{ selected: selectedItemId === w.id }"
                @click="store.openInspector('item', w.id)"
              >
                <td class="mono" style="font-size: 11.5px; color: var(--text-muted); white-space: nowrap">
                  {{ w.id }}
                </td>
                <td>
                  <div style="font-weight: 600; margin-bottom: 2px">{{ w.title }}</div>
                  <div
                    style="display: flex; align-items: center; gap: 5px; flex-wrap: wrap; font-size: 11px; color: var(--text-muted)"
                  >
                    <span v-if="store.getProject(w.projectId)" class="pill slate pill-square">
                      {{ store.getProject(w.projectId)?.name }}
                    </span>
                    <span
                      v-if="store.activeTab.projectId && w.projectId !== store.activeTab.projectId"
                      class="pill violet pill-square"
                    >
                      关联引入
                    </span>
                    <span v-if="w.relatedProjectIds.length">
                      +关联 {{ w.relatedProjectIds.length }} 项目
                    </span>
                    <span v-if="w.contractRef" class="pill ok pill-square">合同条款</span>
                    <span v-if="w.sources.length">依据×{{ w.sources.length }}</span>
                  </div>
                </td>
                <td>
                  <span class="pill slate pill-square">{{ w.type }}</span>
                </td>
                <td @click.stop>
                  <select
                    class="inline-status-select pill"
                    :class="pillTone(store.getStatusMeta(w.status).tone)"
                    :value="w.status"
                    @change="handleStatusChange(w, $event)"
                  >
                    <option v-for="s in PM_STATUSES" :key="s.key" :value="s.key">
                      {{ s.key }}
                    </option>
                  </select>
                </td>
                <td style="font-size: 12px; white-space: nowrap">
                  {{ store.getPerson(w.ownerId).name.split(' ')[0] || '—' }}
                </td>
                <td class="tabular" style="font-size: 11.5px; white-space: nowrap">
                  <div>{{ w.raisedAt }}</div>
                  <div style="color: var(--text-muted)">已存续 {{ getAgeDays(w) }} 天</div>
                </td>
                <td class="tabular" style="font-size: 12px; white-space: nowrap">
                  <span
                    v-if="isActiveItem(w)"
                    :style="{
                      color:
                        getStaleDays(w) >= 14
                          ? 'var(--danger)'
                          : getStaleDays(w) >= 5
                            ? 'var(--warn)'
                            : 'var(--text-muted)',
                      fontWeight: getStaleDays(w) >= 14 ? 650 : 400,
                    }"
                  >
                    {{ getStaleDays(w) }} 天
                  </span>
                  <span v-else style="color: var(--text-faint)">—</span>
                </td>
                <td
                  class="tabular"
                  style="font-size: 11.5px; white-space: nowrap"
                  :style="{
                    color:
                      w.nextFollowUpAt && w.nextFollowUpAt <= today && isActiveItem(w)
                        ? 'var(--danger)'
                        : 'var(--text-secondary)',
                  }"
                >
                  {{ w.nextFollowUpAt || '—' }}
                </td>
                <td class="mono tabular" style="font-size: 11.5px; white-space: nowrap">
                  {{ getItemLoggedHours(w.id).toFixed(1) }}h
                </td>
              </tr>
            </template>
            <tr v-else>
              <td colspan="9" style="text-align: center; padding: 28px; color: var(--text-muted)">
                当前筛选条件下暂无事项
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </div>
  </div>
</template>
