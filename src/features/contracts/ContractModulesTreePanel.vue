<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue';
import {
  Check,
  ChevronDown,
  ChevronRight,
  Download,
  FileSpreadsheet,
  FolderTree,
  Link2,
  Pencil,
  Plus,
  Search,
  Trash2,
  Upload,
  X,
} from 'lucide-vue-next';
import SearchableSelect, { type SearchableSelectOption } from '@/components/SearchableSelect';
import { usePmBookStore, type AmbiguousModuleDraftCandidate } from '@/stores/pmbook';
import { workItemStatusLabel } from '@/utils/workItemDisplay';
import MentionEditor from '@/components/MentionEditor.vue';
import type {
  CanonicalWorkItemType,
  Contract,
  ContractModule,
  ContractScope,
  WorkItem,
} from '@/types/pmbook';
import {
  canSetParent,
  flattenHierarchyTree,
  parseContractModuleRows,
  parseContractModulesBatchText,
  resolveItemAttribution,
  type ParsedModuleDraft,
} from '@core/hierarchyRollup';
import { parseXlsxBufferToRows } from '@/utils/xlsxParser';
import { exportContractModulesXlsx } from '@/utils/contractModulesXlsx';
import {
  clearFormDraft,
  guardDirtyFormClose,
  loadFormDraft,
  saveFormDraft,
} from '@/utils/drafts';

const props = defineProps<{ contract: Contract }>();
const store = usePmBookStore();
const currentContract = computed(() => props.contract);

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

interface ModuleDraft {
  code: string;
  name: string;
  scope: ContractScope;
  description: string;
}

const collapsedModuleIds = ref<Set<string>>(new Set());
const expandedLinkedModuleIds = ref<Set<string>>(new Set());
const expandedDescModuleIds = ref<Set<string>>(new Set());
const moduleSearchQuery = ref('');
const drawerSearchByModule = ref<Record<string, string>>({});
const addingModuleParentId = ref<string | null | undefined>(undefined);
const newModCode = ref('');
const newModName = ref('');
const newModScope = ref<ContractScope>('in');
const newModDesc = ref('');

