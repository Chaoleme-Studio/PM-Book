<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue';
import {
  Check,
  ChevronDown,
  ChevronRight,
  Download,
  ExternalLink,
  FileSpreadsheet,
  FileText,
  FolderTree,
  Link2,
  Paperclip,
  Pencil,
  Plus,
  Receipt,
  Trash2,
  Upload,
  Users,
  X,
} from 'lucide-vue-next';
import { usePmBookStore, type AmbiguousModuleDraftCandidate } from '@/stores/pmbook';
import { workItemStatusLabel } from '@/utils/workItemDisplay';
import MentionEditor from '@/components/MentionEditor.vue';
import type {
  AttachmentCategory,
  BatchAttachment,
  CanonicalWorkItemType,
  Contract,
  ContractClause,
  ContractDirection,
  ContractModule,
  ContractScope,
  ContractTeam,
  PaymentInstallment,
  WorkItem,
} from '@/types/pmbook';
import {
  canSetParent,
  flattenHierarchyTree,
  parseContractModuleRows,
  parseContractModulesBatchText,
  resolveItemAttribution,
  type ParsedModuleDraft,
} from '@/utils/hierarchyRollup';
import { parseXlsxBufferToRows } from '@/utils/xlsxParser';
import { exportContractModulesXlsx } from '@/utils/contractModulesXlsx';
import {
  clearFormDraft,
  guardDirtyFormClose,
  loadFormDraft,
  saveFormDraft,
} from '@/utils/drafts';

const store = usePmBookStore();

const ATTACHMENT_CATEGORIES: AttachmentCategory[] = [
  '发票',
  '付款申请书',
  '银行回单',
  '验收证明',
  '合同扫描件',
  '其他材料',
];

type ContractDetailTab = 'all' | 'modules' | 'clauses' | 'payments' | 'info';

interface EditModuleSnapshot {
  code: string;
  name: string;
  parentId: string;
  scope: ContractScope;
  description: string;
}

interface ModuleWorkItemCounts {
  directReq: number;
  directTask: number;
  cumulativeReq: number;
  cumulativeTask: number;
}

const CREATE_CONTRACT_DRAFT_KEY = 'contract:create';

interface CreateContractDraft {
  direction: ContractDirection;
  projectId: string;
  name: string;
  code: string;
  vendor: string;
  totalAmount: string | number;
}

interface EditContractDraft {
  name: string;
  code: string;
  version: string;
  vendor: string;
  direction: ContractDirection;
  projectId: string;
  totalAmountStr: string;
  signDate: string;
}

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
const editContractBaseline = ref<EditContractDraft | null>(null);
const editContractName = ref('');
const editContractCode = ref('');
const editContractVersion = ref('');
const editContractVendor = ref('');
const editContractDirection = ref<ContractDirection>('receivable');
const editContractProjectId = ref('');
const editContractAmountStr = ref<string | number>('');
const editContractSignDate = ref('');

// Contract detail sub-tab state
const contractDetailTab = ref<ContractDetailTab>('all');

// Contract Functional Module Tree state
const collapsedModuleIds = ref<Set<string>>(new Set());
const expandedLinkedModuleIds = ref<Set<string>>(new Set());
const addingModuleParentId = ref<string | null | undefined>(undefined);
const newModCode = ref('');
const newModName = ref('');
const newModScope = ref<ContractScope>('in');
const newModDesc = ref('');
interface ModuleDraft { code: string; name: string; scope: ContractScope; description: string }
function moduleDraftKey(contractId: string, parentId: string | null): string {
  return `contract-module:${encodeURIComponent(contractId)}:${parentId ? encodeURIComponent(parentId) : 'root'}`;
}
function rememberModuleDraft(contractId: string): void {
  if (!contractId || addingModuleParentId.value === undefined) return;
  saveFormDraft(moduleDraftKey(contractId, addingModuleParentId.value), {
    code: newModCode.value, name: newModName.value, scope: newModScope.value, description: newModDesc.value,
  } satisfies ModuleDraft);
}

// Edit Module Modal state
const editModuleModalOpen = ref(false);
const editingModuleId = ref<string | null>(null);
const editModuleBaseline = ref<EditModuleSnapshot | null>(null);
const editModCode = ref('');
const editModName = ref('');
const editModParentId = ref<string>('');
const editModScope = ref<ContractScope>('in');
const editModDesc = ref('');

// Quick Create Work Item from Module state
const creatingWorkItemForModuleId = ref<string | null>(null);
const quickWorkItemType = ref<CanonicalWorkItemType>('需求');
const quickWorkItemTitle = ref('');
const quickWorkItemOwnerId = ref('U-ME');
const quickWorkItemDueDate = ref('');

// Batch Excel Import / Edit Modules Modal state
const batchModuleModalOpen = ref(false);
const batchModuleText = ref('');
let batchImportTextVersion = 0;
let batchFileReadToken = 0;
const batchImportMode = ref<'merge' | 'replace'>('merge');
const batchModuleBaselineText = ref('');
const batchImportBaselineMode = ref<'merge' | 'replace'>('merge');
const batchFileInputRef = ref<HTMLInputElement | null>(null);
const lastXlsxSource = ref<{ tsv: string; drafts: ParsedModuleDraft[] } | null>(null);
const ambiguousMappingItems = ref<AmbiguousModuleDraftCandidate[]>([]);
const selectedAmbiguousMap = ref<Record<number, string>>({});
const hasConfirmedReplaceInModal = ref(false);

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
    hasRestoredEditDraft.value = false;
    editContractBaseline.value = null;
    editingClauseIdx.value = null;
    editClauseNo.value = '';
    editClauseTitle.value = '';
    newClauseNo.value = '';
    newClauseTitle.value = '';
    collapsedModuleIds.value = new Set();
    expandedLinkedModuleIds.value = new Set();
    addingModuleParentId.value = undefined;
    editModuleModalOpen.value = false;
    editingModuleId.value = null;
    editModuleBaseline.value = null;
    creatingWorkItemForModuleId.value = null;
    batchModuleModalOpen.value = false;
    ambiguousMappingItems.value = [];
    selectedAmbiguousMap.value = {};
    hasConfirmedReplaceInModal.value = false;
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
    if (!editContractModalOpen.value || !ct) return;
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
      });
    } else {
      clearFormDraft(key);
    }
  }
);

function openEditContractModal(ct: Contract): void {
  const baseline: EditContractDraft = {
    name: ct.name,
    code: ct.code,
    version: ct.version,
    vendor: ct.vendor,
    direction: ct.direction ?? 'receivable',
    projectId: ct.projectId || '',
    totalAmountStr: String(ct.totalAmount ?? 0),
    signDate: ct.signDate || store.currentDate,
  };
  editContractBaseline.value = baseline;

  const saved = loadFormDraft<EditContractDraft>(editContractDraftKey(ct.id));
  const differsFromBaseline =
    saved &&
    (saved.name !== baseline.name ||
      saved.code !== baseline.code ||
      saved.version !== baseline.version ||
      saved.vendor !== baseline.vendor ||
      saved.direction !== baseline.direction ||
      saved.projectId !== baseline.projectId ||
      String(saved.totalAmountStr ?? '') !== baseline.totalAmountStr ||
      saved.signDate !== baseline.signDate);

  if (saved && differsFromBaseline) {
    editContractName.value = saved.name ?? baseline.name;
    editContractCode.value = saved.code ?? baseline.code;
    editContractVersion.value = saved.version ?? baseline.version;
    editContractVendor.value = saved.vendor ?? baseline.vendor;
    editContractDirection.value = saved.direction === 'payable' ? 'payable' : 'receivable';
    editContractProjectId.value = saved.projectId ?? baseline.projectId;
    editContractAmountStr.value = saved.totalAmountStr ?? baseline.totalAmountStr;
    editContractSignDate.value = saved.signDate ?? baseline.signDate;
    hasRestoredEditDraft.value = true;
  } else {
    editContractName.value = baseline.name;
    editContractCode.value = baseline.code;
    editContractVersion.value = baseline.version;
    editContractVendor.value = baseline.vendor;
    editContractDirection.value = baseline.direction;
    editContractProjectId.value = baseline.projectId;
    editContractAmountStr.value = baseline.totalAmountStr;
    editContractSignDate.value = baseline.signDate;
    hasRestoredEditDraft.value = false;
  }
  editContractModalOpen.value = true;
}

