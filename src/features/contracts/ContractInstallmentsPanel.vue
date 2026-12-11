<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { Paperclip, Plus, Receipt, Trash2, X } from 'lucide-vue-next';
import { usePmBookStore } from '@/stores/pmbook';
import { ATTACHMENT_CATEGORIES, attachmentCategoryTone } from '@/features/contracts/attachmentPresentation';
import type {
  AttachmentCategory,
  BatchAttachment,
  Contract,
  PaymentInstallment,
} from '@/types/pmbook';

const props = defineProps<{ contract: Contract }>();
const emit = defineEmits<{
  (event: 'open-file', path: string): void;
}>();

const store = usePmBookStore();
const currentContract = computed(() => props.contract);
const isPayable = computed<boolean>(() => currentContract.value.direction === 'payable');

// Installment filter & create batch inline form
const selectedInstallmentTab = ref<string>('ALL');
const showAddBatchForm = ref(false);
const newBatchName = ref('');
const newBatchAmountStr = ref<string | number>('');
const newBatchTeamName = ref('');
const newBatchCondition = ref('');
const newBatchMaterial = ref('');

// Per-batch inline input drafts
const conditionDrafts = ref<Record<string, string>>({});
const applyMatDrafts = ref<Record<string, string>>({});
const extraMatDrafts = ref<Record<string, string>>({});
const batchAttCategoryMap = ref<Record<string, AttachmentCategory>>({});
const batchAttDrafts = ref<Record<string, string>>({});

// Per-batch actual payment record inline form
const activePaymentBatchId = ref<string | null>(null);
const payDate = ref<string>(store.currentDate);
const payAmount = ref<string | number>('');
const payChannel = ref<string>('银行转账');
const payNote = ref<string>('');

watch(
  [() => props.contract.id, () => store.activeWorkspaceNamespace],
  () => {
    selectedInstallmentTab.value = 'ALL';
    showAddBatchForm.value = false;
    activePaymentBatchId.value = null;
  }
);

const visibleInstallments = computed<PaymentInstallment[]>(() => {
  const ct = currentContract.value;
  if (selectedInstallmentTab.value === 'ALL') return ct.installments;
  return ct.installments.filter((ins) => ins.id === selectedInstallmentTab.value);
});

function stageTone(status: PaymentInstallment['status']): string {
  if (status === '已到账' || status === '已结清') return 'ok';
  if (status === '准备申请中' || status === '部分收付') return 'warn';
  return 'slate';
}

function installmentPaidAmount(ins: PaymentInstallment): number {
  return ins.payments.reduce((sum, p) => sum + p.amount, 0);
}

function batchTotalAttachmentCount(ins: PaymentInstallment): number {
  return (
    (ins.attachments?.length ?? 0) +
    (ins.invoiceFiles?.length ?? 0) +
    (ins.receipts?.length ?? 0)
  );
}

function getBatchAttCategory(batchId: string): AttachmentCategory {
  return batchAttCategoryMap.value[batchId] ?? '发票';
}

function handleBatchAttCategoryChange(batchId: string, event: Event): void {
  const select = event.target as HTMLSelectElement | null;
  if (select) {
    batchAttCategoryMap.value[batchId] = select.value as AttachmentCategory;
  }
}

function submitAddBatch(): void {
  const ct = currentContract.value;
  const name = newBatchName.value.trim();
  if (!name) return;
  const rawAmt = String(newBatchAmountStr.value ?? '').trim();
  const parsedAmt = rawAmt === '' ? null : Number(rawAmt);
  const amount =
    parsedAmt !== null && Number.isFinite(parsedAmt) && parsedAmt >= 0 ? parsedAmt : null;
  store.addContractInstallment(ct.id, {
    name,
    amount,
    conditionText: newBatchCondition.value.trim() || undefined,
    materialText: newBatchMaterial.value.trim() || undefined,
    teamName: newBatchTeamName.value.trim() || undefined,
  });
  newBatchName.value = '';
  newBatchAmountStr.value = '';
  newBatchTeamName.value = '';
  newBatchCondition.value = '';
  newBatchMaterial.value = '';
  showAddBatchForm.value = false;
}

function confirmDeleteBatch(batch: PaymentInstallment): void {
  const contractId = currentContract.value.id;
  const paid = installmentPaidAmount(batch);
  store.openConfirmDialog({
    title: '确认删除收付款批次',
    message: `确定要删除批次「${batch.name}」吗？${paid > 0 ? `该批次已登记 ¥${paid.toLocaleString()} 实付/实收流水，删除后将同步重算合同累计实收/实付金额。` : '删除后不可恢复。'}`,
    confirmText: '确认删除批次',
    danger: true,
    onConfirm: () => {
      if (selectedInstallmentTab.value === batch.id) {
        selectedInstallmentTab.value = 'ALL';
      }
      store.deleteContractInstallment(contractId, batch.id);
    },
  });
}

