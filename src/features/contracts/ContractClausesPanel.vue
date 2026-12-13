<script setup lang="ts">
import { computed, ref } from 'vue';
import { Check, Pencil, Plus, Trash2 } from 'lucide-vue-next';
import SearchableSelect, { type SearchableSelectGroup } from '@/components/SearchableSelect';
import { usePmBookStore } from '@/stores/pmbook';
import type { Contract, ContractClause, WorkItem } from '@/types/pmbook';

const props = defineProps<{ contract: Contract }>();
const store = usePmBookStore();
const currentContract = computed(() => props.contract);

// Drafts belong to this panel and remain cached while the user changes tabs.
const newClauseNo = ref('');
const newClauseTitle = ref('');
// Clause numbers are unique within a contract. Keep the original number and
// title as the editing baseline so a refreshed/reordered array cannot turn an
// in-progress edit into an edit of a different clause.
const editingClause = ref<{ no: string; title: string } | null>(null);
const editClauseNo = ref('');
const editClauseTitle = ref('');
const editingClauseIdx = computed<number | null>(() => {
  const baseline = editingClause.value;
  if (!baseline) return null;
  const matches = currentContract.value.clauses
    .map((clause, index) => ({ clause, index }))
    .filter(({ clause }) => clause.no.trim() === baseline.no);
  return matches.length === 1 ? matches[0]!.index : null;
});
const editingClauseChanged = computed(() => {
  if (!editingClause.value || editingClauseIdx.value === null) return false;
  return currentContract.value.clauses[editingClauseIdx.value]?.title !== editingClause.value.title;
});

async function submitAddClause(): Promise<void> {
  const ct = currentContract.value;
  const no = newClauseNo.value.trim();
  const title = newClauseTitle.value.trim();
  if (!ct || !no || !title) return;
  if (!store.addContractClause(ct.id, { no, title })) return;
  let saved = false;
  try { saved = await store.flushPendingPersistence(); } catch { /* preserve form on failure */ }
  if (!saved || newClauseNo.value.trim() !== no || newClauseTitle.value.trim() !== title) return;
  newClauseNo.value = '';
  newClauseTitle.value = '';
}

function startEditClause(clause: ContractClause): void {
  editingClause.value = { no: clause.no.trim(), title: clause.title };
  editClauseNo.value = clause.no;
  editClauseTitle.value = clause.title;
}

function cancelEditClause(): void {
  editingClause.value = null;
  editClauseNo.value = '';
  editClauseTitle.value = '';
}

async function saveEditClause(clauseIdx: number): Promise<void> {
  const ct = currentContract.value;
  const no = editClauseNo.value.trim();
  const title = editClauseTitle.value.trim();
  if (!ct || !no || !title) return;
  if (editingClauseIdx.value !== clauseIdx || editingClauseChanged.value) {
    store.pushToast('条款已变化，请保留草稿并重新确认条款后再编辑', 'warn');
    return;
  }
  if (!store.updateContractClause(ct.id, clauseIdx, { no, title })) return;
  let saved = false;
  try { saved = await store.flushPendingPersistence(); } catch { /* preserve form on failure */ }
  if (saved && editClauseNo.value.trim() === no && editClauseTitle.value.trim() === title) cancelEditClause();
}

