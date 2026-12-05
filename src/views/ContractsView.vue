<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { FileText, Plus, Receipt, Trash2, X } from 'lucide-vue-next';
import { todayStr, usePmBookStore } from '@/stores/pmbook';
import type { Contract, ContractDirection, PaymentInstallment } from '@/types/pmbook';

const store = usePmBookStore();

// Create Contract form
const showCreateForm = ref(false);
const newDirection = ref<ContractDirection>('receivable');
const newProjectId = ref<string>(store.scopedProject?.id ?? store.projects[0]?.id ?? '');
const newName = ref('');
const newCode = ref('');
const newVendor = ref('');
const newTotalAmount = ref<number>(0);

// Installment filter & create batch inline form
const selectedInstallmentTab = ref<string>('ALL');
const showAddBatchForm = ref(false);
const newBatchName = ref('');
const newBatchAmountStr = ref('');
const newBatchCondition = ref('');
const newBatchMaterial = ref('');

// Per-batch inline input drafts
const conditionDrafts = ref<Record<string, string>>({});
const applyMatDrafts = ref<Record<string, string>>({});
const extraMatDrafts = ref<Record<string, string>>({});
const invoiceDrafts = ref<Record<string, string>>({});

// Per-batch actual payment record inline form
const activePaymentBatchId = ref<string | null>(null);
const payDate = ref<string>(todayStr());
const payAmount = ref<string>('');
const payChannel = ref<string>('银行转账');
const payNote = ref<string>('');

// 2-click confirm for deleting batch
const confirmDeleteBatchId = ref<string | null>(null);

watch(
  () => [store.scopedProject?.id, store.projects.length],
  () => {
    if (store.scopedProject) {
      newProjectId.value = store.scopedProject.id;
    } else if (!newProjectId.value || !store.projects.some((p) => p.id === newProjectId.value)) {
      newProjectId.value = store.projects[0]?.id ?? '';
    }
  }
);

const scopedContracts = computed<Contract[]>(() => {
  const pid = store.activeTab.projectId;
  if (!pid) return store.contracts;
  return store.contracts.filter((c) => c.projectId === pid);
});

const currentContract = computed<Contract | null>(() => {
  return (
    scopedContracts.value.find((c) => c.id === store.selectedContractId) ??
    scopedContracts.value[0] ??
    null
  );
});

const isPayable = computed<boolean>(() => currentContract.value?.direction === 'payable');

watch(
  currentContract,
  (ct) => {
    const nextId = ct ? ct.id : '';
    if (store.selectedContractId !== nextId) {
      store.selectedContractId = nextId;
    }
    selectedInstallmentTab.value = 'ALL';
    showAddBatchForm.value = false;
    activePaymentBatchId.value = null;
    confirmDeleteBatchId.value = null;
  },
  { immediate: true }
);

const visibleInstallments = computed<PaymentInstallment[]>(() => {
  const ct = currentContract.value;
  if (!ct) return [];
  if (selectedInstallmentTab.value === 'ALL') return ct.installments;
  return ct.installments.filter((ins) => ins.id === selectedInstallmentTab.value);
});

const paidTotal = computed<number>(() => {
  const ct = currentContract.value;
  if (!ct) return 0;
  return ct.paidAmount;
});

const paidPercent = computed<number>(() => {
  const ct = currentContract.value;
  if (!ct || ct.totalAmount <= 0) return 0;
  return Math.round((paidTotal.value / ct.totalAmount) * 100);
});

function stageTone(status: PaymentInstallment['status']): string {
  if (status === '已到账' || status === '已结清') return 'ok';
  if (status === '准备申请中' || status === '部分收付') return 'warn';
  return 'slate';
}

function installmentPaidAmount(ins: PaymentInstallment): number {
  return ins.payments.reduce((sum, p) => sum + p.amount, 0);
}

function openCreateFormForCurrentScope(): void {
  if (store.scopedProject) {
    newProjectId.value = store.scopedProject.id;
  } else if (!newProjectId.value && store.projects[0]) {
    newProjectId.value = store.projects[0].id;
  }
  showCreateForm.value = true;
}

function toggleCreateForm(): void {
  if (showCreateForm.value) {
    showCreateForm.value = false;
  } else {
    openCreateFormForCurrentScope();
  }
}