function confirmRemoveCondition(batch: PaymentInstallment, idx: number, text: string): void {
  const contractId = currentContract.value.id;
  store.openConfirmDialog({
    title: '确认删除触发条件',
    message: `确定要从批次「${batch.name}」中删除触发条件「${text}」吗？`,
    confirmText: '确认删除',
    danger: true,
    onConfirm: () => {
      store.removeInstallmentCondition(contractId, batch.id, idx);
    },
  });
}

function confirmRemoveMaterial(batch: PaymentInstallment, idx: number, name: string): void {
  const contractId = currentContract.value.id;
  store.openConfirmDialog({
    title: '确认删除申请材料',
    message: `确定要从批次「${batch.name}」中删除申请材料「${name}」吗？`,
    confirmText: '确认删除',
    danger: true,
    onConfirm: () => {
      store.removeInstallmentMaterial(contractId, batch.id, idx);
    },
  });
}

function confirmRemoveExtraMaterial(batch: PaymentInstallment, idx: number, name: string): void {
  const contractId = currentContract.value.id;
  store.openConfirmDialog({
    title: '确认删除额外材料',
    message: `确定要从批次「${batch.name}」中删除额外材料「${name}」吗？`,
    confirmText: '确认删除',
    danger: true,
    onConfirm: () => {
      store.removeInstallmentExtraMaterial(contractId, batch.id, idx);
    },
  });
}

function confirmRemovePayment(
  batch: PaymentInstallment,
  idx: number,
  rec: { date: string; amount: number; channel: string }
): void {
  const contractId = currentContract.value.id;
  store.openConfirmDialog({
    title: '确认删除收付款流水',
    message: `确定要删除批次「${batch.name}」中 ${rec.date} · ¥${rec.amount.toLocaleString()}（${rec.channel}）的流水记录吗？删除后将重算批次状态与合同已收付金额。`,
    confirmText: '确认删除流水',
    danger: true,
    onConfirm: () => {
      store.removeInstallmentPayment(contractId, batch.id, idx);
    },
  });
}

function confirmRemoveInstallmentAttachment(
  batch: PaymentInstallment,
  att: BatchAttachment
): void {
  const contractId = currentContract.value.id;
  store.openConfirmDialog({
    title: '确认移除批次凭证材料',
    message: `确定要移除批次「${batch.name}」中的材料关联「${att.name}」吗？（不会删除本地原文件）`,
    confirmText: '确认移除',
    danger: true,
    onConfirm: () => {
      store.removeInstallmentAttachment(contractId, batch.id, att.id);
    },
  });
}

function confirmRemoveLegacyInvoice(
  batch: PaymentInstallment,
  idx: number,
  fileLabel: string
): void {
  const contractId = currentContract.value.id;
  store.openConfirmDialog({
    title: '确认移除发票关联',
    message: `确定要移除批次「${batch.name}」中的发票记录「${fileLabel}」吗？`,
    confirmText: '确认移除',
    danger: true,
    onConfirm: () => {
      store.removeInvoiceFileFromInstallment(contractId, batch.id, idx);
    },
  });
}

function submitAddMaterial(batchId: string, kind: 'condition' | 'apply' | 'extra'): void {
  const ct = currentContract.value;
  const map =
    kind === 'condition'
      ? conditionDrafts.value
      : kind === 'extra'
        ? extraMatDrafts.value
        : applyMatDrafts.value;
  const text = (map[batchId] || '').trim();
  if (!text) return;
  store.addInstallmentMaterial(ct.id, batchId, text, kind);
  map[batchId] = '';
}

async function handleSelectBatchAttachments(batchId: string): Promise<void> {
  const ct = currentContract.value;
  const category = getBatchAttCategory(batchId);
  if (window.desktop?.selectFiles) {
    try {
      const picked = await window.desktop.selectFiles();
      if (picked.length === 0) return;
      for (const file of picked) {
        store.addInstallmentAttachment(ct.id, batchId, {
          name: file.name,
          category,
          path: file.absolutePath,
        });
      }
    } catch {
      store.pushToast('选择本地材料文件失败，请重试', 'error');
    }
    return;
  }
  store.pushToast('浏览器预览模式可在下方输入框手动录入文件名或编号', 'info');
}

function submitManualBatchAttachment(batchId: string): void {
  const ct = currentContract.value;
  const name = (batchAttDrafts.value[batchId] || '').trim();
  if (!name) return;
  store.addInstallmentAttachment(ct.id, batchId, {
    name,
    category: getBatchAttCategory(batchId),
  });
  batchAttDrafts.value[batchId] = '';
}

function confirmRemoveLegacyReceipt(
  batch: PaymentInstallment,
  idx: number,
  label: string
): void {
  const contractId = currentContract.value.id;
  store.openConfirmDialog({
    title: '确认移除回单记录',
    message: `确定要移除批次「${batch.name}」中的回单记录「${label}」吗？`,
    confirmText: '确认移除',
    danger: true,
    onConfirm: () => {
      store.removeInstallmentReceipt(contractId, batch.id, idx);
    },
  });
}

