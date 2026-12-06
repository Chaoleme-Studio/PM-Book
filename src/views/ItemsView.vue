<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { BarChart3, Bookmark, Clock, Plus, X } from 'lucide-vue-next';
import { PM_STATUSES } from '@/data/seed';
import { daysBetween, usePmBookStore } from '@/stores/pmbook';
import type { SavedItemView, SemanticTone, WorkItem, WorkItemStatus, WorkItemType } from '@/types/pmbook';

type StatusFilterKey = 'active' | 'waiting' | 'stale' | 'confirm' | 'paused' | 'terminated' | 'done' | 'all';
type TypeFilterValue = '全部' | WorkItemType;

const store = usePmBookStore();

const statusFilter = ref<StatusFilterKey>('active');
const typeFilter = ref<TypeFilterValue>('全部');
const searchQuery = ref('');
const newItemTitle = ref('');
const newItemType = ref<WorkItemType>('专项');
const savingViewOpen = ref(false);
const newViewName = ref('');

const savedViews = computed<SavedItemView[]>(() => store.workspaceConfig.savedItemViews ?? []);

function applySavedView(v: SavedItemView): void {
  if (v.status) statusFilter.value = v.status as StatusFilterKey;
  if (v.type) typeFilter.value = v.type as TypeFilterValue;
  if (v.query !== undefined) searchQuery.value = v.query;
  if (v.projectId !== undefined) store.navigate('items', v.projectId || null);
}

function submitSaveView(): void {
  const name = newViewName.value.trim();
  if (!name) return;
  store.saveItemView({
    name,
    status: statusFilter.value,
    type: typeFilter.value,
    projectId: store.activeTab.projectId ?? '',
    query: searchQuery.value.trim(),
  });
  newViewName.value = '';
  savingViewOpen.value = false;
}

// Collapsible "今日集中填报" quick worklog & progress drawer
const showBatchWorklogDrawer = ref(false);
const batchProjectId = ref<string>(store.scopedProject?.id ?? store.projects[0]?.id ?? '');
const batchItemId = ref<string>('');
const batchHoursInput = ref<string | number>('');
const batchNote = ref<string>('');
const batchSyncProgress = ref<boolean>(true);

const typeOptions: TypeFilterValue[] = ['全部', '专项', '需求', '任务', '问题', '风险', '行动项'];
const createTypeOptions: WorkItemType[] = ['专项', '需求', '任务', '问题', '风险', '行动项'];

const today = computed(() => store.currentDate);
const scopedProj = computed(() => store.scopedProject);
const selectedItemId = computed(() => (store.inspector?.type === 'item' ? store.inspector.id : null));

watch(
  () => [store.scopedProject?.id, store.projects.map((p) => p.id).join(',')],
  () => {
    if (store.scopedProject) {
      batchProjectId.value = store.scopedProject.id;
    } else if (batchProjectId.value && !store.projects.some((p) => p.id === batchProjectId.value)) {
      batchProjectId.value = store.projects[0]?.id ?? '';
    }
  }
);

const batchSelectableItems = computed<WorkItem[]>(() => {
  if (!batchProjectId.value) return store.workItems;
  return store.workItems.filter(
    (w) => w.projectId === batchProjectId.value || w.relatedProjectIds.includes(batchProjectId.value)
  );
});

const batchActiveSelectableItems = computed<WorkItem[]>(() =>
  batchSelectableItems.value.filter((w) => w.status !== '已完成' && w.status !== '已终止')
);

const batchClosedSelectableItems = computed<WorkItem[]>(() =>
  batchSelectableItems.value.filter((w) => w.status === '已完成' || w.status === '已终止')
);

watch(batchProjectId, () => {
  if (batchItemId.value && !batchSelectableItems.value.some((w) => w.id === batchItemId.value)) {
    batchItemId.value = '';
  }
});

const todayMyWorklogStats = computed(() => {
  const logs = store.worklogs.filter((wl) => wl.personId === 'U-ME' && wl.date === today.value);
  const hours = logs.reduce((sum, l) => sum + (l.hours ?? 0), 0);
  return { count: logs.length, hours };
});