function restoreEditContractBaseline(): void {
  const ct = currentContract.value;
  const b = editContractBaseline.value;
  if (!ct || !b) return;
  clearFormDraft(editContractDraftKey(ct.id));
  editContractName.value = b.name;
  editContractCode.value = b.code;
  editContractVersion.value = b.version;
  editContractVendor.value = b.vendor;
  editContractDirection.value = b.direction;
  editContractProjectId.value = b.projectId;
  editContractAmountStr.value = b.totalAmountStr;
  editContractSignDate.value = b.signDate;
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
  clearFormDraft(editContractDraftKey(ct.id));
  hasRestoredEditDraft.value = false;
  editContractModalOpen.value = false;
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

// ---------------------------------------------------------------------------
// Contract Functional Module Tree (Multi-Level CRUD, Rollup, Excel I/O, Quick WorkItem)
// ---------------------------------------------------------------------------
const allFlattenedModules = computed(() => {
  const mods = currentContract.value?.modules ?? [];
  return flattenHierarchyTree(mods, (m) => m.name);
});

const flattenedModules = computed(() => {
  const mods = currentContract.value?.modules ?? [];
  return flattenHierarchyTree(mods, (m) => m.name, collapsedModuleIds.value);
});

const moduleScopeCounts = computed(() => {
  const mods = currentContract.value?.modules ?? [];
  let inCount = 0;
  let outCount = 0;
  for (const m of mods) {
    if (m.scope === 'out') outCount += 1;
    else inCount += 1;
  }
  return { inCount, outCount, total: mods.length };
});

const hasAnyParentModules = computed<boolean>(() =>
  allFlattenedModules.value.some((r) => r.hasChildren)
);

const allModulesCollapsed = computed<boolean>(() => {
  const parents = allFlattenedModules.value.filter((r) => r.hasChildren);
  if (parents.length === 0) return false;
  return parents.every((r) => collapsedModuleIds.value.has(r.node.id));
});

const contractRollupSummary = computed(() => {
  const ct = currentContract.value;
  if (!ct) return { totalHours: 0, unassignedToModuleHours: 0, assignedHours: 0 };
  const stat = store.workspaceRollup.byContractId.get(ct.id) ?? {
    totalHours: 0,
    unassignedToModuleHours: 0,
  };
  return {
    totalHours: stat.totalHours,
    unassignedToModuleHours: stat.unassignedToModuleHours,
    assignedHours: Math.max(0, stat.totalHours - stat.unassignedToModuleHours),
  };
});

const workItemsByModuleId = computed<Map<string, WorkItem[]>>(() => {
  const map = new Map<string, WorkItem[]>();
  const ct = currentContract.value;
  if (!ct) return map;
  const modIds = new Set((ct.modules ?? []).map((m) => m.id));
  const itemById = new Map(store.workItems.map((item) => [item.id, item]));
  for (const item of store.workItems) {
    const attr = resolveItemAttribution(item, itemById, store.contracts);
    if (attr.contractId === ct.id && modIds.has(attr.contractModuleId)) {
      const list = map.get(attr.contractModuleId) ?? [];
      list.push(item);
      map.set(attr.contractModuleId, list);
    }
  }
  return map;
});

const moduleWorkItemCountsById = computed<Map<string, ModuleWorkItemCounts>>(() => {
  const result = new Map<string, ModuleWorkItemCounts>();
  const ct = currentContract.value;
  const mods = ct?.modules ?? [];
  if (!ct || mods.length === 0) return result;

  const childrenMap = new Map<string, string[]>();
  for (const m of mods) {
    if (m.parentId) {
      const arr = childrenMap.get(m.parentId) ?? [];
      arr.push(m.id);
      childrenMap.set(m.parentId, arr);
    }
  }

  const computeCounts = (moduleId: string, visiting: Set<string>): ModuleWorkItemCounts => {
    const cached = result.get(moduleId);
    if (cached) return cached;
    if (visiting.has(moduleId)) {
      return { directReq: 0, directTask: 0, cumulativeReq: 0, cumulativeTask: 0 };
    }
    visiting.add(moduleId);

    const directItems = workItemsByModuleId.value.get(moduleId) ?? [];
    let directReq = 0;
    let directTask = 0;
    for (const item of directItems) {
      if (item.type === '需求') directReq += 1;
      else directTask += 1;
    }

    let cumulativeReq = directReq;
    let cumulativeTask = directTask;
    for (const childId of childrenMap.get(moduleId) ?? []) {
      const childCounts = computeCounts(childId, visiting);
      cumulativeReq += childCounts.cumulativeReq;
      cumulativeTask += childCounts.cumulativeTask;
    }

    visiting.delete(moduleId);
    const counts: ModuleWorkItemCounts = {
      directReq,
      directTask,
      cumulativeReq,
      cumulativeTask,
    };
    result.set(moduleId, counts);
    return counts;
  };

  for (const m of mods) {
    computeCounts(m.id, new Set<string>());
  }
  return result;
});

function getModuleWorkItemCounts(moduleId: string): ModuleWorkItemCounts {
  return (
    moduleWorkItemCountsById.value.get(moduleId) ?? {
      directReq: 0,
      directTask: 0,
      cumulativeReq: 0,
      cumulativeTask: 0,
    }
  );
}

function getModuleRollup(moduleId: string) {
  return (
    store.workspaceRollup.byModuleId.get(moduleId) ?? {
      directHours: 0,
      descendantHours: 0,
      cumulativeHours: 0,
      directLogCount: 0,
    }
  );
}

function toggleModuleCollapse(moduleId: string): void {
  const next = new Set(collapsedModuleIds.value);
  if (next.has(moduleId)) next.delete(moduleId);
  else next.add(moduleId);
  collapsedModuleIds.value = next;
}

function toggleCollapseAllModules(): void {
  if (allModulesCollapsed.value) {
    collapsedModuleIds.value = new Set();
  } else {
    collapsedModuleIds.value = new Set(
      allFlattenedModules.value.filter((r) => r.hasChildren).map((r) => r.node.id)
    );
  }
}

function toggleLinkedItemsDrawer(moduleId: string): void {
  const next = new Set(expandedLinkedModuleIds.value);
  if (next.has(moduleId)) next.delete(moduleId);
  else next.add(moduleId);
  expandedLinkedModuleIds.value = next;
}

function suggestNextModuleCode(parentId: string | null): string {
  const mods = currentContract.value?.modules ?? [];
  const usedCodes = new Set(mods.map((m) => m.code.trim()).filter(Boolean));
  const siblings = mods.filter((m) => (m.parentId ?? null) === parentId);
  let seq = siblings.length + 1;
  if (!parentId) {
    while (usedCodes.has(String(seq).padStart(2, '0'))) seq += 1;
    return String(seq).padStart(2, '0');
  }
  const parentMod = mods.find((m) => m.id === parentId);
  const baseCode = parentMod?.code?.trim();
  if (!baseCode) return '';
  while (usedCodes.has(`${baseCode}.${String(seq).padStart(2, '0')}`)) seq += 1;
  return `${baseCode}.${String(seq).padStart(2, '0')}`;
}

function startAddModule(parentId: string | null): void {
  const ct = currentContract.value;
  if (!ct || addingModuleParentId.value === parentId) return;
  rememberModuleDraft(ct.id);
  if (parentId && collapsedModuleIds.value.has(parentId)) {
    const next = new Set(collapsedModuleIds.value);
    next.delete(parentId);
    collapsedModuleIds.value = next;
  }
  const parentMod = parentId ? (ct.modules ?? []).find((m) => m.id === parentId) : undefined;
  addingModuleParentId.value = parentId;
  const saved = loadFormDraft<ModuleDraft>(moduleDraftKey(ct.id, parentId));
  newModCode.value = saved?.code ?? suggestNextModuleCode(parentId);
  newModName.value = saved?.name ?? '';
  newModScope.value = saved?.scope ?? parentMod?.scope ?? 'in';
  newModDesc.value = saved?.description ?? '';
  creatingWorkItemForModuleId.value = null;
  void nextTick(() => {
    const el = document.getElementById('new-mod-name-input') as HTMLInputElement | null;
    el?.focus();
  });
}

function cancelAddModule(): void {
  if (currentContract.value && addingModuleParentId.value !== undefined) {
    clearFormDraft(moduleDraftKey(currentContract.value.id, addingModuleParentId.value));
  }
  addingModuleParentId.value = undefined;
  newModCode.value = '';
  newModName.value = '';
  newModDesc.value = '';
}

function submitAddModule(): void {
  const ct = currentContract.value;
  const name = newModName.value.trim();
  if (!ct || !name || addingModuleParentId.value === undefined) return;
  const created = store.addContractModule(ct.id, {
    parentId: addingModuleParentId.value,
    code: newModCode.value.trim(),
    name,
    scope: newModScope.value,
    description: newModDesc.value.trim() || undefined,
  });
  if (created) {
    cancelAddModule();
  }
}

watch([newModCode, newModName, newModScope, newModDesc], () => {
  if (currentContract.value && addingModuleParentId.value !== undefined) rememberModuleDraft(currentContract.value.id);
}, { flush: 'sync' });

const editModuleParentOptions = computed(() => {
  const mods = currentContract.value?.modules ?? [];
  const editingId = editingModuleId.value;
  if (!editingId) return [];
  return allFlattenedModules.value.filter((row) => canSetParent(mods, editingId, row.node.id));
});

const isEditModuleDirty = computed<boolean>(() => {
  if (!editModuleModalOpen.value || !editModuleBaseline.value) return false;
  const b = editModuleBaseline.value;
  return (
    editModCode.value !== b.code ||
    editModName.value !== b.name ||
    editModParentId.value !== b.parentId ||
    editModScope.value !== b.scope ||
    editModDesc.value !== b.description
  );
});

function openEditModuleModal(mod: ContractModule): void {
  const baseline: EditModuleSnapshot = {
    code: mod.code,
    name: mod.name,
    parentId: mod.parentId ?? '',
    scope: mod.scope,
    description: mod.description ?? '',
  };
  editingModuleId.value = mod.id;
  editModuleBaseline.value = baseline;
  editModCode.value = baseline.code;
  editModName.value = baseline.name;
  editModParentId.value = baseline.parentId;
  editModScope.value = baseline.scope;
  editModDesc.value = baseline.description;
  editModuleModalOpen.value = true;
}

function closeEditModuleModal(): void {
  editModuleModalOpen.value = false;
  editingModuleId.value = null;
  editModuleBaseline.value = null;
}

function requestCloseEditModuleModal(): void {
  guardDirtyFormClose({
    isDirty: isEditModuleDirty.value,
    openConfirmDialog: store.openConfirmDialog,
    onDiscardAndClose: closeEditModuleModal,
    message: '当前功能模块编辑表单包含尚未保存的修改，确定放弃修改并关闭弹窗吗？',
  });
}

function submitEditModule(): void {
  const ct = currentContract.value;
  const modId = editingModuleId.value;
  if (!ct || !modId) return;
  const name = editModName.value.trim();
  if (!name) {
    store.pushToast('功能模块名称不能为空', 'warn');
    return;
  }
  const ok = store.updateContractModule(ct.id, modId, {
    code: editModCode.value.trim(),
    name,
    parentId: editModParentId.value || null,
    scope: editModScope.value,
    description: editModDesc.value.trim(),
  });
  if (ok) {
    closeEditModuleModal();
  }
}

function confirmDeleteModule(mod: ContractModule, childCount: number): void {
  const ct = currentContract.value;
  if (!ct) return;
  const contractId = ct.id;
  const linkedCount = (workItemsByModuleId.value.get(mod.id) ?? []).filter((item) => item.contractModuleId === mod.id).length;
  const linkedMilestones = store.milestones.filter((ms) => ms.contractId === contractId && ms.contractModuleId === mod.id).length;
  store.openConfirmDialog({
    title: '确认删除合同功能模块',
    message: `确定要删除功能模块「${mod.code ? `${mod.code} ` : ''}${mod.name}」吗？${childCount > 0 ? `该模块下含 ${childCount} 个直接子模块，删除后子模块将上提一级；` : ''}${linkedCount > 0 ? ` ${linkedCount} 条需求/任务将保留但清空模块归属。` : ''}${linkedMilestones > 0 ? ` ${linkedMilestones} 个里程碑将保留并转为合同整体节点。` : ''} 删除后不可恢复。`,
    confirmText: '确认删除模块',
    danger: true,
    onConfirm: () => {
      if (editingModuleId.value === mod.id) closeEditModuleModal();
      if (creatingWorkItemForModuleId.value === mod.id) creatingWorkItemForModuleId.value = null;
      if (addingModuleParentId.value === mod.id) cancelAddModule();
      store.deleteContractModule(contractId, mod.id);
    },
  });
}

function startQuickWorkItemForModule(mod: ContractModule, type: CanonicalWorkItemType): void {
  if (
    creatingWorkItemForModuleId.value === mod.id &&
    quickWorkItemType.value === type
  ) {
    creatingWorkItemForModuleId.value = null;
    return;
  }
  if (currentContract.value) rememberModuleDraft(currentContract.value.id);
  addingModuleParentId.value = undefined;
  creatingWorkItemForModuleId.value = mod.id;
  quickWorkItemType.value = type;
  quickWorkItemTitle.value = '';
  quickWorkItemOwnerId.value = 'U-ME';
  quickWorkItemDueDate.value = '';
  void nextTick(() => {
    const el = document.getElementById('quick-mod-wi-title') as HTMLInputElement | null;
    el?.focus();
  });
}

function submitQuickWorkItemForModule(mod: ContractModule): void {
  const ct = currentContract.value;
  const title = quickWorkItemTitle.value.trim();
  if (!ct || !title) return;
  const created = store.createWorkItem({
    title,
    type: quickWorkItemType.value,
    projectId: ct.projectId,
    attributionMode: 'custom',
    contractId: ct.id,
    contractModuleId: mod.id,
    ownerId: quickWorkItemOwnerId.value || undefined,
    dueDate: quickWorkItemDueDate.value || undefined,
    openInInspector: true,
  });
  if (created) {
    quickWorkItemTitle.value = '';
    creatingWorkItemForModuleId.value = null;
    const next = new Set(expandedLinkedModuleIds.value);
    next.add(mod.id);
    expandedLinkedModuleIds.value = next;
  }
}

function getLinkableItemsForModule(moduleId: string): { projectItems: WorkItem[]; otherItems: WorkItem[] } {
  const ct = currentContract.value;
  if (!ct) return { projectItems: [], otherItems: [] };
  const contractProjId = ct.projectId || '';
  const projectItems: WorkItem[] = [];
  const otherItems: WorkItem[] = [];
  for (const w of store.workItems) {
    if ((workItemsByModuleId.value.get(moduleId) ?? []).some((item) => item.id === w.id)) continue;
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
}

function formatModuleItemOption(item: WorkItem): string {
  const modSuffix = item.contractModuleId ? ' [已属其他模块]' : '';
  return `${item.id} · [${item.type}] ${item.title}${modSuffix}`;
}

function handleLinkExistingItemToModule(mod: ContractModule, event: Event): void {
  const ct = currentContract.value;
  const select = event.target as HTMLSelectElement | null;
  const itemId = select?.value ?? '';
  if (!ct || !itemId) return;
  store.updateWorkItem(itemId, {
    attributionMode: 'custom',
    contractId: ct.id,
    contractModuleId: mod.id,
  });
  store.pushToast(`已将事项 ${itemId} 关联至模块「${mod.name}」`, 'success');
  if (select) select.value = '';
}

function unlinkWorkItemFromModule(item: WorkItem): void {
  store.updateWorkItem(item.id, { attributionMode: 'unassigned', contractId: '', contractModuleId: '' });
  store.pushToast(`已取消事项 ${item.id} 的功能模块归属`, 'info');
}

function handleExportModulesCsv(): void {
  const ct = currentContract.value;
  if (!ct) return;
  const csvText = store.exportContractModulesCsvText(ct.id);
  const blob = new Blob([csvText], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  const safeName = ct.name.replace(/[<>:"/\\|?*]+/g, '_').trim() || ct.code || ct.id;
  a.href = url;
  a.download = `${safeName}-功能模块清单.csv`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
  store.pushToast(`已导出「${safeName}-功能模块清单.csv」（UTF-8 BOM，Excel 可直接打开）`, 'success');
}

const exportingModulesXlsx = ref(false);
async function handleExportModulesXlsx(): Promise<void> {
  const ct = currentContract.value;
  if (!ct || exportingModulesXlsx.value) return;
  exportingModulesXlsx.value = true;
  try {
    const blob = await exportContractModulesXlsx(ct.modules ?? []);
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    const safeName = ct.name.replace(/[<>:"/\\|?*]+/g, '_').trim() || ct.code || ct.id;
    link.href = url;
    link.download = `${safeName}-功能模块清单.xlsx`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    store.pushToast(`已导出「${safeName}-功能模块清单.xlsx」`, 'success');
  } catch (error) {
    store.pushToast(error instanceof Error ? `Excel 导出失败：${error.message}` : 'Excel 导出失败', 'error');
  } finally {
    exportingModulesXlsx.value = false;
  }
}

function buildCurrentModulesTsv(): string {
  const ct = currentContract.value;
  if (!ct || !(ct.modules?.length)) return '';
  const byId = new Map<string, ContractModule>();
  for (const m of ct.modules) byId.set(m.id, m);
  const flat = flattenHierarchyTree(ct.modules, (m) => m.name);
  const clean = (v?: string) => String(v ?? '').replace(/[\t\r\n]+/g, ' ').trim();
  const lines = ['模块编码\t模块名称\t上级模块编码\t合同范围\t说明'];
  for (const { node } of flat) {
    const parentCode = node.parentId ? byId.get(node.parentId)?.code ?? '' : '';
    const scopeText = node.scope === 'out' ? '合同外' : '合同内';
    lines.push(
      [clean(node.code), clean(node.name), clean(parentCode), scopeText, clean(node.description)].join('\t')
    );
  }
  return lines.join('\n');
}

const isBatchModuleDirty = computed<boolean>(() => {
  if (!batchModuleModalOpen.value) return false;
  return (
    batchModuleText.value !== batchModuleBaselineText.value ||
    batchImportMode.value !== batchImportBaselineMode.value
  );
});

function openBatchImportModal(): void {
  const initialText = buildCurrentModulesTsv();
  lastXlsxSource.value = null;
  ambiguousMappingItems.value = [];
  selectedAmbiguousMap.value = {};
  hasConfirmedReplaceInModal.value = false;
  batchModuleText.value = initialText;
  batchImportMode.value = 'merge';
  batchModuleBaselineText.value = initialText;
  batchImportBaselineMode.value = 'merge';
  batchModuleModalOpen.value = true;
}

watch([currentContract, batchModuleModalOpen], () => {
  batchFileReadToken += 1;
}, { flush: 'sync' });

watch(batchModuleText, () => {
  batchImportTextVersion += 1;
  hasConfirmedReplaceInModal.value = false;
  if (ambiguousMappingItems.value.length > 0) {
    ambiguousMappingItems.value = [];
    selectedAmbiguousMap.value = {};
  }
}, { flush: 'sync' });

function requestCloseBatchModuleModal(): void {
  guardDirtyFormClose({
    isDirty: isBatchModuleDirty.value,
    openConfirmDialog: store.openConfirmDialog,
    onDiscardAndClose: () => {
      ambiguousMappingItems.value = [];
      selectedAmbiguousMap.value = {};
      hasConfirmedReplaceInModal.value = false;
      batchModuleModalOpen.value = false;
    },
    message: '当前批量编辑文本框包含尚未导入提交的内容，确定放弃并关闭弹窗吗？',
  });
}

function prefillCurrentModulesTsv(): void {
  const tsv = buildCurrentModulesTsv();
  if (!tsv) {
    store.pushToast('当前合同暂无功能模块，可点击示例模板按钮参考格式', 'info');
    return;
  }
  lastXlsxSource.value = null;
  batchModuleText.value = tsv;
  store.pushToast('已预填当前合同功能模块清单（TSV 格式）', 'info');
}

function fillSampleHierarchyModulesTsv(): void {
  lastXlsxSource.value = null;
  batchModuleText.value = [
    '序号\t一级模块\t二级模块\t三级模块\t需求内容\t合同内外\t备注',
    '01.01.01\t核心业务平台\t统一认证与权限中心\t多租户组织架构同步\t"支持按部门树同步组织与岗位权限\n支持增量定时拉取"\t合同内\t一期重点',
    '01.01.02\t\t\tSSO 单点登录对接\t支持 OAuth2 / OIDC 协议免密登录\t合同内\t',
    '02.01\t个性化定制报表扩展\t领导驾驶舱定制大屏\t\t客户新增二开看板需求\t合同外\t另行评估工期',
  ].join('\n');
}

function fillSampleModulesTsv(): void {
  lastXlsxSource.value = null;
  batchModuleText.value = [
    '模块编码\t模块名称\t上级模块编码\t合同范围\t说明',
    '01\t核心业务平台\t\t合同内\t一期核心交付模块',
    '01.01\t统一认证与权限中心\t01\t合同内\tSSO 与 RBAC 权限',
    '01.01.01\t多租户组织架构同步\t01.01\t合同内\t三级叶子功能示例',
    '02\t个性化定制报表扩展\t\t合同外\t客户新增二开需求',
  ].join('\n');
}

function escapeTsvCell(val: string): string {
  const s = String(val ?? '');
  return /[\t\r\n"]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

function triggerBatchFilePicker(): void {
  batchFileInputRef.value?.click();
}

async function handleBatchFileSelected(event: Event): Promise<void> {
  const input = event.target as HTMLInputElement | null;
  const file = input?.files?.[0];
  if (input) input.value = '';
  const contract = currentContract.value;
  if (!file || !contract || !batchModuleModalOpen.value) return;
  const token = ++batchFileReadToken;
  const textVersion = batchImportTextVersion;
  const isCurrent = (): boolean =>
    batchModuleModalOpen.value && currentContract.value === contract &&
    batchFileReadToken === token && batchImportTextVersion === textVersion;
  try {
    const lowerName = file.name.toLowerCase();
    if (lowerName.endsWith('.xlsx')) {
      const buf = await file.arrayBuffer();
      if (!isCurrent()) return;
      const rows = await parseXlsxBufferToRows(buf);
      if (!isCurrent()) return;
      const tsv = rows.map((r) => r.map(escapeTsvCell).join('\t')).join('\n');
      const drafts = parseContractModuleRows(rows);
      lastXlsxSource.value = { tsv, drafts };
      batchModuleText.value = tsv;
      store.pushToast(
        `已解析 Excel「${file.name}」，识别到 ${drafts.length} 条功能模块`,
        drafts.length > 0 ? 'success' : 'warn'
      );
    } else {
      const text = await file.text();
      if (!isCurrent()) return;
      lastXlsxSource.value = null;
      batchModuleText.value = text.replace(/^\uFEFF/, '');
      const parsed = parseContractModulesBatchText(batchModuleText.value);
      store.pushToast(
        `已读取「${file.name}」，识别到 ${parsed.length} 条功能模块`,
        parsed.length > 0 ? 'success' : 'warn'
      );
    }
  } catch (err) {
    if (!isCurrent()) return;
    store.pushToast(
      err instanceof Error
        ? err.message
        : '读取文件失败，请确认文件为 .xlsx 工作簿或 UTF-8 编码的 CSV/TSV/TXT',
      'error'
    );
  }
}

const parsedBatchPreview = computed<ParsedModuleDraft[]>(() => {
  if (lastXlsxSource.value && batchModuleText.value === lastXlsxSource.value.tsv) {
    return lastXlsxSource.value.drafts;
  }
  return parseContractModulesBatchText(batchModuleText.value);
});

const ambiguousDuplicateTargetIds = computed<Set<string>>(() => {
  const counts = new Map<string, number>();
  for (const amb of ambiguousMappingItems.value) {
    const sel = selectedAmbiguousMap.value[amb.draftIndex];
    if (sel && sel !== '__NEW__') {
      counts.set(sel, (counts.get(sel) ?? 0) + 1);
    }
  }
  const dups = new Set<string>();
  for (const [id, c] of counts.entries()) {
    if (c > 1) dups.add(id);
  }
  return dups;
});

const canConfirmAmbiguousMapping = computed<boolean>(() => {
  if (ambiguousMappingItems.value.length === 0) return false;
  if (ambiguousDuplicateTargetIds.value.size > 0) return false;
  return ambiguousMappingItems.value.every((amb) => Boolean(selectedAmbiguousMap.value[amb.draftIndex]));
});

function executeBatchImport(
  contractId: string,
  drafts: ParsedModuleDraft[],
  rawText: string,
  mode: 'merge' | 'replace',
  explicitIdMap?: Record<number, string | null>
): void {
  const storeAny = store as unknown as {
    importContractModuleDrafts?: (
      targetContractId: string,
      moduleDrafts: ParsedModuleDraft[],
      importMode: 'merge' | 'replace',
      options?: { explicitIdMap?: Record<number, string | null> }
    ) =>
      | number
      | {
          imported: number;
          preserved?: number;
          unlinked?: number;
          ambiguous?: boolean;
          ambiguousItems?: AmbiguousModuleDraftCandidate[];
        };
  };
  const rawResult =
    typeof storeAny.importContractModuleDrafts === 'function'
      ? storeAny.importContractModuleDrafts(
          contractId,
          drafts,
          mode,
          explicitIdMap ? { explicitIdMap } : undefined
        )
      : store.importContractModulesBatch(contractId, rawText, mode);

  if (
    rawResult &&
    typeof rawResult === 'object' &&
    rawResult.ambiguous &&
    Array.isArray(rawResult.ambiguousItems) &&
    rawResult.ambiguousItems.length > 0
  ) {
    ambiguousMappingItems.value = rawResult.ambiguousItems;
    const nextMap: Record<number, string> = {};
    for (const item of rawResult.ambiguousItems) {
      nextMap[item.draftIndex] = selectedAmbiguousMap.value[item.draftIndex] || '__NEW__';
    }
    selectedAmbiguousMap.value = nextMap;
    return;
  }

  const importedCount = typeof rawResult === 'number' ? rawResult : (rawResult?.imported ?? 0);
  if (importedCount > 0) {
    ambiguousMappingItems.value = [];
    selectedAmbiguousMap.value = {};
    hasConfirmedReplaceInModal.value = false;
    batchModuleModalOpen.value = false;
  }
}

function runWithReplaceConfirmIfNeeded(ct: Contract, draftCount: number, proceed: () => void): void {
  if (batchImportMode.value === 'replace' && !hasConfirmedReplaceInModal.value) {
    const existingModIds = new Set((ct.modules ?? []).map((m) => m.id));
    const linkedItemCount = store.workItems.filter(
      (w) => w.contractModuleId && existingModIds.has(w.contractModuleId)
    ).length;
    const linkedWorklogCount = store.worklogs.filter(
      (wl) => wl.contractModuleId && existingModIds.has(wl.contractModuleId)
    ).length;
    const linkedMilestoneCount = store.milestones.filter(
      (ms) => ms.contractId === ct.id && ms.contractModuleId && existingModIds.has(ms.contractModuleId)
    ).length;
    const hasRollupHours = (ct.modules ?? []).some((m) => getModuleRollup(m.id).directHours > 0);

    if (existingModIds.size > 0 && (linkedItemCount > 0 || linkedWorklogCount > 0 || linkedMilestoneCount > 0 || hasRollupHours)) {
      store.openConfirmDialog({
        title: '确认覆盖重建合同功能模块',
        message: `当前合同已有 ${existingModIds.size} 个功能模块，并关联了 ${linkedItemCount} 条需求/任务、${linkedWorklogCount} 条工时记录、${linkedMilestoneCount} 个里程碑。覆盖重建将以本次 ${draftCount} 条导入清单为准：匹配的模块会保留原 ID 与关联；存在归属歧义时导入会被阻断；不在清单中的旧模块将被移除，关联记录保留但解除模块归属。确定继续覆盖重建吗？`,
        confirmText: '确认覆盖重建',
        danger: true,
        onConfirm: () => {
          hasConfirmedReplaceInModal.value = true;
          proceed();
        },
      });
      return;
    }
  }
  proceed();
}

function confirmAmbiguousMappingImport(): void {
  const ct = currentContract.value;
  if (!ct || !canConfirmAmbiguousMapping.value) return;
  const drafts = parsedBatchPreview.value;
  if (drafts.length === 0) return;
  const rawText = batchModuleText.value;
  const mode = batchImportMode.value;
  const explicitIdMap: Record<number, string | null> = {};
  for (const item of ambiguousMappingItems.value) {
    const sel = selectedAmbiguousMap.value[item.draftIndex];
    explicitIdMap[item.draftIndex] = !sel || sel === '__NEW__' ? null : sel;
  }
  runWithReplaceConfirmIfNeeded(ct, drafts.length, () =>
    executeBatchImport(ct.id, drafts, rawText, mode, explicitIdMap)
  );
}

function submitBatchImportModules(): void {
  const ct = currentContract.value;
  if (!ct) return;
  const drafts = parsedBatchPreview.value;
  const rawText = batchModuleText.value;
  const mode = batchImportMode.value;
  if (drafts.length === 0) {
    store.pushToast('未解析到有效的功能模块数据', 'warn');
    return;
  }

  runWithReplaceConfirmIfNeeded(ct, drafts.length, () =>
    executeBatchImport(ct.id, drafts, rawText, mode)
  );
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
        <div class="panel-title">
          <span>登记新合同（创建后可按实际约定自由新增任意收付款批次，不生成虚假节点）</span>
          <span v-if="hasRestoredCreateDraft" class="pill accent">已恢复草稿</span>
        </div>
        <div style="display: inline-flex; align-items: center; gap: 10px">
          <button
            v-if="isCreateFormDirty || hasRestoredCreateDraft"
            type="button"
            class="text-btn"
            style="color: var(--text-muted)"
            @click="discardCreateDraft"
          >
            清空草稿
          </button>
          <button type="button" class="text-btn" @click="requestCloseCreateForm">关闭</button>
        </div>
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
      <div class="panel-card" style="margin-bottom: 10px">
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

      <!-- Contract Detail Sub-Tabs -->
      <div
        style="display: flex; align-items: center; justify-content: space-between; gap: 10px; margin-bottom: 12px; flex-wrap: wrap"
      >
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

      <!-- Contract Functional Modules Tree (Unlimited Depth + Rollup + Excel I/O + Quick WorkItem) -->
      <div
        v-if="contractDetailTab === 'all' || contractDetailTab === 'modules'"
        class="panel-card"
        style="margin-bottom: 14px"
      >
        <div class="panel-head" style="flex-wrap: wrap; gap: 8px">
          <div class="panel-title" style="flex-wrap: wrap">
            <FolderTree :size="14" />
            <span>合同功能清单（多级功能模块树）</span>
            <span class="pill slate tabular">{{ moduleScopeCounts.total }} 项</span>
            <span v-if="moduleScopeCounts.inCount > 0" class="pill ok tabular">
              合同内 {{ moduleScopeCounts.inCount }}
            </span>
            <span v-if="moduleScopeCounts.outCount > 0" class="pill warn tabular">
              合同外 {{ moduleScopeCounts.outCount }}
            </span>
            <span
              v-if="contractRollupSummary.totalHours > 0"
              class="pill accent mono tabular"
              :title="`合同总工时 ${contractRollupSummary.totalHours.toFixed(1)}h（含未归属模块 ${contractRollupSummary.unassignedToModuleHours.toFixed(1)}h）`"
            >
              模块归集 {{ contractRollupSummary.assignedHours.toFixed(1) }}h ·
              {{ store.hoursToManDays(contractRollupSummary.assignedHours) }} 人天
            </span>
            <span
              v-if="contractRollupSummary.unassignedToModuleHours > 0"
              class="pill slate tabular"
            >
              未归属模块 {{ contractRollupSummary.unassignedToModuleHours.toFixed(1) }}h
            </span>
          </div>
          <div style="display: flex; align-items: center; gap: 6px; flex-wrap: wrap">
            <button
              v-if="hasAnyParentModules"
              type="button"
              class="btn-ghost"
              style="height: 27px; font-size: 11.5px; padding: 0 8px"
              @click="toggleCollapseAllModules"
            >
              {{ allModulesCollapsed ? '全部展开' : '全部折叠' }}
            </button>
            <button
              type="button"
              class="btn-secondary"
              style="height: 27px; font-size: 11.5px; padding: 0 9px"
              :disabled="moduleScopeCounts.total === 0 || exportingModulesXlsx"
              @click="handleExportModulesXlsx"
            >
              <FileSpreadsheet :size="12" />
              <span>{{ exportingModulesXlsx ? '正在导出...' : '导出 Excel (.xlsx)' }}</span>
            </button>
            <button
              type="button"
              class="btn-secondary"
              style="height: 27px; font-size: 11.5px; padding: 0 9px"
              :disabled="moduleScopeCounts.total === 0"
              @click="handleExportModulesCsv"
            >
              <Download :size="12" />
              <span>导出功能清单 (.csv)</span>
            </button>
            <button
              type="button"
              class="btn-secondary"
              style="height: 27px; font-size: 11.5px; padding: 0 9px"
              @click="openBatchImportModal"
            >
              <FileSpreadsheet :size="12" />
              <span>Excel 导入 / 批量编辑</span>
            </button>
            <button
              type="button"
              class="btn-primary"
              style="height: 27px; font-size: 11.5px; padding: 0 9px"
              @click="startAddModule(null)"
            >
              <Plus :size="12" />
              <span>新增一级模块</span>
            </button>
          </div>
        </div>

        <!-- Inline Add Root Module Bar -->
        <form
          v-if="addingModuleParentId === null"
          class="inline-add-bar"
          style="flex-wrap: wrap; gap: 6px"
          @submit.prevent="submitAddModule"
        >
          <span class="pill accent">新增一级模块</span>
          <input
            v-model="newModCode"
            type="text"
            class="mini-input mono"
            style="width: 92px; height: 27px; font-size: 11.5px"
            placeholder="编码 如 01"
            aria-label="模块编码"
          />
          <input
            id="new-mod-name-input"
            v-model="newModName"
            type="text"
            class="mini-input"
            style="flex: 1; min-width: 170px; height: 27px; font-size: 11.5px"
            placeholder="输入一级模块名称（必填）..."
            aria-label="一级模块名称"
            required
          />
          <select
            v-model="newModScope"
            class="mini-select"
            style="height: 27px; font-size: 11.5px"
            aria-label="合同范围"
          >
            <option value="in">合同内</option>
            <option value="out">合同外</option>
          </select>
          <input
            v-model="newModDesc"
            type="text"
            class="mini-input"
            style="flex: 1; min-width: 150px; height: 27px; font-size: 11.5px"
            placeholder="功能说明备注（可选）"
            aria-label="功能说明"
          />
          <button
            type="submit"
            class="btn-primary"
            style="height: 27px; font-size: 11.5px; padding: 0 10px"
            :disabled="!newModName.trim()"
          >
            <Check :size="12" />
            <span>添加</span>
          </button>
          <button
            type="button"
            class="btn-ghost"
            style="height: 27px; font-size: 11.5px; padding: 0 8px"
            @click="cancelAddModule"
          >
            取消
          </button>
        </form>

        <div
          v-if="flattenedModules.length === 0 && addingModuleParentId !== null"
          class="panel-body padded"
          style="padding: 26px 20px; text-align: center; display: flex; flex-direction: column; align-items: center; gap: 8px"
        >
          <div style="font-size: 13px; font-weight: 600; color: var(--text-primary)">
            当前合同暂未录入功能模块清单
          </div>
          <div style="font-size: 12px; color: var(--text-muted); max-width: 520px">
            支持任意多级功能拆解（一级 / 二级 / 三级…）、区分「合同内 / 合同外」、Excel 复制粘贴批量导入与导出，以及直接从模块快捷发起需求与任务并按树形实时汇总工时人天。
          </div>
          <div style="display: flex; align-items: center; gap: 8px; flex-wrap: wrap; margin-top: 4px">
            <button type="button" class="btn-primary" @click="startAddModule(null)">
              <Plus :size="13" />
              <span>新增一级模块</span>
            </button>
            <button type="button" class="btn-secondary" @click="openBatchImportModal">
              <FileSpreadsheet :size="13" />
              <span>从 Excel 批量粘贴导入</span>
            </button>
          </div>
        </div>

        <div v-else-if="flattenedModules.length > 0" class="dense-table-wrap">
          <table class="dense-table">
            <thead>
              <tr>
                <th class="cell-wrap">功能模块（编码 · 名称 · 说明）</th>
                <th>合同范围</th>
                <th>关联需求数 / 任务数</th>
                <th>实际投入工时</th>
                <th>实际投入人天</th>
                <th style="text-align: right">操作</th>
              </tr>
            </thead>
            <tbody>
              <template v-for="row in flattenedModules" :key="row.node.id">
                <tr
                  :class="{
                    selected:
                      addingModuleParentId === row.node.id ||
                      creatingWorkItemForModuleId === row.node.id,
                  }"
                  style="cursor: default"
                >
                  <!-- Column 1: Tree Indented Code + Name + Desc -->
                  <td class="cell-wrap">
                    <div
                      :style="{
                        paddingLeft: `${row.depth * 18}px`,
                        display: 'flex',
                        alignItems: 'center',
                        gap: '6px',
                      }"
                    >
                      <button
                        v-if="row.hasChildren"
                        type="button"
                        class="row-icon-btn"
                        style="width: 18px; height: 18px"
                        :title="collapsedModuleIds.has(row.node.id) ? '展开子模块' : '折叠子模块'"
                        :aria-label="collapsedModuleIds.has(row.node.id) ? '展开子模块' : '折叠子模块'"
                        @click.stop="toggleModuleCollapse(row.node.id)"
                      >
                        <ChevronRight v-if="collapsedModuleIds.has(row.node.id)" :size="13" />
                        <ChevronDown v-else :size="13" />
                      </button>
                      <span
                        v-else
                        style="display: inline-block; width: 18px; flex-shrink: 0"
                      />
                      <span
                        v-if="row.node.code"
                        class="pill slate pill-square mono"
                        style="font-size: 10.5px"
                      >
                        {{ row.node.code }}
                      </span>
                      <span style="font-weight: 600; color: var(--text-primary)">
                        {{ row.node.name }}
                      </span>
                      <span
                        v-if="row.hasChildren"
                        class="tabular"
                        style="font-size: 10.5px; color: var(--text-faint)"
                      >
                        ({{ row.childCount }} 子项)
                      </span>
                    </div>
                    <div
                      v-if="row.node.description"
                      :style="{
                        paddingLeft: `${row.depth * 18 + 24}px`,
                        fontSize: '11px',
                        color: 'var(--text-muted)',
                        marginTop: '2px',
                      }"
                    >
                      {{ row.node.description }}
                    </div>
                  </td>

                  <!-- Column 2: Contract Scope -->
                  <td>
                    <span class="pill" :class="row.node.scope === 'out' ? 'warn' : 'ok'">
                      {{ row.node.scope === 'out' ? '合同外' : '合同内' }}
                    </span>
                  </td>

                  <!-- Column 3: Linked Requirements & Tasks Count & Expand Toggle -->
                  <td>
                    <button
                      type="button"
                      class="btn-ghost"
                      style="height: auto; min-height: 24px; padding: 3px 7px; font-size: 11.5px; gap: 5px; flex-wrap: wrap; text-align: left"
                      :style="{
                        color:
                          getModuleWorkItemCounts(row.node.id).cumulativeReq +
                            getModuleWorkItemCounts(row.node.id).cumulativeTask >
                          0
                            ? 'var(--accent)'
                            : 'var(--text-muted)',
                      }"
                      @click="toggleLinkedItemsDrawer(row.node.id)"
                    >
                      <Link2 :size="11" style="flex-shrink: 0" />
                      <span
                        class="tabular"
                        style="display: inline-flex; flex-direction: column; align-items: flex-start; gap: 1px"
                      >
                        <span style="display: inline-flex; align-items: center; gap: 5px; flex-wrap: wrap">
                          <span
                            class="pill pill-square"
                            :class="getModuleWorkItemCounts(row.node.id).cumulativeReq > 0 ? 'accent' : 'slate'"
                            style="font-size: 10.5px; padding: 1px 5px"
                          >
                            需求 {{ getModuleWorkItemCounts(row.node.id).cumulativeReq }}
                          </span>
                          <span
                            class="pill pill-square"
                            :class="getModuleWorkItemCounts(row.node.id).cumulativeTask > 0 ? 'ok' : 'slate'"
                            style="font-size: 10.5px; padding: 1px 5px"
                          >
                            任务 {{ getModuleWorkItemCounts(row.node.id).cumulativeTask }}
                          </span>
                        </span>
                        <span
                          v-if="
                            row.hasChildren &&
                            (getModuleWorkItemCounts(row.node.id).cumulativeReq !==
                              getModuleWorkItemCounts(row.node.id).directReq ||
                              getModuleWorkItemCounts(row.node.id).cumulativeTask !==
                                getModuleWorkItemCounts(row.node.id).directTask)
                          "
                          style="font-size: 10px; color: var(--text-muted)"
                        >
                          本级 需求 {{ getModuleWorkItemCounts(row.node.id).directReq }} · 任务
                          {{ getModuleWorkItemCounts(row.node.id).directTask }}
                        </span>
                      </span>
                      <ChevronDown
                        v-if="expandedLinkedModuleIds.has(row.node.id)"
                        :size="11"
                        style="flex-shrink: 0"
                      />
                      <ChevronRight v-else :size="11" style="flex-shrink: 0" />
                    </button>
                  </td>

                  <!-- Column 4: Actual Logged Hours -->
                  <td>
                    <div class="mono tabular" style="font-size: 11.5px; line-height: 1.4">
                      <template
                        v-if="
                          row.hasChildren ||
                          getModuleRollup(row.node.id).cumulativeHours !==
                            getModuleRollup(row.node.id).directHours
                        "
                      >
                        <div style="font-weight: 600; color: var(--text-primary)">
                          含下级 {{ getModuleRollup(row.node.id).cumulativeHours.toFixed(1) }}h
                        </div>
                        <div style="font-size: 10.5px; color: var(--text-muted)">
                          本级 {{ getModuleRollup(row.node.id).directHours.toFixed(1) }}h
                        </div>
                      </template>
                      <template v-else>
                        <span
                          :style="{
                            fontWeight: getModuleRollup(row.node.id).directHours > 0 ? 600 : 400,
                            color:
                              getModuleRollup(row.node.id).directHours > 0
                                ? 'var(--text-primary)'
                                : 'var(--text-muted)',
                          }"
                        >
                          {{ getModuleRollup(row.node.id).directHours.toFixed(1) }}h
                        </span>
                      </template>
                    </div>
                  </td>

                  <!-- Column 5: Actual Man-Days -->
                  <td>
                    <div class="mono tabular" style="font-size: 11.5px; line-height: 1.4">
                      <template
                        v-if="
                          row.hasChildren ||
                          getModuleRollup(row.node.id).cumulativeHours !==
                            getModuleRollup(row.node.id).directHours
                        "
                      >
                        <div style="font-weight: 600; color: var(--text-primary)">
                          {{ store.hoursToManDays(getModuleRollup(row.node.id).cumulativeHours).toFixed(2) }} 人天
                        </div>
                        <div style="font-size: 10.5px; color: var(--text-muted)">
                          本级 {{ store.hoursToManDays(getModuleRollup(row.node.id).directHours).toFixed(2) }} 人天
                        </div>
                      </template>
                      <template v-else>
                        <span
                          :style="{
                            fontWeight: getModuleRollup(row.node.id).directHours > 0 ? 600 : 400,
                            color:
                              getModuleRollup(row.node.id).directHours > 0
                                ? 'var(--text-primary)'
                                : 'var(--text-muted)',
                          }"
                        >
                          {{ store.hoursToManDays(getModuleRollup(row.node.id).directHours).toFixed(2) }} 人天
                        </span>
                      </template>
                    </div>
                  </td>

                  <!-- Column 5: Actions -->
                  <td style="text-align: right">
                    <div
                      style="display: inline-flex; align-items: center; justify-content: flex-end; gap: 4px; flex-wrap: nowrap"
                    >
                      <button
                        type="button"
                        class="btn-secondary"
                        style="height: 23px; font-size: 11px; padding: 0 7px"
                        title="基于该功能模块快捷新建需求"
                        @click="startQuickWorkItemForModule(row.node, '需求')"
                      >
                        + 建需求
                      </button>
                      <button
                        type="button"
                        class="btn-secondary"
                        style="height: 23px; font-size: 11px; padding: 0 7px"
                        title="基于该功能模块快捷新建任务"
                        @click="startQuickWorkItemForModule(row.node, '任务')"
                      >
                        + 建任务
                      </button>
                      <button
                        type="button"
                        class="btn-ghost"
                        style="height: 23px; font-size: 11px; padding: 0 6px"
                        title="新增下级子模块"
                        @click="startAddModule(row.node.id)"
                      >
                        + 子模块
                      </button>
                      <button
                        type="button"
                        class="row-icon-btn"
                        title="编辑功能模块"
                        aria-label="编辑功能模块"
                        @click="openEditModuleModal(row.node)"
                      >
                        <Pencil :size="12" />
                      </button>
                      <button
                        type="button"
                        class="row-icon-btn danger"
                        title="删除功能模块"
                        aria-label="删除功能模块"
                        @click="confirmDeleteModule(row.node, row.childCount)"
                      >
                        <Trash2 :size="12" />
                      </button>
                    </div>
                  </td>
                </tr>

                <!-- Inline Add Child Module Row -->
                <tr v-if="addingModuleParentId === row.node.id" class="group-row">
                  <td colspan="6" style="padding: 8px 12px">
                    <form
                      :style="{
                        paddingLeft: `${(row.depth + 1) * 18}px`,
                        display: 'flex',
                        alignItems: 'center',
                        gap: '6px',
                        flexWrap: 'wrap',
                      }"
                      @submit.prevent="submitAddModule"
                    >
                      <span class="pill accent">
                        新增子模块 → {{ row.node.code ? `${row.node.code} ` : '' }}{{ row.node.name }}
                      </span>
                      <input
                        v-model="newModCode"
                        type="text"
                        class="mini-input mono"
                        style="width: 96px; height: 26px; font-size: 11.5px"
                        placeholder="子模块编码"
                        aria-label="子模块编码"
                      />
                      <input
                        id="new-mod-name-input"
                        v-model="newModName"
                        type="text"
                        class="mini-input"
                        style="flex: 1; min-width: 160px; height: 26px; font-size: 11.5px"
                        placeholder="输入子模块名称（必填）..."
                        aria-label="子模块名称"
                        required
                      />
                      <select
                        v-model="newModScope"
                        class="mini-select"
                        style="height: 26px; font-size: 11.5px"
                        aria-label="子模块合同范围"
                      >
                        <option value="in">合同内</option>
                        <option value="out">合同外</option>
                      </select>
                      <input
                        v-model="newModDesc"
                        type="text"
                        class="mini-input"
                        style="flex: 1; min-width: 140px; height: 26px; font-size: 11.5px"
                        placeholder="说明备注（可选）"
                        aria-label="子模块说明"
                      />
                      <button
                        type="submit"
                        class="btn-primary"
                        style="height: 26px; font-size: 11px; padding: 0 9px"
                        :disabled="!newModName.trim()"
                      >
                        <Check :size="11" />
                        <span>确认添加</span>
                      </button>
                      <button
                        type="button"
                        class="btn-ghost"
                        style="height: 26px; font-size: 11px; padding: 0 7px"
                        @click="cancelAddModule"
                      >
                        取消
                      </button>
                    </form>
                  </td>
                </tr>

                <!-- Inline Quick Create Requirement / Task Row -->
                <tr v-if="creatingWorkItemForModuleId === row.node.id" class="group-row">
                  <td colspan="6" style="padding: 8px 12px">
                    <form
                      :style="{
                        paddingLeft: `${(row.depth + 1) * 18}px`,
                        display: 'flex',
                        alignItems: 'center',
                        gap: '6px',
                        flexWrap: 'wrap',
                      }"
                      @submit.prevent="submitQuickWorkItemForModule(row.node)"
                    >
                      <div class="seg-group" role="group" aria-label="新建事项类型">
                        <button
                          type="button"
                          class="seg-btn"
                          :class="{ active: quickWorkItemType === '需求' }"
                          @click="quickWorkItemType = '需求'"
                        >
                          需求
                        </button>
                        <button
                          type="button"
                          class="seg-btn"
                          :class="{ active: quickWorkItemType === '任务' }"
                          @click="quickWorkItemType = '任务'"
                        >
                          任务
                        </button>
                      </div>
                      <span class="pill" :class="row.node.scope === 'out' ? 'warn' : 'ok'">
                        {{ row.node.scope === 'out' ? '合同外' : '合同内' }}
                      </span>
                      <span class="pill slate">
                        模块：{{ row.node.code ? `${row.node.code} ` : '' }}{{ row.node.name }}
                      </span>
                      <div style="flex: 1; min-width: 190px">
                        <MentionEditor
                          id="quick-mod-wi-title"
                          v-model="quickWorkItemTitle"
                          compact
                          rows="1"
                          class="mini-input"
                          @keydown.enter.exact.prevent="submitQuickWorkItemForModule(row.node)"
                          :placeholder="`输入${quickWorkItemType}标题，支持 @人员...`"
                          aria-label="事项标题"
                          required
                        />
                      </div>
                      <select
                        v-model="quickWorkItemOwnerId"
                        class="mini-select"
                        style="height: 26px; font-size: 11px; max-width: 120px"
                        aria-label="负责人"
                      >
                        <option
                          v-for="person in store.activePeople"
                          :key="person.id"
                          :value="person.id"
                        >
                          {{ person.name }}
                        </option>
                      </select>
                      <input
                        v-model="quickWorkItemDueDate"
                        type="date"
                        class="mini-input tabular"
                        style="height: 26px; font-size: 11px; width: 128px"
                        title="截止日期（可选）"
                        aria-label="截止日期"
                      />
                      <button
                        type="submit"
                        class="btn-primary"
                        style="height: 26px; font-size: 11px; padding: 0 9px"
                        :disabled="!quickWorkItemTitle.trim()"
                      >
                        <Check :size="11" />
                        <span>创建{{ quickWorkItemType }}</span>
                      </button>
                      <button
                        type="button"
                        class="btn-ghost"
                        style="height: 26px; font-size: 11px; padding: 0 7px"
                        @click="creatingWorkItemForModuleId = null"
                      >
                        取消
                      </button>
                    </form>
                  </td>
                </tr>

                <!-- Expanded Linked Work Items Drawer for This Module -->
                <tr v-if="expandedLinkedModuleIds.has(row.node.id)" class="group-row">
                  <td colspan="6" style="padding: 8px 12px">
                    <div
                      :style="{
                        paddingLeft: `${row.depth * 18 + 24}px`,
                        display: 'flex',
                        flexDirection: 'column',
                        gap: '7px',
                      }"
                    >
                      <div style="display: flex; align-items: center; gap: 6px; flex-wrap: wrap">
                        <span
                          v-if="(workItemsByModuleId.get(row.node.id) ?? []).length === 0"
                          style="font-size: 11.5px; color: var(--text-muted); font-weight: 400"
                        >
                          该功能模块暂未关联任何需求或任务，可直接从右侧「+ 建需求 / + 建任务」创建，或在下方选择已有事项关联：
                        </span>
                        <span
                          v-for="item in workItemsByModuleId.get(row.node.id) ?? []"
                          :key="item.id"
                          class="item-ref-tag"
                          style="gap: 5px; padding: 3px 7px; font-size: 11px"
                          :title="`点击打开 ${item.id} 详情`"
                          @click="store.openInspector('item', item.id)"
                        >
                          <span
                            class="pill"
                            :class="item.type === '需求' ? 'accent' : 'slate'"
                            style="padding: 0 5px; font-size: 10px"
                          >
                            {{ item.type }}
                          </span>
                          <span class="mono">{{ item.id }}</span>
                          <span>{{ item.title }}</span>
                          <span v-if="item.contractModuleId !== row.node.id" style="opacity: 0.75">· 继承上级</span>
                          <span style="opacity: 0.75">· {{ workItemStatusLabel(item) }}</span>
                          <span
                            v-if="(store.workspaceRollup.byItemId.get(item.id)?.cumulativeHours ?? 0) > 0"
                            class="mono tabular"
                            style="opacity: 0.85"
                          >
                            · {{ (store.workspaceRollup.byItemId.get(item.id)?.cumulativeHours ?? 0).toFixed(1) }}h
                          </span>
                          <button
                            v-if="item.contractModuleId === row.node.id"
                            type="button"
                            class="text-btn"
                            style="font-size: 12px; line-height: 1; padding: 0 2px; color: inherit; opacity: 0.8"
                            title="取消关联该模块"
                            aria-label="取消关联该模块"
                            @click.stop="unlinkWorkItemFromModule(item)"
                          >
                            ×
                          </button>
                        </span>
                      </div>

                      <div style="display: flex; align-items: center; gap: 8px; flex-wrap: wrap">
                        <select
                          class="mini-select"
                          style="height: 26px; font-size: 11px; max-width: 380px"
                          aria-label="关联已有需求或任务到该功能模块"
                          @change="handleLinkExistingItemToModule(row.node, $event)"
                        >
                          <option value="">+ 关联已有需求 / 任务到该模块...</option>
                          <optgroup
                            v-if="getLinkableItemsForModule(row.node.id).projectItems.length > 0"
                            label="本项目需求与任务"
                          >
                            <option
                              v-for="item in getLinkableItemsForModule(row.node.id).projectItems"
                              :key="item.id"
                              :value="item.id"
                            >
                              {{ formatModuleItemOption(item) }}
                            </option>
                          </optgroup>
                          <optgroup
                            v-if="getLinkableItemsForModule(row.node.id).otherItems.length > 0"
                            :label="
                              getLinkableItemsForModule(row.node.id).projectItems.length > 0
                                ? '其他项目事项'
                                : '全部可关联事项'
                            "
                          >
                            <option
                              v-for="item in getLinkableItemsForModule(row.node.id).otherItems"
                              :key="item.id"
                              :value="item.id"
                            >
                              {{ formatModuleItemOption(item) }}
                            </option>
                          </optgroup>
                        </select>
                      </div>
                    </div>
                  </td>
                </tr>
              </template>
            </tbody>
          </table>
        </div>
      </div>

      <!-- Contract Execution Teams + Contract Main Attachments (2-Column Compact Panels) -->
      <div
        v-if="contractDetailTab === 'all' || contractDetailTab === 'info'"
        class="settings-grid"
        style="margin-bottom: 14px"
      >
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
      <div
        v-if="contractDetailTab === 'all' || contractDetailTab === 'clauses'"
        class="panel-card"
      >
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

      <!-- Payment Management Section -->
      <template v-if="contractDetailTab === 'all' || contractDetailTab === 'payments'">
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
        class="action-modal-card"
        style="width: min(560px, 92vw); display: flex; flex-direction: column; gap: 12px"
        @submit.prevent="submitEditContract"
      >
        <div style="display: flex; align-items: center; justify-content: space-between; gap: 8px">
          <div style="display: flex; align-items: center; gap: 8px; flex-wrap: wrap">
            <div style="font-size: 14px; font-weight: 680; color: var(--text-primary)">
              编辑合同基础信息
            </div>
            <span v-if="hasRestoredEditDraft" class="pill accent">已恢复未提交草稿</span>
          </div>
          <div style="display: inline-flex; align-items: center; gap: 6px">
            <button
              v-if="isEditContractDirty || hasRestoredEditDraft"
              type="button"
              class="text-btn"
              style="color: var(--text-muted)"
              @click="restoreEditContractBaseline"
            >
              还原原值
            </button>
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

    <!-- Edit Contract Functional Module Modal -->
    <div
      v-if="editModuleModalOpen && currentContract && editingModuleId"
      class="modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="编辑合同功能模块"
      @keydown.esc.prevent="requestCloseEditModuleModal"
    >
      <form
        class="action-modal-card"
        style="width: min(540px, 92vw); display: flex; flex-direction: column; gap: 12px"
        @submit.prevent="submitEditModule"
      >
        <div style="display: flex; align-items: center; justify-content: space-between; gap: 8px">
          <div style="font-size: 14px; font-weight: 680; color: var(--text-primary)">
            编辑合同功能模块
          </div>
          <button
            type="button"
            class="icon-btn"
            style="width: 26px; height: 26px"
            aria-label="关闭弹窗"
            @click="requestCloseEditModuleModal"
          >
            <X :size="14" />
          </button>
        </div>

        <div class="form-grid-2">
          <div class="field-group">
            <label class="field-label" for="edit-mod-code">模块编码</label>
            <input
              id="edit-mod-code"
              v-model="editModCode"
              type="text"
              class="field-input mono"
              placeholder="如：01 / 01.01 / 01.01.01"
            />
          </div>
          <div class="field-group">
            <label class="field-label" for="edit-mod-name">模块名称 *</label>
            <input
              id="edit-mod-name"
              v-model="editModName"
              type="text"
              class="field-input"
              required
            />
          </div>
        </div>

        <div class="field-group">
          <label class="field-label" for="edit-mod-parent">上级功能模块（自动过滤自身及子孙防循环）</label>
          <select id="edit-mod-parent" v-model="editModParentId" class="field-select">
            <option value="">（无上级 · 作为一级模块）</option>
            <option
              v-for="opt in editModuleParentOptions"
              :key="opt.node.id"
              :value="opt.node.id"
            >
              {{ opt.depth > 0 ? `${'-- '.repeat(opt.depth - 1)}└ ` : '' }}{{ opt.node.code ? `${opt.node.code} ` : '' }}{{ opt.node.name }}
            </option>
          </select>
        </div>

        <div class="field-group">
          <label class="field-label">合同范围</label>
          <div style="display: flex; align-items: center; gap: 8px; flex-wrap: wrap">
            <div class="seg-group" role="group" aria-label="编辑功能模块合同范围">
              <button
                type="button"
                class="seg-btn"
                :class="{ active: editModScope === 'in' }"
                @click="editModScope = 'in'"
              >
                合同内
              </button>
              <button
                type="button"
                class="seg-btn"
                :class="{ active: editModScope === 'out' }"
                @click="editModScope = 'out'"
              >
                合同外
              </button>
            </div>
            <span class="pill" :class="editModScope === 'out' ? 'warn' : 'ok'">
              {{ editModScope === 'out' ? '合同外' : '合同内' }}
            </span>
          </div>
        </div>

        <div class="field-group">
          <label class="field-label" for="edit-mod-desc">说明备注</label>
          <textarea
            id="edit-mod-desc"
            v-model="editModDesc"
            class="field-textarea"
            rows="2"
            placeholder="补充描述功能范围、交付物边界或变更依据（可选）"
          />
        </div>

        <div style="display: flex; justify-content: flex-end; gap: 8px; padding-top: 4px">
          <button type="button" class="btn-secondary" @click="requestCloseEditModuleModal">
            取消
          </button>
          <button type="submit" class="btn-primary" :disabled="!editModName.trim()">
            <Check :size="13" />
            <span>保存模块</span>
          </button>
        </div>
      </form>
    </div>

    <!-- Excel Import & Batch Paste/Edit Contract Modules Modal -->
    <div
      v-if="batchModuleModalOpen && currentContract"
      class="modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="Excel 导入与批量编辑功能模块"
      @keydown.esc.prevent="requestCloseBatchModuleModal"
    >
      <form
        class="action-modal-card"
        style="width: min(760px, 94vw); display: flex; flex-direction: column; gap: 11px"
        @submit.prevent="submitBatchImportModules"
      >
        <div style="display: flex; align-items: center; justify-content: space-between; gap: 8px">
          <div style="display: flex; align-items: center; gap: 8px">
            <FileSpreadsheet :size="16" style="color: var(--accent)" />
            <span style="font-size: 14px; font-weight: 680; color: var(--text-primary)">
              Excel 导入与批量编辑功能模块
            </span>
          </div>
          <button
            type="button"
            class="icon-btn"
            style="width: 26px; height: 26px"
            aria-label="关闭弹窗"
            @click="requestCloseBatchModuleModal"
          >
            <X :size="14" />
          </button>
        </div>

        <div
          class="section-block"
          style="margin: 0; font-size: 11.5px; color: var(--text-secondary); line-height: 1.6"
        >
          <div>
            <strong>1. 现有合同功能清单 Excel 表：</strong>
            <code>序号 | 一级模块 | 二级模块 | 三级模块 | 需求内容/功能描述 | 合同内外 | 备注</code>
            <span style="color: var(--text-muted)">（支持合并单元格留空自动继承上级、支持描述内多行换行）</span>
          </div>
          <div style="margin-top: 2px">
            <strong>2. 编码层级表：</strong>
            <code>模块编码 | 模块名称 | 上级模块编码 | 合同范围 | 说明</code>
            <span style="color: var(--text-muted)">（可直接导入 <code>.xlsx</code> 或从 Excel/WPS 复制粘贴）</span>
          </div>
        </div>

        <div style="display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap">
          <div style="display: flex; align-items: center; gap: 6px; flex-wrap: wrap">
            <input
              ref="batchFileInputRef"
              type="file"
              accept=".xlsx,.csv,.tsv,.txt"
              style="display: none"
              @change="handleBatchFileSelected"
            />
            <button
              type="button"
              class="btn-secondary"
              style="height: 27px; font-size: 11.5px"
              @click="triggerBatchFilePicker"
            >
              <Upload :size="12" />
              <span>选择 Excel (.xlsx) / CSV 文件</span>
            </button>
            <button
              type="button"
              class="btn-secondary"
              style="height: 27px; font-size: 11.5px"
              @click="prefillCurrentModulesTsv"
            >
              预填当前模块清单 (TSV)
            </button>
            <button
              type="button"
              class="btn-ghost"
              style="height: 27px; font-size: 11.5px"
              @click="fillSampleHierarchyModulesTsv"
            >
              示例：多级功能清单
            </button>
            <button
              type="button"
              class="btn-ghost"
              style="height: 27px; font-size: 11.5px"
              @click="fillSampleModulesTsv"
            >
              示例：编码层级表
            </button>
          </div>
          <button
            v-if="batchModuleText.trim()"
            type="button"
            class="text-btn"
            style="color: var(--text-muted)"
            @click="batchModuleText = ''"
          >
            清空文本
          </button>
        </div>

        <div class="field-group">
          <textarea
            v-model="batchModuleText"
            class="field-textarea mono"
            rows="10"
            style="font-size: 12px; line-height: 1.5; resize: vertical"
            placeholder="可点击上方「选择 Excel (.xlsx) / CSV 文件」直接导入工作簿，或从 Excel 复制多行粘贴到此..."
            aria-label="批量功能模块文本"
          />
        </div>

        <div
          v-if="ambiguousMappingItems.length > 0"
          role="region"
          aria-label="数字编码模块映射确认"
          style="
            padding: 10px 12px;
            border-radius: var(--radius-sm);
            background: var(--warn-soft, var(--bg-surface-2));
            border: 1px solid var(--warn);
            display: flex;
            flex-direction: column;
            gap: 8px;
          "
        >
          <div style="font-size: 12px; font-weight: 650; color: var(--warn)">
            检测到纯数字编码同时发生多模块重排/删行与改名，请确认以下导入行对应的原模块归属：
          </div>
          <div class="dense-table-wrap" style="max-height: 200px; overflow-y: auto; background: var(--bg-surface)">
            <table class="dense-table">
              <thead>
                <tr>
                  <th>待导入模块（新清单）</th>
                  <th>映射至现有模块（保留原模块 ID 与事项/工时/里程碑关联）</th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="amb in ambiguousMappingItems" :key="amb.draftIndex">
                  <td class="cell-wrap">
                    <span class="pill slate pill-square mono" style="margin-right: 6px">
                      {{ amb.code }}
                    </span>
                    <span style="font-weight: 600; color: var(--text-primary)">
                      {{ amb.draftPath || amb.name }}
                    </span>
                  </td>
                  <td>
                    <select
                      v-model="selectedAmbiguousMap[amb.draftIndex]"
                      class="mini-select"
                      style="width: 100%; height: 27px; font-size: 11.5px"
                      :aria-label="`选择模块 ${amb.code} ${amb.name} 的映射归属`"
                    >
                      <option value="__NEW__">作为全新模块（分配新模块 ID）</option>
                      <option
                        v-for="cand in amb.candidateModules"
                        :key="cand.id"
                        :value="cand.id"
                      >
                        原模块 {{ cand.id }}：{{ cand.code ? `${cand.code} ` : '' }}{{ cand.path }}{{ cand.linked ? '（已关联事项/工时/里程碑）' : '' }}
                      </option>
                    </select>
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
          <div
            v-if="ambiguousDuplicateTargetIds.size > 0"
            style="font-size: 11.5px; color: var(--danger); font-weight: 550"
          >
            不能将多个导入模块映射到同一个原模块，请调整重复项后再确认。
          </div>
          <div style="display: flex; align-items: center; justify-content: flex-end; gap: 8px">
            <button
              type="button"
              class="btn-ghost"
              style="height: 27px; font-size: 11.5px"
              @click="ambiguousMappingItems = []; selectedAmbiguousMap = {}"
            >
              重新编辑文本
            </button>
            <button
              type="button"
              class="btn-primary"
              style="height: 27px; font-size: 11.5px"
              :disabled="!canConfirmAmbiguousMapping"
              @click="confirmAmbiguousMappingImport"
            >
              <Check :size="12" />
              <span>确认映射并导入</span>
            </button>
          </div>
        </div>

        <div
          style="
            padding: 8px 10px;
            border-radius: var(--radius-sm);
            background: var(--bg-surface-2);
            border: 1px solid var(--border-hairline);
            font-size: 11px;
            color: var(--text-secondary);
            line-height: 1.55;
          "
        >
          <div>
            <strong>增量合并：</strong>保留现有全部模块，仅新增或更新编码相同的模块；
          </div>
          <div>
            <strong>覆盖重建：</strong>以本次导入清单为准重建目录（<strong>编码或层级路径一致的模块会自动保留原有 ID 及已关联的需求、任务、工时与里程碑</strong>；不在本次清单中的旧模块将被移除并解除关联）。
          </div>
        </div>

        <div style="display: flex; align-items: center; justify-content: space-between; gap: 10px; flex-wrap: wrap">
          <div style="display: flex; align-items: center; gap: 8px; flex-wrap: wrap">
            <span class="field-label">导入模式：</span>
            <div class="seg-group" role="group" aria-label="选择导入模式">
              <button
                type="button"
                class="seg-btn"
                :class="{ active: batchImportMode === 'merge' }"
                @click="batchImportMode = 'merge'"
              >
                增量合并 (merge)
              </button>
              <button
                type="button"
                class="seg-btn"
                :class="{ active: batchImportMode === 'replace' }"
                @click="batchImportMode = 'replace'"
              >
                覆盖重建 (replace)
              </button>
            </div>
            <span
              class="pill"
              :class="parsedBatchPreview.length > 0 ? 'ok' : 'slate'"
            >
              已解析 {{ parsedBatchPreview.length }} 项
            </span>
          </div>

          <div style="display: flex; align-items: center; gap: 8px">
            <button
              type="button"
              class="btn-secondary"
              @click="requestCloseBatchModuleModal"
            >
              取消
            </button>
            <button
              type="submit"
              class="btn-primary"
              :disabled="parsedBatchPreview.length === 0"
            >
              <Check :size="13" />
              <span>
                {{ batchImportMode === 'replace' ? '确认覆盖导入' : '确认合并导入' }}
                ({{ parsedBatchPreview.length }})
              </span>
            </button>
          </div>
        </div>
      </form>
    </div>
  </div>
</template>