function openPaymentForm(batchId: string): void {
  if (activePaymentBatchId.value === batchId) {
    activePaymentBatchId.value = null;
    return;
  }
  activePaymentBatchId.value = batchId;
  payDate.value = store.currentDate;
  payAmount.value = '';
  payChannel.value = '银行转账';
  payNote.value = '';
}

function submitPaymentRecord(batchId: string): void {
  const ct = currentContract.value;
  const amt = Number(String(payAmount.value ?? '').trim());
  if (!Number.isFinite(amt) || amt <= 0) {
    store.pushToast('请输入大于 0 的实际收付金额', 'warn');
    return;
  }
  store.recordInstallmentPayment(ct.id, batchId, {
    date: payDate.value || store.currentDate,
    amount: amt,
    channel: payChannel.value.trim() || '银行转账',
    note: payNote.value.trim(),
  });
  activePaymentBatchId.value = null;
  payAmount.value = '';
  payNote.value = '';
}
</script>

<template>
  <div>
    <!-- Installment Tabs Switcher + Add Batch Action -->
    <div class="batch-tabs-bar">
      <div class="batch-tabs-left">
        <div class="seg-group">
          <button
            type="button"
            class="seg-btn"
            :class="{ active: selectedInstallmentTab === 'ALL' }"
            @click="selectedInstallmentTab = 'ALL'"
          >
            全部批次 ({{ currentContract.installments.length }})
          </button>
          <button
            v-for="ins in currentContract.installments"
            :key="ins.id"
            type="button"
            class="seg-btn"
            :class="{ active: selectedInstallmentTab === ins.id }"
            @click="selectedInstallmentTab = ins.id"
          >
            {{ ins.name }}
          </button>
        </div>
        <button
          type="button"
          class="btn-primary ctrl-sm"
          @click="showAddBatchForm = !showAddBatchForm"
        >
          <X v-if="showAddBatchForm" :size="12" />
          <Plus v-else :size="12" />
          <span>{{ showAddBatchForm ? '收起新增批次' : '新增批次' }}</span>
        </button>
      </div>
      <span class="batch-hint">
        支持任意多批次、团队标签、可空金额、全类型凭证材料及逐笔实付/实收增删
      </span>
    </div>

    <!-- Inline Add Installment Batch Form -->
    <form
      v-if="showAddBatchForm"
      class="panel-card"
      @submit.prevent="submitAddBatch"
    >
      <div class="panel-head">
        <span class="panel-title">
          新增{{ isPayable ? '付款' : '收款' }}批次（金额可留空表示「未填写」）
        </span>
        <button type="button" class="text-btn" @click="showAddBatchForm = false">取消</button>
      </div>
      <div class="panel-body padded panel-stack">
        <div class="form-grid-2">
          <div class="field-group">
            <label class="field-label" for="batch-name">批次名称 *</label>
            <input
              id="batch-name"
              v-model="newBatchName"
              type="text"
              class="field-input"
              placeholder="例如：第一批 · 签约预付款 / 终验尾款"
              required
            />
          </div>
          <div class="field-group">
            <label class="field-label" for="batch-amount">本期约定金额 (¥，可留空)</label>
            <input
              id="batch-amount"
              v-model="newBatchAmountStr"
              type="number"
              min="0"
              step="100"
              class="field-input tabular"
              placeholder="留空显示为「未填写」"
            />
          </div>
        </div>

        <div class="field-group">
          <label class="field-label" for="batch-team">归属执行团队标签（可选）</label>
          <div class="inline-row">
            <input
              id="batch-team"
              v-model="newBatchTeamName"
              type="text"
              class="field-input batch-team-input"
              :list="`contract-teams-${currentContract.id}`"
              placeholder="选择已有团队或自定义输入（如：技术团队）"
            />
            <datalist :id="`contract-teams-${currentContract.id}`">
              <option
                v-for="team in currentContract.teams ?? []"
                :key="team.id"
                :value="team.name"
              />
            </datalist>
            <div
              v-if="(currentContract.teams?.length ?? 0) > 0"
              class="batch-team-presets"
            >
              <button
                v-for="team in currentContract.teams ?? []"
                :key="team.id"
                type="button"
                class="btn-secondary batch-team-preset-btn"
                @click="newBatchTeamName = team.name"
              >
                {{ team.name }}
              </button>
            </div>
          </div>
        </div>

        <div class="form-grid-2">
          <div class="field-group">
            <label class="field-label" for="batch-cond">初始触发条件（可选）</label>
            <input
              id="batch-cond"
              v-model="newBatchCondition"
              type="text"
              class="field-input"
              placeholder="例如：完成系统初验并签署验收报告"
            />
          </div>
          <div class="field-group">
            <label class="field-label" for="batch-mat">初始申请材料（可选）</label>
            <input
              id="batch-mat"
              v-model="newBatchMaterial"
              type="text"
              class="field-input"
              placeholder="例如：盖章请款单 / 验收证明"
            />
          </div>
        </div>
        <div class="inline-actions-end">
          <button type="button" class="btn-secondary" @click="showAddBatchForm = false">
            取消
          </button>
          <button type="submit" class="btn-primary" :disabled="!newBatchName.trim()">
            确认新增批次
          </button>
        </div>
      </div>
    </form>

    <!-- Honest Empty State When Contract Has No Batches Yet -->
    <div v-if="currentContract.installments.length === 0" class="panel-card">
      <div class="panel-body padded empty-panel-body empty-panel-body--medium">
        <div class="empty-panel-title empty-panel-title--md">
          当前合同尚未添加{{ isPayable ? '付款' : '收款' }}批次
        </div>
        <div class="empty-panel-desc">
          PM Book 不会凭空假设 30%/40%/30% 分期或假回单。请按合同真实条款点击下方按钮自由新增 1 批或多批节点。
        </div>
        <button
          type="button"
          class="btn-primary"
          @click="showAddBatchForm = true"
        >
          <Plus :size="13" />
          <span>新增批次</span>
        </button>
      </div>
    </div>

    <!-- Strict 4-Zone Staged Payment Cards -->
    <div
      v-for="pay in visibleInstallments"
      :key="pay.id"
      class="payment-stage-card"
    >
      <div class="payment-stage-head">
        <div class="stage-head-left">
          <strong>{{ pay.name }}</strong>
          <span class="pill" :class="stageTone(pay.status)">{{ pay.status }}</span>
          <span class="pill" :class="isPayable ? 'warn' : 'ok'">
            {{ isPayable ? '付款批次' : '收款批次' }}
          </span>
          <span v-if="pay.teamName" class="pill violet">{{ pay.teamName }}</span>
        </div>
        <div class="stage-head-right">
          <div class="mono tabular stage-amount">
            <template v-if="pay.amount === null">
              本期金额：<span class="muted-text">未填写</span>
            </template>
            <template v-else>
              本期金额：¥{{ pay.amount.toLocaleString() }}
            </template>
          </div>
          <button
            type="button"
            class="btn-ghost stage-delete-btn"
            title="删除该收付款批次"
            @click="confirmDeleteBatch(pay)"
          >
            <Trash2 :size="12" />
            <span>删除批次</span>
          </button>
        </div>
      </div>

      <div class="payment-4zone">
        <!-- Zone 1: Trigger Conditions -->
        <div class="payment-zone">
          <div class="zone-title">① 本期{{ isPayable ? '付款' : '收款' }}触发条件</div>
          <div class="zone-stack">
            <div
              v-if="pay.conditions.length === 0"
              class="zone-empty-hint"
            >
              暂未填写触发条件
            </div>
            <div
              v-for="(cond, cIdx) in pay.conditions"
              :key="cIdx"
              class="zone-check-row"
            >
              <label class="zone-check-label">
                <input
                  type="checkbox"
                  class="zone-checkbox"
                  :checked="cond.met"
                  @change="store.toggleInstallmentCondition(currentContract.id, pay.id, cIdx)"
                />
                <span
                  class="zone-check-text zone-check-text--cond"
                  :class="{ 'is-done': cond.met }"
                >
                  {{ cond.text }}
                </span>
              </label>
              <button
                type="button"
                class="row-icon-btn danger mini-row-icon"
                title="删除该触发条件"
                aria-label="删除该触发条件"
                @click="confirmRemoveCondition(pay, cIdx, cond.text)"
              >
                <X :size="11" />
              </button>
            </div>
            <div v-if="pay.conditions.length > 0" class="zone-cond-badge">
              <span
                class="pill"
                :class="pay.conditions.every((c) => c.met) ? 'ok' : 'warn'"
              >
                {{
                  pay.conditions.every((c) => c.met)
                    ? '✓ 全部条件已满足'
                    : `● 已达成 ${pay.conditions.filter((c) => c.met).length}/${pay.conditions.length}`
                }}
              </span>
            </div>
            <form
              class="zone-inline-form zone-inline-form--spaced"
              @submit.prevent="submitAddMaterial(pay.id, 'condition')"
            >
              <input
                v-model="conditionDrafts[pay.id]"
                type="text"
                class="mini-input zone-inline-input"
                placeholder="新增触发条件..."
              />
              <button
                type="submit"
                class="btn-secondary zone-inline-btn"
                title="添加触发条件"
                aria-label="添加触发条件"
                :disabled="!(conditionDrafts[pay.id] || '').trim()"
              >
                <Plus :size="12" />
              </button>
            </form>
          </div>
        </div>

        <!-- Zone 2: Application Materials + Extra Materials -->
        <div class="payment-zone">
          <div class="zone-title">② 申请材料 & 额外材料</div>
          <div class="zone-stack">
            <div
              v-if="pay.applyMaterials.length === 0"
              class="zone-empty-hint"
            >
              暂未填写申请材料
            </div>
            <div
              v-for="(doc, dIdx) in pay.applyMaterials"
              :key="`apply-${dIdx}`"
              class="zone-check-row"
            >
              <label class="zone-check-label">
                <input
                  type="checkbox"
                  class="zone-checkbox"
                  :checked="doc.ready"
                  @change="store.toggleInstallmentMaterial(currentContract.id, pay.id, dIdx)"
                />
                <span
                  class="zone-check-text"
                  :class="{ 'is-done': doc.ready }"
                >
                  {{ doc.name }}
                </span>
              </label>
              <button
                type="button"
                class="row-icon-btn danger mini-row-icon"
                title="删除该申请材料"
                aria-label="删除该申请材料"
                @click="confirmRemoveMaterial(pay, dIdx, doc.name)"
              >
                <X :size="11" />
              </button>
            </div>
            <form
              class="zone-inline-form"
              @submit.prevent="submitAddMaterial(pay.id, 'apply')"
            >
              <input
                v-model="applyMatDrafts[pay.id]"
                type="text"
                class="mini-input zone-inline-input"
                placeholder="新增申请提交材料..."
              />
              <button
                type="submit"
                class="btn-secondary zone-inline-btn"
                title="添加申请材料"
                aria-label="添加申请材料"
                :disabled="!(applyMatDrafts[pay.id] || '').trim()"
              >
                <Plus :size="12" />
              </button>
            </form>

            <!-- Extra Materials -->
            <div class="zone-sub-section">
              <div class="zone-sub-title">
                额外补充材料 ({{ pay.extraMaterials?.length ?? 0 }})
              </div>
              <div
                v-for="(extra, eIdx) in pay.extraMaterials ?? []"
                :key="`extra-${eIdx}`"
                class="zone-check-row"
              >
                <label class="zone-check-label">
                  <input
                    type="checkbox"
                    class="zone-checkbox"
                    :checked="extra.ready"
                    @change="store.toggleInstallmentExtraMaterial(currentContract.id, pay.id, eIdx)"
                  />
                  <span
                    class="zone-check-text"
                    :class="{ 'is-done': extra.ready }"
                  >
                    {{ extra.name }}
                  </span>
                </label>
                <button
                  type="button"
                  class="row-icon-btn danger mini-row-icon"
                  title="删除该额外材料"
                  aria-label="删除该额外材料"
                  @click="confirmRemoveExtraMaterial(pay, eIdx, extra.name)"
                >
                  <X :size="11" />
                </button>
              </div>
              <form
                class="zone-inline-form zone-inline-form--flush"
                @submit.prevent="submitAddMaterial(pay.id, 'extra')"
              >
                <input
                  v-model="extraMatDrafts[pay.id]"
                  type="text"
                  class="mini-input zone-inline-input"
                  placeholder="新增额外材料（如审计说明/补签件）..."
                />
                <button
                  type="submit"
                  class="btn-secondary zone-inline-btn"
                  title="添加额外材料"
                  aria-label="添加额外材料"
                  :disabled="!(extraMatDrafts[pay.id] || '').trim()"
                >
                  <Plus :size="12" />
                </button>
              </form>
            </div>
          </div>
        </div>

        <!-- Zone 3: Actual Payment Records -->
        <div class="payment-zone">
          <div class="zone-title">③ 实际{{ isPayable ? '付款' : '收款' }}流水</div>

          <div
            v-if="pay.payments.length > 0"
            class="zone-tx-list"
          >
            <div
              v-for="(rec, rIdx) in pay.payments"
              :key="rIdx"
              class="zone-tx-card"
            >
              <div class="zone-tx-top">
                <span class="tabular zone-tx-date">
                  {{ rec.date }}
                </span>
                <div class="zone-tx-right">
                  <strong class="tabular zone-tx-amount">
                    {{ isPayable ? '实付' : '实收' }} ¥{{ rec.amount.toLocaleString() }}
                  </strong>
                  <button
                    type="button"
                    class="row-icon-btn danger mini-row-icon"
                    title="删除该笔流水"
                    aria-label="删除该笔流水"
                    @click="confirmRemovePayment(pay, rIdx, rec)"
                  >
                    <X :size="11" />
                  </button>
                </div>
              </div>
              <div class="zone-tx-meta">
                {{ rec.channel }}{{ rec.note ? ` · ${rec.note}` : '' }}
              </div>
            </div>
            <div class="zone-tx-balance">
              <template v-if="pay.amount === null">
                本期约定金额：未填写（已登记 ¥{{ installmentPaidAmount(pay).toLocaleString() }}）
              </template>
              <template v-else>
                本期未{{ isPayable ? '付' : '收' }}：<span class="tabular">
                  ¥{{ Math.max(0, pay.amount - installmentPaidAmount(pay)).toLocaleString() }}
                </span>
              </template>
            </div>
          </div>
          <div
            v-else
            class="zone-tx-empty"
          >
            <div>暂无实付/实收流水</div>
            <div>
              <template v-if="pay.amount === null">
                本期金额：未填写
              </template>
              <template v-else>
                本期未{{ isPayable ? '付' : '收' }}：<span class="tabular">
                  ¥{{ pay.amount.toLocaleString() }}
                </span>
              </template>
            </div>
          </div>

          <!-- Inline Record Actual Payment Form -->
          <div class="zone-tx-toggle-wrap">
            <button
              type="button"
              class="btn-secondary zone-tx-toggle-btn"
              @click="openPaymentForm(pay.id)"
            >
              <X v-if="activePaymentBatchId === pay.id" :size="11" />
              <Receipt v-else :size="11" />
              <span>
                {{
                  activePaymentBatchId === pay.id
                    ? '收起流水录入'
                    : `登记实际${isPayable ? '付款' : '收款'}流水`
                }}
              </span>
            </button>

            <form
              v-if="activePaymentBatchId === pay.id"
              class="tx-form"
              @submit.prevent="submitPaymentRecord(pay.id)"
            >
              <div class="tx-form-row">
                <input
                  v-model="payDate"
                  type="date"
                  class="mini-input tabular tx-form-half"
                  aria-label="实付/实收日期"
                  required
                />
                <input
                  v-model="payAmount"
                  type="number"
                  min="0.01"
                  step="0.01"
                  class="mini-input tabular tx-form-half"
                  placeholder="金额 (¥)"
                  aria-label="实际金额"
                  required
                />
              </div>
              <input
                v-model="payChannel"
                type="text"
                class="mini-input tx-form-input"
                placeholder="渠道（如：银行转账 / 承兑汇票）"
                aria-label="收付渠道"
              />
              <input
                v-model="payNote"
                type="text"
                class="mini-input tx-form-input"
                placeholder="备注 / 回单流水号（可选）"
                aria-label="流水备注"
              />
              <div class="tx-form-actions">
                <button
                  type="button"
                  class="btn-ghost tx-form-btn"
                  @click="activePaymentBatchId = null"
                >
                  取消
                </button>
                <button
                  type="submit"
                  class="btn-primary tx-form-btn"
                >
                  保存流水
                </button>
              </div>
            </form>
          </div>
        </div>

        <!-- Zone 4: Unified Attachments (Invoices / Payment Requests / Bank Receipts / Proofs) -->
        <div class="payment-zone">
          <div class="zone-title">④ 全部关联材料与凭证（发票 / 请款书 / 回单 / 证明）</div>

          <div class="zone-stack">
            <div
              v-if="batchTotalAttachmentCount(pay) === 0"
              class="zone-empty-hint"
            >
              暂无已关联材料与凭证，支持在下方一键选择多份本地发票、付款申请书、银行回单或验收证明。
            </div>

            <!-- Unified Attachments -->
            <div
              v-for="att in pay.attachments ?? []"
              :key="att.id"
              class="source-row zone-source-row"
              :class="{ 'is-verified': att.verified }"
            >
              <input
                type="checkbox"
                class="zone-source-check"
                :checked="att.verified"
                :title="att.verified ? '已核验' : '勾选标记已核验'"
                @change="store.toggleInstallmentAttachmentVerified(currentContract.id, pay.id, att.id)"
              />
              <span class="pill" :class="attachmentCategoryTone(att.category)">
                {{ att.category }}
              </span>
              <button
                v-if="att.path"
                type="button"
                class="text-btn mono zone-att-btn"
                :title="`点击打开本地文件：${att.path}`"
                @click="emit('open-file', att.path)"
              >
                {{ att.name }}
              </button>
              <span
                v-else
                class="mono zone-att-name"
                :class="{ 'is-verified': att.verified }"
                :title="att.name"
              >
                {{ att.name }}
              </span>
              <button
                type="button"
                class="row-icon-btn danger mini-row-icon"
                title="移除该材料关联"
                aria-label="移除该材料关联"
                @click="confirmRemoveInstallmentAttachment(pay, att)"
              >
                <X :size="11" />
              </button>
            </div>

            <!-- Legacy Invoice Files (Seamless Display & Delete) -->
            <div
              v-for="(inv, invIdx) in pay.invoiceFiles ?? []"
              :key="`legacy-inv-${invIdx}`"
              class="source-row zone-source-row"
            >
              <span class="pill accent">发票</span>
              <span
                class="mono zone-att-name"
                :title="inv"
              >
                {{ inv }}
              </span>
              <button
                type="button"
                class="row-icon-btn danger mini-row-icon"
                title="移除该发票关联"
                aria-label="移除该发票关联"
                @click="confirmRemoveLegacyInvoice(pay, invIdx, inv)"
              >
                <X :size="11" />
              </button>
            </div>

            <!-- Legacy Bank Receipts (Seamless Display, Verify & Delete) -->
            <div
              v-for="(v, vIdx) in pay.receipts"
              :key="`legacy-rec-${vIdx}`"
              class="source-row zone-source-row zone-source-row--receipt"
              :class="{ 'is-verified': v.verified }"
            >
              <input
                type="checkbox"
                class="zone-source-check zone-source-check--top"
                :checked="v.verified"
                @change="store.toggleInstallmentReceipt(currentContract.id, pay.id, vIdx)"
              />
              <div class="zone-receipt-body">
                <div class="zone-receipt-head">
                  <span class="pill ok">银行回单</span>
                  <span
                    class="zone-receipt-title"
                    :class="{ 'is-verified': v.verified }"
                    :title="v.name"
                  >
                    {{ v.name }}
                  </span>
                </div>
                <div class="mono tabular zone-receipt-meta">
                  剩余应{{ isPayable ? '付' : '收' }}：¥{{ v.remaining.toLocaleString() }} ·
                  {{ v.verified ? '已核验' : '待核验' }}
                </div>
              </div>
              <button
                type="button"
                class="row-icon-btn danger mini-row-icon"
                title="移除该回单记录"
                aria-label="移除该回单记录"
                @click="confirmRemoveLegacyReceipt(pay, vIdx, v.name)"
              >
                <X :size="11" />
              </button>
            </div>

            <!-- Inline Attach Bar inside Zone 4 -->
            <div class="zone-attach-bar">
              <div class="zone-attach-pick-row">
                <select
                  :value="getBatchAttCategory(pay.id)"
                  class="mini-select zone-attach-select"
                  aria-label="选择材料类别"
                  @change="handleBatchAttCategoryChange(pay.id, $event)"
                >
                  <option v-for="cat in ATTACHMENT_CATEGORIES" :key="cat" :value="cat">
                    {{ cat }}
                  </option>
                </select>
                <button
                  type="button"
                  class="btn-secondary zone-attach-btn"
                  @click="handleSelectBatchAttachments(pay.id)"
                >
                  <Paperclip :size="11" />
                  <span>选择本地文件</span>
                </button>
              </div>
              <form
                class="zone-inline-form zone-inline-form--flush"
                @submit.prevent="submitManualBatchAttachment(pay.id)"
              >
                <input
                  v-model="batchAttDrafts[pay.id]"
                  type="text"
                  class="mini-input mono zone-inline-input"
                  placeholder="或手动输入文件名 / 发票号..."
                />
                <button
                  type="submit"
                  class="btn-secondary zone-attach-btn"
                  :disabled="!(batchAttDrafts[pay.id] || '').trim()"
                >
                  关联
                </button>
              </form>
            </div>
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