function confirmRemoveClause(clause: ContractClause): void {
  const ct = currentContract.value;
  if (!ct) return;
  const contractId = ct.id;
  const namespace = store.activeWorkspaceNamespace;
  const clauseNo = clause.no.trim();
  const clauseTitle = clause.title;
  const linkedItemIds = [...clause.linkedItemIds];
  const linkedCount = clause.linkedItemIds.length;
  store.openConfirmDialog({
    title: '确认删除合同条款',
    message: `确定要删除条款「${clause.no} · ${clause.title}」吗？${linkedCount > 0 ? `该条款当前关联了 ${linkedCount} 条事项，删除后将同步清除这些事项的合同条款引用。` : '删除后不可恢复。'}`,
    confirmText: '确认删除条款',
    danger: true,
    onConfirm: () => {
      const latest = store.contracts.find((contract) => contract.id === contractId);
      const matches = (latest?.clauses ?? [])
        .map((entry, index) => ({ entry, index }))
        .filter(({ entry }) => entry.no.trim() === clauseNo);
      const match = matches.length === 1 ? matches[0] : undefined;
      if (store.activeWorkspaceNamespace !== namespace || !match || match.entry.title !== clauseTitle ||
          JSON.stringify(match.entry.linkedItemIds) !== JSON.stringify(linkedItemIds)) {
        store.pushToast('条款或其关联已变化，请重新确认后再删除', 'warn');
        return;
      }
      if (editingClause.value?.no === clauseNo) {
        cancelEditClause();
      }
      store.removeContractClause(contractId, match.index);
    },
  });
}

const unlinkedItemsByClause = computed<
  Array<{ projectItems: WorkItem[]; otherItems: WorkItem[] }>
>(() => {
  const ct = currentContract.value;
  if (!ct) return [];
  const contractProjId = ct.projectId || '';
  return (ct.clauses ?? []).map((clause) => {
    const linkedSet = new Set(clause.linkedItemIds ?? []);
    const projectItems: WorkItem[] = [];
    const otherItems: WorkItem[] = [];
    for (const w of store.workItems) {
      if (linkedSet.has(w.id)) continue;
      if (
        contractProjId &&
        (w.projectId === contractProjId || w.relatedProjectIds.includes(contractProjId))
      ) {
        projectItems.push(w);
      } else {
        otherItems.push(w);
      }
    }
    return { projectItems, otherItems };
  });
});

function formatClauseItemOption(item: WorkItem): string {
  const refSuffix = item.contractRef ? ` [已关联 ${item.contractRef.clause}]` : '';
  return `${item.id} · ${item.title}${refSuffix}`;
}

const unlinkedItemGroupsByClause = computed<SearchableSelectGroup[][]>(() =>
  unlinkedItemsByClause.value.map((bucket) => {
    const groups: SearchableSelectGroup[] = [];
    if (bucket.projectItems.length > 0) {
      groups.push({
        label: '本项目事项',
        options: bucket.projectItems.map((item) => ({
          value: item.id,
          label: formatClauseItemOption(item),
          keywords: `${item.id} ${item.title} ${item.type} ${store.getProject(item.projectId)?.name ?? ''}`,
        })),
      });
    }
    if (bucket.otherItems.length > 0) {
      groups.push({
        label: bucket.projectItems.length > 0 ? '其他项目事项' : '全部可关联事项',
        options: bucket.otherItems.map((item) => ({
          value: item.id,
          label: formatClauseItemOption(item),
          keywords: `${item.id} ${item.title} ${item.type} ${store.getProject(item.projectId)?.name ?? ''}`,
        })),
      });
    }
    return groups;
  })
);

function handleLinkClauseItem(clauseIdx: number, event: Event): void {
  const ct = currentContract.value;
  const select = event.target as HTMLSelectElement | null;
  const itemId = select?.value ?? '';
  if (!ct || !itemId) return;
  store.toggleContractClauseItem(ct.id, clauseIdx, itemId);
  if (select) select.value = '';
}
</script>

<template>
<div
  class="panel-card"