function parseBatchHours(): { valid: boolean; value: number | null } {
  const raw = String(batchHoursInput.value ?? '').trim();
  if (!raw) return { valid: true, value: null };
  const num = Number(raw);
  if (!Number.isFinite(num) || num <= 0 || num > 24) return { valid: false, value: null };
  return { valid: true, value: num };
}

function submitBatchWorklog(): void {
  const cleanNote = batchNote.value.trim();
  if (!cleanNote) {
    store.pushToast('请填写今日推进内容或工作说明', 'warn');
    return;
  }
  const hrsCheck = parseBatchHours();
  if (!hrsCheck.valid) {
    store.pushToast('工时须留空或填写 0 ~ 24 之间的正数', 'warn');
    return;
  }
  const selectedItem = batchItemId.value
    ? store.workItems.find((w) => w.id === batchItemId.value) ?? null
    : null;
  const effectiveProjId = batchProjectId.value || selectedItem?.projectId || '';
  const targetItemId = selectedItem?.id ?? '';
  store.addWorklog(
    effectiveProjId,
    targetItemId,
    hrsCheck.value,
    cleanNote,
    today.value,
    'U-ME',
    batchSyncProgress.value
  );
  batchNote.value = '';
  batchHoursInput.value = '';
}

function pillTone(tone: SemanticTone): string {
  return tone === 'indigo' ? 'violet' : tone;
}

function isActiveItem(w: WorkItem): boolean {
  return w.status !== '已完成' && w.status !== '已终止';
}

function getStaleDays(w: WorkItem): number | null {
  return store.getItemStaleDays(w, today.value);
}

