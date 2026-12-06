<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import {
  Check,
  ExternalLink,
  FileText,
  Paperclip,
  Pencil,
  Plus,
  Receipt,
  Trash2,
  Users,
  X,
} from 'lucide-vue-next';
import { usePmBookStore } from '@/stores/pmbook';
import type {
  AttachmentCategory,
  BatchAttachment,
  Contract,
  ContractClause,
  ContractDirection,
  ContractTeam,
  PaymentInstallment,
  WorkItem,
} from '@/types/pmbook';

const store = usePmBookStore();

const ATTACHMENT_CATEGORIES: AttachmentCategory[] = [
  '发票',
  '付款申请书',
  '银行回单',
  '验收证明',
  '合同扫描件',
  '其他材料',
];

// Create Contract form
const showCreateForm = ref(false);
const newDirection = ref<ContractDirection>('receivable');
const newProjectId = ref<string>(store.scopedProject?.id ?? store.activeProjects[0]?.id ?? store.projects[0]?.id ?? '');
const newName = ref('');
const newCode = ref('');
const newVendor = ref('');
const newTotalAmount = ref<string | number>(0);

// Edit Contract Modal state
const editContractModalOpen = ref(false);
const editContractName = ref('');
const editContractCode = ref('');
const editContractVersion = ref('');
const editContractVendor = ref('');
const editContractDirection = ref<ContractDirection>('receivable');
const editContractProjectId = ref('');
const editContractAmountStr = ref<string | number>('');
const editContractSignDate = ref('');

// Contract teams inline add drafts
const newTeamName = ref('');
const newTeamScope = ref('');
const newTeamLeadId = ref('');

// Contract-level attachments inline add drafts
const contractAttCategory = ref<AttachmentCategory>('合同扫描件');
const contractAttDraft = ref('');