.inline-row {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.inline-actions-end {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 8px;
}

.muted-text {
  color: var(--text-muted);
}

.ctrl-sm {
  height: 27px;
  font-size: 11.5px;
  padding: 0 9px;
}

.mini-row-icon {
  width: 20px;
  height: 20px;
}

.empty-panel-body {
  padding: 44px 20px;
  text-align: center;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 10px;
}

.empty-panel-body--medium {
  padding: 32px 20px;
}

.empty-panel-title {
  font-size: 14px;
  font-weight: 650;
  color: var(--text-primary);
}

.empty-panel-title--md {
  font-size: 13.5px;
}

.empty-panel-desc {
  font-size: 12px;
  color: var(--text-muted);
  max-width: 480px;
  line-height: 1.5;
}

.batch-tabs-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  margin-bottom: 10px;
  flex-wrap: wrap;
}

.batch-tabs-left {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.batch-hint {
  font-size: 11.5px;
  color: var(--text-muted);
}

.batch-team-input {
  max-width: 260px;
}

.batch-team-presets {
  display: flex;
  gap: 5px;
  flex-wrap: wrap;
}

.batch-team-preset-btn {
  height: 24px;
  font-size: 11px;
  padding: 0 8px;
}

.payment-stage-card {
  background: var(--bg-surface);
  border: 1px solid var(--border-hairline);
  border-radius: var(--radius-md);
  overflow: hidden;
  margin-bottom: 14px;
}

.payment-stage-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 8px 12px;
  padding: 10px 13px;
  background: var(--bg-surface-2);
  border-bottom: 1px solid var(--border-hairline);
}

