<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import {
  Check,
  Pencil,
  Plus,
  Trash2,
  Users,
  X,
} from 'lucide-vue-next';
import { usePmBookStore } from '@/stores/pmbook';
import ContractAttachmentsPanel from '@/features/contracts/ContractAttachmentsPanel.vue';
import ContractClausesPanel from '@/features/contracts/ContractClausesPanel.vue';
import ContractInstallmentsPanel from '@/features/contracts/ContractInstallmentsPanel.vue';
import ContractModulesTreePanel from '@/features/contracts/ContractModulesTreePanel.vue';
import type {
  AttachmentCategory,
  Contract,
  ContractDirection,
  ContractTeam,
} from '@/types/pmbook';
import {
  clearFormDraft,
  guardDirtyFormClose,
  loadFormDraft,
  saveFormDraft,
} from '@/utils/drafts';

const store = usePmBookStore();

type ContractDetailTab = 'all' | 'modules' | 'clauses' | 'payments' | 'info';

const CREATE_CONTRACT_DRAFT_KEY = 'contract:create';

interface CreateContractDraft {
  direction: ContractDirection;
  projectId: string;
  name: string;
  code: string;
  vendor: string;
  totalAmount: string | number;
}

interface EditContractSnapshot {
  name: string;
  code: string;
  version: string;
  vendor: string;
  direction: ContractDirection;
  projectId: string;
  totalAmountStr: string;
  signDate: string;
}

interface EditContractDraft extends EditContractSnapshot {
  baseline?: EditContractSnapshot;
  needsReview?: boolean;
}

type EditContractField = keyof EditContractSnapshot;
const EDIT_CONTRACT_FIELDS: EditContractField[] = [
  'name', 'code', 'version', 'vendor', 'direction', 'projectId', 'totalAmountStr', 'signDate',
];
const EDIT_CONTRACT_LABELS: Record<EditContractField, string> = {
  name: '合同名称', code: '合同编号', version: '合同版本', vendor: '签约方',
  direction: '合同方向', projectId: '归属项目', totalAmountStr: '合同总金额', signDate: '签约日期',
};

// Create Contract form
const showCreateForm = ref(false);
const hasRestoredCreateDraft = ref(false);
const newDirection = ref<ContractDirection>('receivable');
const newProjectId = ref<string>(store.scopedProject?.id ?? store.activeProjects[0]?.id ?? store.projects[0]?.id ?? '');
const newName = ref('');
const newCode = ref('');
const newVendor = ref('');
const newTotalAmount = ref<string | number>(0);

// Edit Contract Modal state
const editContractModalOpen = ref(false);
const hasRestoredEditDraft = ref(false);
const editContractBaseline = ref<EditContractSnapshot | null>(null);
const editContractContext = ref<{ contractId: string; namespace: string } | null>(null);
const editContractDraftNeedsReview = ref(false);
const editContractName = ref('');
const editContractCode = ref('');
const editContractVersion = ref('');
const editContractVendor = ref('');
const editContractDirection = ref<ContractDirection>('receivable');
const editContractProjectId = ref('');
const editContractAmountStr = ref<string | number>('');
const editContractSignDate = ref('');

// Contract detail sub-tab state
const contractDetailTab = ref<ContractDetailTab>('modules');
// Recreate cached tab panels only when contract ID or workspace namespace changes.
const clausePanelContextKey = ref(0);

// Contract teams inline add drafts
const newTeamName = ref('');
const newTeamScope = ref('');
const newTeamLeadId = ref('');

// Contract-level attachments inline add drafts
const contractAttCategory = ref<AttachmentCategory>('合同扫描件');
const contractAttDraft = ref('');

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
  [() => currentContract.value?.id ?? '', () => store.activeWorkspaceNamespace],
  ([nextId, nextNs], prev) => {
    if (store.selectedContractId !== nextId) {
      store.selectedContractId = nextId;
    }
    if (prev !== undefined && (nextId !== prev[0] || nextNs !== prev[1])) {
      clausePanelContextKey.value += 1;
      editContractModalOpen.value = false;
      hasRestoredEditDraft.value = false;
      editContractBaseline.value = null;
      editContractContext.value = null;
      editContractDraftNeedsReview.value = false;
    }
  },
  { immediate: true }
);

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