function moduleDraftKey(contractId: string, parentId: string | null): string {
  return `contract-module:${encodeURIComponent(contractId)}:${parentId ? encodeURIComponent(parentId) : 'root'}`;
}
function rememberModuleDraft(contractId: string): void {
  if (!contractId || addingModuleParentId.value === undefined) return;
  saveFormDraft(moduleDraftKey(contractId, addingModuleParentId.value), {
    code: newModCode.value,
    name: newModName.value,
    scope: newModScope.value,
    description: newModDesc.value,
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

watch(
  [() => props.contract.id, () => store.activeWorkspaceNamespace],
  () => {
    collapsedModuleIds.value = new Set();
    expandedLinkedModuleIds.value = new Set();
    expandedDescModuleIds.value = new Set();
    moduleSearchQuery.value = '';
    addingModuleParentId.value = undefined;
    creatingWorkItemForModuleId.value = null;
  }
);

watch(
  () => props.contract,
  () => {
    editModuleModalOpen.value = false;
    editingModuleId.value = null;
    editModuleBaseline.value = null;
    batchModuleModalOpen.value = false;
    ambiguousMappingItems.value = [];
    selectedAmbiguousMap.value = {};
    hasConfirmedReplaceInModal.value = false;
  }
);

const allFlattenedModules = computed(() => {
  const mods = currentContract.value.modules ?? [];
  return flattenHierarchyTree(mods, (m) => m.name);
});

const flattenedModules = computed(() => {
  const mods = currentContract.value.modules ?? [];
  const terms = moduleSearchQuery.value
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean);
  if (terms.length === 0) {
    return flattenHierarchyTree(mods, (m) => m.name, collapsedModuleIds.value);
  }
  const byId = new Map(mods.map((m) => [m.id, m]));
  const visibleIds = new Set<string>();
  for (const mod of mods) {
    const haystack = `${mod.code} ${mod.name} ${mod.description ?? ''}`.toLowerCase();
    if (!terms.every((t) => haystack.includes(t))) continue;
    let cursor: ContractModule | undefined = mod;
    while (cursor && !visibleIds.has(cursor.id)) {
      visibleIds.add(cursor.id);
      cursor = cursor.parentId ? byId.get(cursor.parentId) : undefined;
    }
  }
  return allFlattenedModules.value.filter((row) => visibleIds.has(row.node.id));
});

const moduleScopeCounts = computed(() => {
  const mods = currentContract.value.modules ?? [];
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
  const mods = ct.modules ?? [];
  if (mods.length === 0) return result;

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

function toggleModuleDesc(moduleId: string): void {
  const next = new Set(expandedDescModuleIds.value);
  if (next.has(moduleId)) next.delete(moduleId);
  else next.add(moduleId);
  expandedDescModuleIds.value = next;
}

interface ParsedModuleDescription {
  seq: string;
  completion: string;
  workload: string;
  body: string;
  collapsible: boolean;
}

/** Extracts leading metadata tags (seq, completion status, workload) from module descriptions. */
function parseModuleDescription(description?: string): ParsedModuleDescription {
  let rest = (description ?? '').trim();
  let seq = '';
  let completion = '';
  let workload = '';

  const seqMatch = /^\[序号\s+([^\]]+)\]\s*/.exec(rest);
  if (seqMatch) {
    seq = `#${seqMatch[1].trim()}`;
    rest = rest.slice(seqMatch[0].length);
  }
  const doneMatch = /^\[完成情况:\s*([^\]]+)\]\s*/.exec(rest);
  if (doneMatch) {
    completion = doneMatch[1].trim();
    rest = rest.slice(doneMatch[0].length);
  }
  const daysMatch = /^\[评估工作量:\s*([^\]]+)\]\s*/.exec(rest);
  if (daysMatch) {
    workload = daysMatch[1].trim();
    rest = rest.slice(daysMatch[0].length);
  }

  return {
    seq,
    completion,
    workload,
    body: rest,
    collapsible: rest.length > 72 || rest.includes('\n'),
  };
}

const parsedDescByModuleId = computed<Map<string, ParsedModuleDescription>>(() => {
  const map = new Map<string, ParsedModuleDescription>();
  for (const mod of currentContract.value.modules ?? []) {
    if (mod.description) map.set(mod.id, parseModuleDescription(mod.description));
  }
  return map;
});

function suggestNextModuleCode(parentId: string | null): string {
  const mods = currentContract.value.modules ?? [];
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
  if (addingModuleParentId.value === parentId) return;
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
  if (addingModuleParentId.value !== undefined) {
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
  if (!name || addingModuleParentId.value === undefined) return;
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

watch(
  [newModCode, newModName, newModScope, newModDesc],
  () => {
    if (addingModuleParentId.value !== undefined) {
      rememberModuleDraft(currentContract.value.id);
    }
  },
  { flush: 'sync' }
);

const editModuleParentOptions = computed(() => {
  const mods = currentContract.value.modules ?? [];
  const editingId = editingModuleId.value;
  if (!editingId) return [];
  return allFlattenedModules.value.filter((row) => canSetParent(mods, editingId, row.node.id));
});

const editModuleParentSelectOptions = computed<SearchableSelectOption[]>(() =>
  editModuleParentOptions.value.map((opt) => ({
    value: opt.node.id,
    label: `${opt.depth > 0 ? `${'-- '.repeat(opt.depth - 1)}└ ` : ''}${opt.node.code ? `${opt.node.code} ` : ''}${opt.node.name}`,
    keywords: `${opt.node.code} ${opt.node.name} ${opt.node.description ?? ''}`,
  }))
);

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
  if (!modId) return;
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
  const contractId = currentContract.value.id;
  const linkedCount = (workItemsByModuleId.value.get(mod.id) ?? []).filter(
    (item) => item.contractModuleId === mod.id
  ).length;
  const linkedMilestones = store.milestones.filter(
    (ms) => ms.contractId === contractId && ms.contractModuleId === mod.id
  ).length;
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
  if (creatingWorkItemForModuleId.value === mod.id && quickWorkItemType.value === type) {
    creatingWorkItemForModuleId.value = null;
    return;
  }
  rememberModuleDraft(currentContract.value.id);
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
  if (!title) return;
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

function getLinkableItemsForModule(moduleId: string): {
  projectItems: WorkItem[];
  otherItems: WorkItem[];
} {
  const contractProjId = currentContract.value.projectId || '';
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

function getFilteredLinkableItemsForModule(moduleId: string): {
  sections: Array<{ label: string; items: WorkItem[] }>;
  totalCount: number;
  truncatedCount: number;
} {
  const { projectItems, otherItems } = getLinkableItemsForModule(moduleId);
  const terms = (drawerSearchByModule.value[moduleId] ?? '')
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean);
  const matches = (item: WorkItem): boolean => {
    if (terms.length === 0) return true;
    const projName = store.getProject(item.projectId)?.name ?? '';
    const hay = `${item.id} ${item.title} ${item.type} ${item.status} ${projName}`.toLowerCase();
    return terms.every((t) => hay.includes(t));
  };
  const filteredProj = projectItems.filter(matches);
  const filteredOther = otherItems.filter(matches);
  const totalCount = filteredProj.length + filteredOther.length;
  const cap = 100;
  let remaining = cap;
  const sections: Array<{ label: string; items: WorkItem[] }> = [];
  if (filteredProj.length > 0 && remaining > 0) {
    const slice = filteredProj.slice(0, remaining);
    remaining -= slice.length;
    sections.push({ label: '本项目需求与任务', items: slice });
  }
  if (filteredOther.length > 0 && remaining > 0) {
    const slice = filteredOther.slice(0, remaining);
    sections.push({
      label: filteredProj.length > 0 ? '其他项目事项' : '全部可关联事项',
      items: slice,
    });
  }
  const shownCount = sections.reduce((sum, sec) => sum + sec.items.length, 0);
  return { sections, totalCount, truncatedCount: Math.max(0, totalCount - shownCount) };
}

function linkExistingWorkItemToModule(mod: ContractModule, itemId: string): void {
  const ct = currentContract.value;
  if (!itemId) return;
  store.updateWorkItem(itemId, {
    attributionMode: 'custom',
    contractId: ct.id,
    contractModuleId: mod.id,
  });
  store.pushToast(`已将事项 ${itemId} 关联至模块「${mod.name}」`, 'success');
}

function unlinkWorkItemFromModule(item: WorkItem): void {
  store.updateWorkItem(item.id, {
    attributionMode: 'unassigned',
    contractId: '',
    contractModuleId: '',
  });
  store.pushToast(`已取消事项 ${item.id} 的功能模块归属`, 'info');
}

function handleExportModulesCsv(): void {
  const ct = currentContract.value;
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
  if (exportingModulesXlsx.value) return;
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
    store.pushToast(
      error instanceof Error ? `Excel 导出失败：${error.message}` : 'Excel 导出失败',
      'error'
    );
  } finally {
    exportingModulesXlsx.value = false;
  }
}

function buildCurrentModulesTsv(): string {
  const ct = currentContract.value;
  if (!ct.modules?.length) return '';
  const byId = new Map<string, ContractModule>();
  for (const m of ct.modules) byId.set(m.id, m);
  const flat = flattenHierarchyTree(ct.modules, (m) => m.name);
  const clean = (v?: string) => String(v ?? '').replace(/[\t\r\n]+/g, ' ').trim();
  const lines = ['模块编码\t模块名称\t上级模块编码\t合同范围\t说明'];
  for (const { node } of flat) {
    const parentCode = node.parentId ? (byId.get(node.parentId)?.code ?? '') : '';
    const scopeText = node.scope === 'out' ? '合同外' : '合同内';
    lines.push(
      [clean(node.code), clean(node.name), clean(parentCode), scopeText, clean(node.description)].join(
        '\t'
      )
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

watch(
  [() => props.contract, batchModuleModalOpen],
  () => {
    batchFileReadToken += 1;
  },
  { flush: 'sync' }
);

watch(
  batchModuleText,
  () => {
    batchImportTextVersion += 1;
    hasConfirmedReplaceInModal.value = false;
    if (ambiguousMappingItems.value.length > 0) {
      ambiguousMappingItems.value = [];
      selectedAmbiguousMap.value = {};
    }
  },
  { flush: 'sync' }
);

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
  if (!file || !batchModuleModalOpen.value) return;
  const token = ++batchFileReadToken;
  const textVersion = batchImportTextVersion;
  const isCurrent = (): boolean =>
    batchModuleModalOpen.value &&
    props.contract === contract &&
    batchFileReadToken === token &&
    batchImportTextVersion === textVersion;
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

function runWithReplaceConfirmIfNeeded(
  ct: Contract,
  draftCount: number,
  proceed: () => void
): void {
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

    if (
      existingModIds.size > 0 &&
      (linkedItemCount > 0 || linkedWorklogCount > 0 || linkedMilestoneCount > 0 || hasRollupHours)
    ) {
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
  if (!canConfirmAmbiguousMapping.value) return;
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
</script>

<template>
  <div>
    <!-- Contract Functional Modules Tree (Unlimited Depth + Rollup + Excel I/O + Quick WorkItem) -->
    <div class="panel-card module-panel-card">
      <div class="panel-head module-panel-head">
        <div class="panel-title module-panel-title">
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
        <div class="module-toolbar">
          <div v-if="moduleScopeCounts.total > 0" class="module-search-wrap">
            <Search :size="12" class="module-search-icon" />
            <input
              v-model="moduleSearchQuery"
              type="text"
              class="mini-input module-search-input"
              placeholder="筛选模块编码 / 名称 / 说明..."
              aria-label="筛选合同功能模块"
            />
            <button
              v-if="moduleSearchQuery"
              type="button"
              class="module-search-clear"
              aria-label="清空模块搜索"
              @click="moduleSearchQuery = ''"
            >
              <X :size="11" />
            </button>
          </div>
          <button
            v-if="hasAnyParentModules && !moduleSearchQuery.trim()"
            type="button"
            class="btn-ghost ctrl-sm"
            @click="toggleCollapseAllModules"
          >
            {{ allModulesCollapsed ? '全部展开' : '全部折叠' }}
          </button>
          <button
            type="button"
            class="btn-secondary ctrl-sm"
            :disabled="moduleScopeCounts.total === 0 || exportingModulesXlsx"
            @click="handleExportModulesXlsx"
          >
            <FileSpreadsheet :size="12" />
            <span>{{ exportingModulesXlsx ? '正在导出...' : '导出 Excel (.xlsx)' }}</span>
          </button>
          <button
            type="button"
            class="btn-secondary ctrl-sm"
            :disabled="moduleScopeCounts.total === 0"
            @click="handleExportModulesCsv"
          >
            <Download :size="12" />
            <span>导出功能清单 (.csv)</span>
          </button>
          <button
            type="button"
            class="btn-secondary ctrl-sm"
            @click="openBatchImportModal"
          >
            <FileSpreadsheet :size="12" />
            <span>Excel 导入 / 批量编辑</span>
          </button>
          <button
            type="button"
            class="btn-primary ctrl-sm"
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
        class="inline-add-bar module-add-bar"
        @submit.prevent="submitAddModule"
      >
        <span class="pill accent">新增一级模块</span>
        <input
          v-model="newModCode"
          type="text"
          class="mini-input mono module-code-input"
          placeholder="编码 如 01"
          aria-label="模块编码"
        />
        <input
          id="new-mod-name-input"
          v-model="newModName"
          type="text"
          class="mini-input module-name-input"
          placeholder="输入一级模块名称（必填）..."
          aria-label="一级模块名称"
          required
        />
        <select
          v-model="newModScope"
          class="mini-select module-scope-select"
          aria-label="合同范围"
        >
          <option value="in">合同内</option>
          <option value="out">合同外</option>
        </select>
        <input
          v-model="newModDesc"
          type="text"
          class="mini-input module-desc-input"
          placeholder="功能说明备注（可选）"
          aria-label="功能说明"
        />
        <button
          type="submit"
          class="btn-primary module-bar-btn"
          :disabled="!newModName.trim()"
        >
          <Check :size="12" />
          <span>添加</span>
        </button>
        <button
          type="button"
          class="btn-ghost module-bar-btn"
          @click="cancelAddModule"
        >
          取消
        </button>
      </form>

      <div
        v-if="moduleScopeCounts.total === 0 && addingModuleParentId !== null"
        class="panel-body padded empty-panel-body empty-panel-body--compact"
      >
        <div class="empty-panel-title empty-panel-title--sm">
          当前合同暂未录入功能模块清单
        </div>
        <div class="empty-panel-desc empty-panel-desc--wide">
          支持任意多级功能拆解（一级 / 二级 / 三级…）、区分「合同内 / 合同外」、Excel 复制粘贴批量导入与导出，以及直接从模块快捷发起需求与任务并按树形实时汇总工时人天。
        </div>
        <div class="empty-panel-actions">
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

      <div
        v-else-if="flattenedModules.length === 0 && addingModuleParentId !== null"
        class="panel-body padded empty-panel-body empty-panel-body--compact"
      >
        <div class="empty-panel-title empty-panel-title--sm">
          没有匹配「{{ moduleSearchQuery }}」的功能模块
        </div>
        <div class="empty-panel-actions">
          <button type="button" class="btn-secondary" @click="moduleSearchQuery = ''">
            清空模块搜索
          </button>
        </div>
      </div>

      <div v-else-if="flattenedModules.length > 0" class="dense-table-wrap">
        <table class="dense-table module-tree-table">
          <colgroup>
            <col class="module-col-name" />
            <col class="module-col-scope" />
            <col class="module-col-links" />
            <col class="module-col-hours" />
            <col class="module-col-days" />
            <col class="module-col-actions" />
          </colgroup>
          <thead>
            <tr>
              <th class="cell-wrap">功能模块（编码 · 名称 · 说明）</th>
              <th>合同范围</th>
              <th>关联需求数 / 任务数</th>
              <th>实际投入工时</th>
              <th>实际投入人天</th>
              <th class="module-actions-th">操作</th>
            </tr>
          </thead>
          <tbody>
            <template v-for="row in flattenedModules" :key="row.node.id">
              <tr
                class="module-row"
                :class="{
                  selected:
                    addingModuleParentId === row.node.id ||
                    creatingWorkItemForModuleId === row.node.id,
                }"
              >
                <!-- Column 1: Tree Indented Code + Name + Desc -->
                <td class="cell-wrap">
                  <div
                    class="module-tree-cell"
                    :style="{ paddingLeft: `${row.depth * 18}px` }"
                  >
                    <button
                      v-if="row.hasChildren"
                      type="button"
                      class="row-icon-btn module-collapse-btn"
                      :title="collapsedModuleIds.has(row.node.id) ? '展开子模块' : '折叠子模块'"
                      :aria-label="collapsedModuleIds.has(row.node.id) ? '展开子模块' : '折叠子模块'"
                      @click.stop="toggleModuleCollapse(row.node.id)"
                    >
                      <ChevronRight v-if="collapsedModuleIds.has(row.node.id)" :size="13" />
                      <ChevronDown v-else :size="13" />
                    </button>
                    <span
                      v-else
                      class="module-collapse-spacer"
                    />
                    <span
                      v-if="row.node.code"
                      class="pill slate pill-square mono module-code-pill"
                    >
                      {{ row.node.code }}
                    </span>
                    <span class="module-node-name">
                      {{ row.node.name }}
                    </span>
                    <span
                      v-if="row.hasChildren"
                      class="tabular module-child-count"
                    >
                      ({{ row.childCount }} 子项)
                    </span>
                  </div>
                  <div
                    v-if="parsedDescByModuleId.get(row.node.id)"
                    class="module-tree-desc-wrap"
                    :style="{ paddingLeft: `${row.depth * 18 + 24}px` }"
                  >
                    <div
                      class="module-tree-desc"
                      :class="{ expanded: expandedDescModuleIds.has(row.node.id) }"
                    >
                      <span
                        v-if="
                          parsedDescByModuleId.get(row.node.id)!.seq ||
                          parsedDescByModuleId.get(row.node.id)!.completion ||
                          parsedDescByModuleId.get(row.node.id)!.workload
                        "
                        class="module-desc-meta-tags"
                      >
                        <span
                          v-if="parsedDescByModuleId.get(row.node.id)!.seq"
                          class="module-desc-tag"
                        >
                          {{ parsedDescByModuleId.get(row.node.id)!.seq }}
                        </span>
                        <span
                          v-if="parsedDescByModuleId.get(row.node.id)!.completion"
                          class="module-desc-tag"
                          :class="
                            parsedDescByModuleId.get(row.node.id)!.completion === '已完成'
                              ? 'is-done'
                              : 'is-partial'
                          "
                        >
                          {{ parsedDescByModuleId.get(row.node.id)!.completion }}
                        </span>
                        <span
                          v-if="parsedDescByModuleId.get(row.node.id)!.workload"
                          class="module-desc-tag"
                        >
                          {{ parsedDescByModuleId.get(row.node.id)!.workload }}
                        </span>
                      </span>
                      <span>{{ parsedDescByModuleId.get(row.node.id)!.body }}</span>
                    </div>
                    <button
                      v-if="parsedDescByModuleId.get(row.node.id)!.collapsible"
                      type="button"
                      class="text-btn module-desc-toggle"
                      @click.stop="toggleModuleDesc(row.node.id)"
                    >
                      {{ expandedDescModuleIds.has(row.node.id) ? '收起说明' : '展开全文' }}
                    </button>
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
                    class="btn-ghost module-link-toggle"
                    :class="{
                      'has-links':
                        getModuleWorkItemCounts(row.node.id).cumulativeReq +
                          getModuleWorkItemCounts(row.node.id).cumulativeTask >
                        0,
                    }"
                    @click="toggleLinkedItemsDrawer(row.node.id)"
                  >
                    <Link2 :size="11" class="module-link-icon" />
                    <span class="tabular module-link-summary">
                      <span class="module-link-pills">
                        <span
                          class="pill pill-square module-link-pill"
                          :class="getModuleWorkItemCounts(row.node.id).cumulativeReq > 0 ? 'accent' : 'slate'"
                        >
                          需求 {{ getModuleWorkItemCounts(row.node.id).cumulativeReq }}
                        </span>
                        <span
                          class="pill pill-square module-link-pill"
                          :class="getModuleWorkItemCounts(row.node.id).cumulativeTask > 0 ? 'ok' : 'slate'"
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
                        class="module-link-direct"
                      >
                        本级 需求 {{ getModuleWorkItemCounts(row.node.id).directReq }} · 任务
                        {{ getModuleWorkItemCounts(row.node.id).directTask }}
                      </span>
                    </span>
                    <ChevronDown
                      v-if="expandedLinkedModuleIds.has(row.node.id)"
                      :size="11"
                      class="module-link-icon"
                    />
                    <ChevronRight v-else :size="11" class="module-link-icon" />
                  </button>
                </td>

                <!-- Column 4: Actual Logged Hours -->
                <td>
                  <div class="mono tabular module-hours-cell">
                    <template
                      v-if="
                        row.hasChildren ||
                        getModuleRollup(row.node.id).cumulativeHours !==
                          getModuleRollup(row.node.id).directHours
                      "
                    >
                      <div class="module-hours-primary">
                        含下级 {{ getModuleRollup(row.node.id).cumulativeHours.toFixed(1) }}h
                      </div>
                      <div class="module-hours-sub">
                        本级 {{ getModuleRollup(row.node.id).directHours.toFixed(1) }}h
                      </div>
                    </template>
                    <template v-else>
                      <span
                        class="module-hours-val"
                        :class="{ 'has-hours': getModuleRollup(row.node.id).directHours > 0 }"
                      >
                        {{ getModuleRollup(row.node.id).directHours.toFixed(1) }}h
                      </span>
                    </template>
                  </div>
                </td>

                <!-- Column 5: Actual Man-Days -->
                <td>
                  <div class="mono tabular module-hours-cell">
                    <template
                      v-if="
                        row.hasChildren ||
                        getModuleRollup(row.node.id).cumulativeHours !==
                          getModuleRollup(row.node.id).directHours
                      "
                    >
                      <div class="module-hours-primary">
                        {{ store.hoursToManDays(getModuleRollup(row.node.id).cumulativeHours).toFixed(2) }} 人天
                      </div>
                      <div class="module-hours-sub">
                        本级 {{ store.hoursToManDays(getModuleRollup(row.node.id).directHours).toFixed(2) }} 人天
                      </div>
                    </template>
                    <template v-else>
                      <span
                        class="module-hours-val"
                        :class="{ 'has-hours': getModuleRollup(row.node.id).directHours > 0 }"
                      >
                        {{ store.hoursToManDays(getModuleRollup(row.node.id).directHours).toFixed(2) }} 人天
                      </span>
                    </template>
                  </div>
                </td>

                <!-- Column 6: Actions -->
                <td class="module-actions-td">
                  <div class="module-row-actions">
                    <button
                      type="button"
                      class="btn-secondary mod-action-btn"
                      title="基于该功能模块快捷新建需求"
                      @click="startQuickWorkItemForModule(row.node, '需求')"
                    >
                      + 建需求
                    </button>
                    <button
                      type="button"
                      class="btn-secondary mod-action-btn"
                      title="基于该功能模块快捷新建任务"
                      @click="startQuickWorkItemForModule(row.node, '任务')"
                    >
                      + 建任务
                    </button>
                    <button
                      type="button"
                      class="btn-ghost mod-action-btn"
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
                <td colspan="6" class="module-subrow-td">
                  <form
                    class="module-inline-form"
                    :style="{ paddingLeft: `${(row.depth + 1) * 18}px` }"
                    @submit.prevent="submitAddModule"
                  >
                    <span class="pill accent">
                      新增子模块 → {{ row.node.code ? `${row.node.code} ` : '' }}{{ row.node.name }}
                    </span>
                    <input
                      v-model="newModCode"
                      type="text"
                      class="mini-input mono module-code-input"
                      placeholder="子模块编码"
                      aria-label="子模块编码"
                    />
                    <input
                      id="new-mod-name-input"
                      v-model="newModName"
                      type="text"
                      class="mini-input module-name-input"
                      placeholder="输入子模块名称（必填）..."
                      aria-label="子模块名称"
                      required
                    />
                    <select
                      v-model="newModScope"
                      class="mini-select module-scope-select"
                      aria-label="子模块合同范围"
                    >
                      <option value="in">合同内</option>
                      <option value="out">合同外</option>
                    </select>
                    <input
                      v-model="newModDesc"
                      type="text"
                      class="mini-input module-desc-input"
                      placeholder="说明备注（可选）"
                      aria-label="子模块说明"
                    />
                    <button
                      type="submit"
                      class="btn-primary module-bar-btn"
                      :disabled="!newModName.trim()"
                    >
                      <Check :size="11" />
                      <span>确认添加</span>
                    </button>
                    <button
                      type="button"
                      class="btn-ghost module-bar-btn"
                      @click="cancelAddModule"
                    >
                      取消
                    </button>
                  </form>
                </td>
              </tr>

              <!-- Inline Quick Create Requirement / Task Row -->
              <tr v-if="creatingWorkItemForModuleId === row.node.id" class="group-row">
                <td colspan="6" class="module-subrow-td">
                  <form
                    class="module-inline-form"
                    :style="{ paddingLeft: `${(row.depth + 1) * 18}px` }"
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
                    <div class="module-quick-title">
                      <MentionEditor
                        id="quick-mod-wi-title"
                        v-model="quickWorkItemTitle"
                        compact
                        rows="1"
                        class="mini-input"
                        :placeholder="`输入${quickWorkItemType}标题，支持 @人员...`"
                        aria-label="事项标题"
                        required
                        @keydown.enter.exact.prevent="submitQuickWorkItemForModule(row.node)"
                      />
                    </div>
                    <select
                      v-model="quickWorkItemOwnerId"
                      class="mini-select module-quick-owner"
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
                      class="mini-input tabular module-quick-date"
                      title="截止日期（可选）"
                      aria-label="截止日期"
                    />
                    <button
                      type="submit"
                      class="btn-primary module-bar-btn"
                      :disabled="!quickWorkItemTitle.trim()"
                    >
                      <Check :size="11" />
                      <span>创建{{ quickWorkItemType }}</span>
                    </button>
                    <button
                      type="button"
                      class="btn-ghost module-bar-btn"
                      @click="creatingWorkItemForModuleId = null"
                    >
                      取消
                    </button>
                  </form>
                </td>
              </tr>

              <!-- Expanded Linked Work Items Drawer for This Module -->
              <tr v-if="expandedLinkedModuleIds.has(row.node.id)" class="group-row">
                <td colspan="6" class="module-subrow-td">
                  <div
                    class="module-linked-drawer"
                    :style="{ paddingLeft: `${row.depth * 18 + 24}px` }"
                  >
                    <div class="module-linked-list">
                      <span
                        v-if="(workItemsByModuleId.get(row.node.id) ?? []).length === 0"
                        class="module-linked-empty"
                      >
                        该功能模块暂未关联任何需求或任务，可直接从右侧「+ 建需求 / + 建任务」创建，或在下方选择已有事项关联：
                      </span>
                      <span
                        v-for="item in workItemsByModuleId.get(row.node.id) ?? []"
                        :key="item.id"
                        class="item-ref-tag module-item-chip"
                        :title="`点击打开 ${item.id} 详情`"
                        @click="store.openInspector('item', item.id)"
                      >
                        <span
                          class="pill module-item-chip-type"
                          :class="item.type === '需求' ? 'accent' : 'slate'"
                        >
                          {{ item.type }}
                        </span>
                        <span class="mono">{{ item.id }}</span>
                        <span>{{ item.title }}</span>
                        <span v-if="item.contractModuleId !== row.node.id" class="module-chip-meta">
                          · 继承上级
                        </span>
                        <span class="module-chip-meta">· {{ workItemStatusLabel(item) }}</span>
                        <span
                          v-if="(store.workspaceRollup.byItemId.get(item.id)?.cumulativeHours ?? 0) > 0"
                          class="mono tabular module-chip-hours"
                        >
                          · {{ (store.workspaceRollup.byItemId.get(item.id)?.cumulativeHours ?? 0).toFixed(1) }}h
                        </span>
                        <button
                          v-if="item.contractModuleId === row.node.id"
                          type="button"
                          class="text-btn chip-remove-btn"
                          title="取消关联该模块"
                          aria-label="取消关联该模块"
                          @click.stop="unlinkWorkItemFromModule(item)"
                        >
                          ×
                        </button>
                      </span>
                    </div>

                    <div class="module-inline-linker">
                      <div class="module-inline-linker__bar">
                        <Search :size="12" class="module-inline-linker__icon" />
                        <input
                          v-model="drawerSearchByModule[row.node.id]"
                          type="search"
                          class="mini-input module-inline-linker__search"
                          aria-label="搜索待关联的需求或任务"
                          placeholder="输入编号、标题或项目直接搜索，点击下方事项即可关联..."
                        />
                        <span class="module-inline-linker__count mono tabular">
                          可选 {{ getFilteredLinkableItemsForModule(row.node.id).totalCount }} 项
                        </span>
                      </div>
                      <div
                        v-if="getFilteredLinkableItemsForModule(row.node.id).sections.length > 0"
                        class="module-inline-linker__list"
                      >
                        <template
                          v-for="sec in getFilteredLinkableItemsForModule(row.node.id).sections"
                          :key="sec.label"
                        >
                          <div class="module-inline-linker__group">{{ sec.label }}</div>
                          <button
                            v-for="cand in sec.items"
                            :key="cand.id"
                            type="button"
                            class="module-inline-linker__row"
                            @click="linkExistingWorkItemToModule(row.node, cand.id)"
                          >
                            <span class="pill pill-square module-item-chip-type" :class="cand.type === '需求' ? 'accent' : 'slate'">
                              {{ cand.type }}
                            </span>
                            <span class="mono module-inline-linker__id">{{ cand.id }}</span>
                            <span class="module-inline-linker__title">{{ cand.title }}</span>
                            <span v-if="cand.contractModuleId" class="module-inline-linker__meta">[已属其他模块]</span>
                            <span class="module-inline-linker__action">+ 关联</span>
                          </button>
                        </template>
                        <div
                          v-if="getFilteredLinkableItemsForModule(row.node.id).truncatedCount > 0"
                          class="module-inline-linker__hint"
                        >
                          还有 {{ getFilteredLinkableItemsForModule(row.node.id).truncatedCount }} 项未显示，请输入关键字缩小范围
                        </div>
                      </div>
                      <div v-else class="module-inline-linker__empty">
                        {{
                          (drawerSearchByModule[row.node.id] ?? '').trim()
                            ? `没有匹配「${drawerSearchByModule[row.node.id]}」的可关联事项`
                            : '当前暂无更多可关联的未绑定事项'
                        }}
                      </div>
                    </div>
                  </div>
                </td>
              </tr>
            </template>
          </tbody>
        </table>
      </div>
    </div>

    <!-- Edit Contract Functional Module Modal -->
    <div
      v-if="editModuleModalOpen && editingModuleId"
      class="modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="编辑合同功能模块"
      @keydown.esc.prevent="requestCloseEditModuleModal"
    >
      <form
        class="action-modal-card modal-sm-md"
        @submit.prevent="submitEditModule"
      >
        <div class="modal-head">
          <div class="modal-title">
            编辑合同功能模块
          </div>
          <button
            type="button"
            class="icon-btn modal-close-btn"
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
          <SearchableSelect
            v-model="editModParentId"
            class="searchable-select--full"
            trigger-class="field-select"
            aria-label="上级功能模块"
            search-placeholder="搜索上级模块编码或名称..."
            :empty-option="{ value: '', label: '（无上级 · 作为一级模块）' }"
            :options="editModuleParentSelectOptions"
          />
        </div>

        <div class="field-group">
          <label class="field-label">合同范围</label>
          <div class="inline-row">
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

        <div class="form-footer-actions">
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
      v-if="batchModuleModalOpen"
      class="modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="Excel 导入与批量编辑功能模块"
      @keydown.esc.prevent="requestCloseBatchModuleModal"
    >
      <form
        class="action-modal-card modal-xl"
        @submit.prevent="submitBatchImportModules"
      >
        <div class="modal-head">
          <div class="inline-row">
            <FileSpreadsheet :size="16" class="batch-modal-icon" />
            <span class="modal-title">
              Excel 导入与批量编辑功能模块
            </span>
          </div>
          <button
            type="button"
            class="icon-btn modal-close-btn"
            aria-label="关闭弹窗"
            @click="requestCloseBatchModuleModal"
          >
            <X :size="14" />
          </button>
        </div>

        <div class="section-block batch-guide-box">
          <div>
            <strong>1. 现有合同功能清单 Excel 表：</strong>
            <code>序号 | 一级模块 | 二级模块 | 三级模块 | 需求内容/功能描述 | 合同内外 | 备注</code>
            <span class="muted-text">（支持合并单元格留空自动继承上级、支持描述内多行换行）</span>
          </div>
          <div class="batch-guide-sub">
            <strong>2. 编码层级表：</strong>
            <code>模块编码 | 模块名称 | 上级模块编码 | 合同范围 | 说明</code>
            <span class="muted-text">（可直接导入 <code>.xlsx</code> 或从 Excel/WPS 复制粘贴）</span>
          </div>
        </div>

        <div class="batch-toolbar">
          <div class="module-toolbar">
            <input
              ref="batchFileInputRef"
              type="file"
              accept=".xlsx,.csv,.tsv,.txt"
              class="hidden"
              @change="handleBatchFileSelected"
            />
            <button
              type="button"
              class="btn-secondary ctrl-sm"
              @click="triggerBatchFilePicker"
            >
              <Upload :size="12" />
              <span>选择 Excel (.xlsx) / CSV 文件</span>
            </button>
            <button
              type="button"
              class="btn-secondary ctrl-sm"
              @click="prefillCurrentModulesTsv"
            >
              预填当前模块清单 (TSV)
            </button>
            <button
              type="button"
              class="btn-ghost ctrl-sm"
              @click="fillSampleHierarchyModulesTsv"
            >
              示例：多级功能清单
            </button>
            <button
              type="button"
              class="btn-ghost ctrl-sm"
              @click="fillSampleModulesTsv"
            >
              示例：编码层级表
            </button>
          </div>
          <button
            v-if="batchModuleText.trim()"
            type="button"
            class="text-btn muted-text-btn"
            @click="batchModuleText = ''"
          >
            清空文本
          </button>
        </div>

        <div class="field-group">
          <textarea
            v-model="batchModuleText"
            class="field-textarea mono batch-textarea"
            rows="10"
            placeholder="可点击上方「选择 Excel (.xlsx) / CSV 文件」直接导入工作簿，或从 Excel 复制多行粘贴到此..."
            aria-label="批量功能模块文本"
          />
        </div>

        <div
          v-if="ambiguousMappingItems.length > 0"
          role="region"
          aria-label="数字编码模块映射确认"
          class="batch-ambiguous-box"
        >
          <div class="batch-ambiguous-title">
            检测到纯数字编码同时发生多模块重排/删行与改名，请确认以下导入行对应的原模块归属：
          </div>
          <div class="dense-table-wrap batch-ambiguous-table-wrap">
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
                    <span class="pill slate pill-square mono batch-ambiguous-code">
                      {{ amb.code }}
                    </span>
                    <span class="batch-ambiguous-name">
                      {{ amb.draftPath || amb.name }}
                    </span>
                  </td>
                  <td>
                    <select
                      v-model="selectedAmbiguousMap[amb.draftIndex]"
                      class="mini-select batch-ambiguous-select"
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
            class="batch-ambiguous-error"
          >
            不能将多个导入模块映射到同一个原模块，请调整重复项后再确认。
          </div>
          <div class="inline-actions-end">
            <button
              type="button"
              class="btn-ghost ctrl-sm"
              @click="ambiguousMappingItems = []; selectedAmbiguousMap = {}"
            >
              重新编辑文本
            </button>
            <button
              type="button"
              class="btn-primary ctrl-sm"
              :disabled="!canConfirmAmbiguousMapping"
              @click="confirmAmbiguousMappingImport"
            >
              <Check :size="12" />
              <span>确认映射并导入</span>
            </button>
          </div>
        </div>

        <div class="batch-mode-note">
          <div>
            <strong>增量合并：</strong>保留现有全部模块，仅新增或更新编码相同的模块；
          </div>
          <div>
            <strong>覆盖重建：</strong>以本次导入清单为准重建目录（<strong>编码或层级路径一致的模块会自动保留原有 ID 及已关联的需求、任务、工时与里程碑</strong>；不在本次清单中的旧模块将被移除并解除关联）。
          </div>
        </div>

        <div class="batch-footer">
          <div class="inline-row">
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

          <div class="inline-actions-end">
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

<style scoped>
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

.ctrl-sm {
  height: 27px;
  font-size: 11.5px;
  padding: 0 9px;
}

.empty-panel-body {
  padding: 44px 20px;
  text-align: center;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 10px;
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

.module-panel-card {
  margin-bottom: 14px;
}

.module-panel-head {
  flex-wrap: wrap;
  gap: 8px;
}

.module-panel-title {
  flex-wrap: wrap;
}

.module-toolbar {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}

.module-search-wrap {
  position: relative;
  display: inline-flex;
  align-items: center;
  min-width: 0;
  max-width: 100%;
}

.module-search-icon {
  position: absolute;
  left: 8px;
  color: var(--text-muted);
  pointer-events: none;
}

.module-search-input {
  width: 220px;
  max-width: 100%;
  height: 27px;
  padding: 0 22px 0 26px;
  font-size: 11.5px;
}

.module-search-clear {
  position: absolute;
  right: 5px;
  border: none;
  background: transparent;
  color: var(--text-muted);
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  padding: 2px;
}

.module-add-bar {
  flex-wrap: wrap;
  gap: 8px;
}

.module-code-input {
  flex: 0 0 124px;
  min-width: 118px;
  height: 28px;
  font-size: 12px;
}

.module-name-input {
  flex: 1.4 1 200px;
  min-width: 180px;
  height: 28px;
  font-size: 12px;
}

.module-scope-select {
  height: 28px;
  font-size: 12px;
  flex-shrink: 0;
}

.module-desc-input {
  flex: 1 1 170px;
  min-width: 150px;
  height: 28px;
  font-size: 12px;
}

.module-bar-btn {
  height: 28px;
  font-size: 11.5px;
  padding: 0 10px;
}

.module-tree-table {
  table-layout: fixed;
  min-width: 1060px;
}

.module-col-name {
  width: auto;
}

.module-col-scope {
  width: 82px;
}

.module-col-links {
  width: 172px;
}

.module-col-hours {
  width: 96px;
}

.module-col-days {
  width: 96px;
}

.module-col-actions {
  width: 256px;
}

.module-tree-table td {
  vertical-align: top;
}

.module-row {
  cursor: default;
}

.module-tree-cell {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}

.module-collapse-btn {
  width: 18px;
  height: 18px;
  flex-shrink: 0;
}

.module-collapse-spacer {
  display: inline-block;
  width: 18px;
  flex-shrink: 0;
}

.module-code-pill {
  font-size: 10.5px;
  flex-shrink: 0;
}

.module-node-name {
  font-weight: 600;
  color: var(--text-primary);
  min-width: 0;
  word-break: break-word;
}

.module-child-count {
  font-size: 10.5px;
  color: var(--text-faint);
  white-space: nowrap;
  flex-shrink: 0;
}

.module-tree-desc-wrap {
  margin-top: 3px;
}

.module-tree-desc {
  font-size: 11px;
  line-height: 1.5;
  color: var(--text-muted);
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
  word-break: break-word;
}

.module-tree-desc.expanded {
  display: block;
  -webkit-line-clamp: unset;
  overflow: visible;
}

.module-desc-meta-tags {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  margin-right: 6px;
  vertical-align: baseline;
}

.module-desc-tag {
  display: inline-block;
  font-size: 10.5px;
  font-weight: 500;
  padding: 0 5px;
  border-radius: 4px;
  background: var(--bg-surface-2);
  border: 1px solid var(--border-hairline);
  color: var(--text-secondary);
}

.module-desc-tag.is-done {
  background: var(--ok-soft, rgba(22, 163, 74, 0.1));
  border-color: rgba(22, 163, 74, 0.2);
  color: var(--ok);
}

.module-desc-tag.is-partial {
  background: var(--warn-soft, rgba(217, 119, 6, 0.1));
  border-color: rgba(217, 119, 6, 0.22);
  color: var(--warn);
}

.module-desc-toggle {
  margin-top: 2px;
  padding: 0;
  font-size: 11px;
  color: var(--accent);
}

.module-link-toggle {
  height: auto;
  min-height: 24px;
  padding: 3px 7px;
  font-size: 11.5px;
  gap: 5px;
  flex-wrap: nowrap;
  white-space: nowrap;
  text-align: left;
  color: var(--text-muted);
}

.module-link-toggle.has-links {
  color: var(--accent);
}

.module-link-icon {
  flex-shrink: 0;
}

.module-link-summary {
  display: inline-flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 2px;
}

.module-link-pills {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  flex-wrap: nowrap;
  white-space: nowrap;
}

.module-link-pill {
  font-size: 10.5px;
  padding: 1px 5px;
  white-space: nowrap;
}

.module-link-direct {
  font-size: 10px;
  color: var(--text-muted);
  white-space: nowrap;
}

.module-hours-cell {
  font-size: 11.5px;
  line-height: 1.4;
}

.module-hours-primary {
  font-weight: 600;
  color: var(--text-primary);
}

.module-hours-sub {
  font-size: 10.5px;
  color: var(--text-muted);
}

.module-hours-val {
  font-weight: 400;
  color: var(--text-muted);
}

.module-hours-val.has-hours {
  font-weight: 600;
  color: var(--text-primary);
}

.module-actions-th,
.module-actions-td {
  text-align: right;
}

.module-actions-td {
  white-space: nowrap;
}

.module-row-actions {
  display: inline-flex;
  align-items: center;
  justify-content: flex-end;
  gap: 4px;
  flex-wrap: nowrap;
}

.mod-action-btn {
  height: 24px;
  font-size: 11px;
  padding: 0 7px;
}

.module-subrow-td {
  padding: 8px 12px;
}

.module-inline-form {
  display: flex;
  align-items: center;
  gap: 7px;
  flex-wrap: wrap;
}

.module-quick-title {
  flex: 1.5 1 220px;
  min-width: 200px;
}

.module-quick-title :deep(.mention-editor__input.mini-input[rows="1"]) {
  min-height: 28px;
  font-size: 12px;
}

.module-quick-owner {
  flex: 0 1 150px;
  min-width: 130px;
  height: 28px;
  font-size: 11.5px;
}

.module-quick-date {
  flex: 0 0 144px;
  height: 28px;
  font-size: 11.5px;
}

.module-linked-drawer {
  display: flex;
  flex-direction: column;
  gap: 7px;
}

.module-linked-list {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}

.module-linked-empty {
  font-size: 11.5px;
  color: var(--text-muted);
  font-weight: 400;
}

.module-item-chip {
  gap: 5px;
  padding: 3px 7px;
  font-size: 11px;
}

.module-item-chip-type {
  padding: 0 5px;
  font-size: 10px;
}

.module-chip-meta {
  opacity: 0.75;
}

.module-chip-hours {
  opacity: 0.85;
}

.chip-remove-btn {
  font-size: 12px;
  line-height: 1;
  padding: 0 2px;
  color: inherit;
  opacity: 0.8;
}

.module-inline-linker {
  display: flex;
  flex-direction: column;
  border: 1px solid var(--border-hairline);
  border-radius: var(--radius-sm);
  background: var(--bg-surface);
  overflow: hidden;
  max-width: min(760px, 100%);
}

.module-inline-linker__bar {
  position: relative;
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 6px 8px;
  background: var(--bg-surface-2);
  border-bottom: 1px solid var(--border-hairline);
}

.module-inline-linker__icon {
  position: absolute;
  left: 16px;
  color: var(--text-muted);
  pointer-events: none;
}

.module-inline-linker__search {
  flex: 1 1 auto;
  min-width: 0;
  height: 27px;
  padding-left: 26px;
  font-size: 11.5px;
}

.module-inline-linker__count {
  flex-shrink: 0;
  font-size: 11px;
  color: var(--text-muted);
}

.module-inline-linker__list {
  max-height: 210px;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
}

.module-inline-linker__group {
  padding: 5px 10px;
  font-size: 11px;
  font-weight: 650;
  color: var(--text-secondary);
  background: var(--bg-surface-2);
  border-bottom: 1px solid var(--border-hairline);
}

.module-inline-linker__row {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  padding: 7px 10px;
  border: none;
  border-bottom: 1px solid var(--border-hairline);
  background: transparent;
  text-align: left;
  font-size: 12px;
  color: var(--text-primary);
  cursor: pointer;
}

.module-inline-linker__row:last-child {
  border-bottom: none;
}

.module-inline-linker__row:hover {
  background: var(--bg-hover);
  box-shadow: inset 3px 0 0 var(--accent);
}

.module-inline-linker__id {
  flex-shrink: 0;
  font-size: 11px;
  color: var(--text-secondary);
}

.module-inline-linker__title {
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.module-inline-linker__meta {
  flex-shrink: 0;
  font-size: 11px;
  color: var(--text-muted);
}

.module-inline-linker__action {
  flex-shrink: 0;
  font-size: 11px;
  font-weight: 600;
  color: var(--accent);
}

.module-inline-linker__hint,
.module-inline-linker__empty {
  padding: 8px 10px;
  font-size: 11.5px;
  color: var(--text-muted);
  text-align: center;
}

.modal-sm-md {
  width: min(540px, 92vw);
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.modal-xl {
  width: min(860px, 94vw);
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

.batch-modal-icon {
  color: var(--accent);
}

.batch-guide-box {
  margin: 0;
  font-size: 11.5px;
  color: var(--text-secondary);
  line-height: 1.6;
}

.batch-guide-sub {
  margin-top: 2px;
}

.batch-toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
}

.batch-textarea {
  font-size: 12px;
  line-height: 1.5;
  resize: vertical;
}

.batch-ambiguous-box {
  padding: 10px 12px;
  border-radius: var(--radius-sm);
  background: var(--warn-soft, var(--bg-surface-2));
  border: 1px solid var(--warn);
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.batch-ambiguous-title {
  font-size: 12px;
  font-weight: 650;
  color: var(--warn);
}

.batch-ambiguous-table-wrap {
  max-height: 220px;
  overflow-y: auto;
  background: var(--bg-surface);
}

.batch-ambiguous-code {
  margin-right: 6px;
}

.batch-ambiguous-name {
  font-weight: 600;
  color: var(--text-primary);
}

.batch-ambiguous-select {
  width: 100%;
  height: 27px;
  font-size: 11.5px;
}

.batch-ambiguous-error {
  font-size: 11.5px;
  color: var(--danger);
  font-weight: 550;
}

.batch-mode-note {
  padding: 8px 10px;
  border-radius: var(--radius-sm);
  background: var(--bg-surface-2);
  border: 1px solid var(--border-hairline);
  font-size: 11px;
  color: var(--text-secondary);
  line-height: 1.55;
}

.batch-footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
}
</style>