function getAgeLabel(w: WorkItem): string {
  if (w.raisedPrecision === 'unknown') return '提出时间不明';
  const days = daysBetween(w.raisedAt, today.value);
  if (days === null) return '—';
  return w.raisedPrecision === 'month' ? `已存续 约 ${days} 天` : `已存续 ${days} 天`;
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
    key: 'waiting',
    label: `等待反馈 (${scopedAll.value.filter((w) => isActiveItem(w) && (w.status === '待反馈' || Boolean(w.waitingOn))).length})`,
  },
  {
    key: 'stale',
    label: `超14天未动 (${scopedAll.value.filter((w) => isActiveItem(w) && (getStaleDays(w) ?? 0) >= 14).length})`,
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
    if (f === 'waiting' && !(isActiveItem(w) && (w.status === '待反馈' || Boolean(w.waitingOn)))) return false;
    if (f === 'stale' && !(isActiveItem(w) && (getStaleDays(w) ?? 0) >= 14)) return false;
    if (f === 'confirm' && w.status !== '待确认' && w.status !== '待梳理') return false;
    if (f === 'paused' && w.status !== '已搁置') return false;
    if (f === 'terminated' && w.status !== '已终止') return false;
    if (f === 'done' && w.status !== '已完成') return false;

    if (typeFilter.value !== '全部' && w.type !== typeFilter.value) return false;
    if (q && !(w.id + w.title + w.summary + (w.waitingOn ?? '') + (w.nextAction ?? '')).toLowerCase().includes(q)) return false;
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
  store.quickCreateWorkItem(title, newItemType.value, store.activeTab.projectId);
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
          一个事项可跨月持续推进、关联多项目并查看已有合同条款；列表支持内联切换状态，输入标题按回车即建，不弹20个必填框。
        </p>
      </div>
      <div class="view-toolbar">
        <button
          type="button"
          class="btn-secondary"
          :style="
            showBatchWorklogDrawer
              ? { borderColor: 'var(--accent)', color: 'var(--accent)', background: 'var(--accent-soft)' }
              : {}
          "
          @click="showBatchWorklogDrawer = !showBatchWorklogDrawer"
        >
          <Clock :size="13" />
          <span>{{ showBatchWorklogDrawer ? '收起集中填报' : '快速记工时' }}</span>
        </button>
        <button
          type="button"
          class="btn-secondary"
          title="跳转多维分析视图"
          @click="store.navigate('project-analytics', store.activeTab.projectId)"
        >
          <BarChart3 :size="13" />
          <span>快捷跳转分析</span>
        </button>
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

      <!-- Saved Custom Filter Views -->
      <div style="display: inline-flex; align-items: center; gap: 6px; flex-wrap: wrap">
        <span
          v-for="sv in savedViews"
          :key="sv.id"
          class="pill accent pill-square"
          style="display: inline-flex; align-items: center; gap: 4px; cursor: pointer"
          :title="`点击切换到已保存视图「${sv.name}」`"
          @click="applySavedView(sv)"
        >
          <Bookmark :size="10" />
          <span>{{ sv.name }}</span>
          <button
            type="button"
            style="border: none; background: transparent; padding: 0; color: inherit; cursor: pointer; line-height: 1"
            title="删除该视图"
            aria-label="删除该视图"
            @click.stop="store.deleteItemView(sv.id)"
          >
            ×
          </button>
        </span>
        <form
          v-if="savingViewOpen"
          style="display: inline-flex; align-items: center; gap: 4px"
          @submit.prevent="submitSaveView"
        >
          <input
            v-model="newViewName"
            type="text"
            class="mini-input"
            style="width: 128px; height: 24px; font-size: 11px"
            placeholder="视图名称..."
          />
          <button type="submit" class="btn-primary" style="height: 24px; font-size: 11px; padding: 0 7px">保存</button>
          <button type="button" class="btn-ghost" style="height: 24px; font-size: 11px; padding: 0 5px" @click="savingViewOpen = false">取消</button>
        </form>
        <button
          v-else
          type="button"
          class="btn-ghost"
          style="height: 24px; font-size: 11px; padding: 0 7px"
          title="将当前的筛选状态、类型、项目和关键字保存为常用视图"
          @click="savingViewOpen = true"
        >
          <Plus :size="11" />
          <span>存为视图</span>
        </button>
      </div>
    </div>

    <!-- Collapsible Quick Batch Worklog Drawer ("今日集中填报") -->
    <form
      v-if="showBatchWorklogDrawer"
      class="panel-card"
      @submit.prevent="submitBatchWorklog"
    >
      <div class="panel-head">
        <div class="panel-title">
          <Clock :size="13" style="color: var(--accent)" />
          <span>今日集中填报（{{ today }}）</span>
          <span class="pill ok tabular">
            今日已填 {{ todayMyWorklogStats.count }} 条 · {{ todayMyWorklogStats.hours.toFixed(1) }}h
          </span>
        </div>
        <button
          type="button"
          class="icon-btn"
          style="width: 24px; height: 24px"
          title="收起今日集中填报"
          @click="showBatchWorklogDrawer = false"
        >
          <X :size="13" />
        </button>
      </div>
      <div
        class="panel-body padded"
        style="display: flex; flex-direction: column; gap: 8px"
      >
        <div style="display: flex; align-items: center; gap: 8px; flex-wrap: wrap">
          <select
            v-model="batchProjectId"
            class="mini-select"
            style="min-width: 165px"
            aria-label="选择归属项目"
          >
            <option value="">日常跨项目协调</option>
            <option v-for="p in store.projects" :key="p.id" :value="p.id">
              {{ p.name }}
            </option>
          </select>

          <select
            v-model="batchItemId"
            class="mini-select"
            style="min-width: 210px; max-width: 300px"
            aria-label="选择关联事项（可选）"
          >
            <option value="">不关联具体事项（仅记项目工作日志）</option>
            <optgroup v-if="batchActiveSelectableItems.length > 0" label="活跃事项">
              <option v-for="w in batchActiveSelectableItems" :key="w.id" :value="w.id">
                {{ w.id }} · {{ w.title.slice(0, 20) }}
              </option>
            </optgroup>
            <optgroup
              v-if="batchClosedSelectableItems.length > 0"
              label="已完成 / 已终止（可补录历史工时）"
            >
              <option v-for="w in batchClosedSelectableItems" :key="w.id" :value="w.id">
                {{ w.id }} · [{{ w.status }}] {{ w.title.slice(0, 18) }}
              </option>
            </optgroup>
          </select>

          <div style="display: inline-flex; align-items: center; gap: 4px">
            <input
              v-model="batchHoursInput"
              type="number"
              step="0.5"
              min="0.5"
              max="24"
              class="mini-input tabular"
              style="width: 92px"
              placeholder="工时(可空)"
              aria-label="投入工时（可选）"
            />
            <span style="font-size: 12px; color: var(--text-muted)">h</span>
          </div>

          <input
            v-model="batchNote"
            type="text"
            class="mini-input"
            style="flex: 1; min-width: 220px"
            placeholder="填写今日推进内容（保存至工作日志，可选同步追加到所选事项）..."
          />

          <button
            type="submit"
            class="btn-primary"
            :disabled="!batchNote.trim()"
          >
            {{ String(batchHoursInput ?? '').trim() ? '记入今日工时' : '保存今日推进' }}
          </button>
        </div>

        <div
          v-if="batchItemId"
          style="display: flex; align-items: center; justify-content: space-between; gap: 10px; font-size: 11.5px; color: var(--text-secondary)"
        >
          <label style="display: inline-flex; align-items: center; gap: 6px; cursor: pointer">
            <input v-model="batchSyncProgress" type="checkbox" />
            <span>同步将该条进展追加到事项 {{ batchItemId }} 的推进记录与时间线</span>
          </label>
          <span style="color: var(--text-muted)">提交后输入框自动清空，可连续录入下一条</span>
        </div>
      </div>
    </form>

    <div class="panel-card">
      <div class="inline-add-bar">
        <span class="pill accent pill-square">一句话快建</span>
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
          自动继承项目 · 默认未开始
        </span>
      </div>

      <div class="dense-table-wrap">
        <table class="dense-table">
          <thead>
            <tr>
              <th style="width: 76px; white-space: nowrap">编号</th>
              <th class="cell-wrap">事项名称与跨项目关联</th>
              <th style="white-space: nowrap">类型</th>
              <th style="white-space: nowrap; min-width: 108px">状态 (可内联切换)</th>
              <th style="white-space: nowrap">主责人</th>
              <th style="white-space: nowrap">提出 / 存续</th>
              <th style="white-space: nowrap">停滞天数</th>
              <th style="white-space: nowrap">下次跟进</th>
              <th style="white-space: nowrap">工时</th>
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
                <td class="cell-wrap">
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
                      关联 {{ w.relatedProjectIds.length }} 项目
                    </span>
                    <span v-if="w.contractRef" class="pill ok pill-square">合同条款</span>
                    <span v-if="(w.sources ?? []).length">依据×{{ (w.sources ?? []).length }}</span>
                  </div>
                </td>
                <td style="white-space: nowrap">
                  <span class="pill slate pill-square">{{ w.type }}</span>
                </td>
                <td style="white-space: nowrap; min-width: 108px" @click.stop>
                  <select
                    class="inline-status-select pill"
                    :class="pillTone(store.getStatusMeta(w.status).tone)"
                    style="white-space: nowrap"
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
                  <div>{{ w.raisedAt || '—' }}</div>
                  <div style="color: var(--text-muted)">{{ getAgeLabel(w) }}</div>
                </td>
                <td class="tabular" style="font-size: 12px; white-space: nowrap">
                  <span
                    v-if="isActiveItem(w) && getStaleDays(w) !== null"
                    :style="{
                      color:
                        (getStaleDays(w) ?? 0) >= 14
                          ? 'var(--danger)'
                          : (getStaleDays(w) ?? 0) >= 5
                            ? 'var(--warn)'
                            : 'var(--text-muted)',
                      fontWeight: (getStaleDays(w) ?? 0) >= 14 ? 650 : 400,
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