const isCreateFormDirty = computed<boolean>(() => {
  if (!showCreateForm.value) return false;
  const amountNum = Number(String(newTotalAmount.value ?? '').trim() || 0);
  return (
    newName.value.trim() !== '' ||
    newCode.value.trim() !== '' ||
    newVendor.value.trim() !== '' ||
    (Number.isFinite(amountNum) && amountNum > 0)
  );
});

watch(
  [showCreateForm, newDirection, newProjectId, newName, newCode, newVendor, newTotalAmount],
  () => {
    if (!showCreateForm.value) return;
    if (isCreateFormDirty.value) {
      saveFormDraft<CreateContractDraft>(CREATE_CONTRACT_DRAFT_KEY, {
        direction: newDirection.value,
        projectId: newProjectId.value,
        name: newName.value,
        code: newCode.value,
        vendor: newVendor.value,
        totalAmount: newTotalAmount.value,
      });
    } else {
      clearFormDraft(CREATE_CONTRACT_DRAFT_KEY);
    }
  }
);

function resetCreateFormFields(): void {
  const defaultProjectId =
    store.scopedProject?.id ?? store.activeProjects[0]?.id ?? store.projects[0]?.id ?? '';
  newDirection.value = 'receivable';
  newProjectId.value = defaultProjectId;
  newName.value = '';
  newCode.value = '';
  newVendor.value = '';
  newTotalAmount.value = 0;
  hasRestoredCreateDraft.value = false;
}

function openCreateFormForCurrentScope(): void {
  const defaultProjectId =
    store.scopedProject?.id ?? store.activeProjects[0]?.id ?? store.projects[0]?.id ?? '';
  const saved = loadFormDraft<CreateContractDraft>(CREATE_CONTRACT_DRAFT_KEY);
  const savedAmount = Number(String(saved?.totalAmount ?? '').trim() || 0);
  if (
    saved &&
    (saved.name?.trim() ||
      saved.code?.trim() ||
      saved.vendor?.trim() ||
      (Number.isFinite(savedAmount) && savedAmount > 0))
  ) {
    newDirection.value = saved.direction === 'payable' ? 'payable' : 'receivable';
    newProjectId.value =
      store.scopedProject?.id ??
      (saved.projectId && store.projects.some((p) => p.id === saved.projectId)
        ? saved.projectId
        : defaultProjectId);
    newName.value = saved.name ?? '';
    newCode.value = saved.code ?? '';
    newVendor.value = saved.vendor ?? '';
    newTotalAmount.value = saved.totalAmount ?? 0;
    hasRestoredCreateDraft.value = true;
  } else {
    resetCreateFormFields();
  }
  showCreateForm.value = true;
}

function requestCloseCreateForm(): void {
  guardDirtyFormClose({
    isDirty: isCreateFormDirty.value,
    openConfirmDialog: store.openConfirmDialog,
    onDiscardAndClose: () => {
      showCreateForm.value = false;
    },
  });
}

function discardCreateDraft(): void {
  clearFormDraft(CREATE_CONTRACT_DRAFT_KEY);
  resetCreateFormFields();
  store.pushToast('已清空新建合同草稿', 'info');
}