>
  <div class="panel-head">
    <div class="panel-title">
      📑 合同核心条款与履约关联
    </div>
    <div class="inline-row--tight">
      <span class="pill slate tabular">{{ currentContract.clauses.length }} 条</span>
      <span class="pill slate">
        {{ store.getProject(currentContract.projectId)?.name || '未归属项目' }}
      </span>
    </div>
  </div>
  <div class="panel-body padded panel-stack panel-stack--clauses">
    <!-- Compact Inline Add Clause Form -->
    <form
      class="panel-inline-form"
      @submit.prevent="submitAddClause"
    >
      <input
        v-model="newClauseNo"
        type="text"
        class="mini-input mono clause-no-input"
        placeholder="条款编号，如：第 4.2 条"
        aria-label="新增条款编号"
      />
      <input
        v-model="newClauseTitle"
        type="text"
        class="mini-input clause-title-input"
        placeholder="条款标题 / 核心履约要点..."
        aria-label="新增条款标题"
      />
      <button
        type="submit"
        class="btn-primary panel-form-btn"
        :disabled="!newClauseNo.trim() || !newClauseTitle.trim()"
      >
        <Plus :size="12" />
        <span>新增条款</span>
      </button>
    </form>

    <div v-if="editingClause && editingClauseIdx === null" class="clause-edit-form" role="alert">
      <span>原条款已删除、编号已变化或存在重复编号；草稿已保留，请复制内容并重新选择条款。</span>
      <div class="clause-edit-row">
        <input v-model="editClauseNo" type="text" class="mini-input mono clause-edit-no" aria-label="编辑条款编号" />
        <input v-model="editClauseTitle" type="text" class="mini-input clause-edit-title" aria-label="编辑条款标题" />
      </div>
      <button type="button" class="btn-ghost clause-edit-btn" @click="cancelEditClause">关闭草稿</button>
    </div>

    <div
      v-if="currentContract.clauses.length === 0"
      class="clause-empty-hint"
    >
      当前合同暂无核心条款，可在上方录入条款编号与标题并关联履约事项。
    </div>

    <div
      v-else
      class="clause-grid"
    >
      <div
        v-for="(cl, clIdx) in currentContract.clauses"
        :key="`${currentContract.id}-clause-${clIdx}`"
        class="section-block clause-card"
      >
        <!-- Inline Clause Edit Mode -->
        <form
          v-if="editingClauseIdx === clIdx"
          class="clause-edit-form"
          @submit.prevent="saveEditClause(clIdx)"
        >
          <div v-if="editingClauseChanged" role="alert">
            条款内容已变化；草稿已保留，请复制内容并重新选择条款。
          </div>
          <div class="clause-edit-row">
            <input
              v-model="editClauseNo"
              type="text"
              class="mini-input mono clause-edit-no"
              placeholder="条款编号"
              aria-label="编辑条款编号"
              required
            />
            <input
              v-model="editClauseTitle"
              type="text"
              class="mini-input clause-edit-title"
              placeholder="条款标题/要点"
              aria-label="编辑条款标题"
              required
            />
          </div>
          <div class="clause-edit-actions">
            <button
              type="button"
              class="btn-ghost clause-edit-btn"
              @click="cancelEditClause"
            >
              取消
            </button>
            <button
              type="submit"
              class="btn-primary clause-edit-btn"
              :disabled="!editClauseNo.trim() || !editClauseTitle.trim() || editingClauseChanged"
            >
              <Check :size="11" />
              <span>保存</span>
            </button>
          </div>
        </form>

        <!-- Normal Clause Display -->
        <template v-else>
          <div class="clause-card-head">
            <span class="pill accent pill-square">{{ cl.no }}</span>
            <div class="clause-card-actions">
              <span class="tabular clause-linked-count">
                关联事项 {{ cl.linkedItemIds.length }}
              </span>
              <button
                type="button"
                class="row-icon-btn att-row-icon"
                title="编辑该条款"
                aria-label="编辑该条款"
                @click="startEditClause(cl)"
              >
                <Pencil :size="12" />
              </button>
              <button
                type="button"
                class="row-icon-btn danger att-row-icon"
                title="删除该条款"
                aria-label="删除该条款"
                @click="confirmRemoveClause(cl)"
              >
                <Trash2 :size="12" />
              </button>
            </div>
          </div>
          <div class="clause-card-title">
            {{ cl.title }}
          </div>
        </template>

        <!-- Linked Work Items Chips -->
        <div class="clause-chips">
          <span
            v-for="itemId in cl.linkedItemIds"
            :key="itemId"
            class="item-ref-tag clause-item-chip"
            :title="`${itemId} · ${store.workItems.find((w) => w.id === itemId)?.title || '查看事项'}`"
            @click="store.openInspector('item', itemId)"
          >
            <span>
              {{ itemId }} ·
              {{
                store.workItems.find((w) => w.id === itemId)?.title.slice(0, 14) || '查看事项'
              }}
            </span>
            <button
              type="button"
              class="text-btn chip-remove-btn chip-remove-btn--tight"
              title="取消关联该事项"
              aria-label="取消关联该事项"
              @click.stop="store.toggleContractClauseItem(currentContract.id, clIdx, itemId)"
            >
              ×
            </button>
          </span>
          <span
            v-if="cl.linkedItemIds.length === 0"
            class="clause-no-items"
          >
            暂未关联履约事项
          </span>
        </div>

        <!-- 1-Click Link Unlinked Work Item Select -->
        <div class="clause-link-footer">
          <SearchableSelect
            action-mode
            class="clause-link-select"
            trigger-class="mini-select clause-link-trigger"
            :menu-min-width="460"
            aria-label="关联事项至该合同条款"
            search-placeholder="输入编号或标题搜索事项..."
            :empty-option="{ value: '', label: '+ 关联事项...' }"
            :groups="unlinkedItemGroupsByClause[clIdx] ?? []"
            @change="handleLinkClauseItem(clIdx, $event)"
          />
        </div>
      </div>
    </div>
  </div>