function submitContract(): void {
  const name = newName.value.trim();
  if (!name) return;
  store.createContract({
    projectId: newProjectId.value,
    direction: newDirection.value,
    name,
    code: newCode.value,
    vendor: newVendor.value,
    totalAmount: Number(newTotalAmount.value) || 0,
  });
  newName.value = '';
  newCode.value = '';
  newVendor.value = '';
  newTotalAmount.value = 0;
  newDirection.value = 'receivable';
  showCreateForm.value = false;
}

function submitAddBatch(): void {
  const ct = currentContract.value;
  const name = newBatchName.value.trim();
  if (!ct || !name) return;
  const rawAmt = newBatchAmountStr.value.trim();
  const parsedAmt = rawAmt === '' ? null : Number(rawAmt);
  const amount = parsedAmt !== null && Number.isFinite(parsedAmt) && parsedAmt >= 0 ? parsedAmt : null;
  store.addContractInstallment(ct.id, {
    name,
    amount,
    conditionText: newBatchCondition.value.trim() || undefined,
    materialText: newBatchMaterial.value.trim() || undefined,
  });
  newBatchName.value = '';
  newBatchAmountStr.value = '';
  newBatchCondition.value = '';
  newBatchMaterial.value = '';
  showAddBatchForm.value = false;
}

function handleDeleteBatch(batchId: string): void {
  const ct = currentContract.value;
  if (!ct) return;
  if (confirmDeleteBatchId.value !== batchId) {
    confirmDeleteBatchId.value = batchId;
    return;
  }
  confirmDeleteBatchId.value = null;
  if (selectedInstallmentTab.value === batchId) {
    selectedInstallmentTab.value = 'ALL';
  }
  store.deleteContractInstallment(ct.id, batchId);
}