function toggleCreateForm(): void {
  if (showCreateForm.value) {
    requestCloseCreateForm();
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
  clearFormDraft(CREATE_CONTRACT_DRAFT_KEY);
  resetCreateFormFields();
  showCreateForm.value = false;
}

const editContractArchivedProject = computed(() => {
  const pid = editContractProjectId.value || currentContract.value?.projectId || '';
  if (!pid) return null;
  const found = store.getProject(pid);
  return found?.archived ? found : null;
});

function editContractDraftKey(contractId: string): string {
  return `contract:edit:${contractId}`;
}

function contractEditSnapshot(ct: Contract): EditContractSnapshot {
  return {
    name: ct.name,
    code: ct.code,
    version: ct.version,
    vendor: ct.vendor,
    direction: ct.direction ?? 'receivable',
    projectId: ct.projectId || '',
    totalAmountStr: String(ct.totalAmount ?? 0),
    signDate: ct.signDate || store.currentDate,
  };
}

function editContractValues(): EditContractSnapshot {
  return {
    name: editContractName.value,
    code: editContractCode.value,
    version: editContractVersion.value,
    vendor: editContractVendor.value,
    direction: editContractDirection.value,
    projectId: editContractProjectId.value,
    totalAmountStr: String(editContractAmountStr.value ?? ''),
    signDate: editContractSignDate.value,
  };
}

function setEditContractValues(values: EditContractSnapshot): void {
  editContractName.value = values.name;
  editContractCode.value = values.code;
  editContractVersion.value = values.version;
  editContractVendor.value = values.vendor;
  editContractDirection.value = values.direction;
  editContractProjectId.value = values.projectId;
  editContractAmountStr.value = values.totalAmountStr;
  editContractSignDate.value = values.signDate;
}

function isEditContractSnapshot(value: unknown): value is EditContractSnapshot {
  if (!value || typeof value !== 'object') return false;
  const entry = value as Record<string, unknown>;
  return EDIT_CONTRACT_FIELDS.every((field) => typeof entry[field] === 'string') &&
    (entry.direction === 'receivable' || entry.direction === 'payable');
}

// A same-contract refresh may replace the object. Update clean inputs from the
// latest data while keeping edited fields and their original conflict baseline.
watch(currentContract, (ct) => {
  const context = editContractContext.value;
  const baseline = editContractBaseline.value;
  if (!ct || !context || !baseline || !editContractModalOpen.value ||
      ct.id !== context.contractId || store.activeWorkspaceNamespace !== context.namespace) return;
  const current = editContractValues();
  const latest = contractEditSnapshot(ct);
  const nextBaseline = { ...baseline };
  const nextValues = { ...current };
  let changed = false;
  for (const field of EDIT_CONTRACT_FIELDS) {
    if (current[field] !== baseline[field] || latest[field] === baseline[field]) continue;
    (nextBaseline as Record<EditContractField, string>)[field] = latest[field];
    (nextValues as Record<EditContractField, string>)[field] = latest[field];
    changed = true;
  }
  if (changed) {
    editContractBaseline.value = nextBaseline;
    setEditContractValues(nextValues);
  }
});

const isEditContractDirty = computed<boolean>(() => {
  if (!editContractModalOpen.value || !editContractBaseline.value) return false;
  const b = editContractBaseline.value;
  return (
    editContractName.value !== b.name ||
    editContractCode.value !== b.code ||
    editContractVersion.value !== b.version ||
    editContractVendor.value !== b.vendor ||
    editContractDirection.value !== b.direction ||
    editContractProjectId.value !== b.projectId ||
    String(editContractAmountStr.value ?? '') !== b.totalAmountStr ||
    editContractSignDate.value !== b.signDate
  );
});

watch(
  [
    editContractModalOpen,
    editContractName,
    editContractCode,
    editContractVersion,
    editContractVendor,
    editContractDirection,
    editContractProjectId,
    editContractAmountStr,
    editContractSignDate,
  ],
  () => {
    const ct = currentContract.value;
    const context = editContractContext.value;
    if (!editContractModalOpen.value || !ct || !context || ct.id !== context.contractId ||
        store.activeWorkspaceNamespace !== context.namespace) return;
    const key = editContractDraftKey(ct.id);
    if (isEditContractDirty.value) {
      saveFormDraft<EditContractDraft>(key, {
        name: editContractName.value,
        code: editContractCode.value,
        version: editContractVersion.value,
        vendor: editContractVendor.value,
        direction: editContractDirection.value,
        projectId: editContractProjectId.value,
        totalAmountStr: String(editContractAmountStr.value ?? ''),
        signDate: editContractSignDate.value,
        ...(editContractBaseline.value ? { baseline: { ...editContractBaseline.value } } : {}),
        ...(editContractDraftNeedsReview.value ? { needsReview: true } : {}),
      });
    } else {
      clearFormDraft(key);
    }
  }
);

function openEditContractModal(ct: Contract): void {
  const latest = contractEditSnapshot(ct);
  const saved = loadFormDraft<EditContractDraft>(editContractDraftKey(ct.id));
  const savedValues = isEditContractSnapshot(saved) ? saved : null;
  const savedBaseline = isEditContractSnapshot(saved?.baseline) ? saved.baseline : null;
  const baseline = savedBaseline ? { ...savedBaseline } : { ...latest };
  const values = savedValues ? { ...savedValues } : { ...latest };
  if (savedValues && savedBaseline) {
    // Untouched fields belong to the current contract, not the old draft.
    for (const field of EDIT_CONTRACT_FIELDS) {
      if (savedValues[field] !== savedBaseline[field]) continue;
      (baseline as Record<EditContractField, string>)[field] = latest[field];
      (values as Record<EditContractField, string>)[field] = latest[field];
    }
  }
  editContractContext.value = { contractId: ct.id, namespace: store.activeWorkspaceNamespace };
  editContractBaseline.value = baseline;
  editContractDraftNeedsReview.value = Boolean(savedValues && (!savedBaseline || saved?.needsReview));
  setEditContractValues(values);
  hasRestoredEditDraft.value = Boolean(savedValues && EDIT_CONTRACT_FIELDS.some((field) => values[field] !== latest[field]));
  editContractModalOpen.value = true;
}

function restoreEditContractBaseline(): void {
  const ct = currentContract.value;
  if (!ct) return;
  const latest = contractEditSnapshot(ct);
  clearFormDraft(editContractDraftKey(ct.id));
  editContractBaseline.value = latest;
  editContractDraftNeedsReview.value = false;
  setEditContractValues(latest);
  hasRestoredEditDraft.value = false;
  store.pushToast('已还原为当前合同原值并清理草稿', 'info');
}

function closeEditContractModal(): void {
  guardDirtyFormClose({
    isDirty: isEditContractDirty.value,
    openConfirmDialog: store.openConfirmDialog,
    onDiscardAndClose: () => {
      editContractModalOpen.value = false;
    },
  });
}

function submitEditContract(): void {
  const ct = currentContract.value;
  const baseline = editContractBaseline.value;
  const context = editContractContext.value;
  if (!ct || !baseline || !context || ct.id !== context.contractId ||
      store.activeWorkspaceNamespace !== context.namespace || store.workspaceReadBlocked || store.workspaceTransitionLabel) {
    store.pushToast('合同或工作区不可写，未提交的修改已保留', 'warn');
    return;
  }
  const values = editContractValues();
  const name = values.name.trim();
  if (!name) {
    store.pushToast('合同名称不能为空', 'warn');
    return;
  }
  const rawTotal = values.totalAmountStr.trim();
  const parsedTotal = rawTotal === '' ? 0 : Number(rawTotal);
  if (!Number.isFinite(parsedTotal) || parsedTotal < 0) {
    store.pushToast('合同总金额须填写大于等于 0 的数值', 'warn');
    return;
  }
  const dirty = EDIT_CONTRACT_FIELDS.filter((field) => values[field] !== baseline[field]);
  if (dirty.length === 0) {
    clearFormDraft(editContractDraftKey(ct.id));
    hasRestoredEditDraft.value = false;
    editContractModalOpen.value = false;
    return;
  }
  const latest = contractEditSnapshot(ct);
  const conflicts = dirty.filter((field) => values[field] !== latest[field] &&
    (editContractDraftNeedsReview.value || latest[field] !== baseline[field]));

  const applyChanges = async (): Promise<void> => {
    const target = store.contracts.find((entry) => entry.id === context.contractId);
    if (!target || store.activeWorkspaceNamespace !== context.namespace || store.workspaceReadBlocked ||
        store.workspaceTransitionLabel || JSON.stringify(editContractValues()) !== JSON.stringify(values)) {
      store.pushToast('合同、工作区或草稿已变化，请重新确认后保存', 'warn');
      return;
    }
    const current = contractEditSnapshot(target);
    if (dirty.some((field) => current[field] !== latest[field])) {
      store.pushToast('合同资料再次变化，请重新确认后保存', 'warn');
      return;
    }
    const patch: Parameters<typeof store.updateContract>[1] = {};
    if (dirty.includes('name')) patch.name = name;
    if (dirty.includes('code')) patch.code = values.code.trim() || target.code;
    if (dirty.includes('version')) patch.version = values.version.trim() || target.version;
    if (dirty.includes('vendor')) patch.vendor = values.vendor.trim();
    if (dirty.includes('direction')) patch.direction = values.direction;
    if (dirty.includes('projectId')) patch.projectId = values.projectId;
    if (dirty.includes('totalAmountStr')) patch.totalAmount = parsedTotal;
    if (dirty.includes('signDate')) patch.signDate = values.signDate.trim() || target.signDate;
    store.updateContract(target.id, patch);
    let saved = false;
    try { saved = await store.flushPendingPersistence(); } catch { /* retain the editable draft */ }
    if (!saved) {
      store.pushToast('合同保存失败，草稿已保留；请处理页面顶部的保存冲突', 'warn');
      return;
    }
    if (store.activeWorkspaceNamespace !== context.namespace || currentContract.value?.id !== target.id ||
        JSON.stringify(editContractValues()) !== JSON.stringify(values)) return;
    clearFormDraft(editContractDraftKey(target.id));
    hasRestoredEditDraft.value = false;
    editContractDraftNeedsReview.value = false;
    editContractModalOpen.value = false;
  };

  if (conflicts.length) {
    const details = conflicts.map((field) =>
      `${EDIT_CONTRACT_LABELS[field]}：当前「${latest[field] || '空'}」，草稿「${values[field] || '空'}」`
    ).join('；');
    store.openConfirmDialog({
      title: '合同资料已变化',
      message: `${details}。确认使用草稿中的修改吗？取消后可继续检查或还原当前值。`,
      confirmText: '使用草稿修改',
      danger: false,
      onConfirm: () => { void applyChanges(); },
    });
    return;
  }
  void applyChanges();
}

function confirmDeleteContract(ct: Contract): void {
  const contractId = ct.id;
  const linkedCount = store.workItems.filter((w) => w.contractId === contractId || w.contractRef?.contractId === contractId).length;
  const linkedWorklogs = store.worklogs.filter((log) => log.contractId === contractId).length;
  const linkedMilestones = store.milestones.filter((ms) => ms.contractId === contractId).length;
  store.openConfirmDialog({
    title: '确认删除合同',
    message: `确定要删除${ct.direction === 'payable' ? '付款' : '收款'}合同「${ct.name}」（${ct.code}）吗？${linkedCount > 0 ? ` ${linkedCount} 条需求/任务将保留，但合同关联会被清空。` : ''}${linkedWorklogs > 0 ? ` ${linkedWorklogs} 条工作记录将保留但清空合同归属。` : ''}${linkedMilestones > 0 ? ` ${linkedMilestones} 个里程碑将保留并转为项目级里程碑。` : ''} 删除后不可恢复。`,
    confirmText: '确认删除合同',
    danger: true,
    onConfirm: () => {
      clearFormDraft(editContractDraftKey(contractId));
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
        <div class="panel-title">
          <span>登记新合同（创建后可按实际约定自由新增任意收付款批次，不生成虚假节点）</span>
          <span v-if="hasRestoredCreateDraft" class="pill accent">已恢复草稿</span>
        </div>
        <div class="inline-row--header">
          <button
            v-if="isCreateFormDirty || hasRestoredCreateDraft"
            type="button"
            class="text-btn muted-text-btn"
            @click="discardCreateDraft"
          >
            清空草稿
          </button>
          <button type="button" class="text-btn" @click="requestCloseCreateForm">关闭</button>
        </div>
      </div>
      <div class="panel-body padded panel-stack">
        <div class="field-group">
          <label class="field-label">合同方向 *</label>
          <div class="inline-row--wide">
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
          <div class="form-end-actions">
            <button type="button" class="btn-secondary" @click="requestCloseCreateForm">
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
      <div class="panel-body padded empty-panel-body">
        <template v-if="store.scopedProject">
          <div class="empty-panel-title">
            「{{ store.scopedProject.name }}」暂未登记合同台账
          </div>
          <div class="empty-panel-desc">
            当前已按项目严格隔离，仅显示本项目名下合同。支持登记收款合同或付款合同，并按实际节点自由增删分期批次。
          </div>
          <button type="button" class="btn-primary" @click="openCreateFormForCurrentScope">
            <Plus :size="13" />
            <span>为当前项目登记合同</span>
          </button>
        </template>
        <template v-else>
          <div class="empty-panel-title">尚未登记任何合同台账</div>
          <div class="empty-panel-desc">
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
      <div class="panel-card contract-header-card">
        <div class="panel-head contract-header-head">
          <div class="contract-header-title-wrap">
            <span class="contract-header-name">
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
          <div class="contract-header-actions">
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
              class="btn-ghost danger-text-btn"
              @click="confirmDeleteContract(currentContract)"
            >
              <Trash2 :size="13" />
              <span>删除合同</span>
            </button>
          </div>
        </div>
      </div>

      <!-- Contract Detail Sub-Tabs -->
      <div class="contract-subtabs-bar">
        <div class="seg-group" role="tablist" aria-label="合同详情标签页切换">
          <button
            type="button"
            class="seg-btn"
            :class="{ active: contractDetailTab === 'all' }"
            @click="contractDetailTab = 'all'"
          >
            全部视图
          </button>
          <button
            type="button"
            class="seg-btn tabular"
            :class="{ active: contractDetailTab === 'modules' }"
            @click="contractDetailTab = 'modules'"
          >
            功能清单 ({{ (currentContract.modules ?? []).length }})
          </button>
          <button
            type="button"
            class="seg-btn tabular"
            :class="{ active: contractDetailTab === 'clauses' }"
            @click="contractDetailTab = 'clauses'"
          >
            合同条款 ({{ currentContract.clauses.length }})
          </button>
          <button
            type="button"
            class="seg-btn tabular"
            :class="{ active: contractDetailTab === 'payments' }"
            @click="contractDetailTab = 'payments'"
          >
            付款管理 ({{ currentContract.installments.length }})
          </button>
          <button
            type="button"
            class="seg-btn"
            :class="{ active: contractDetailTab === 'info' }"
            @click="contractDetailTab = 'info'"
          >
            合同信息与附件
          </button>
        </div>
      </div>

      <!-- 4-Card Signal Strip -->
      <section
        v-if="contractDetailTab === 'all' || contractDetailTab === 'payments' || contractDetailTab === 'info'"
        class="signal-strip"
      >
        <div class="signal-card">
          <div class="signal-top">
            <span>{{ isPayable ? '合同编号 / 供应商' : '合同编号 / 甲方' }}</span>
            <div class="inline-row--sm">
              <span class="pill" :class="isPayable ? 'warn' : 'ok'">
                {{ isPayable ? '付款' : '收款' }}
              </span>
              <span class="pill accent">{{ currentContract.version }}</span>
            </div>
          </div>
          <div class="signal-val mono signal-code-val">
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
            <span class="signal-unit">万元</span>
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
          <div class="signal-val" :class="{ 'is-positive': paidTotal > 0 }">
            ¥{{ (paidTotal / 10000).toFixed(2) }}
            <span class="signal-unit">万元</span>
          </div>
          <div class="signal-sub">
            {{ paidTotal > 0 ? '按已登记实付/实收流水汇总' : '暂无已登记实付/实收流水' }}
          </div>
        </div>

        <div class="signal-card">
          <div class="signal-top"><span>{{ isPayable ? '未付余额' : '未收余额' }}</span></div>
          <div class="signal-val">
            ¥{{ (Math.max(0, currentContract.totalAmount - paidTotal) / 10000).toFixed(2) }}
            <span class="signal-unit">万元</span>
          </div>
          <div class="signal-sub">待后续里程碑与实际流水核销</div>
        </div>
      </section>


      <!-- Contract Functional Modules Tree -->
      <KeepAlive :key="clausePanelContextKey">
        <ContractModulesTreePanel
          v-if="contractDetailTab === 'all' || contractDetailTab === 'modules'"
          :contract="currentContract"
        />
      </KeepAlive>

      <!-- Contract Execution Teams + Contract Main Attachments (2-Column Compact Panels) -->
      <div
        v-if="contractDetailTab === 'all' || contractDetailTab === 'info'"
        class="contract-two-col"
      >
        <!-- Multi-Team / Workgroup Panel -->
        <div class="panel-card two-col-panel">
          <div class="panel-head">
            <div class="panel-title">
              <Users :size="14" />
              <span>合同执行团队（支持运营团队、技术团队等多组协作）</span>
            </div>
            <span class="pill slate tabular">{{ currentContract.teams?.length ?? 0 }} 组</span>
          </div>
          <div class="panel-body padded panel-stack panel-stack--tight">
            <div
              v-if="(currentContract.teams?.length ?? 0) === 0"
              class="muted-hint"
            >
              暂未划分执行团队，可添加运营团队、技术团队等协作工作组，后续新增批次时可直接标记归属团队。
            </div>
            <div
              v-else
              class="team-chip-list"
            >
              <div
                v-for="team in currentContract.teams ?? []"
                :key="team.id"
                class="source-row team-chip-row"
              >
                <span class="pill violet">{{ team.name }}</span>
                <span
                  v-if="team.leadId"
                  class="team-lead-text"
                >
                  @{{ store.getPerson(team.leadId).name }}
                </span>
                <span
                  v-if="team.scope"
                  class="team-scope-text"
                >
                  {{ team.scope }}
                </span>
                <button
                  type="button"
                  class="row-icon-btn danger mini-row-icon"
                  title="移除该团队"
                  aria-label="移除该团队"
                  @click="confirmRemoveTeam(team)"
                >
                  <X :size="12" />
                </button>
              </div>
            </div>

            <form
              class="panel-inline-form"
              @submit.prevent="submitAddTeam"
            >
              <input
                v-model="newTeamName"
                type="text"
                class="mini-input team-name-input"
                placeholder="如：运营团队 / 技术团队"
                aria-label="团队名称"
              />
              <input
                v-model="newTeamScope"
                type="text"
                class="mini-input team-scope-input"
                placeholder="职责范围（可选）"
                aria-label="职责范围"
              />
              <select
                v-model="newTeamLeadId"
                class="mini-select team-lead-select"
                aria-label="团队负责人"
              >
                <option value="">负责人(可选)</option>
                <option v-for="person in store.activePeople" :key="person.id" :value="person.id">
                  {{ person.name }}
                </option>
              </select>
              <button
                type="submit"
                class="btn-secondary panel-form-btn"
                :disabled="!newTeamName.trim()"
              >
                <Plus :size="12" />
                <span>添加团队</span>
              </button>
            </form>
          </div>
        </div>

        <ContractAttachmentsPanel
          :contract="currentContract"
          v-model:category="contractAttCategory"
          v-model:draft="contractAttDraft"
          @select-files="handleSelectContractAttachments"
          @open-file="openLocalAttachment"
        />
      </div>

      <!-- Keep drafts while switching tabs; changing contract resets the panel. -->
      <KeepAlive :key="clausePanelContextKey">
        <ContractClausesPanel
          v-if="contractDetailTab === 'all' || contractDetailTab === 'clauses'"
          :contract="currentContract"
        />
      </KeepAlive>


      <!-- Payment Management Section -->
      <KeepAlive :key="clausePanelContextKey">
        <ContractInstallmentsPanel
          v-if="contractDetailTab === 'all' || contractDetailTab === 'payments'"
          :contract="currentContract"
          @open-file="openLocalAttachment"
        />
      </KeepAlive>
    </template>

    <!-- Edit Contract Base Info Modal -->
    <div
      v-if="editContractModalOpen && currentContract"
      class="modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="编辑合同基础信息"
      @keydown.esc.prevent="closeEditContractModal"
    >
      <form
        class="action-modal-card modal-md"
        @submit.prevent="submitEditContract"
      >
        <div class="modal-head">
          <div class="inline-row">
            <div class="modal-title">
              编辑合同基础信息
            </div>
            <span v-if="hasRestoredEditDraft" class="pill accent">已恢复未提交草稿</span>
          </div>
          <div class="inline-row--tight">
            <button
              v-if="isEditContractDirty || hasRestoredEditDraft"
              type="button"
              class="text-btn muted-text-btn"
              @click="restoreEditContractBaseline"
            >
              还原原值
            </button>
            <button
              type="button"
              class="icon-btn modal-close-btn"
              aria-label="关闭弹窗"
              @click="closeEditContractModal"
            >
              <X :size="14" />
            </button>
          </div>
        </div>

        <div class="field-group">
          <label class="field-label">合同方向</label>
          <div class="inline-row">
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

        <div class="form-footer-actions">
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

<style scoped>
/* ==========================================================================
   ContractsView Scoped Styles
   ========================================================================== */

/* Shared Micro-Layout Utilities */
.panel-stack {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.panel-stack--tight {
  gap: 9px;
}

.inline-row {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.inline-row--wide {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
}

.inline-row--header {
  display: inline-flex;
  align-items: center;
  gap: 10px;
}

.inline-row--tight {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}

.inline-row--sm {
  display: inline-flex;
  align-items: center;
  gap: 5px;
}

.inline-actions-end {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 8px;
}

.form-end-actions {
  display: flex;
  align-items: flex-end;
  justify-content: flex-end;
  gap: 8px;
}

.form-footer-actions {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
  padding-top: 4px;
}

.muted-text {
  color: var(--text-muted);
}

.muted-text-btn {
  color: var(--text-muted);
}

.danger-text-btn {
  color: var(--danger);
}

.muted-hint {
  font-size: 12px;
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

/* Empty State Panels */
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

.empty-panel-body--compact {
  padding: 26px 20px;
  gap: 8px;
}

.empty-panel-title {
  font-size: 14px;
  font-weight: 650;
  color: var(--text-primary);
}

.empty-panel-title--md {
  font-size: 13.5px;
}

.empty-panel-title--sm {
  font-size: 13px;
  font-weight: 600;
}

.empty-panel-desc {
  font-size: 12px;
  color: var(--text-muted);
  max-width: 480px;
  line-height: 1.5;
}

.empty-panel-desc--wide {
  max-width: 520px;
}

.empty-panel-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  margin-top: 4px;
}

/* Active Contract Header, Sub-Tabs & Signal Strip */
.contract-header-card {
  margin-bottom: 10px;
}

.contract-header-head {
  flex-wrap: wrap;
  gap: 8px;
}

.contract-header-title-wrap {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  min-width: 0;
}

.contract-header-name {
  font-size: 14.5px;
  font-weight: 680;
  color: var(--text-primary);
}

.contract-header-actions {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
}

.contract-subtabs-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  margin-bottom: 12px;
  flex-wrap: wrap;
}

.signal-code-val {
  font-size: 15px;
}

.signal-unit {
  font-size: 12px;
  font-weight: 500;
}

.signal-val.is-positive {
  color: var(--ok);
}

/* Two-Column Execution Teams & Main Attachments */
.contract-two-col {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 12px;
  margin-bottom: 14px;
}

@container main-canvas (max-width: 980px) {
  .contract-two-col {
    grid-template-columns: 1fr;
  }
}

@media (max-width: 980px) {
  .contract-two-col {
    grid-template-columns: 1fr;
  }
}

.two-col-panel {
  margin-bottom: 0;
}

.team-chip-list {
  display: flex;
  flex-wrap: wrap;
  gap: 7px;
}

.team-chip-row {
  padding: 5px 8px;
  gap: 7px;
  align-items: center;
}

.team-lead-text {
  font-size: 11px;
  color: var(--text-secondary);
}

.team-scope-text {
  font-size: 11.5px;
  color: var(--text-muted);
}

.team-name-input {
  flex: 1 1 150px;
  min-width: 140px;
  height: 28px;
  font-size: 12px;
}

.team-scope-input {
  flex: 1.4 1 160px;
  min-width: 140px;
  height: 28px;
  font-size: 12px;
}

.team-lead-select {
  flex: 0 1 144px;
  min-width: 128px;
  height: 28px;
  font-size: 12px;
}

/* Modals & Batch Import Wide Modal */
.modal-md {
  width: min(560px, 92vw);
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.modal-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.modal-title {
  font-size: 14px;
  font-weight: 680;
  color: var(--text-primary);
}

.modal-close-btn {
  width: 26px;
  height: 26px;
}

</style>