// Contract clauses inline add & edit drafts
const newClauseNo = ref('');
const newClauseTitle = ref('');
const editingClauseIdx = ref<number | null>(null);
const editClauseNo = ref('');
const editClauseTitle = ref('');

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
  () => [store.scopedProject?.id, store.activeProjects.length, store.projects.length],
  () => {
    if (store.scopedProject) {
      newProjectId.value = store.scopedProject.id;
    } else if (!newProjectId.value || !store.projects.some((p) => p.id === newProjectId.value)) {
      newProjectId.value = store.activeProjects[0]?.id ?? store.projects[0]?.id ?? '';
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
    editContractModalOpen.value = false;
    editingClauseIdx.value = null;
    editClauseNo.value = '';
    editClauseTitle.value = '';
    newClauseNo.value = '';
    newClauseTitle.value = '';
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

function attachmentCategoryTone(cat: AttachmentCategory): string {
  switch (cat) {
    case '发票':
      return 'accent';
    case '付款申请书':
      return 'violet';
    case '银行回单':
    case '验收证明':
      return 'ok';
    case '合同扫描件':
      return 'warn';
    default:
      return 'slate';
  }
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

function setBatchAttCategory(batchId: string, cat: string): void {
  batchAttCategoryMap.value[batchId] = cat as AttachmentCategory;
}

async function openLocalAttachment(filePath?: string): Promise<void> {
  if (!filePath) return;
  if (window.desktop?.openLocalPath) {
    try {
      const errMsg = await window.desktop.openLocalPath(filePath);
      if (errMsg) {
        store.pushToast(`无法打开文件：${errMsg}`, 'error');
      }
    } catch {
      store.pushToast('打开本地文件失败，请确认文件是否已移动或删除', 'error');
    }
    return;
  }
  store.pushToast('调用系统应用打开本地文件仅在 Electron 桌面端可用', 'info');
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
  const rawTotal = String(newTotalAmount.value ?? '').trim();
  const parsedTotal = rawTotal === '' ? 0 : Number(rawTotal);
  store.createContract({
    projectId: newProjectId.value,
    direction: newDirection.value,
    name,
    code: newCode.value,
    vendor: newVendor.value,
    totalAmount: Number.isFinite(parsedTotal) && parsedTotal >= 0 ? parsedTotal : 0,
  });
  newName.value = '';
  newCode.value = '';
  newVendor.value = '';
  newTotalAmount.value = 0;
  newDirection.value = 'receivable';
  showCreateForm.value = false;
}

const editContractArchivedProject = computed(() => {
  const pid = editContractProjectId.value || currentContract.value?.projectId || '';
  if (!pid) return null;
  const found = store.getProject(pid);
  return found?.archived ? found : null;
});

function openEditContractModal(ct: Contract): void {
  editContractName.value = ct.name;
  editContractCode.value = ct.code;
  editContractVersion.value = ct.version;
  editContractVendor.value = ct.vendor;
  editContractDirection.value = ct.direction ?? 'receivable';
  editContractProjectId.value = ct.projectId || '';
  editContractAmountStr.value = String(ct.totalAmount ?? 0);
  editContractSignDate.value = ct.signDate || store.currentDate;
  editContractModalOpen.value = true;
}

function closeEditContractModal(): void {
  editContractModalOpen.value = false;
}

function submitEditContract(): void {
  const ct = currentContract.value;
  if (!ct) return;
  const name = editContractName.value.trim();
  if (!name) {
    store.pushToast('合同名称不能为空', 'warn');
    return;
  }
  const rawTotal = String(editContractAmountStr.value ?? '').trim();
  const parsedTotal = rawTotal === '' ? 0 : Number(rawTotal);
  if (!Number.isFinite(parsedTotal) || parsedTotal < 0) {
    store.pushToast('合同总金额须填写大于等于 0 的数值', 'warn');
    return;
  }
  store.updateContract(ct.id, {
    name,
    code: editContractCode.value.trim() || ct.code,
    version: editContractVersion.value.trim() || ct.version,
    vendor: editContractVendor.value.trim(),
    direction: editContractDirection.value,
    projectId: editContractProjectId.value,
    totalAmount: parsedTotal,
    signDate: editContractSignDate.value.trim() || ct.signDate,
  });
  editContractModalOpen.value = false;
}

function confirmDeleteContract(ct: Contract): void {
  const contractId = ct.id;
  const linkedCount = store.workItems.filter((w) => w.contractRef?.contractId === contractId).length;
  store.openConfirmDialog({
    title: '确认删除合同',
    message: `确定要删除${ct.direction === 'payable' ? '付款' : '收款'}合同「${ct.name}」（${ct.code}）吗？${linkedCount > 0 ? `当前有 ${linkedCount} 条事项引用了该合同条款，删除后将同步清空这些事项的合同引用。` : '删除后不可恢复。'}`,
    confirmText: '确认删除合同',
    danger: true,
    onConfirm: () => {
      editContractModalOpen.value = false;
      store.deleteContract(contractId);
    },
  });
}

function submitAddTeam(): void {
  const ct = currentContract.value;
  const name = newTeamName.value.trim();
  if (!ct || !name) return;
  store.addContractTeam(ct.id, {
    name,
    scope: newTeamScope.value.trim(),
    leadId: newTeamLeadId.value || undefined,
  });
  newTeamName.value = '';
  newTeamScope.value = '';
  newTeamLeadId.value = '';
}

async function handleSelectContractAttachments(): Promise<void> {
  const ct = currentContract.value;
  if (!ct) return;
  if (window.desktop?.selectFiles) {
    try {
      const picked = await window.desktop.selectFiles();
      if (picked.length === 0) return;
      for (const file of picked) {
        store.addContractAttachment(ct.id, {
          name: file.name,
          category: contractAttCategory.value,
          path: file.absolutePath,
        });
      }
    } catch {
      store.pushToast('选择本地合同附件失败，请重试', 'error');
    }
    return;
  }
  store.pushToast('浏览器预览模式可在输入框手动录入文件名（如：合同扫描件.docx）', 'info');
}

function submitManualContractAttachment(): void {
  const ct = currentContract.value;
  const name = contractAttDraft.value.trim();
  if (!ct || !name) return;
  store.addContractAttachment(ct.id, {
    name,
    category: contractAttCategory.value,
  });
  contractAttDraft.value = '';
}

function submitAddClause(): void {
  const ct = currentContract.value;
  const no = newClauseNo.value.trim();
  const title = newClauseTitle.value.trim();
  if (!ct || !no || !title) return;
  if (!store.addContractClause(ct.id, { no, title })) return;
  newClauseNo.value = '';
  newClauseTitle.value = '';
}

function startEditClause(clauseIdx: number, clause: ContractClause): void {
  editingClauseIdx.value = clauseIdx;
  editClauseNo.value = clause.no;
  editClauseTitle.value = clause.title;
}

function cancelEditClause(): void {
  editingClauseIdx.value = null;
  editClauseNo.value = '';
  editClauseTitle.value = '';
}

function saveEditClause(clauseIdx: number): void {
  const ct = currentContract.value;
  const no = editClauseNo.value.trim();
  const title = editClauseTitle.value.trim();
  if (!ct || !no || !title) return;
  if (!store.updateContractClause(ct.id, clauseIdx, { no, title })) return;
  cancelEditClause();
}

function confirmRemoveClause(clauseIdx: number, clause: ContractClause): void {
  const ct = currentContract.value;
  if (!ct) return;
  const contractId = ct.id;
  const linkedCount = clause.linkedItemIds.length;
  store.openConfirmDialog({
    title: '确认删除合同条款',
    message: `确定要删除条款「${clause.no} · ${clause.title}」吗？${linkedCount > 0 ? `该条款当前关联了 ${linkedCount} 条事项，删除后将同步清除这些事项的合同条款引用。` : '删除后不可恢复。'}`,
    confirmText: '确认删除条款',
    danger: true,
    onConfirm: () => {
      if (editingClauseIdx.value === clauseIdx) {
        cancelEditClause();
      } else if (editingClauseIdx.value !== null && editingClauseIdx.value > clauseIdx) {
        editingClauseIdx.value -= 1;
      }
      store.removeContractClause(contractId, clauseIdx);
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

function handleLinkClauseItem(clauseIdx: number, event: Event): void {
  const ct = currentContract.value;
  const select = event.target as HTMLSelectElement | null;
  const itemId = select?.value ?? '';
  if (!ct || !itemId) return;
  store.toggleContractClauseItem(ct.id, clauseIdx, itemId);
  if (select) select.value = '';
}

function submitAddBatch(): void {
  const ct = currentContract.value;
  const name = newBatchName.value.trim();
  if (!ct || !name) return;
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
  const ct = currentContract.value;
  if (!ct) return;
  const contractId = ct.id;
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

function confirmRemoveTeam(team: ContractTeam): void {
  const ct = currentContract.value;
  if (!ct) return;
  const contractId = ct.id;
  store.openConfirmDialog({
    title: '确认移除合同执行团队',
    message: `确定要从合同「${ct.name}」中移除执行团队「${team.name}」吗？`,
    confirmText: '确认移除',
    danger: true,
    onConfirm: () => {
      store.removeContractTeam(contractId, team.id);
    },
  });
}

function confirmRemoveContractAttachment(att: BatchAttachment): void {
  const ct = currentContract.value;
  if (!ct) return;
  const contractId = ct.id;
  store.openConfirmDialog({
    title: '确认移除合同附件关联',
    message: `确定要移除合同附件「${att.name}」的关联记录吗？（不会删除本地磁盘原文件）`,
    confirmText: '确认移除',
    danger: true,
    onConfirm: () => {
      store.removeContractAttachment(contractId, att.id);
    },
  });
}

function confirmRemoveCondition(batch: PaymentInstallment, idx: number, text: string): void {
  const ct = currentContract.value;
  if (!ct) return;
  const contractId = ct.id;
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
  const ct = currentContract.value;
  if (!ct) return;
  const contractId = ct.id;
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
  const ct = currentContract.value;
  if (!ct) return;
  const contractId = ct.id;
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
  const ct = currentContract.value;
  if (!ct) return;
  const contractId = ct.id;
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

function confirmRemoveInstallmentAttachment(batch: PaymentInstallment, att: BatchAttachment): void {
  const ct = currentContract.value;
  if (!ct) return;
  const contractId = ct.id;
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

function confirmRemoveLegacyInvoice(batch: PaymentInstallment, idx: number, fileLabel: string): void {
  const ct = currentContract.value;
  if (!ct) return;
  const contractId = ct.id;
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

async function handleSelectBatchAttachments(batchId: string): Promise<void> {
  const ct = currentContract.value;
  if (!ct) return;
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
  if (!ct) return;
  const name = (batchAttDrafts.value[batchId] || '').trim();
  if (!name) return;
  store.addInstallmentAttachment(ct.id, batchId, {
    name,
    category: getBatchAttCategory(batchId),
  });
  batchAttDrafts.value[batchId] = '';
}

function confirmRemoveLegacyReceipt(batch: PaymentInstallment, idx: number, label: string): void {
  const ct = currentContract.value;
  if (!ct) return;
  const contractId = ct.id;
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
  if (!ct) return;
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
          支持收款与付款双向管理、多执行团队协同与合同扫描件归档；每批次支持触发条件、申请材料、实际流水及全类型凭证材料完整增删。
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
              <option v-for="p in store.activeProjects" :key="p.id" :value="p.id">
                {{ p.name }}
              </option>
              <optgroup v-if="store.archivedProjects.length > 0" label="已归档项目">
                <option v-for="p in store.archivedProjects" :key="p.id" :value="p.id">
                  {{ p.name }}（已归档）
                </option>
              </optgroup>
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
            登记收款合同或付款合同后，可自由新增任意数量的收付款批次，真实记录触发条件、申请与额外材料、各类凭证文件及实际收付流水。
          </div>
          <button type="button" class="btn-primary" @click="openCreateFormForCurrentScope">
            <Plus :size="13" />
            <span>登记首份合同</span>
          </button>
        </template>
      </div>
    </div>

    <template v-else>
      <!-- Active Contract Detail Header with Edit & Delete Actions -->
      <div class="panel-card" style="margin-bottom: 12px">
        <div class="panel-head" style="flex-wrap: wrap; gap: 8px">
          <div style="display: flex; align-items: center; gap: 8px; flex-wrap: wrap; min-width: 0">
            <span style="font-size: 14.5px; font-weight: 680; color: var(--text-primary)">
              {{ currentContract.name }}
            </span>
            <span class="pill" :class="isPayable ? 'warn' : 'ok'">
              {{ isPayable ? '付款合同' : '收款合同' }}
            </span>
            <span class="pill accent mono">{{ currentContract.version }}</span>
            <span class="pill slate">
              {{ store.getProject(currentContract.projectId)?.name || '未归属项目' }}
            </span>
          </div>
          <div style="display: flex; align-items: center; gap: 6px; flex-shrink: 0">
            <button
              type="button"
              class="btn-secondary"
              @click="openEditContractModal(currentContract)"
            >
              <Pencil :size="13" />
              <span>编辑合同</span>
            </button>
            <button
              type="button"
              class="btn-ghost"
              style="color: var(--danger)"
              @click="confirmDeleteContract(currentContract)"
            >
              <Trash2 :size="13" />
              <span>删除合同</span>
            </button>
          </div>
        </div>
      </div>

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

      <!-- Contract Execution Teams + Contract Main Attachments (2-Column Compact Panels) -->
      <div class="settings-grid" style="margin-bottom: 14px">
        <!-- Multi-Team / Workgroup Panel -->
        <div class="panel-card" style="margin-bottom: 0">
          <div class="panel-head">
            <div class="panel-title">
              <Users :size="14" />
              <span>合同执行团队（支持运营团队、技术团队等多组协作）</span>
            </div>
            <span class="pill slate tabular">{{ currentContract.teams?.length ?? 0 }} 组</span>
          </div>
          <div class="panel-body padded" style="display: flex; flex-direction: column; gap: 9px">
            <div
              v-if="(currentContract.teams?.length ?? 0) === 0"
              style="font-size: 12px; color: var(--text-muted)"
            >
              暂未划分执行团队，可添加运营团队、技术团队等协作工作组，后续新增批次时可直接标记归属团队。
            </div>
            <div
              v-else
              style="display: flex; flex-wrap: wrap; gap: 7px"
            >
              <div
                v-for="team in currentContract.teams ?? []"
                :key="team.id"
                class="source-row"
                style="padding: 5px 8px; gap: 7px; align-items: center"
              >
                <span class="pill violet">{{ team.name }}</span>
                <span
                  v-if="team.leadId"
                  style="font-size: 11px; color: var(--text-secondary)"
                >
                  @{{ store.getPerson(team.leadId).name }}
                </span>
                <span
                  v-if="team.scope"
                  style="font-size: 11.5px; color: var(--text-muted)"
                >
                  {{ team.scope }}
                </span>
                <button
                  type="button"
                  class="row-icon-btn danger"
                  style="width: 20px; height: 20px"
                  title="移除该团队"
                  aria-label="移除该团队"
                  @click="confirmRemoveTeam(team)"
                >
                  <X :size="12" />
                </button>
              </div>
            </div>

            <form
              style="display: flex; gap: 6px; align-items: center; flex-wrap: wrap"
              @submit.prevent="submitAddTeam"
            >
              <input
                v-model="newTeamName"
                type="text"
                class="mini-input"
                style="width: 128px; height: 27px; font-size: 11.5px"
                placeholder="如：运营团队 / 技术团队"
                aria-label="团队名称"
              />
              <input
                v-model="newTeamScope"
                type="text"
                class="mini-input"
                style="flex: 1; min-width: 120px; height: 27px; font-size: 11.5px"
                placeholder="职责范围（可选）"
                aria-label="职责范围"
              />
              <select
                v-model="newTeamLeadId"
                class="mini-select"
                style="height: 27px; font-size: 11.5px; max-width: 115px"
                aria-label="团队负责人"
              >
                <option value="">负责人(可选)</option>
                <option v-for="person in store.activePeople" :key="person.id" :value="person.id">
                  {{ person.name }}
                </option>
              </select>
              <button
                type="submit"
                class="btn-secondary"
                style="height: 27px; font-size: 11.5px; padding: 0 9px"
                :disabled="!newTeamName.trim()"
              >
                <Plus :size="12" />
                <span>添加团队</span>
              </button>
            </form>
          </div>
        </div>

        <!-- Contract Main Attachments Panel -->
        <div class="panel-card" style="margin-bottom: 0">
          <div class="panel-head">
            <div class="panel-title">
              <FileText :size="14" />
              <span>合同主体扫描件与附件</span>
            </div>
            <span class="pill slate tabular">{{ currentContract.attachments?.length ?? 0 }} 份</span>
          </div>
          <div class="panel-body padded" style="display: flex; flex-direction: column; gap: 9px">
            <div
              v-if="(currentContract.attachments?.length ?? 0) === 0"
              style="font-size: 12px; color: var(--text-muted)"
            >
              暂未关联主体附件，可一键挂接本地合同扫描件（如 合同扫描件.docx / 盖章 PDF）并随时用系统应用打开。
            </div>
            <div v-else class="source-chip-list">
              <div
                v-for="att in currentContract.attachments ?? []"
                :key="att.id"
                class="source-row"
                style="padding: 5px 8px; gap: 7px"
              >
                <span class="pill" :class="attachmentCategoryTone(att.category)">
                  {{ att.category }}
                </span>
                <button
                  v-if="att.path"
                  type="button"
                  class="text-btn mono"
                  style="flex: 1; text-align: left; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 11.5px"
                  :title="`点击打开本地文件：${att.path}`"
                  @click="openLocalAttachment(att.path)"
                >
                  {{ att.name }}
                </button>
                <span
                  v-else
                  class="mono"
                  style="flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 11.5px; color: var(--text-primary)"
                >
                  {{ att.name }}
                </span>
                <span
                  v-if="att.addedAt"
                  class="tabular"
                  style="font-size: 10.5px; color: var(--text-faint); flex-shrink: 0"
                >
                  {{ att.addedAt }}
                </span>
                <div class="row-icon-actions">
                  <button
                    v-if="att.path"
                    type="button"
                    class="row-icon-btn"
                    style="width: 22px; height: 22px"
                    title="用系统默认应用打开"
                    aria-label="用系统默认应用打开"
                    @click="openLocalAttachment(att.path)"
                  >
                    <ExternalLink :size="12" />
                  </button>
                  <button
                    type="button"
                    class="row-icon-btn danger"
                    style="width: 22px; height: 22px"
                    title="移除该附件关联"
                    aria-label="移除该附件关联"
                    @click="confirmRemoveContractAttachment(att)"
                  >
                    <X :size="12" />
                  </button>
                </div>
              </div>
            </div>

            <form
              style="display: flex; gap: 6px; align-items: center; flex-wrap: wrap"
              @submit.prevent="submitManualContractAttachment"
            >
              <select
                v-model="contractAttCategory"
                class="mini-select"
                style="height: 27px; font-size: 11.5px"
                aria-label="合同附件类型"
              >
                <option v-for="cat in ATTACHMENT_CATEGORIES" :key="cat" :value="cat">
                  {{ cat }}
                </option>
              </select>
              <button
                type="button"
                class="btn-secondary"
                style="height: 27px; font-size: 11.5px; padding: 0 9px"
                @click="handleSelectContractAttachments"
              >
                <Paperclip :size="12" />
                <span>选择本地文件</span>
              </button>
              <input
                v-model="contractAttDraft"
                type="text"
                class="mini-input mono"
                style="flex: 1; min-width: 120px; height: 27px; font-size: 11.5px"
                placeholder="或输入文件名（如：合同扫描件.docx）"
                aria-label="手动录入合同附件名称"
              />
              <button
                type="submit"
                class="btn-secondary"
                style="height: 27px; font-size: 11.5px; padding: 0 9px"
                :disabled="!contractAttDraft.trim()"
              >
                关联
              </button>
            </form>
          </div>
        </div>
      </div>

      <!-- Contract Core Clauses & Fulfillment Linkage Panel (Full Manual CRUD) -->
      <div class="panel-card">
        <div class="panel-head">
          <div class="panel-title">
            📑 合同核心条款与履约关联
          </div>
          <div style="display: inline-flex; align-items: center; gap: 6px">
            <span class="pill slate tabular">{{ currentContract.clauses.length }} 条</span>
            <span class="pill slate">
              {{ store.getProject(currentContract.projectId)?.name || '未归属项目' }}
            </span>
          </div>
        </div>
        <div class="panel-body padded" style="display: flex; flex-direction: column; gap: 11px">
          <!-- Compact Inline Add Clause Form -->
          <form
            style="display: flex; align-items: center; gap: 6px; flex-wrap: wrap"
            @submit.prevent="submitAddClause"
          >
            <input
              v-model="newClauseNo"
              type="text"
              class="mini-input mono"
              style="width: 140px; height: 28px; font-size: 11.5px"
              placeholder="条款编号，如：第 4.2 条"
              aria-label="新增条款编号"
            />
            <input
              v-model="newClauseTitle"
              type="text"
              class="mini-input"
              style="flex: 1; min-width: 180px; height: 28px; font-size: 11.5px"
              placeholder="条款标题 / 核心履约要点..."
              aria-label="新增条款标题"
            />
            <button
              type="submit"
              class="btn-primary"
              style="height: 28px; font-size: 11.5px; padding: 0 10px"
              :disabled="!newClauseNo.trim() || !newClauseTitle.trim()"
            >
              <Plus :size="12" />
              <span>新增条款</span>
            </button>
          </form>

          <div
            v-if="currentContract.clauses.length === 0"
            style="font-size: 12px; color: var(--text-muted); padding: 4px 2px"
          >
            当前合同暂无核心条款，可在上方录入条款编号与标题并关联履约事项。
          </div>

          <div
            v-else
            style="display: grid; grid-template-columns: repeat(auto-fit, minmax(290px, 1fr)); gap: 10px"
          >
            <div
              v-for="(cl, clIdx) in currentContract.clauses"
              :key="`${currentContract.id}-clause-${clIdx}`"
              class="section-block"
              style="margin: 0; display: flex; flex-direction: column; gap: 7px"
            >
              <!-- Inline Clause Edit Mode -->
              <form
                v-if="editingClauseIdx === clIdx"
                style="display: flex; flex-direction: column; gap: 6px"
                @submit.prevent="saveEditClause(clIdx)"
              >
                <div style="display: flex; gap: 5px; align-items: center">
                  <input
                    v-model="editClauseNo"
                    type="text"
                    class="mini-input mono"
                    style="width: 112px; height: 26px; font-size: 11.5px"
                    placeholder="条款编号"
                    aria-label="编辑条款编号"
                    required
                  />
                  <input
                    v-model="editClauseTitle"
                    type="text"
                    class="mini-input"
                    style="flex: 1; min-width: 0; height: 26px; font-size: 11.5px"
                    placeholder="条款标题/要点"
                    aria-label="编辑条款标题"
                    required
                  />
                </div>
                <div style="display: flex; justify-content: flex-end; gap: 5px">
                  <button
                    type="button"
                    class="btn-ghost"
                    style="height: 24px; font-size: 11px; padding: 0 8px"
                    @click="cancelEditClause"
                  >
                    取消
                  </button>
                  <button
                    type="submit"
                    class="btn-primary"
                    style="height: 24px; font-size: 11px; padding: 0 8px"
                    :disabled="!editClauseNo.trim() || !editClauseTitle.trim()"
                  >
                    <Check :size="11" />
                    <span>保存</span>
                  </button>
                </div>
              </form>

              <!-- Normal Clause Display -->
              <template v-else>
                <div
                  style="display: flex; justify-content: space-between; align-items: center; gap: 6px"
                >
                  <span class="pill accent pill-square">{{ cl.no }}</span>
                  <div style="display: inline-flex; align-items: center; gap: 4px">
                    <span class="tabular" style="font-size: 11px; color: var(--text-muted); margin-right: 2px">
                      关联事项 {{ cl.linkedItemIds.length }}
                    </span>
                    <button
                      type="button"
                      class="row-icon-btn"
                      style="width: 22px; height: 22px"
                      title="编辑该条款"
                      aria-label="编辑该条款"
                      @click="startEditClause(clIdx, cl)"
                    >
                      <Pencil :size="12" />
                    </button>
                    <button
                      type="button"
                      class="row-icon-btn danger"
                      style="width: 22px; height: 22px"
                      title="删除该条款"
                      aria-label="删除该条款"
                      @click="confirmRemoveClause(clIdx, cl)"
                    >
                      <Trash2 :size="12" />
                    </button>
                  </div>
                </div>
                <div style="font-weight: 600; font-size: 12.5px; word-break: break-word">
                  {{ cl.title }}
                </div>
              </template>

              <!-- Linked Work Items Chips -->
              <div style="display: flex; gap: 5px; flex-wrap: wrap; align-items: center">
                <span
                  v-for="itemId in cl.linkedItemIds"
                  :key="itemId"
                  class="item-ref-tag"
                  style="gap: 4px; padding: 2px 6px; font-size: 11px"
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
                    class="text-btn"
                    style="font-size: 12px; line-height: 1; padding: 0 1px; color: inherit; opacity: 0.78"
                    title="取消关联该事项"
                    aria-label="取消关联该事项"
                    @click.stop="store.toggleContractClauseItem(currentContract.id, clIdx, itemId)"
                  >
                    ×
                  </button>
                </span>
                <span
                  v-if="cl.linkedItemIds.length === 0"
                  style="font-size: 11px; color: var(--text-faint)"
                >
                  暂未关联履约事项
                </span>
              </div>

              <!-- 1-Click Link Unlinked Work Item Select (No Cap, Project Items First) -->
              <div style="margin-top: auto; padding-top: 2px">
                <select
                  class="mini-select"
                  style="width: 100%; height: 26px; font-size: 11px"
                  aria-label="关联事项至该合同条款"
                  @change="handleLinkClauseItem(clIdx, $event)"
                >
                  <option value="">+ 关联事项...</option>
                  <optgroup
                    v-if="(unlinkedItemsByClause[clIdx]?.projectItems.length ?? 0) > 0"
                    label="本项目事项"
                  >
                    <option
                      v-for="item in unlinkedItemsByClause[clIdx]?.projectItems ?? []"
                      :key="item.id"
                      :value="item.id"
                    >
                      {{ formatClauseItemOption(item) }}
                    </option>
                  </optgroup>
                  <optgroup
                    v-if="(unlinkedItemsByClause[clIdx]?.otherItems.length ?? 0) > 0"
                    :label="
                      (unlinkedItemsByClause[clIdx]?.projectItems.length ?? 0) > 0
                        ? '其他项目事项'
                        : '全部可关联事项'
                    "
                  >
                    <option
                      v-for="item in unlinkedItemsByClause[clIdx]?.otherItems ?? []"
                      :key="item.id"
                      :value="item.id"
                    >
                      {{ formatClauseItemOption(item) }}
                    </option>
                  </optgroup>
                </select>
              </div>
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
            <span>{{ showAddBatchForm ? '收起新增批次' : '新增批次' }}</span>
          </button>
        </div>
        <span style="font-size: 11.5px; color: var(--text-muted)">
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

          <div class="field-group">
            <label class="field-label" for="batch-team">归属执行团队标签（可选）</label>
            <div style="display: flex; align-items: center; gap: 8px; flex-wrap: wrap">
              <input
                id="batch-team"
                v-model="newBatchTeamName"
                type="text"
                class="field-input"
                style="max-width: 260px"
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
                style="display: flex; gap: 5px; flex-wrap: wrap"
              >
                <button
                  v-for="team in currentContract.teams ?? []"
                  :key="team.id"
                  type="button"
                  class="btn-secondary"
                  style="height: 24px; font-size: 11px; padding: 0 8px"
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
          <div style="display: flex; align-items: center; gap: 9px; flex-wrap: wrap">
            <strong>{{ pay.name }}</strong>
            <span class="pill" :class="stageTone(pay.status)">{{ pay.status }}</span>
            <span class="pill" :class="isPayable ? 'warn' : 'ok'">
              {{ isPayable ? '付款批次' : '收款批次' }}
            </span>
            <span v-if="pay.teamName" class="pill violet">{{ pay.teamName }}</span>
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
            <button
              type="button"
              class="btn-ghost"
              style="height: 23px; font-size: 11px; padding: 0 7px; color: var(--danger)"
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
            <div style="display: flex; flex-direction: column; gap: 6px">
              <div
                v-if="pay.conditions.length === 0"
                style="font-size: 11.5px; color: var(--text-muted)"
              >
                暂未填写触发条件
              </div>
              <div
                v-for="(cond, cIdx) in pay.conditions"
                :key="cIdx"
                style="display: flex; align-items: flex-start; justify-content: space-between; gap: 5px"
              >
                <label
                  style="display: flex; align-items: flex-start; gap: 6px; cursor: pointer; flex: 1; min-width: 0"
                >
                  <input
                    type="checkbox"
                    style="margin-top: 2px; flex-shrink: 0"
                    :checked="cond.met"
                    @change="store.toggleInstallmentCondition(currentContract.id, pay.id, cIdx)"
                  />
                  <span
                    :style="{
                      color: cond.met ? 'var(--text-primary)' : 'var(--text-secondary)',
                      wordBreak: 'break-word',
                    }"
                  >
                    {{ cond.text }}
                  </span>
                </label>
                <button
                  type="button"
                  class="row-icon-btn danger"
                  style="width: 20px; height: 20px"
                  title="删除该触发条件"
                  aria-label="删除该触发条件"
                  @click="confirmRemoveCondition(pay, cIdx, cond.text)"
                >
                  <X :size="11" />
                </button>
              </div>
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
            <div style="display: flex; flex-direction: column; gap: 6px">
              <div
                v-if="pay.applyMaterials.length === 0"
                style="font-size: 11.5px; color: var(--text-muted)"
              >
                暂未填写申请材料
              </div>
              <div
                v-for="(doc, dIdx) in pay.applyMaterials"
                :key="`apply-${dIdx}`"
                style="display: flex; align-items: flex-start; justify-content: space-between; gap: 5px"
              >
                <label
                  style="display: flex; align-items: flex-start; gap: 6px; cursor: pointer; flex: 1; min-width: 0"
                >
                  <input
                    type="checkbox"
                    style="margin-top: 2px; flex-shrink: 0"
                    :checked="doc.ready"
                    @change="store.toggleInstallmentMaterial(currentContract.id, pay.id, dIdx)"
                  />
                  <span
                    :style="{
                      color: doc.ready ? 'var(--text-primary)' : 'var(--text-muted)',
                      wordBreak: 'break-word',
                    }"
                  >
                    {{ doc.name }}
                  </span>
                </label>
                <button
                  type="button"
                  class="row-icon-btn danger"
                  style="width: 20px; height: 20px"
                  title="删除该申请材料"
                  aria-label="删除该申请材料"
                  @click="confirmRemoveMaterial(pay, dIdx, doc.name)"
                >
                  <X :size="11" />
                </button>
              </div>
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
                  title="添加申请材料"
                  aria-label="添加申请材料"
                  :disabled="!(applyMatDrafts[pay.id] || '').trim()"
                >
                  <Plus :size="12" />
                </button>
              </form>

              <!-- Extra Materials -->
              <div
                style="margin-top: 6px; padding-top: 7px; border-top: 1px dashed var(--border-hairline); display: flex; flex-direction: column; gap: 5px"
              >
                <div style="font-size: 10.5px; font-weight: 650; color: var(--text-muted)">
                  额外补充材料 ({{ pay.extraMaterials?.length ?? 0 }})
                </div>
                <div
                  v-for="(extra, eIdx) in pay.extraMaterials ?? []"
                  :key="`extra-${eIdx}`"
                  style="display: flex; align-items: flex-start; justify-content: space-between; gap: 5px"
                >
                  <label
                    style="display: flex; align-items: flex-start; gap: 6px; cursor: pointer; flex: 1; min-width: 0"
                  >
                    <input
                      type="checkbox"
                      style="margin-top: 2px; flex-shrink: 0"
                      :checked="extra.ready"
                      @change="store.toggleInstallmentExtraMaterial(currentContract.id, pay.id, eIdx)"
                    />
                    <span
                      :style="{
                        color: extra.ready ? 'var(--text-primary)' : 'var(--text-muted)',
                        wordBreak: 'break-word',
                      }"
                    >
                      {{ extra.name }}
                    </span>
                  </label>
                  <button
                    type="button"
                    class="row-icon-btn danger"
                    style="width: 20px; height: 20px"
                    title="删除该额外材料"
                    aria-label="删除该额外材料"
                    @click="confirmRemoveExtraMaterial(pay, eIdx, extra.name)"
                  >
                    <X :size="11" />
                  </button>
                </div>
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
                  <div style="display: inline-flex; align-items: center; gap: 4px">
                    <strong class="tabular" style="color: var(--ok)">
                      {{ isPayable ? '实付' : '实收' }} ¥{{ rec.amount.toLocaleString() }}
                    </strong>
                    <button
                      type="button"
                      class="row-icon-btn danger"
                      style="width: 20px; height: 20px"
                      title="删除该笔流水"
                      aria-label="删除该笔流水"
                      @click="confirmRemovePayment(pay, rIdx, rec)"
                    >
                      <X :size="11" />
                    </button>
                  </div>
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
                style="height: 25px; font-size: 11px; width: 100%"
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

          <!-- Zone 4: Unified Attachments (Invoices / Payment Requests / Bank Receipts / Proofs) -->
          <div class="payment-zone">
            <div class="zone-title">④ 全部关联材料与凭证（发票 / 请款书 / 回单 / 证明）</div>

            <div style="display: flex; flex-direction: column; gap: 6px">
              <div
                v-if="batchTotalAttachmentCount(pay) === 0"
                style="font-size: 11.5px; color: var(--text-muted); line-height: 1.5"
              >
                暂无已关联材料与凭证，支持在下方一键选择多份本地发票、付款申请书、银行回单或验收证明。
              </div>

              <!-- Unified Attachments -->
              <div
                v-for="att in pay.attachments ?? []"
                :key="att.id"
                class="source-row"
                :style="{
                  padding: '5px 7px',
                  gap: '6px',
                  background: att.verified ? 'var(--ok-soft)' : 'var(--bg-surface-2)',
                  borderColor: att.verified ? 'transparent' : 'var(--border-hairline)',
                }"
              >
                <input
                  type="checkbox"
                  style="flex-shrink: 0; cursor: pointer"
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
                  class="text-btn mono"
                  style="flex: 1; min-width: 0; text-align: left; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 11px"
                  :title="`点击打开本地文件：${att.path}`"
                  @click="openLocalAttachment(att.path)"
                >
                  {{ att.name }}
                </button>
                <span
                  v-else
                  class="mono"
                  style="flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 11px"
                  :style="{ color: att.verified ? 'var(--ok)' : 'var(--text-primary)' }"
                  :title="att.name"
                >
                  {{ att.name }}
                </span>
                <button
                  type="button"
                  class="row-icon-btn danger"
                  style="width: 20px; height: 20px"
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
                class="source-row"
                style="padding: 5px 7px; gap: 6px"
              >
                <span class="pill accent">发票</span>
                <span
                  class="mono"
                  style="flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 11px"
                  :title="inv"
                >
                  {{ inv }}
                </span>
                <button
                  type="button"
                  class="row-icon-btn danger"
                  style="width: 20px; height: 20px"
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
                class="source-row"
                :style="{
                  padding: '5px 7px',
                  gap: '6px',
                  alignItems: 'flex-start',
                  background: v.verified ? 'var(--ok-soft)' : 'var(--bg-surface-2)',
                  borderColor: v.verified ? 'transparent' : 'var(--border-hairline)',
                }"
              >
                <input
                  type="checkbox"
                  style="margin-top: 2px; flex-shrink: 0; cursor: pointer"
                  :checked="v.verified"
                  @change="store.toggleInstallmentReceipt(currentContract.id, pay.id, vIdx)"
                />
                <div style="flex: 1; min-width: 0">
                  <div style="display: flex; align-items: center; gap: 5px; flex-wrap: wrap">
                    <span class="pill ok">银行回单</span>
                    <span
                      style="font-weight: 600; font-size: 11px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap"
                      :style="{ color: v.verified ? 'var(--ok)' : 'var(--text-primary)' }"
                      :title="v.name"
                    >
                      {{ v.name }}
                    </span>
                  </div>
                  <div class="mono tabular" style="font-size: 10.5px; color: var(--text-muted); margin-top: 2px">
                    剩余应{{ isPayable ? '付' : '收' }}：¥{{ v.remaining.toLocaleString() }} ·
                    {{ v.verified ? '已核验' : '待核验' }}
                  </div>
                </div>
                <button
                  type="button"
                  class="row-icon-btn danger"
                  style="width: 20px; height: 20px"
                  title="移除该回单记录"
                  aria-label="移除该回单记录"
                  @click="confirmRemoveLegacyReceipt(pay, vIdx, v.name)"
                >
                  <X :size="11" />
                </button>
              </div>

              <!-- Inline Attach Bar inside Zone 4 -->
              <div
                style="margin-top: 4px; padding-top: 7px; border-top: 1px dashed var(--border-hairline); display: flex; flex-direction: column; gap: 5px"
              >
                <div style="display: flex; gap: 5px; align-items: center">
                  <select
                    :value="getBatchAttCategory(pay.id)"
                    class="mini-select"
                    style="height: 25px; font-size: 11px; flex: 1; min-width: 0"
                    aria-label="选择材料类别"
                    @change="setBatchAttCategory(pay.id, ($event.target as HTMLSelectElement).value)"
                  >
                    <option v-for="cat in ATTACHMENT_CATEGORIES" :key="cat" :value="cat">
                      {{ cat }}
                    </option>
                  </select>
                  <button
                    type="button"
                    class="btn-secondary"
                    style="height: 25px; font-size: 11px; padding: 0 8px"
                    @click="handleSelectBatchAttachments(pay.id)"
                  >
                    <Paperclip :size="11" />
                    <span>选择本地文件</span>
                  </button>
                </div>
                <form
                  style="display: flex; gap: 5px"
                  @submit.prevent="submitManualBatchAttachment(pay.id)"
                >
                  <input
                    v-model="batchAttDrafts[pay.id]"
                    type="text"
                    class="mini-input mono"
                    style="flex: 1; height: 25px; font-size: 11px; min-width: 0"
                    placeholder="或手动输入文件名 / 发票号..."
                  />
                  <button
                    type="submit"
                    class="btn-secondary"
                    style="height: 25px; font-size: 11px; padding: 0 8px"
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
    </template>

    <!-- Edit Contract Base Info Modal -->
    <div
      v-if="editContractModalOpen && currentContract"
      class="modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="编辑合同基础信息"
      @click.self="closeEditContractModal"
      @keydown.esc.prevent="closeEditContractModal"
    >
      <form
        class="action-modal-card"
        style="width: min(560px, 92vw); display: flex; flex-direction: column; gap: 12px"
        @submit.prevent="submitEditContract"
      >
        <div style="display: flex; align-items: center; justify-content: space-between; gap: 8px">
          <div style="font-size: 14px; font-weight: 680; color: var(--text-primary)">
            编辑合同基础信息
          </div>
          <button
            type="button"
            class="icon-btn"
            style="width: 26px; height: 26px"
            aria-label="关闭弹窗"
            @click="closeEditContractModal"
          >
            <X :size="14" />
          </button>
        </div>

        <div class="field-group">
          <label class="field-label">合同方向</label>
          <div style="display: flex; align-items: center; gap: 8px; flex-wrap: wrap">
            <div class="seg-group" role="group" aria-label="编辑合同收付方向">
              <button
                type="button"
                class="seg-btn"
                :class="{ active: editContractDirection === 'receivable' }"
                @click="editContractDirection = 'receivable'"
              >
                收款合同（我方收款）
              </button>
              <button
                type="button"
                class="seg-btn"
                :class="{ active: editContractDirection === 'payable' }"
                @click="editContractDirection = 'payable'"
              >
                付款合同（我方付款）
              </button>
            </div>
            <span class="pill" :class="editContractDirection === 'payable' ? 'warn' : 'ok'">
              {{ editContractDirection === 'payable' ? '付款' : '收款' }}
            </span>
          </div>
        </div>

        <div class="form-grid-2">
          <div class="field-group">
            <label class="field-label" for="edit-ct-name">合同名称 *</label>
            <input
              id="edit-ct-name"
              v-model="editContractName"
              type="text"
              class="field-input"
              required
            />
          </div>
          <div class="field-group">
            <label class="field-label" for="edit-ct-proj">归属项目</label>
            <select id="edit-ct-proj" v-model="editContractProjectId" class="field-select">
              <option value="">暂不指定项目</option>
              <option v-for="p in store.activeProjects" :key="p.id" :value="p.id">
                {{ p.name }}
              </option>
              <option
                v-if="editContractArchivedProject"
                :value="editContractArchivedProject.id"
              >
                {{ editContractArchivedProject.name }}（已归档）
              </option>
            </select>
          </div>
        </div>

        <div class="form-grid-2">
          <div class="field-group">
            <label class="field-label" for="edit-ct-code">合同编号</label>
            <input
              id="edit-ct-code"
              v-model="editContractCode"
              type="text"
              class="field-input mono"
            />
          </div>
          <div class="field-group">
            <label class="field-label" for="edit-ct-version">合同版本号（同步关联事项）</label>
            <input
              id="edit-ct-version"
              v-model="editContractVersion"
              type="text"
              class="field-input mono"
              placeholder="如：V1.0 / V1.1"
            />
          </div>
        </div>

        <div class="form-grid-2">
          <div class="field-group">
            <label class="field-label" for="edit-ct-vendor">
              {{ editContractDirection === 'payable' ? '签约方 / 供应商' : '签约方 / 甲方' }}
            </label>
            <input
              id="edit-ct-vendor"
              v-model="editContractVendor"
              type="text"
              class="field-input"
            />
          </div>
          <div class="field-group">
            <label class="field-label" for="edit-ct-sign-date">签约日期</label>
            <input
              id="edit-ct-sign-date"
              v-model="editContractSignDate"
              type="date"
              class="field-input mono tabular"
            />
          </div>
        </div>

        <div class="field-group">
          <label class="field-label" for="edit-ct-amount">合同总金额 (¥)</label>
          <input
            id="edit-ct-amount"
            v-model="editContractAmountStr"
            type="number"
            min="0"
            step="0.01"
            class="field-input tabular"
          />
        </div>

        <div style="display: flex; justify-content: flex-end; gap: 8px; padding-top: 4px">
          <button type="button" class="btn-secondary" @click="closeEditContractModal">
            取消
          </button>
          <button type="submit" class="btn-primary" :disabled="!editContractName.trim()">
            <Check :size="13" />
            <span>保存合同信息</span>
          </button>
        </div>
      </form>
    </div>
  </div>
</template>