function submitAddMaterial(batchId: string, kind: 'condition' | 'apply' | 'extra'): void {
  const ct = currentContract.value;
  if (!ct) return;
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

async function handleSelectInvoiceFiles(batchId: string): Promise<void> {
  const ct = currentContract.value;
  if (!ct) return;
  if (window.desktop?.selectFiles) {
    try {
      const picked = await window.desktop.selectFiles();
      if (picked.length === 0) return;
      for (const file of picked) {
        store.attachInvoiceFileToInstallment(ct.id, batchId, file.name);
      }
    } catch {
      store.pushToast('选择发票文件失败，请重试', 'error');
    }
    return;
  }
  store.pushToast('浏览器预览模式可在下方输入框手动录入发票文件名或编号', 'info');
}

function submitManualInvoice(batchId: string): void {
  const ct = currentContract.value;
  if (!ct) return;
  const label = (invoiceDrafts.value[batchId] || '').trim();
  if (!label) return;
  store.attachInvoiceFileToInstallment(ct.id, batchId, label);
  invoiceDrafts.value[batchId] = '';
}

function openPaymentForm(batchId: string): void {
  if (activePaymentBatchId.value === batchId) {
    activePaymentBatchId.value = null;
    return;
  }
  activePaymentBatchId.value = batchId;
  payDate.value = todayStr();
  payAmount.value = '';
  payChannel.value = '银行转账';
  payNote.value = '';
}

function submitPaymentRecord(batchId: string): void {
  const ct = currentContract.value;
  if (!ct) return;
  const amt = Number(payAmount.value);
  if (!Number.isFinite(amt) || amt <= 0) {
    store.pushToast('请输入大于 0 的实际收付金额', 'warn');
    return;
  }
  store.recordInstallmentPayment(ct.id, batchId, {
    date: payDate.value || todayStr(),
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
    <!-- View Header -->
    <div class="view-header">
      <div>
        <div class="view-title-row">
          <h1 class="view-title">合同条款与分期收付款证据</h1>
          <span
            v-if="currentContract"
            class="pill"
            :class="isPayable ? 'warn' : 'ok'"
          >
            {{ isPayable ? '付款' : '收款' }}
          </span>
          <select
            v-if="scopedContracts.length > 0"
            v-model="store.selectedContractId"
            class="mini-select"
            aria-label="切换合同"
          >
            <option v-for="c in scopedContracts" :key="c.id" :value="c.id">
              [{{ c.direction === 'payable' ? '付款' : '收款' }}] {{ c.name }}
            </option>
          </select>
        </div>
        <p class="view-subtitle">
          支持收款合同与付款合同双向管理；严格隔离“触发条件”“申请材料与额外材料”“多份发票与实际收付流水”及“银行回单”，绝不生成虚假预设数据。
        </p>
      </div>
      <div class="view-toolbar">
        <button
          type="button"
          class="btn-primary"
          @click="toggleCreateForm"
        >
          <X v-if="showCreateForm" :size="13" />
          <Plus v-else :size="13" />
          <span>{{ showCreateForm ? '收起表单' : '登记合同' }}</span>
        </button>
      </div>
    </div>

    <!-- Production Inline Create Contract Form -->
    <form v-if="showCreateForm" class="panel-card" @submit.prevent="submitContract">
      <div class="panel-head">
        <span class="panel-title">
          登记新合同（创建后可按实际约定自由新增任意收付款批次，不生成虚假节点）
        </span>
        <button type="button" class="text-btn" @click="showCreateForm = false">关闭</button>
      </div>
      <div class="panel-body padded" style="display: flex; flex-direction: column; gap: 10px">
        <div class="field-group">
          <label class="field-label">合同方向 *</label>
          <div style="display: flex; align-items: center; gap: 10px; flex-wrap: wrap">
            <div class="seg-group" role="group" aria-label="选择合同收付方向">
              <button
                type="button"
                class="seg-btn"
                :class="{ active: newDirection === 'receivable' }"
                @click="newDirection = 'receivable'"
              >
                收款合同（我方收款）
              </button>
              <button
                type="button"
                class="seg-btn"
                :class="{ active: newDirection === 'payable' }"
                @click="newDirection = 'payable'"
              >
                付款合同（我方付款）
              </button>
            </div>
            <span class="pill" :class="newDirection === 'payable' ? 'warn' : 'ok'">
              {{ newDirection === 'payable' ? '付款合同' : '收款合同' }}
            </span>
          </div>
        </div>

        <div class="form-grid-2">
          <div class="field-group">
            <label class="field-label" for="ct-name">合同名称 *</label>
            <input
              id="ct-name"
              v-model="newName"
              type="text"
              class="field-input"
              placeholder="例如：二期研发技术服务合同 / 外包采购合同"
              required
            />
          </div>
          <div class="field-group">
            <label class="field-label" for="ct-proj">归属项目</label>
            <select id="ct-proj" v-model="newProjectId" class="field-select">
              <option value="">暂不指定项目</option>
              <option v-for="p in store.projects" :key="p.id" :value="p.id">
                {{ p.name }}
              </option>
            </select>
          </div>
        </div>

        <div class="form-grid-2">
          <div class="field-group">
            <label class="field-label" for="ct-code">合同编号</label>
            <input
              id="ct-code"
              v-model="newCode"
              type="text"
              class="field-input mono"
              placeholder="留空自动生成"
            />
          </div>
          <div class="field-group">
            <label class="field-label" for="ct-vendor">
              {{ newDirection === 'payable' ? '签约方 / 供应商' : '签约方 / 甲方' }}
            </label>
            <input
              id="ct-vendor"
              v-model="newVendor"
              type="text"
              class="field-input"
              :placeholder="newDirection === 'payable' ? '例如：供应商/外包单位' : '例如：甲方单位'"
            />
          </div>
        </div>

        <div class="form-grid-2">
          <div class="field-group">
            <label class="field-label" for="ct-amount">合同总额 (¥)</label>
            <input
              id="ct-amount"
              v-model.number="newTotalAmount"
              type="number"
              min="0"
              step="1000"
              class="field-input tabular"
            />
          </div>
          <div style="display: flex; align-items: flex-end; justify-content: flex-end; gap: 8px">
            <button type="button" class="btn-secondary" @click="showCreateForm = false">
              取消
            </button>
            <button type="submit" class="btn-primary" :disabled="!newName.trim()">
              确认登记合同
            </button>
          </div>
        </div>
      </div>
    </form>

    <!-- Clean Empty State When No Contracts Exist in Active Scope -->
    <div v-if="!currentContract" class="panel-card">
      <div
        class="panel-body padded"
        style="padding: 44px 20px; text-align: center; display: flex; flex-direction: column; align-items: center; gap: 10px"
      >
        <template v-if="store.scopedProject">
          <div style="font-size: 14px; font-weight: 650">
            「{{ store.scopedProject.name }}」暂未登记合同台账
          </div>
          <div style="font-size: 12px; color: var(--text-muted); max-width: 480px">
            当前已按项目严格隔离，仅显示本项目名下合同。支持登记收款合同或付款合同，并按实际节点自由增删分期批次。
          </div>
          <button type="button" class="btn-primary" @click="openCreateFormForCurrentScope">
            <Plus :size="13" />
            <span>为当前项目登记合同</span>
          </button>
        </template>
        <template v-else>
          <div style="font-size: 14px; font-weight: 650">尚未登记任何合同台账</div>
          <div style="font-size: 12px; color: var(--text-muted); max-width: 480px">
            登记收款合同或付款合同后，可自由新增任意数量的收付款批次，真实记录触发条件、申请与额外材料、多份发票文件及实际收付流水。
          </div>
          <button type="button" class="btn-primary" @click="openCreateFormForCurrentScope">
            <Plus :size="13" />
            <span>登记首份合同</span>
          </button>
        </template>
      </div>
    </div>

    <template v-else>
      <!-- 4-Card Signal Strip -->
      <section class="signal-strip">
        <div class="signal-card">
          <div class="signal-top">
            <span>{{ isPayable ? '合同编号 / 供应商' : '合同编号 / 甲方' }}</span>
            <div style="display: inline-flex; align-items: center; gap: 5px">
              <span class="pill" :class="isPayable ? 'warn' : 'ok'">
                {{ isPayable ? '付款' : '收款' }}
              </span>
              <span class="pill accent">{{ currentContract.version }}</span>
            </div>
          </div>
          <div class="signal-val mono" style="font-size: 15px">
            {{ currentContract.code }}
          </div>
          <div class="signal-sub">
            {{ currentContract.vendor }} · 签约 {{ currentContract.signDate }}
          </div>
        </div>

        <div class="signal-card">
          <div class="signal-top"><span>合同总金额</span></div>
          <div class="signal-val">
            ¥{{ (currentContract.totalAmount / 10000).toFixed(2) }}
            <span style="font-size: 12px; font-weight: 500">万元</span>
          </div>
          <div class="signal-sub">
            共 {{ currentContract.installments.length }} 个{{ isPayable ? '付款' : '收款' }}批次
          </div>
        </div>

        <div class="signal-card">
          <div class="signal-top">
            <span>{{ isPayable ? '累计实际付款' : '累计实际到账' }}</span>
            <span class="pill ok tabular">{{ paidPercent }}%</span>
          </div>
          <div class="signal-val" :style="{ color: paidTotal > 0 ? 'var(--ok)' : 'var(--text-primary)' }">
            ¥{{ (paidTotal / 10000).toFixed(2) }}
            <span style="font-size: 12px; font-weight: 500">万元</span>
          </div>
          <div class="signal-sub">
            {{ paidTotal > 0 ? '按已登记实付/实收流水汇总' : '暂无已登记实付/实收流水' }}
          </div>
        </div>

        <div class="signal-card">
          <div class="signal-top"><span>{{ isPayable ? '未付余额' : '未收余额' }}</span></div>
          <div class="signal-val">
            ¥{{ (Math.max(0, currentContract.totalAmount - paidTotal) / 10000).toFixed(2) }}
            <span style="font-size: 12px; font-weight: 500">万元</span>
          </div>
          <div class="signal-sub">待后续里程碑与实际流水核销</div>
        </div>
      </section>

      <!-- Clickable Contract Clauses Panel -->
      <div class="panel-card">
        <div class="panel-head">
          <div class="panel-title">
            📑 合同关键履约条款（事项可按需精准挂靠到具体条款）
          </div>
          <span class="pill slate">
            {{ store.getProject(currentContract.projectId)?.name || '未归属项目' }}
          </span>
        </div>
        <div
          class="panel-body padded"
          style="display: grid; grid-template-columns: repeat(auto-fit, minmax(260px, 1fr)); gap: 10px"
        >
          <div
            v-if="currentContract.clauses.length === 0"
            style="font-size: 12px; color: var(--text-muted); padding: 6px 2px"
          >
            当前合同暂未拆解挂载具体条款，可在事项详情中关联本合同编号 {{ currentContract.code }}。
          </div>
          <div
            v-for="cl in currentContract.clauses"
            :key="cl.no"
            class="section-block"
            style="margin: 0"
          >
            <div
              style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 4px"
            >
              <span class="pill accent pill-square">{{ cl.no }}</span>
              <span style="font-size: 11px; color: var(--text-muted)">
                关联事项 {{ cl.linkedItemIds.length }}
              </span>
            </div>
            <div style="font-weight: 600; margin-bottom: 6px">{{ cl.title }}</div>
            <div style="display: flex; gap: 5px; flex-wrap: wrap">
              <span
                v-for="itemId in cl.linkedItemIds"
                :key="itemId"
                class="item-ref-tag"
                @click="store.openInspector('item', itemId)"
              >
                {{ itemId }} ·
                {{
                  store.workItems.find((w) => w.id === itemId)?.title.slice(0, 14) || '查看事项'
                }}
              </span>
            </div>
          </div>
        </div>
      </div>

      <!-- Installment Tabs Switcher + Add Batch Action -->
      <div
        style="display: flex; align-items: center; justify-content: space-between; gap: 10px; margin-bottom: 10px; flex-wrap: wrap"
      >
        <div style="display: flex; align-items: center; gap: 8px; flex-wrap: wrap">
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
            class="btn-primary"
            style="height: 27px; font-size: 11.5px"
            @click="showAddBatchForm = !showAddBatchForm"
          >
            <X v-if="showAddBatchForm" :size="12" />
            <Plus v-else :size="12" />
            <span>{{ showAddBatchForm ? '收起新增批次' : '+ 新增批次' }}</span>
          </button>
        </div>
        <span style="font-size: 11.5px; color: var(--text-muted)">
          支持任意多批次、可空金额（未填写）、多份发票与逐笔实付/实收登记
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
        <div class="panel-body padded" style="display: flex; flex-direction: column; gap: 10px">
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
          <div style="display: flex; justify-content: flex-end; gap: 8px">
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
        <div
          class="panel-body padded"
          style="padding: 32px 20px; text-align: center; display: flex; flex-direction: column; align-items: center; gap: 10px"
        >
          <div style="font-size: 13.5px; font-weight: 650">
            当前合同尚未添加{{ isPayable ? '付款' : '收款' }}批次
          </div>
          <div style="font-size: 12px; color: var(--text-muted); max-width: 480px">
            PM Book 不会凭空假设 30%/40%/30% 分期或假回单。请按合同真实条款点击下方按钮自由新增 1 批或多批节点。
          </div>
          <button
            type="button"
            class="btn-primary"
            @click="showAddBatchForm = true"
          >
            <Plus :size="13" />
            <span>+ 新增批次</span>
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
          <div style="display: flex; align-items: center; gap: 9px; flex-wrap: wrap">
            <strong>{{ pay.name }}</strong>
            <span class="pill" :class="stageTone(pay.status)">{{ pay.status }}</span>
            <span class="pill" :class="isPayable ? 'warn' : 'ok'">
              {{ isPayable ? '付款批次' : '收款批次' }}
            </span>
          </div>
          <div style="display: flex; align-items: center; gap: 10px">
            <div class="mono tabular" style="font-weight: 650">
              <template v-if="pay.amount === null">
                本期金额：<span style="color: var(--text-muted)">未填写</span>
              </template>
              <template v-else>
                本期金额：¥{{ pay.amount.toLocaleString() }}
              </template>
            </div>
            <template v-if="confirmDeleteBatchId === pay.id">
              <button
                type="button"
                class="btn-primary"
                style="height: 23px; font-size: 11px; padding: 0 8px; background: var(--danger)"
                @click="handleDeleteBatch(pay.id)"
              >
                确认删除批次
              </button>
              <button
                type="button"
                class="btn-ghost"
                style="height: 23px; font-size: 11px; padding: 0 5px"
                @click="confirmDeleteBatchId = null"
              >
                取消
              </button>
            </template>
            <button
              v-else
              type="button"
              class="btn-ghost"
              style="height: 23px; font-size: 11px; padding: 0 7px; color: var(--danger)"
              title="删除该收付款批次"
              @click="handleDeleteBatch(pay.id)"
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
            <div style="display: flex; flex-direction: column; gap: 6px">
              <div
                v-if="pay.conditions.length === 0"
                style="font-size: 11.5px; color: var(--text-muted)"
              >
                暂未填写触发条件
              </div>
              <label
                v-for="(cond, cIdx) in pay.conditions"
                :key="cIdx"
                style="display: flex; align-items: flex-start; gap: 6px; cursor: pointer"
              >
                <input
                  type="checkbox"
                  :checked="cond.met"
                  @change="store.toggleInstallmentCondition(currentContract.id, pay.id, cIdx)"
                />
                <span
                  :style="{
                    color: cond.met ? 'var(--text-primary)' : 'var(--text-secondary)',
                  }"
                >
                  {{ cond.text }}
                </span>
              </label>
              <div v-if="pay.conditions.length > 0" style="margin-top: 2px">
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
                style="display: flex; gap: 5px; margin-top: 4px"
                @submit.prevent="submitAddMaterial(pay.id, 'condition')"
              >
                <input
                  v-model="conditionDrafts[pay.id]"
                  type="text"
                  class="mini-input"
                  style="flex: 1; height: 25px; font-size: 11.5px; min-width: 0"
                  placeholder="新增触发条件..."
                />
                <button
                  type="submit"
                  class="btn-secondary"
                  style="height: 25px; font-size: 11px; padding: 0 7px"
                  :disabled="!(conditionDrafts[pay.id] || '').trim()"
                >
                  +
                </button>
              </form>
            </div>
          </div>

          <!-- Zone 2: Application Materials + Extra Materials -->
          <div class="payment-zone">
            <div class="zone-title">② 申请材料 & 额外材料</div>
            <div style="display: flex; flex-direction: column; gap: 6px">
              <div
                v-if="pay.applyMaterials.length === 0"
                style="font-size: 11.5px; color: var(--text-muted)"
              >
                暂未填写申请材料
              </div>
              <label
                v-for="(doc, dIdx) in pay.applyMaterials"
                :key="`apply-${dIdx}`"
                style="display: flex; align-items: flex-start; gap: 6px; cursor: pointer"
              >
                <input
                  type="checkbox"
                  :checked="doc.ready"
                  @change="store.toggleInstallmentMaterial(currentContract.id, pay.id, dIdx)"
                />
                <span
                  :style="{
                    color: doc.ready ? 'var(--text-primary)' : 'var(--text-muted)',
                  }"
                >
                  {{ doc.name }}
                </span>
              </label>
              <form
                style="display: flex; gap: 5px; margin-top: 2px"
                @submit.prevent="submitAddMaterial(pay.id, 'apply')"
              >
                <input
                  v-model="applyMatDrafts[pay.id]"
                  type="text"
                  class="mini-input"
                  style="flex: 1; height: 25px; font-size: 11.5px; min-width: 0"
                  placeholder="新增申请提交材料..."
                />
                <button
                  type="submit"
                  class="btn-secondary"
                  style="height: 25px; font-size: 11px; padding: 0 7px"
                  :disabled="!(applyMatDrafts[pay.id] || '').trim()"
                >
                  +
                </button>
              </form>

              <!-- Extra Materials -->
              <div
                style="margin-top: 6px; padding-top: 7px; border-top: 1px dashed var(--border-hairline); display: flex; flex-direction: column; gap: 5px"
              >
                <div style="font-size: 10.5px; font-weight: 650; color: var(--text-muted)">
                  额外补充材料 ({{ pay.extraMaterials?.length ?? 0 }})
                </div>
                <label
                  v-for="(extra, eIdx) in pay.extraMaterials ?? []"
                  :key="`extra-${eIdx}`"
                  style="display: flex; align-items: flex-start; gap: 6px; cursor: pointer"
                >
                  <input
                    type="checkbox"
                    :checked="extra.ready"
                    @change="store.toggleInstallmentExtraMaterial(currentContract.id, pay.id, eIdx)"
                  />
                  <span
                    :style="{
                      color: extra.ready ? 'var(--text-primary)' : 'var(--text-muted)',
                    }"
                  >
                    {{ extra.name }}
                  </span>
                </label>
                <form
                  style="display: flex; gap: 5px"
                  @submit.prevent="submitAddMaterial(pay.id, 'extra')"
                >
                  <input
                    v-model="extraMatDrafts[pay.id]"
                    type="text"
                    class="mini-input"
                    style="flex: 1; height: 25px; font-size: 11.5px; min-width: 0"
                    placeholder="新增额外材料（如审计说明/补签件）..."
                  />
                  <button
                    type="submit"
                    class="btn-secondary"
                    style="height: 25px; font-size: 11px; padding: 0 7px"
                    :disabled="!(extraMatDrafts[pay.id] || '').trim()"
                  >
                    +
                  </button>
                </form>
              </div>
            </div>
          </div>

          <!-- Zone 3: Multi-Invoice Files + Actual Payment Records -->
          <div class="payment-zone">
            <div class="zone-title">③ 多份发票与实际{{ isPayable ? '付款' : '收款' }}流水</div>

            <!-- Multi-Invoice Files Block -->
            <div
              style="margin-bottom: 9px; padding-bottom: 8px; border-bottom: 1px dashed var(--border-hairline); display: flex; flex-direction: column; gap: 5px"
            >
              <div style="display: flex; align-items: center; justify-content: space-between; gap: 6px">
                <span style="font-size: 11px; font-weight: 600; color: var(--text-secondary)">
                  关联发票文件 ({{ pay.invoiceFiles?.length ?? 0 }})
                </span>
                <button
                  type="button"
                  class="btn-secondary"
                  style="height: 22px; font-size: 11px; padding: 0 7px"
                  @click="handleSelectInvoiceFiles(pay.id)"
                >
                  <FileText :size="11" />
                  <span>+ 选择发票文件</span>
                </button>
              </div>

              <div
                v-if="(pay.invoiceFiles?.length ?? 0) > 0"
                class="source-chip-list"
              >
                <div
                  v-for="(inv, invIdx) in pay.invoiceFiles ?? []"
                  :key="`${inv}-${invIdx}`"
                  class="source-row"
                  style="padding: 4px 7px; font-size: 11px"
                >
                  <span class="mono" style="overflow: hidden; text-overflow: ellipsis; white-space: nowrap; flex: 1">
                    🧾 {{ inv }}
                  </span>
                  <button
                    type="button"
                    class="tab-close"
                    title="移除该发票文件关联"
                    aria-label="移除该发票文件关联"
                    @click="store.removeInvoiceFileFromInstallment(currentContract.id, pay.id, invIdx)"
                  >
                    ×
                  </button>
                </div>
              </div>
              <div v-else style="font-size: 11px; color: var(--text-faint)">
                暂未关联发票文件（支持关联多份）
              </div>

              <form
                style="display: flex; gap: 5px"
                @submit.prevent="submitManualInvoice(pay.id)"
              >
                <input
                  v-model="invoiceDrafts[pay.id]"
                  type="text"
                  class="mini-input mono"
                  style="flex: 1; height: 24px; font-size: 11px; min-width: 0"
                  placeholder="手动输入发票文件名或发票号..."
                />
                <button
                  type="submit"
                  class="btn-secondary"
                  style="height: 24px; font-size: 11px; padding: 0 7px"
                  :disabled="!(invoiceDrafts[pay.id] || '').trim()"
                >
                  关联
                </button>
              </form>
            </div>

            <!-- Actual Payment Records -->
            <div
              v-if="pay.payments.length > 0"
              style="display: flex; flex-direction: column; gap: 6px; font-size: 12px"
            >
              <div
                v-for="(rec, rIdx) in pay.payments"
                :key="rIdx"
                style="padding: 6px 8px; border-radius: var(--radius-xs); background: var(--bg-surface-2); border: 1px solid var(--border-hairline)"
              >
                <div style="display: flex; align-items: center; justify-content: space-between; gap: 6px">
                  <span class="tabular" style="font-size: 11px; color: var(--text-muted)">
                    {{ rec.date }}
                  </span>
                  <strong class="tabular" style="color: var(--ok)">
                    {{ isPayable ? '实付' : '实收' }} ¥{{ rec.amount.toLocaleString() }}
                  </strong>
                </div>
                <div style="font-size: 11px; color: var(--text-muted); margin-top: 2px">
                  {{ rec.channel }}{{ rec.note ? ` · ${rec.note}` : '' }}
                </div>
              </div>
              <div style="font-size: 11.5px; color: var(--text-secondary)">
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
              style="display: flex; flex-direction: column; gap: 4px; font-size: 12px; color: var(--text-muted)"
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
            <div style="margin-top: 8px">
              <button
                type="button"
                class="btn-secondary"
                style="height: 24px; font-size: 11px; width: 100%"
                @click="openPaymentForm(pay.id)"
              >
                <Receipt :size="11" />
                <span>
                  {{
                    activePaymentBatchId === pay.id
                      ? '收起流水录入'
                      : `+ 登记实际${isPayable ? '付款' : '收款'}流水`
                  }}
                </span>
              </button>

              <form
                v-if="activePaymentBatchId === pay.id"
                style="margin-top: 7px; padding: 8px; border-radius: var(--radius-sm); background: var(--bg-surface-2); border: 1px solid var(--border-hairline); display: flex; flex-direction: column; gap: 6px"
                @submit.prevent="submitPaymentRecord(pay.id)"
              >
                <div style="display: flex; gap: 5px">
                  <input
                    v-model="payDate"
                    type="date"
                    class="mini-input tabular"
                    style="flex: 1; height: 25px; font-size: 11px; min-width: 0"
                    aria-label="实付/实收日期"
                    required
                  />
                  <input
                    v-model="payAmount"
                    type="number"
                    min="0.01"
                    step="0.01"
                    class="mini-input tabular"
                    style="flex: 1; height: 25px; font-size: 11px; min-width: 0"
                    placeholder="金额 (¥)"
                    aria-label="实际金额"
                    required
                  />
                </div>
                <input
                  v-model="payChannel"
                  type="text"
                  class="mini-input"
                  style="height: 25px; font-size: 11px"
                  placeholder="渠道（如：银行转账 / 承兑汇票）"
                  aria-label="收付渠道"
                />
                <input
                  v-model="payNote"
                  type="text"
                  class="mini-input"
                  style="height: 25px; font-size: 11px"
                  placeholder="备注 / 回单流水号（可选）"
                  aria-label="流水备注"
                />
                <div style="display: flex; justify-content: flex-end; gap: 5px">
                  <button
                    type="button"
                    class="btn-ghost"
                    style="height: 23px; font-size: 11px"
                    @click="activePaymentBatchId = null"
                  >
                    取消
                  </button>
                  <button
                    type="submit"
                    class="btn-primary"
                    style="height: 23px; font-size: 11px"
                  >
                    保存流水
                  </button>
                </div>
              </form>
            </div>
          </div>

          <!-- Zone 4: Bank Receipts / Vouchers -->
          <div class="payment-zone">
            <div class="zone-title">④ 银行回单 / 凭证核验</div>
            <div
              v-if="pay.receipts.length === 0"
              style="font-size: 11.5px; color: var(--text-muted); line-height: 1.5"
            >
              <div>暂无已登记银行回单/凭证</div>
              <div style="font-size: 11px; color: var(--text-faint); margin-top: 4px">
                已关联发票 {{ pay.invoiceFiles?.length ?? 0 }} 份 · 实付/实收流水 {{ pay.payments.length }} 笔
              </div>
            </div>
            <label
              v-for="(v, vIdx) in pay.receipts"
              :key="vIdx"
              :style="{
                display: 'flex',
                alignItems: 'flex-start',
                gap: '7px',
                cursor: 'pointer',
                padding: '6px 8px',
                borderRadius: 'var(--radius-sm)',
                background: v.verified ? 'var(--ok-soft)' : 'var(--bg-surface-2)',
                border: v.verified ? '1px solid transparent' : '1px solid var(--border-hairline)',
                fontSize: '11.5px',
                marginBottom: '5px',
              }"
            >
              <input
                type="checkbox"
                style="margin-top: 2px; flex-shrink: 0"
                :checked="v.verified"
                @change="store.toggleInstallmentReceipt(currentContract.id, pay.id, vIdx)"
              />
              <div style="flex: 1; min-width: 0">
                <div
                  :style="{
                    fontWeight: 600,
                    color: v.verified ? 'var(--ok)' : 'var(--text-secondary)',
                  }"
                >
                  {{ v.verified ? '🧾 ' : '⏳ ' }}{{ v.name }}
                </div>
                <div class="mono tabular" style="font-size: 10.5px; color: var(--text-muted); margin-top: 2px">
                  剩余应{{ isPayable ? '付' : '收' }}：¥{{ v.remaining.toLocaleString() }} ·
                  {{ v.verified ? '回单已核验' : '待核验' }}
                </div>
              </div>
            </label>
          </div>
        </div>
      </div>
    </template>
  </div>
</template>