</div>
</template>

<style scoped>
.panel-stack {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.panel-stack--clauses {
  gap: 11px;
}

.inline-row--tight {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}

.att-row-icon {
  width: 22px;
  height: 22px;
}

.panel-inline-form {
  display: flex;
  align-items: center;
  gap: 7px;
  flex-wrap: wrap;
}

.panel-form-btn {
  height: 28px;
  font-size: 11.5px;
  padding: 0 10px;
}

.chip-remove-btn {
  font-size: 12px;
  line-height: 1;
  padding: 0 2px;
  color: inherit;
  opacity: 0.8;
}

.chip-remove-btn--tight {
  padding: 0 1px;
  opacity: 0.78;
}

/* Core Clauses & Fulfillment Linkage */
.clause-no-input {
  flex: 0 0 148px;
  min-width: 132px;
  height: 28px;
  font-size: 12px;
}

.clause-title-input {
  flex: 1 1 200px;
  min-width: 180px;
  height: 28px;
  font-size: 12px;
}

.clause-empty-hint {
  font-size: 12px;
  color: var(--text-muted);
  padding: 4px 2px;
}

.clause-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(310px, 1fr));
  gap: 10px;
}

.clause-card {
  margin: 0;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.clause-edit-form {
  display: flex;
  flex-direction: column;
  gap: 7px;
}

.clause-edit-row {
  display: flex;
  gap: 6px;
  align-items: center;
  flex-wrap: wrap;
}

.clause-edit-no {
  flex: 0 0 132px;
  min-width: 128px;
  height: 28px;
  font-size: 12px;
}

.clause-edit-title {
  flex: 1 1 160px;
  min-width: 140px;
  height: 28px;
  font-size: 12px;
}

.clause-edit-actions {
  display: flex;
  justify-content: flex-end;
  gap: 6px;
}

.clause-edit-btn {
  height: 25px;
  font-size: 11.5px;
  padding: 0 9px;
}

.clause-card-head {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 6px;
}

.clause-card-actions {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}

.clause-linked-count {
  font-size: 11px;
  color: var(--text-muted);
  margin-right: 2px;
}

.clause-card-title {
  font-weight: 600;
  font-size: 12.5px;
  word-break: break-word;
}

.clause-chips {
  display: flex;
  gap: 5px;
  flex-wrap: wrap;
  align-items: center;
}

.clause-item-chip {
  gap: 4px;
  padding: 2px 6px;
  font-size: 11px;
}

.clause-no-items {
  font-size: 11px;
  color: var(--text-faint);
}

.clause-link-footer {
  margin-top: auto;
  padding-top: 2px;
}

.clause-link-select {
  width: 100%;
}

.clause-link-trigger {
  height: 27px;
  font-size: 11.5px;
}
</style>