.stage-head-left {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  min-width: 0;
}

.stage-head-right {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
  flex-shrink: 0;
}

.stage-amount {
  font-weight: 650;
}

.stage-delete-btn {
  height: 24px;
  font-size: 11px;
  padding: 0 7px;
  color: var(--danger);
}

.payment-4zone {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  margin-bottom: -1px;
}

.payment-zone {
  padding: 11px 12px;
  border-right: 1px solid var(--border-hairline);
  border-bottom: 1px solid var(--border-hairline);
  min-width: 0;
}

.payment-zone:nth-child(4n) {
  border-right: none;
}

@container main-canvas (max-width: 980px) {
  .payment-4zone {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
  .payment-zone:nth-child(2n) {
    border-right: none;
  }
}

@container main-canvas (max-width: 680px) {
  .payment-4zone {
    grid-template-columns: 1fr;
  }
  .payment-zone {
    border-right: none;
  }
}

@media (max-width: 980px) {
  .payment-4zone {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
  .payment-zone:nth-child(2n) {
    border-right: none;
  }
}

@media (max-width: 680px) {
  .payment-4zone {
    grid-template-columns: 1fr;
  }
  .payment-zone {
    border-right: none;
  }
}

.zone-title {
  font-size: 11px;
  font-weight: 650;
  color: var(--text-secondary);
  margin-bottom: 8px;
}

.zone-stack {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.zone-empty-hint {
  font-size: 11.5px;
  color: var(--text-muted);
  line-height: 1.5;
}

.zone-check-row {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 5px;
}

.zone-check-label {
  display: flex;
  align-items: flex-start;
  gap: 6px;
  cursor: pointer;
  flex: 1;
  min-width: 0;
}

.zone-checkbox {
  margin-top: 2px;
  flex-shrink: 0;
}

.zone-check-text {
  word-break: break-word;
  color: var(--text-muted);
}

.zone-check-text--cond {
  color: var(--text-secondary);
}

.zone-check-text.is-done {
  color: var(--text-primary);
}

.zone-cond-badge {
  margin-top: 2px;
}

.zone-inline-form {
  display: flex;
  gap: 5px;
  margin-top: 2px;
}

.zone-inline-form--spaced {
  margin-top: 4px;
}

.zone-inline-form--flush {
  margin-top: 0;
}

.zone-inline-input {
  flex: 1;
  height: 26px;
  font-size: 11.5px;
  min-width: 0;
}

.zone-inline-btn {
  height: 26px;
  font-size: 11px;
  padding: 0 8px;
}

.zone-sub-section {
  margin-top: 6px;
  padding-top: 7px;
  border-top: 1px dashed var(--border-hairline);
  display: flex;
  flex-direction: column;
  gap: 5px;
}

.zone-sub-title {
  font-size: 10.5px;
  font-weight: 650;
  color: var(--text-muted);
}

.zone-tx-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
  font-size: 12px;
}

.zone-tx-card {
  padding: 6px 8px;
  border-radius: var(--radius-xs);
  background: var(--bg-surface-2);
  border: 1px solid var(--border-hairline);
}

.zone-tx-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
}

.zone-tx-date {
  font-size: 11px;
  color: var(--text-muted);
}

.zone-tx-right {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}

.zone-tx-amount {
  color: var(--ok);
}

.zone-tx-meta {
  font-size: 11px;
  color: var(--text-muted);
  margin-top: 2px;
}

.zone-tx-balance {
  font-size: 11.5px;
  color: var(--text-secondary);
}

.zone-tx-empty {
  display: flex;
  flex-direction: column;
  gap: 4px;
  font-size: 12px;
  color: var(--text-muted);
}

.zone-tx-toggle-wrap {
  margin-top: 8px;
}

.zone-tx-toggle-btn {
  height: 26px;
  font-size: 11px;
  width: 100%;
}

.tx-form {
  margin-top: 7px;
  padding: 9px;
  border-radius: var(--radius-sm);
  background: var(--bg-surface-2);
  border: 1px solid var(--border-hairline);
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.tx-form-row {
  display: flex;
  gap: 6px;
  flex-wrap: wrap;
}

.tx-form-half {
  flex: 1 1 110px;
  height: 26px;
  font-size: 11.5px;
  min-width: 0;
}

.tx-form-input {
  height: 26px;
  font-size: 11.5px;
}

.tx-form-actions {
  display: flex;
  justify-content: flex-end;
  gap: 5px;
}

.tx-form-btn {
  height: 24px;
  font-size: 11px;
}

.zone-source-row {
  padding: 5px 7px;
  gap: 6px;
  background: var(--bg-surface-2);
  border-color: var(--border-hairline);
}

.zone-source-row--receipt {
  align-items: flex-start;
}

.zone-source-row.is-verified {
  background: var(--ok-soft);
  border-color: transparent;
}

.zone-source-check {
  flex-shrink: 0;
  cursor: pointer;
}

.zone-source-check--top {
  margin-top: 2px;
}

.zone-att-btn {
  flex: 1;
  min-width: 0;
  text-align: left;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 11px;
}

.zone-att-name {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 11px;
  color: var(--text-primary);
}

.zone-att-name.is-verified {
  color: var(--ok);
}

.zone-receipt-body {
  flex: 1;
  min-width: 0;
}

.zone-receipt-head {
  display: flex;
  align-items: center;
  gap: 5px;
  flex-wrap: wrap;
}

.zone-receipt-title {
  font-weight: 600;
  font-size: 11px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--text-primary);
}

.zone-receipt-title.is-verified {
  color: var(--ok);
}

.zone-receipt-meta {
  font-size: 10.5px;
  color: var(--text-muted);
  margin-top: 2px;
}

.zone-attach-bar {
  margin-top: 4px;
  padding-top: 7px;
  border-top: 1px dashed var(--border-hairline);
  display: flex;
  flex-direction: column;
  gap: 5px;
}

.zone-attach-pick-row {
  display: flex;
  gap: 5px;
  align-items: center;
}

.zone-attach-select {
  height: 26px;
  font-size: 11px;
  flex: 1;
  min-width: 0;
}

.zone-attach-btn {
  height: 26px;
  font-size: 11px;
  padding: 0 8px;
}
</style>
