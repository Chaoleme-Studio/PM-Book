<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue';
import {
  AlertTriangle,
  ArrowRightLeft,
  Check,
  ChevronDown,
  ChevronRight,
  FilePlus2,
  FolderInput,
  FolderOpen,
  FolderOutput,
  FolderPlus,
  FolderSearch,
  Link2,
  RefreshCw,
  Search,
  ShieldAlert,
  Trash2,
  Wrench,
  X,
} from 'lucide-vue-next';
import { PM_LIFECYCLE_FOLDERS } from '@/data/seed';
import { usePmBookStore } from '@/stores/pmbook';
import SearchableSelect, { type SearchableSelectOption } from '@/components/SearchableSelect';
import { parentDirectoryPath } from '@/utils/projectFolder';
import type {
  ActivityEntry,
  Contract,
  LocalFileRef,
  Meeting,
  PaymentInstallment,
  WorkItem,
} from '@/types/pmbook';

type SmartViewKey =
  | 'all'
  | 'staging'
  | 'unlinked'
  | 'workitems'
  | 'contracts'
  | 'meetings'
  | 'missing';

interface FolderTreeNode {
  path: string;
  name: string;
  depth: number;
}

interface ContractAttributionRef {
  key: string;
  contract: Contract;
  kind: 'contract' | 'installment';
  installment?: PaymentInstallment;
  label: string;
  detail: string;
}

interface FileAttribution {
  workItems: WorkItem[];
  directWorkItemIds: Set<string>;
  rawWorkItemIds: string[];
  activityMeta: { item: WorkItem; act: ActivityEntry } | null;
  isActivityOutput: boolean;
  contracts: ContractAttributionRef[];
  inContractFolder: boolean;
  meetings: Meeting[];
  inMeetingFolder: boolean;
  isStaging: boolean;
  hasBusinessLink: boolean;
  searchText: string;
}

const store = usePmBookStore();

const selectedProjectId = ref<string>(store.scopedProject?.id ?? store.projects[0]?.id ?? '');
const smartView = ref<SmartViewKey>('all');
const selectedFolder = ref<string>('ALL');
const selectedFileId = ref<string>('');
const searchQuery = ref<string>('');
const isDragOver = ref(false);
const scanning = ref(false);
const checkingMissing = ref(false);
const diskSubfolders = ref<string[]>([]);
const subfolderTruncationReasons = ref<string[]>([]);
const subfolderScanError = ref<string>('');
const configuredBaseDir = ref<string>('');

onMounted(() => {
  void window.desktop?.getSettings?.().then((settings) => {
    configuredBaseDir.value = settings?.projectBaseDir?.trim() || '';
  }).catch(() => {});
});

// Subfolder batch rename mapping bar
const showSubfolderRelocate = ref(false);
const oldSubfolderPrefix = ref('');
const newSubfolderPrefix = ref('');

// Inline real disk move / rename editor state
const editingFileId = ref<string | null>(null);
const editTargetFolder = ref<string>('04 工作记录');
const editNewName = ref<string>('');
const movingFile = ref(false);
const linkingFileId = ref<string | null>(null);

const folderTemplates = computed<string[]>(() => {
  const configured =
    store.workspaceConfig.folderTemplates.length > 0
      ? store.workspaceConfig.folderTemplates
      : PM_LIFECYCLE_FOLDERS;
  return [...new Set([...PM_LIFECYCLE_FOLDERS, ...configured])];
});

function normalizeDirPath(raw: string): string {
  return raw.trim().replace(/\\+/g, '/').replace(/^\/+|\/+$/g, '');
}

function matchesAttachmentRef(file: LocalFileRef, refPath?: string, refName?: string): boolean {
  const fName = file.name.trim();
  const fAbs = normalizeDirPath(file.absolutePath || '');
  const fRel = normalizeDirPath(file.relativePath || '');
  const p = normalizeDirPath(refPath || '');
  const n = (refName ?? '').trim();

  if (p) {
    if (fAbs && p === fAbs) return true;
    if (fRel && p === fRel) return true;
    if (p === fName) return true;
    if (fAbs && fAbs.endsWith(`/${p}`)) return true;
    if (fRel && fRel.endsWith(`/${p}`)) return true;
  }
  if (n && n === fName) return true;
  return false;
}

watch(
  () => [store.scopedProject?.id, store.projects.map((p) => p.id).join(',')],
  () => {
    if (store.scopedProject) {
      selectedProjectId.value = store.scopedProject.id;
    } else if (!store.projects.some((p) => p.id === selectedProjectId.value)) {
      selectedProjectId.value = store.projects[0]?.id ?? '';
    }
  }
);

const activeProject = computed(() => {
  if (store.scopedProject) return store.scopedProject;
  return store.getProject(selectedProjectId.value) ?? store.projects[0] ?? null;
});

async function loadDiskSubfolders(): Promise<void> {
  const proj = activeProject.value;
  const rootPath = proj?.rootPath;
  if (!proj || !rootPath || (!window.desktop?.listSubfoldersWithStats && !window.desktop?.listSubfolders)) {
    diskSubfolders.value = [];
    subfolderTruncationReasons.value = [];
    subfolderScanError.value = '';
    return;
  }
  const reqId = proj.id;
  const reqRoot = rootPath;
  try {
    if (window.desktop.listSubfoldersWithStats) {
      const res = await window.desktop.listSubfoldersWithStats(reqRoot);
      if (activeProject.value?.id === reqId && activeProject.value?.rootPath === reqRoot) {
        diskSubfolders.value = Array.isArray(res.folders) ? res.folders : [];
        subfolderTruncationReasons.value = res.truncated ? res.reasons : [];
        subfolderScanError.value = '';
      }
    } else {
      const dirs = await window.desktop.listSubfolders(reqRoot);
      if (activeProject.value?.id === reqId && activeProject.value?.rootPath === reqRoot) {
        diskSubfolders.value = Array.isArray(dirs) ? dirs : [];
        subfolderTruncationReasons.value = [];
        subfolderScanError.value = '';
      }
    }
  } catch (err) {
    if (activeProject.value?.id === reqId && activeProject.value?.rootPath === reqRoot) {
      diskSubfolders.value = [];
      subfolderTruncationReasons.value = [];
      subfolderScanError.value = err instanceof Error ? err.message : '读取项目目录树失败';
    }
  }
}

const activeScanAlert = computed<{
  level: 'danger' | 'warn';
  title: string;
  reasons: string[];
} | null>(() => {
  const proj = activeProject.value;
  if (!proj) return null;
  const warn = store.projectScanWarnings[proj.id];
  if (warn?.scanError || subfolderScanError.value) {
    const msgs = [...new Set([warn?.scanError, subfolderScanError.value].filter((m): m is string => Boolean(m)))];
    return {
      level: 'danger',
      title: '本地目录扫描失败（仅校验了已有映射路径，未发现新文件）',
      reasons: msgs,
    };
  }
  const truncReasons = [...new Set([...(warn?.reasons ?? []), ...subfolderTruncationReasons.value])];
  if (truncReasons.length > 0) {
    return {
      level: 'warn',
      title: '本地目录扫描不完整（已触发安全上限截断）',
      reasons: truncReasons,
    };
  }
  return null;
});

watch(
  () => [activeProject.value?.id, activeProject.value?.rootPath],
  () => {
    editingFileId.value = null;
    linkingFileId.value = null;
    diskSubfolders.value = [];
    void loadDiskSubfolders();
  },
  { immediate: true }
);

function matchesFolder(file: LocalFileRef, folder: string): boolean {
  const cleanTarget = normalizeDirPath(folder);
  if (!cleanTarget) return false;
  const cleanFolder = normalizeDirPath(file.folder || '');
  if (cleanFolder === cleanTarget || cleanFolder.startsWith(`${cleanTarget}/`)) return true;
  const rel = normalizeDirPath(file.relativePath || '');
  if (rel && (rel === cleanTarget || rel.startsWith(`${cleanTarget}/`))) return true;
  const workDir = normalizeDirPath(file.workItemDir || '');
  if (workDir && (workDir === cleanTarget || workDir.startsWith(`${cleanTarget}/`))) return true;
  return false;
}

function isStagingFile(file: LocalFileRef): boolean {
  return matchesFolder(file, '99-未归档');
}

const projectFiles = computed<LocalFileRef[]>(() => {
  const proj = activeProject.value;
  if (!proj) return [];
  return store.files.filter((f) => f.projectId === proj.id);
});

const projectContracts = computed<Contract[]>(() => {
  const proj = activeProject.value;
  if (!proj) return [];
  return store.contracts.filter((c) => c.projectId === proj.id);
});

const projectMeetings = computed<Meeting[]>(() => {
  const proj = activeProject.value;
  if (!proj) return [];
  return store.meetings.filter(
    (m) => m.projectId === proj.id || (m.relatedProjectIds ?? []).includes(proj.id)
  );
});

const folderTree = computed<FolderTreeNode[]>(() => {
  const allPaths = new Set<string>();

  const addWithAncestors = (raw: string) => {
    const clean = normalizeDirPath(raw);
    if (!clean) return;
    const parts = clean.split('/').filter(Boolean);
    let acc = '';
    for (const part of parts) {
      acc = acc ? `${acc}/${part}` : part;
      allPaths.add(acc);
    }
  };

  for (const dir of folderTemplates.value) {
    addWithAncestors(dir);
  }
  for (const dir of diskSubfolders.value) {
    addWithAncestors(dir);
  }
  const projId = activeProject.value?.id;
  if (projId) {
    for (const w of store.workItems) {
      if (w.projectId === projId && w.boundFolderPath) {
        addWithAncestors(w.boundFolderPath);
      }
    }
  }
  for (const file of projectFiles.value) {
    if (file.folder) {
      addWithAncestors(file.folder);
    }
    if (file.workItemDir) {
      addWithAncestors(file.workItemDir);
    }
    const rel = normalizeDirPath(file.relativePath || '');
    if (rel && rel.includes('/')) {
      const parentDir = rel.slice(0, rel.lastIndexOf('/'));
      if (parentDir) addWithAncestors(parentDir);
    }
  }

  const childrenMap = new Map<string, string[]>();
  for (const fullPath of allPaths) {
    const idx = fullPath.lastIndexOf('/');
    const parent = idx >= 0 ? fullPath.slice(0, idx) : '';
    const list = childrenMap.get(parent) ?? [];
    list.push(fullPath);
    childrenMap.set(parent, list);
  }

  for (const list of childrenMap.values()) {
    list.sort((a, b) => a.localeCompare(b, 'zh-CN', { numeric: true }));
  }

  const result: FolderTreeNode[] = [];
  function dfs(parentPath: string, depth: number): void {
    const children = childrenMap.get(parentPath) ?? [];
    for (const fullPath of children) {
      const idx = fullPath.lastIndexOf('/');
      const name = idx >= 0 ? fullPath.slice(idx + 1) : fullPath;
      result.push({ path: fullPath, name, depth });
      dfs(fullPath, depth + 1);
    }
  }
  dfs('', 0);
  return result;
});

const allFolderPaths = computed<string[]>(() => folderTree.value.map((n) => n.path));

// Keep each project's accordion state independently while this view is open.
const collapsedFoldersByProject = ref<Record<string, string[]>>({});
const folderStateKey = computed(() => `${store.isSampleMode ? 'sample' : 'prod'}:${activeProject.value?.id ?? ''}`);
const collapsedFolders = computed(() => new Set(collapsedFoldersByProject.value[folderStateKey.value] ?? []));
const foldersWithChildren = computed(
  () =>
    new Set(
      folderTree.value.flatMap((node) => {
        const slash = node.path.lastIndexOf('/');
        return slash >= 0 ? [node.path.slice(0, slash)] : [];
      })
    )
);
const visibleFolderTree = computed(() =>
  folderTree.value.filter((node) => {
    let slash = node.path.lastIndexOf('/');
    while (slash >= 0) {
      const parent = node.path.slice(0, slash);
      if (collapsedFolders.value.has(parent)) return false;
      slash = parent.lastIndexOf('/');
    }
    return true;
  })
);

function toggleFolderCollapse(path: string): void {
  const next = new Set(collapsedFolders.value);
  if (next.has(path)) next.delete(path);
  else next.add(path);
  collapsedFoldersByProject.value = {
    ...collapsedFoldersByProject.value,
    [folderStateKey.value]: [...next],
  };
}

watch(folderTree, (nodes) => {
  if (selectedFolder.value !== 'ALL' && !nodes.some((n) => n.path === selectedFolder.value)) {
    selectedFolder.value = 'ALL';
  }
});

const workItemById = computed<Map<string, WorkItem>>(() => {
  return new Map(store.workItems.map((w) => [w.id, w]));
});

const fileAttributionMap = computed<Map<string, FileAttribution>>(() => {
  const map = new Map<string, FileAttribution>();
  const wiMap = workItemById.value;
  const contracts = projectContracts.value;
  const meetings = projectMeetings.value;

  for (const file of projectFiles.value) {
    const directIds = new Set<string>(file.linkedItems ?? []);
    const activityWorkItemIds = new Set<string>();
    let activityMeta: { item: WorkItem; act: ActivityEntry } | null = null;
    let isActivityOutput = Boolean(file.activityId);

    for (const w of store.workItems) {
      if (w.fileIds.includes(file.id)) {
        directIds.add(w.id);
      }
      for (const act of w.activities ?? []) {
        const matchedAct =
          (act.attachmentFileIds ?? []).includes(file.id) ||
          (file.activityId && act.id === file.activityId);
        if (matchedAct) {
          activityWorkItemIds.add(w.id);
          isActivityOutput = true;
          if (!activityMeta) {
            activityMeta = { item: w, act };
          }
        }
      }
    }

    const allWorkItemIds = [...new Set([...directIds, ...activityWorkItemIds])];
    const workItems: WorkItem[] = [];
    const rawWorkItemIds: string[] = [];
    for (const id of allWorkItemIds) {
      const hit = wiMap.get(id);
      if (hit) workItems.push(hit);
      else rawWorkItemIds.push(id);
    }

    // 2) Contract & Installment matching
    const contractRefs: ContractAttributionRef[] = [];
    const seenContractKeys = new Set<string>();
    for (const ct of contracts) {
      for (const att of ct.attachments ?? []) {
        if (matchesAttachmentRef(file, att.path, att.name)) {
          const dedupeKey = `ct:${ct.id}`;
          if (!seenContractKeys.has(dedupeKey)) {
            seenContractKeys.add(dedupeKey);
            contractRefs.push({
              key: `ct:${ct.id}:${att.id}`,
              contract: ct,
              kind: 'contract',
              label: `📄 合同主件 · ${ct.name}`,
              detail: `${ct.code} · ${att.category}：${att.name}`,
            });
          }
        }
      }
      for (const ins of ct.installments ?? []) {
        let matchedIns = false;
        let detail = '';
        const label = `💰 ${ins.name} 付款凭证`;
        for (const att of ins.attachments ?? []) {
          if (matchesAttachmentRef(file, att.path, att.name)) {
            matchedIns = true;
            detail = `${ct.name} · ${att.category}：${att.name}`;
            break;
          }
        }
        if (matchedIns) {
          const dedupeKey = `ins:${ct.id}:${ins.id}`;
          if (!seenContractKeys.has(dedupeKey)) {
            seenContractKeys.add(dedupeKey);
            contractRefs.push({
              key: dedupeKey,
              contract: ct,
              kind: 'installment',
              installment: ins,
              label,
              detail,
            });
          }
        }
      }
    }

    const inContractFolder = matchesFolder(file, '02 合同材料');
    const inMeetingFolder = matchesFolder(file, '05 会议纪要');

    // 3) Meeting matching
    const matchedMeetings: Meeting[] = [];
    const seenMeetingIds = new Set<string>();
    for (const mtg of meetings) {
      const viaMedia = (mtg.mediaFiles ?? []).some((m) => matchesAttachmentRef(file, m.path, m.name));
      const viaSource = workItems.some((w) =>
        (w.sources ?? []).some(
          (src) =>
            src.type === '会议原文' &&
            src.refId === mtg.id &&
            (inMeetingFolder || src.label.includes(file.name) || src.quote.includes(file.name))
        )
      );
      const viaBodyMention =
        file.name.trim().length >= 4 &&
        ((mtg.transcriptSnippet ?? '').includes(file.name) ||
          (mtg.notesHtml ?? []).some((n) => n.includes(file.name)));
      if ((viaMedia || viaSource || viaBodyMention) && !seenMeetingIds.has(mtg.id)) {
        seenMeetingIds.add(mtg.id);
        matchedMeetings.push(mtg);
      }
    }

    const isStaging = isStagingFile(file);
    const hasBusinessLink =
      workItems.length > 0 ||
      rawWorkItemIds.length > 0 ||
      contractRefs.length > 0 ||
      matchedMeetings.length > 0;

    const searchParts = [
      file.id,
      file.name,
      file.relativePath ?? '',
      file.folder,
      file.preview ?? '',
      ...workItems.flatMap((w) => [w.id, w.title, w.type]),
      ...rawWorkItemIds,
      ...contractRefs.flatMap((c) => [c.contract.id, c.contract.code, c.contract.name, c.contract.vendor, c.installment?.name ?? '', c.detail]),
      ...matchedMeetings.flatMap((m) => [m.id, m.title]),
      inContractFolder ? '02 合同材料 合同' : '',
      inMeetingFolder ? '05 会议纪要 会议' : '',
    ];

    map.set(file.id, {
      workItems,
      directWorkItemIds: directIds,
      rawWorkItemIds,
      activityMeta,
      isActivityOutput,
      contracts: contractRefs,
      inContractFolder,
      meetings: matchedMeetings,
      inMeetingFolder,
      isStaging,
      hasBusinessLink,
      searchText: searchParts.join(' ').toLowerCase(),
    });
  }
  return map;
});

function getAttribution(fileId: string): FileAttribution {
  return (
    fileAttributionMap.value.get(fileId) ?? {
      workItems: [],
      directWorkItemIds: new Set<string>(),
      rawWorkItemIds: [],
      activityMeta: null,
      isActivityOutput: false,
      contracts: [],
      inContractFolder: false,
      meetings: [],
      inMeetingFolder: false,
      isStaging: false,
      hasBusinessLink: false,
      searchText: '',
    }
  );
}

function matchesSmartView(file: LocalFileRef, view: SmartViewKey): boolean {
  const attr = getAttribution(file.id);
  switch (view) {
    case 'all':
      return true;
    case 'staging':
      return attr.isStaging;
    case 'unlinked':
      return !attr.hasBusinessLink;
    case 'workitems':
      return attr.workItems.length > 0 || attr.rawWorkItemIds.length > 0 || attr.isActivityOutput || matchesFolder(file, '04 工作记录');
    case 'contracts':
      return attr.inContractFolder || attr.contracts.length > 0;
    case 'meetings':
      return attr.inMeetingFolder || attr.meetings.length > 0;
    case 'missing':
      return file.status === 'missing';
    default:
      return true;
  }
}

const smartViewItems = computed<
  Array<{
    key: SmartViewKey;
    label: string;
    count: number;
    tone?: 'warn' | 'danger' | 'accent';
  }>
>(() => {
  const files = projectFiles.value;
  const countFor = (key: SmartViewKey) => files.filter((f) => matchesSmartView(f, key)).length;
  return [
    { key: 'all', label: '全部项目资料', count: files.length },
    { key: 'staging', label: '待归档暂存 (99-未归档)', count: countFor('staging'), tone: 'warn' },
    { key: 'unlinked', label: '游离未关联文件', count: countFor('unlinked'), tone: 'warn' },
    { key: 'workitems', label: '事项与推进产出 (04)', count: countFor('workitems'), tone: 'accent' },
    { key: 'contracts', label: '合同与收付款材料 (02)', count: countFor('contracts'), tone: 'accent' },
    { key: 'meetings', label: '会议录音与纪要资料 (05)', count: countFor('meetings'), tone: 'accent' },
    { key: 'missing', label: '路径失联待修复', count: countFor('missing'), tone: 'danger' },
  ];
});

const activeSmartViewLabel = computed<string>(() => {
  return smartViewItems.value.find((sv) => sv.key === smartView.value)?.label ?? '全部项目资料';
});

const summaryStats = computed(() => {
  const files = projectFiles.value;
  let attributed = 0;
  let workItemCount = 0;
  let contractCount = 0;
  let meetingCount = 0;
  let stagingOrUnlinked = 0;
  let missing = 0;

  for (const f of files) {
    const attr = getAttribution(f.id);
    if (attr.hasBusinessLink) attributed += 1;
    if (attr.workItems.length > 0 || attr.rawWorkItemIds.length > 0) workItemCount += 1;
    if (attr.contracts.length > 0 || attr.inContractFolder) contractCount += 1;
    if (attr.meetings.length > 0 || attr.inMeetingFolder) meetingCount += 1;
    if (attr.isStaging || !attr.hasBusinessLink) stagingOrUnlinked += 1;
    if (f.status === 'missing') missing += 1;
  }
  return {
    total: files.length,
    attributed,
    workItemCount,
    contractCount,
    meetingCount,
    stagingOrUnlinked,
    missing,
  };
});

function selectSmartView(view: SmartViewKey): void {
  smartView.value = view;
  selectedFolder.value = 'ALL';
}

function selectFolderNode(folderPath: string): void {
  selectedFolder.value = folderPath;
  smartView.value = 'all';
}

function resetFilters(): void {
  smartView.value = 'all';
  selectedFolder.value = 'ALL';
  searchQuery.value = '';
}

const scopeBaseFiles = computed<LocalFileRef[]>(() => {
  if (selectedFolder.value !== 'ALL') {
    return projectFiles.value.filter((f) => matchesFolder(f, selectedFolder.value));
  }
  if (smartView.value !== 'all') {
    return projectFiles.value.filter((f) => matchesSmartView(f, smartView.value));
  }
  return projectFiles.value;
});

const visibleFiles = computed<LocalFileRef[]>(() => {
  const q = searchQuery.value.trim().toLowerCase();
  if (!q) return scopeBaseFiles.value;
  return scopeBaseFiles.value.filter((f) => getAttribution(f.id).searchText.includes(q));
});

const hasActiveFilter = computed<boolean>(
  () => selectedFolder.value !== 'ALL' || smartView.value !== 'all' || searchQuery.value.trim().length > 0
);

const selectedFile = computed<LocalFileRef | null>(() => {
  return (
    projectFiles.value.find((f) => f.id === selectedFileId.value) ??
    visibleFiles.value[0] ??
    projectFiles.value[0] ??
    null
  );
});

const activePendingRelocation = computed(() => {
  const proj = activeProject.value;
  const pending = store.pendingRelocation;
  if (!proj || !pending) return null;
  if (pending.projectId !== proj.id || pending.unresolved.length === 0) return null;
  return pending;
});

watch(
  selectedFile,
  (f) => {
    if (f && selectedFileId.value !== f.id) {
      selectedFileId.value = f.id;
    }
  },
  { immediate: true }
);

function folderCount(folder: string): number {
  return projectFiles.value.filter((f) => matchesFolder(f, folder)).length;
}

function folderHasIssue(folder: string): boolean {
  return projectFiles.value.some(
    (f) => matchesFolder(f, folder) && (f.status === 'missing' || folder === '99-未归档')
  );
}

function fileIconEmoji(ext: string): string {
  const lower = ext.toLowerCase();
  if (lower === 'xlsx' || lower === 'xls' || lower === 'csv') return '📊';
  if (lower === 'm4a' || lower === 'mp3' || lower === 'wav') return '🎙';
  if (lower === 'png' || lower === 'jpg' || lower === 'jpeg' || lower === 'webp') return '🖼';
  if (lower === 'pptx' || lower === 'ppt') return '📽';
  return '📄';
}

function selectAndInspectFile(file: LocalFileRef): void {
  selectedFileId.value = file.id;
  store.openInspector('file', file.id);
}

function openContractForFile(projectId: string, contractId?: string): void {
  if (contractId) {
    store.selectedContractId = contractId;
  }
  store.navigate('contracts', projectId || null);
}

function availableItemsToLinkForFile(file: LocalFileRef): WorkItem[] {
  const attr = getAttribution(file.id);
  const linkedSet = new Set([
    ...attr.workItems.map((w) => w.id),
    ...attr.rawWorkItemIds,
  ]);
  return store.workItems
    .filter((w) => !linkedSet.has(w.id))
    .sort((a, b) => {
      const aSame = a.projectId === file.projectId ? 2 : a.relatedProjectIds.includes(file.projectId) ? 1 : 0;
      const bSame = b.projectId === file.projectId ? 2 : b.relatedProjectIds.includes(file.projectId) ? 1 : 0;
      if (bSame !== aSame) return bSame - aSame;
      return String(a.id || '').localeCompare(String(b.id || ''));
    });
}

function availableItemOptionsForFile(file: LocalFileRef): SearchableSelectOption[] {
  return availableItemsToLinkForFile(file).map((cand) => ({
    value: cand.id,
    label: `[${cand.type}] ${cand.id} · ${cand.title}`,
    keywords: `${cand.id} ${cand.type} ${cand.status} ${cand.title}`,
  }));
}

function handleQuickLinkFileToItem(file: LocalFileRef, target: Event | string): void {
  const targetId = typeof target === 'string'
    ? target
    : (target.target as HTMLSelectElement | null)?.value ?? '';
  if (!targetId) return;
  store.toggleWorkItemFileLink(targetId, file.id);
  linkingFileId.value = null;
}

function isStagingFolderName(folderPath: string): boolean {
  const top = normalizeDirPath(folderPath).split('/')[0] || '';
  return top === '99-未归档';
}

async function handleCheckMissingFiles(): Promise<void> {
  const proj = activeProject.value;
  if (!proj) return;
  if (window.desktop?.checkPathsExist) {
    checkingMissing.value = true;
    try {
      const result = await store.checkProjectFilePaths(proj.id);
      if (!result || activeProject.value?.id !== proj.id) return;
      if (result.total === 0) {
        store.pushToast('当前项目暂无绑定磁盘绝对路径的文件，可先执行「扫描校验磁盘」', 'info');
        return;
      }
      const { missing, okCount, skipped } = result;
      const skippedText = skipped ? `；${skipped} 份路径已变化或未能检测，请重新检测` : '';
      store.pushToast(
        missing > 0
          ? `失联检测完成：${okCount} 份路径有效，${missing} 份文件已失联（可点击一键修复或批量重定位根目录）${skippedText}`
          : `失联检测完成：${okCount} 份磁盘路径有效${skippedText}`,
        missing > 0 || skipped > 0 ? 'warn' : 'success'
      );
      if (missing > 0) {
        selectSmartView('missing');
      }
    } catch {
      store.pushToast('检测本地文件路径失败，请检查磁盘权限', 'error');
    } finally {
      checkingMissing.value = false;
    }
    return;
  }
  const missingLocal = projectFiles.value.filter((f) => f.status === 'missing').length;
  store.pushToast(
    missingLocal > 0
      ? `当前已标记 ${missingLocal} 份失联文件（真实磁盘检测需在 Electron 桌面端运行）`
      : '浏览器预览模式未检测到已标记失联的文件',
    missingLocal > 0 ? 'warn' : 'info'
  );
  if (missingLocal > 0) {
    selectSmartView('missing');
  }
}

async function bindOrRelocateToRawDirectory(proj: { id: string; code: string; name: string; rootPath: string }, rawDir: string): Promise<void> {
  const wasBound = Boolean(proj.rootPath);
  const oldRoot = proj.rootPath;
  scanning.value = true;
  try {
    const resolved = await store.resolveProjectFolderSelection(proj.id, rawDir, {
      code: proj.code,
      name: proj.name,
      createIfNeeded: true,
    });
    if (!resolved || activeProject.value?.id !== proj.id) return;
    const relocated = await store.relocateProjectRoot(proj.id, resolved.dir);
    if (!relocated || activeProject.value?.id !== proj.id) return;
    if (resolved.autoSubdir) {
      store.pushToast(`已在总目录下自动创建并绑定项目子目录：${resolved.dir}`, 'success');
    }
    if (wasBound && resolved.dir === oldRoot) {
      await loadDiskSubfolders();
      return;
    }
    const res = await store.syncProjectFilesFromDisk(proj.id);
    if (activeProject.value?.id !== proj.id) return;
    await loadDiskSubfolders();
    if (!res.ok) {
      const missingSuffix = res.missing > 0 ? `（既有映射中检测到 ${res.missing} 份路径失联）` : '';
      store.pushToast(`目录已绑定，但磁盘扫描失败：${res.scanError || '路径无效或无权限'}${missingSuffix}`, 'error');
    } else if (!resolved.autoSubdir || res.added > 0 || res.missing > 0) {
      const allReasons = [...new Set([...(res.truncationReasons ?? []), ...subfolderTruncationReasons.value])];
      if (allReasons.length > 0) {
        store.pushToast(
          `目录已绑定，但扫描不完整（新增 ${res.added} 份，失联 ${res.missing} 份）：${allReasons.join('；')}`,
          'warn'
        );
      } else {
        store.pushToast(`目录已绑定并完成扫描：新增 ${res.added} 份，失联 ${res.missing} 份`, 'success');
      }
    }
  } finally {
    scanning.value = false;
  }
}

async function handleBindOrRelocateDirectory(): Promise<void> {
  const proj = activeProject.value;
  if (!proj) return;
  if (window.desktop?.selectDirectory) {
    try {
      const dir = await window.desktop.selectDirectory(proj.rootPath ? parentDirectoryPath(proj.rootPath) : undefined);
      if (!dir) return;
      if (!window.desktop.batchRelocate) {
        store.pushToast('当前环境无法安全绑定项目目录，请使用桌面端重试。', 'warn');
        return;
      }
      await bindOrRelocateToRawDirectory(proj, dir);
    } catch {
      store.pushToast('目录选择或重定位失败，请检查系统权限', 'error');
    }
    return;
  }
  store.pushToast('当前环境无法安全绑定项目目录，请使用桌面端重试。', 'warn');
}

async function handleQuickCreateSubdirInBase(): Promise<void> {
  const proj = activeProject.value;
  const base = configuredBaseDir.value.trim();
  if (!proj || !base) return;
  if (!window.desktop?.batchRelocate) {
    store.pushToast('当前环境无法安全绑定项目目录，请使用桌面端重试。', 'warn');
    return;
  }
  try {
    await bindOrRelocateToRawDirectory(proj, base);
  } catch {
    store.pushToast('创建总目录下项目子文件夹失败，请检查权限', 'error');
  }
}

function handleBatchSubfolderRelocate(): void {
  const proj = activeProject.value;
  if (!proj) return;
  const oldP = oldSubfolderPrefix.value.trim();
  const newP = newSubfolderPrefix.value.trim();
  if (!oldP || !newP) {
    store.pushToast('请填写旧子目录路径前缀与新子目录路径前缀', 'warn');
    return;
  }
  const count = store.batchRelocateSubfolder(proj.id, oldP, newP);
  if (count === 0) {
    store.pushToast(`未匹配到以「${oldP}」开头的已跟踪文件`, 'warn');
    return;
  }
  oldSubfolderPrefix.value = '';
  newSubfolderPrefix.value = '';
  showSubfolderRelocate.value = false;
}

function openMoveRenameEditor(file: LocalFileRef): void {
  if (editingFileId.value === file.id) {
    editingFileId.value = null;
    return;
  }
  editingFileId.value = file.id;
  const dirs = allFolderPaths.value;
  editTargetFolder.value = dirs.includes(file.folder)
    ? file.folder
    : dirs.includes('04 工作记录')
      ? '04 工作记录'
      : dirs[0] ?? '04 工作记录';
  editNewName.value = file.name;
}

async function submitMoveRename(file: LocalFileRef): Promise<void> {
  const nextName = editNewName.value.trim();
  if (!nextName) {
    store.pushToast('文件名不能为空', 'warn');
    return;
  }
  movingFile.value = true;
  try {
    const ok = await store.moveOrRenameFile(file.id, editTargetFolder.value, nextName);
    if (ok) {
      editingFileId.value = null;
      await loadDiskSubfolders();
    }
  } finally {
    movingFile.value = false;
  }
}

function handleTrashFileClick(file: LocalFileRef): void {
  editingFileId.value = null;
  store.openConfirmDialog({
    title: '确认移至系统回收站',
    message: `确定要将「${file.name}」移至系统回收站并移除关联吗？${file.absolutePath ? `（磁盘路径：${file.absolutePath}）` : '（未绑定磁盘真实路径，仅清除关联记录）'}`,
    confirmText: '移至回收站',
    danger: true,
    onConfirm: () => {
      void store.trashFileAndUnlink(file.id);
    },
  });
}

async function handleSyncDirectory(): Promise<void> {
  const proj = activeProject.value;
  if (!proj) return;
  if (!proj.rootPath) {
    store.pushToast('请先为该项目「绑定本地目录」后再执行扫描校验', 'warn');
    return;
  }
  if (!window.desktop?.scanDirectory) {
    store.pushToast('「扫描校验磁盘」需在 Electron 桌面端运行', 'warn');
    return;
  }
  scanning.value = true;
  try {
    const res = await store.syncProjectFilesFromDisk(proj.id);
    await loadDiskSubfolders();
    if (!res.ok) {
      const missingSuffix = res.missing > 0 ? `（既有映射中检测到 ${res.missing} 份路径失联）` : '';
      store.pushToast(`磁盘目录扫描失败：${res.scanError || '路径无效或无权限'}${missingSuffix}`, 'error');
    } else {
      const allReasons = [...new Set([...(res.truncationReasons ?? []), ...subfolderTruncationReasons.value])];
      if (allReasons.length > 0) {
        store.pushToast(
          `扫描不完整（新增映射 ${res.added} 份，路径失联 ${res.missing} 份）：${allReasons.join('；')}`,
          'warn'
        );
      } else {
        store.pushToast(`扫描校验完成：新增映射 ${res.added} 份，路径失联 ${res.missing} 份`, 'info');
      }
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : '请确认本地目录存在且可读';
    store.pushToast(`扫描本地目录失败：${msg}`, 'error');
  } finally {
    scanning.value = false;
  }
}

async function handleInitFolders(): Promise<void> {
  const proj = activeProject.value;
  if (!proj) return;
  if (!proj.rootPath) {
    store.pushToast('请先绑定本地项目根目录，再按模板初始化目录', 'warn');
    return;
  }
  try {
    const res = await store.initFoldersForProject(proj.rootPath);
    if (!res) return;
    await loadDiskSubfolders();
    store.pushToast(
      res.created.length > 0
        ? `已在 ${proj.rootPath} 按模板创建 ${res.created.length} 个目录`
        : `已校验 ${proj.rootPath} 下的模板目录完整（共 ${folderTemplates.value.length} 个）`,
      'success'
    );
  } catch {
    store.pushToast('按模板初始化目录失败，请检查本地路径写入权限', 'error');
  }
}

async function handleAddLocalFiles(): Promise<void> {
  const proj = activeProject.value;
  if (!proj) return;
  const targetFolder = selectedFolder.value === 'ALL' ? '99-未归档' : selectedFolder.value;

  if (window.desktop?.selectFiles) {
    try {
      const picked = await window.desktop.selectFiles();
      if (picked.length === 0) return;
      for (const file of picked) {
        store.addLocalFileReference(
          proj.id,
          targetFolder,
          file.name,
          file.ext,
          file.absolutePath,
          file.size,
          {
            sizeBytes: file.sizeBytes,
            mtimeMs: file.mtimeMs,
            sha256Prefix: file.sha256Prefix,
          }
        );
      }
      if (picked.length > 1) {
        store.pushToast(`已添加 ${picked.length} 份本地文件引用至 ${targetFolder}`, 'success');
      }
    } catch {
      store.pushToast('选取本地文件失败，请重试', 'error');
    }
    return;
  }

  store.pushToast('「添加本地文件引用」可在桌面端打开系统文件对话框，当前也可直接拖入文件', 'info');
}

async function handleRevealPath(targetPath: string | undefined): Promise<void> {
  if (!targetPath) return;
  if (window.desktop?.revealLocalPath) {
    try {
      await window.desktop.revealLocalPath(targetPath);
    } catch {
      store.pushToast('无法打开本地路径', 'error');
    }
  } else {
    store.pushToast('打开本地文件夹仅在 Electron 桌面端可用', 'warn');
  }
}

function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function handleNativeDrop(event: DragEvent): void {
  isDragOver.value = false;
  const proj = activeProject.value;
  if (!proj) return;
  const droppedFiles = event.dataTransfer?.files;
  if (!droppedFiles || droppedFiles.length === 0) return;

  const targetFolder = selectedFolder.value === 'ALL' ? '99-未归档' : selectedFolder.value;
  Array.from(droppedFiles).forEach((file) => {
    const ext = file.name.includes('.')
      ? file.name.split('.').pop()?.toLowerCase() || 'file'
      : 'file';
    const nativePath = (file as File & { path?: string }).path;
    store.addLocalFileReference(
      proj.id,
      targetFolder,
      file.name,
      ext,
      nativePath,
      formatFileSize(file.size),
      { sizeBytes: file.size }
    );
  });
}
</script>

<template>
  <div>
    <!-- View Header -->
    <div class="view-header">
      <div>
        <div class="view-title-row">
          <h1 class="view-title">
            {{ activeProject ? `${activeProject.name} · 项目资料工作台` : '项目资料工作台' }}
          </h1>
          <select
            v-if="!store.scopedProject && store.projects.length > 0"
            v-model="selectedProjectId"
            class="mini-select"
            aria-label="切换资料库所属项目"
          >
            <option v-for="p in store.projects" :key="p.id" :value="p.id">
              {{ p.code }} · {{ p.name }}
            </option>
          </select>
        </div>
        <p class="view-subtitle">
          物理文件留在本地磁盘原处（不写 EXIF、不建软链接、不做 NAS 拷贝）；按标准项目目录组织，强化工作事项、合同材料与会议纪要的业务归属联动。
        </p>
      </div>

      <div v-if="activeProject" class="view-toolbar">
        <button type="button" class="btn-primary" @click="handleAddLocalFiles">
          <FilePlus2 :size="13" />
          <span>添加本地文件引用</span>
        </button>
      </div>
    </div>

    <!-- Tier 2 Filter / Directory Maintenance Bar -->
    <div v-if="activeProject" class="view-filter-bar">
      <div class="filter-group">
        <button
          type="button"
          class="btn-secondary"
          :disabled="scanning"
          :title="
            activeProject.rootPath && projectFiles.length > 0
              ? '整个项目目录迁移或改名后，选择新根目录按相对路径与只读指纹批量重映射'
              : '为项目绑定本地硬盘根目录并扫描文件'
          "
          @click="handleBindOrRelocateDirectory"
        >
          <FolderOpen :size="13" />
          <span>{{ activeProject.rootPath ? '更换 / 重定位根目录' : '绑定/重定位根目录' }}</span>
        </button>
        <button
          v-if="!activeProject.rootPath && configuredBaseDir"
          type="button"
          class="btn-secondary"
          :disabled="scanning"
          :title="`在总目录（${configuredBaseDir}）下自动建立当前项目的独立文件夹并绑定`"
          @click="handleQuickCreateSubdirInBase"
        >
          <FolderPlus :size="13" />
          <span>总目录下建子目录</span>
        </button>
        <button
          type="button"
          class="btn-secondary"
          :disabled="checkingMissing || scanning"
          title="逐一核验已跟踪文件在磁盘上的存在性，标出失联文件"
          @click="handleCheckMissingFiles"
        >
          <ShieldAlert :size="13" />
          <span>{{ checkingMissing ? '检测中...' : '检测失联文件' }}</span>
        </button>
        <button
          type="button"
          class="btn-secondary"
          :class="{ 'btn-toggle-active': showSubfolderRelocate }"
          @click="showSubfolderRelocate = !showSubfolderRelocate"
        >
          <ArrowRightLeft :size="13" />
          <span>子目录改名批量映射</span>
        </button>
        <button
          type="button"
          class="btn-secondary"
          :disabled="scanning"
          @click="handleSyncDirectory"
        >
          <RefreshCw :size="13" />
          <span>{{ scanning ? '扫描校验中...' : '扫描校验磁盘' }}</span>
        </button>
        <button type="button" class="btn-secondary" @click="handleInitFolders">
          <FolderPlus :size="13" />
          <span>按模板初始化目录</span>
        </button>
      </div>
    </div>

    <!-- Collapsible Inline Subfolder Rename Batch Mapping Bar -->
    <form
      v-if="activeProject && showSubfolderRelocate"
      class="panel-card"
      @submit.prevent="handleBatchSubfolderRelocate"
    >
      <div class="panel-head">
        <div class="panel-title">
          <ArrowRightLeft :size="13" />
          <span>子目录改名批量映射（按相对路径前缀一键重映射，保留所有 FileID 与事项引用）</span>
        </div>
        <button type="button" class="text-btn" @click="showSubfolderRelocate = false">收起</button>
      </div>
      <div class="panel-body padded relocate-form-body">
        <input
          v-model="oldSubfolderPrefix"
          type="text"
          class="mini-input mono relocate-input"
          placeholder="旧子目录前缀（例如：04 工作记录/一期需求）"
          aria-label="旧子目录前缀"
        />
        <span class="relocate-arrow">→</span>
        <input
          v-model="newSubfolderPrefix"
          type="text"
          class="mini-input mono relocate-input"
          placeholder="新子目录前缀（例如：04 工作记录/V2需求）"
          aria-label="新子目录前缀"
        />
        <button
          type="submit"
          class="btn-primary"
          :disabled="!oldSubfolderPrefix.trim() || !newSubfolderPrefix.trim()"
        >
          执行批量重映射
        </button>
        <button type="button" class="btn-secondary" @click="showSubfolderRelocate = false">
          取消
        </button>
      </div>
    </form>

    <!-- Prominent Pending Batch Relocation Confirmation Panel -->
    <div
      v-if="activePendingRelocation"
      class="panel-card pending-reloc-card"
    >
      <div class="panel-head pending-reloc-head">
        <div class="panel-title pending-reloc-title">
          <AlertTriangle :size="14" />
          <span>
            批量重定位待确认项（{{ activePendingRelocation.unresolved.length }} 份文件未能自动精确匹配，拒绝静默误判，请逐一确认关联）
          </span>
        </div>
        <button
          type="button"
          class="btn-ghost btn-ghost-xs"
          @click="store.pendingRelocation = null"
        >
          暂缓处理
        </button>
      </div>
      <div class="panel-body padded pending-reloc-body">
        <div
          v-for="item in activePendingRelocation.unresolved"
          :key="item.fileId"
          class="section-block pending-reloc-item"
        >
          <div class="pending-reloc-row">
            <div class="pending-reloc-meta">
              <span class="pill danger pill-square mono">{{ item.fileId }}</span>
              <strong class="pending-reloc-name">{{ item.oldName }}</strong>
              <span class="mono pending-reloc-path">
                原路径：{{ item.oldRelativePath }}
              </span>
            </div>
            <span class="pill slate tabular">
              候选 {{ item.candidates.length }} 项
            </span>
          </div>

          <div v-if="item.candidates.length > 0" class="source-chip-list">
            <div
              v-for="cand in item.candidates"
              :key="cand.absolutePath"
              class="source-row"
            >
              <div class="cand-info">
                <div class="cand-title-row">
                  <strong class="mono cand-path">
                    {{ cand.relativePath }}
                  </strong>
                  <span
                    class="pill"
                    :class="cand.confidence === 'high' ? 'ok' : 'warn'"
                  >
                    {{ cand.confidence === 'high' ? '高置信度' : '需核对' }} · {{ cand.reason }}
                  </span>
                </div>
              </div>
              <button
                type="button"
                class="btn-primary btn-primary-xs"
                @click="store.applyRelocationCandidate(item.fileId, cand)"
              >
                <Check :size="12" />
                <span>确认关联</span>
              </button>
            </div>
          </div>
          <div v-else class="empty-cand-hint">
            新根目录中未发现内容指纹或同名候选文件；可检查文件是否已被移出项目目录，或在下方列表中选择「移除关联」。
          </div>
        </div>
      </div>
    </div>

    <!-- Scan Failure or Truncation Inline Alert Banner -->
    <div
      v-if="activeProject && activeScanAlert"
      role="alert"
      class="panel-card scan-alert-card"
      :class="activeScanAlert.level === 'danger' ? 'scan-alert-danger' : 'scan-alert-warn'"
    >
      <div class="panel-body padded scan-alert-body">
        <div class="scan-alert-main">
          <AlertTriangle
            :size="15"
            class="scan-alert-icon"
            :class="activeScanAlert.level === 'danger' ? 'scan-alert-icon--danger' : 'scan-alert-icon--warn'"
          />
          <div class="scan-alert-text">
            <div
              class="scan-alert-title"
              :class="{ 'scan-alert-title--danger': activeScanAlert.level === 'danger' }"
            >
              {{ activeScanAlert.title }}
            </div>
            <div
              v-for="(reason, rIdx) in activeScanAlert.reasons"
              :key="rIdx"
              class="scan-alert-reason"
            >
              · {{ reason }}
            </div>
          </div>
        </div>
        <button
          type="button"
          class="btn-secondary btn-secondary-sm"
          :disabled="scanning"
          @click="handleSyncDirectory"
        >
          <RefreshCw :size="12" />
          <span>重新扫描校验</span>
        </button>
      </div>
    </div>

    <!-- Empty Workspace State -->
    <div v-if="!activeProject" class="panel-card">
      <div class="panel-body padded empty-workspace-body">
        <div class="empty-workspace-title">尚未创建项目，暂无可映射的本地目录</div>
        <div class="empty-workspace-desc">
          先新建一个项目并绑定本地硬盘文件夹，即可使用六段标准项目目录（含 <code>04 工作记录/&lt;合同&gt;/&lt;模块&gt;/&lt;需求或任务&gt;</code>），扫描本地磁盘文件并关联工作事项、合同材料与会议纪要。
        </div>
        <button
          type="button"
          class="btn-primary"
          @click="store.newProjectModalOpen = true"
        >
          <FolderPlus :size="13" />
          <span>新建首个项目并绑定文件夹</span>
        </button>
      </div>
    </div>

    <!-- 2-Pane Project File Workbench -->
    <div v-else class="workbench-layout">
      <!-- Left Pane: Business Smart Views + Standard Folder Tree -->
      <aside class="workbench-pane workbench-pane-left">
        <div class="workbench-pane-head">
          <span>业务智能视图</span>
          <span class="mono pane-head-meta">业务归属</span>
        </div>

        <div class="workbench-pane-scroll">
          <!-- Top Section: Smart Business Views -->
          <div class="smart-views-list" role="navigation" aria-label="业务智能视图">
            <button
              v-for="sv in smartViewItems"
              :key="sv.key"
              type="button"
              class="smart-view-btn"
              :class="{
                active: selectedFolder === 'ALL' && smartView === sv.key,
                'smart-view-btn--danger': sv.key === 'missing' && sv.count > 0,
              }"
              @click="selectSmartView(sv.key)"
            >
              <span class="smart-view-label">{{ sv.label }}</span>
              <span
                class="nav-badge tabular"
                :class="{
                  danger: sv.key === 'missing' && sv.count > 0,
                  warn: (sv.key === 'staging' || sv.key === 'unlinked') && sv.count > 0,
                  accent: sv.tone === 'accent' && sv.count > 0,
                  'nav-badge--empty': sv.count === 0,
                }"
              >
                {{ sv.count }}
              </span>
            </button>
          </div>

          <div class="left-section-divider">
            <span>标准项目目录树 ({{ folderTree.length }})</span>
          </div>

          <div class="root-path-row">
            <span class="mono root-path-text">
              {{ activeProject.rootPath || '尚未绑定本地目录' }}
            </span>
            <button
              v-if="activeProject.rootPath"
              type="button"
              class="icon-btn root-reveal-btn"
              title="在文件管理器中显示根目录"
              @click="handleRevealPath(activeProject.rootPath)"
            >
              <FolderSearch :size="12" />
            </button>
          </div>

          <div class="folder-tree-list">
            <div
              v-for="node in visibleFolderTree"
              :key="node.path"
              class="folder-node"
              :class="{ active: selectedFolder === node.path }"
              :style="{ paddingLeft: `${8 + node.depth * 12}px` }"
              :title="node.path"
            >
              <button
                v-if="foldersWithChildren.has(node.path)"
                type="button"
                class="icon-btn folder-collapse-btn"
                :aria-label="`${collapsedFolders.has(node.path) ? '展开' : '收起'}目录 ${node.name}`"
                :aria-expanded="!collapsedFolders.has(node.path)"
                @click.stop="toggleFolderCollapse(node.path)"
              >
                <ChevronRight v-if="collapsedFolders.has(node.path)" :size="12" />
                <ChevronDown v-else :size="12" />
              </button>
              <span v-else class="folder-collapse-spacer" aria-hidden="true" />
              <button
                type="button"
                class="folder-select-btn"
                :aria-label="`筛选目录 ${node.path}`"
                @click="selectFolderNode(node.path)"
              >
                <span class="folder-label-text">
                  📁 {{ node.name }}
                  <span
                    v-if="node.depth === 0 && isStagingFolderName(node.path)"
                    class="staging-tag"
                    title="待归档暂存目录"
                  >
                    (暂存)
                  </span>
                </span>
                <span
                  class="nav-badge tabular"
                  :class="{
                    danger: folderHasIssue(node.path) && folderCount(node.path) > 0,
                    'nav-badge--empty': folderCount(node.path) === 0,
                  }"
                >
                  {{ folderCount(node.path) }}
                </span>
              </button>
            </div>
          </div>
        </div>
      </aside>

      <!-- Right Pane: File Ledger & Business Attribution Workbench -->
      <section class="workbench-pane workbench-pane-main">
        <div class="workbench-pane-head workbench-pane-head--wrap">
          <div class="pane-title-group">
            <span class="pane-title-truncate">
              {{ selectedFolder !== 'ALL' ? `目录 · ${selectedFolder}` : activeSmartViewLabel }}
            </span>
            <span class="pill slate tabular">
              {{ visibleFiles.length }} / {{ scopeBaseFiles.length }} 份
            </span>
            <button
              v-if="hasActiveFilter"
              type="button"
              class="text-btn"
              @click="resetFilters"
            >
              重置筛选
            </button>
          </div>
          <div class="pane-head-actions">
            <button
              type="button"
              class="btn-primary btn-primary-compact"
              @click="handleAddLocalFiles"
            >
              <FilePlus2 :size="12" />
              <span>添加本地文件引用</span>
            </button>
          </div>
        </div>

        <!-- Compact Summary Strip + Attribution Search -->
        <div class="workbench-summary-bar">
          <div class="summary-chips">
            <div class="summary-chip">
              <span class="summary-chip-label">总资料数</span>
              <strong class="summary-chip-val tabular">{{ summaryStats.total }}</strong>
            </div>
            <div class="summary-chip">
              <span class="summary-chip-label">已关联业务对象</span>
              <strong class="summary-chip-val summary-chip-val--ok tabular">
                {{ summaryStats.attributed }}
              </strong>
              <span class="summary-chip-sub tabular">
                事项 {{ summaryStats.workItemCount }} · 合同 {{ summaryStats.contractCount }} · 会议 {{ summaryStats.meetingCount }}
              </span>
            </div>
            <button
              type="button"
              class="summary-chip summary-chip--btn"
              :class="{ 'summary-chip--warn': summaryStats.stagingOrUnlinked > 0 }"
              @click="selectSmartView(smartView === 'unlinked' ? 'staging' : 'unlinked')"
            >
              <span class="summary-chip-label">待归档/游离文件</span>
              <strong class="summary-chip-val tabular">{{ summaryStats.stagingOrUnlinked }}</strong>
            </button>
            <button
              type="button"
              class="summary-chip summary-chip--btn"
              :class="{ 'summary-chip--danger': summaryStats.missing > 0 }"
              @click="selectSmartView('missing')"
            >
              <span class="summary-chip-label">路径失联数</span>
              <strong class="summary-chip-val tabular">{{ summaryStats.missing }}</strong>
            </button>
          </div>

          <div class="workbench-search-wrap">
            <Search :size="13" class="workbench-search-icon" />
            <input
              v-model="searchQuery"
              type="text"
              class="mini-input workbench-search-input"
              placeholder="搜索文件名、路径、关联事项/合同/会议..."
              aria-label="搜索项目资料"
            />
            <button
              v-if="searchQuery"
              type="button"
              class="icon-btn workbench-search-clear"
              aria-label="清空搜索"
              @click="searchQuery = ''"
            >
              <X :size="12" />
            </button>
          </div>
        </div>

        <div
          class="drop-zone-banner"
          :class="{ 'drag-over': isDragOver }"
          @dragover.prevent="isDragOver = true"
          @dragleave="isDragOver = false"
          @drop.prevent="handleNativeDrop"
        >
          <span>📎 从资源管理器拖入文件到此，仅建立引用不复制原件（物理文件仍留原地）</span>
          <span class="mono drop-target-hint">
            → {{ selectedFolder === 'ALL' ? '99-未归档' : selectedFolder }}
          </span>
        </div>

        <div class="workbench-pane-scroll workbench-pane-scroll--flush">
          <table class="dense-table">
            <thead>
              <tr>
                <th class="cell-wrap">文件名 / 目录路径</th>
                <th class="col-attribution">业务归属（事项 / 合同 / 会议）</th>
                <th class="col-nowrap">大小 / 更新</th>
                <th class="col-right col-nowrap">操作</th>
              </tr>
            </thead>
            <tbody>
              <template v-for="f in visibleFiles" :key="f.id">
                <tr
                  :class="{
                    selected:
                      (store.inspector?.type === 'file' && store.inspector.id === f.id) ||
                      selectedFile?.id === f.id,
                  }"
                  @click="selectAndInspectFile(f)"
                >
                  <td class="cell-wrap">
                    <div class="file-name-row">
                      <span class="file-emoji">{{ fileIconEmoji(f.ext) }}</span>
                      <span class="file-name-text">{{ f.name }}</span>
                      <span
                        v-if="getAttribution(f.id).isActivityOutput"
                        class="pill violet pill-square pill-xs"
                        :title="
                          getAttribution(f.id).activityMeta
                            ? `单次推进产出 · ${getAttribution(f.id).activityMeta?.act.date}：${getAttribution(f.id).activityMeta?.act.text}`
                            : `单次推进产出 (${f.activityId || '推进附件'})`
                        "
                      >
                        推进附件
                      </span>
                    </div>
                    <div class="mono file-relpath">
                      {{ f.relativePath && f.relativePath !== f.name ? f.relativePath : `${f.folder}/${f.name}` }}
                    </div>
                    <div
                      v-if="f.status === 'missing'"
                      class="file-status-missing"
                    >
                      ⚠ 本地原路径已变更/失联
                    </div>
                    <div
                      v-else-if="getAttribution(f.id).isStaging"
                      class="file-status-unsorted"
                    >
                      ● 99-未归档暂存文件
                    </div>
                  </td>

                  <td class="cell-wrap-sm" @click.stop>
                    <div class="file-links-wrap">
                      <!-- 1. WorkItem attribution pills -->
                      <span
                        v-for="wi in getAttribution(f.id).workItems"
                        :key="wi.id"
                        class="attr-pill attr-pill--item"
                        :title="`[${wi.type}] ${wi.id} · ${wi.title}`"
                        @click="store.openInspector('item', wi.id)"
                      >
                        <span class="file-link-label">
                          {{ wi.type }}·{{ wi.id }} {{ wi.title }}
                        </span>
                        <button
                          v-if="getAttribution(f.id).directWorkItemIds.has(wi.id)"
                          type="button"
                          title="解除事项关联"
                          aria-label="解除事项关联"
                          class="file-link-unlink"
                          @click.stop="store.toggleWorkItemFileLink(wi.id, f.id)"
                        >
                          ×
                        </button>
                      </span>
                      <span
                        v-for="rawId in getAttribution(f.id).rawWorkItemIds"
                        :key="rawId"
                        class="attr-pill attr-pill--item"
                        @click="store.openInspector('item', rawId)"
                      >
                        {{ rawId }}
                      </span>

                      <!-- 2. Contract & Installment attribution pills -->
                      <button
                        v-for="ctRef in getAttribution(f.id).contracts"
                        :key="ctRef.key"
                        type="button"
                        class="attr-pill"
                        :class="ctRef.kind === 'contract' ? 'attr-pill--contract' : 'attr-pill--installment'"
                        :title="ctRef.detail"
                        @click="openContractForFile(f.projectId, ctRef.contract.id)"
                      >
                        <span class="file-link-label">{{ ctRef.label }}</span>
                      </button>
                      <button
                        v-if="getAttribution(f.id).inContractFolder && getAttribution(f.id).contracts.length === 0"
                        type="button"
                        class="attr-pill attr-pill--contract-dir"
                        title="归档于 02 合同材料目录，点击查看项目合同台账"
                        @click="openContractForFile(f.projectId, projectContracts[0]?.id)"
                      >
                        📁 02 合同材料
                      </button>

                      <!-- 3. Meeting attribution pills -->
                      <button
                        v-for="mtg in getAttribution(f.id).meetings"
                        :key="mtg.id"
                        type="button"
                        class="attr-pill attr-pill--meeting"
                        :title="`打开会议记录 ${mtg.id} · ${mtg.title}`"
                        @click="store.openMeeting(mtg.id)"
                      >
                        <span class="file-link-label">🎙 会议资料 · {{ mtg.title }}</span>
                      </button>

                      <!-- 4. Unlinked orphan hint + quick actions -->
                      <span
                        v-if="!getAttribution(f.id).hasBusinessLink"
                        class="pill slate pill-square"
                      >
                        未关联业务对象
                      </span>

                      <button
                        v-if="availableItemsToLinkForFile(f).length > 0 && linkingFileId !== f.id"
                        type="button"
                        class="btn-ghost btn-link-item"
                        title="将该文件关联到需求或任务"
                        @click="linkingFileId = f.id"
                      >
                        <Link2 :size="11" />
                        <span>+ 关联事项</span>
                      </button>
                      <div v-if="linkingFileId === f.id" class="file-link-picker">
                        <SearchableSelect
                          action-mode
                          class="file-link-select"
                          trigger-class="mini-select mini-select-inline"
                          aria-label="选择要关联的需求或任务"
                          placeholder="+ 选择需求/任务..."
                          search-placeholder="搜索需求/任务编号或标题..."
                          :empty-option="{ value: '', label: '+ 选择需求/任务...' }"
                          :options="availableItemOptionsForFile(f)"
                          @change="handleQuickLinkFileToItem(f, $event)"
                        />
                        <button
                          type="button"
                          class="btn-ghost file-link-cancel"
                          title="取消关联选择"
                          aria-label="取消关联选择"
                          @click="linkingFileId = null"
                        >
                          <X :size="11" />
                        </button>
                      </div>

                      <button
                        v-if="getAttribution(f.id).isStaging"
                        type="button"
                        class="btn-ghost btn-archive-quick"
                        title="将暂存文件归档移动到标准项目目录"
                        @click="openMoveRenameEditor(f)"
                      >
                        <FolderInput :size="11" />
                        <span>归档移动</span>
                      </button>
                    </div>
                  </td>

                  <td class="tabular file-meta-cell">
                    <div>{{ f.size }}</div>
                    <div>{{ f.updatedAt.slice(5) }}</div>
                  </td>

                  <td class="col-right col-nowrap" @click.stop>
                    <div class="row-icon-actions">
                      <button
                        v-if="f.absolutePath"
                        type="button"
                        class="row-icon-btn"
                        title="在系统文件管理器中定位该文件"
                        @click="handleRevealPath(f.absolutePath)"
                      >
                        <FolderOpen :size="13" />
                      </button>
                      <button
                        v-if="f.status === 'missing'"
                        type="button"
                        class="row-icon-btn active"
                        title="一键修复失联路径"
                        @click="store.relinkFile(f.id)"
                      >
                        <Wrench :size="13" />
                      </button>
                      <button
                        v-if="getAttribution(f.id).isStaging"
                        type="button"
                        class="row-icon-btn row-icon-warn"
                        title="一键归档至 04 工作记录"
                        @click="store.archiveUnsortedFile(f.id, '04 工作记录')"
                      >
                        <FolderInput :size="13" />
                      </button>
                      <button
                        type="button"
                        class="row-icon-btn"
                        :class="{ active: editingFileId === f.id }"
                        title="移动文件到其他目录 / 重命名"
                        @click="openMoveRenameEditor(f)"
                      >
                        <FolderOutput :size="13" />
                      </button>
                      <button
                        type="button"
                        class="row-icon-btn danger"
                        title="移至系统回收站（需弹窗确认）"
                        @click="handleTrashFileClick(f)"
                      >
                        <Trash2 :size="13" />
                      </button>
                    </div>
                  </td>
                </tr>

                <!-- Inline Real Disk Move / Rename Drawer Row -->
                <tr
                  v-if="editingFileId === f.id"
                  class="move-drawer-row"
                  @click.stop
                >
                  <td colspan="4" class="move-drawer-cell">
                    <form
                      class="move-drawer-form"
                      @submit.prevent="submitMoveRename(f)"
                    >
                      <span class="pill accent pill-square pill-noshrink">
                        磁盘移动/重命名
                      </span>
                      <select
                        v-model="editTargetFolder"
                        class="mini-select"
                        aria-label="目标标准目录"
                      >
                        <option v-for="dir in allFolderPaths" :key="dir" :value="dir">
                          {{ dir }}
                        </option>
                      </select>
                      <input
                        v-model="editNewName"
                        type="text"
                        class="mini-input mono move-name-input"
                        placeholder="输入新文件名（含扩展名）"
                        aria-label="新文件名"
                      />
                      <button
                        type="submit"
                        class="btn-primary btn-compact-sm"
                        :disabled="movingFile || !editNewName.trim()"
                      >
                        <Check :size="12" />
                        <span>{{ movingFile ? '移动中...' : '确认移动并更新路径' }}</span>
                      </button>
                      <button
                        type="button"
                        class="btn-secondary btn-compact-sm"
                        @click="editingFileId = null"
                      >
                        取消
                      </button>
                    </form>
                  </td>
                </tr>
              </template>
              <tr v-if="visibleFiles.length === 0">
                <td colspan="4" class="table-empty-cell">
                  {{
                    hasActiveFilter
                      ? '当前筛选条件或搜索关键词下暂无匹配文件'
                      : '当前目录按需留空（拒绝无效空文件夹堆积）'
                  }}
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </section>
    </div>
  </div>
</template>

<style scoped>
/* 2-Pane Project File Workbench Layout */
.workbench-layout {
  display: grid;
  grid-template-columns: 244px minmax(0, 1fr);
  border: 1px solid var(--border-hairline);
  border-radius: var(--radius-md);
  background: var(--bg-surface);
  height: calc(100vh - 226px);
  min-height: 460px;
  overflow: hidden;
}

@container main-canvas (max-width: 760px) {
  .workbench-layout {
    grid-template-columns: 1fr;
    height: auto;
  }
}

.workbench-pane {
  display: flex;
  flex-direction: column;
  min-height: 0;
}

.workbench-pane-left {
  background: var(--bg-shell);
  border-right: 1px solid var(--border-hairline);
}

.workbench-pane-main {
  min-width: 0;
  background: var(--bg-surface);
}

@container main-canvas (max-width: 760px) {
  .workbench-pane-left {
    border-right: none;
    border-bottom: 1px solid var(--border-hairline);
  }
}

.workbench-pane-head {
  padding: 8px 10px;
  background: var(--bg-surface-2);
  border-bottom: 1px solid var(--border-hairline);
  font-size: 11.5px;
  font-weight: 650;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.workbench-pane-head--wrap {
  flex-wrap: wrap;
}

.pane-title-group {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
  flex: 1;
}

.workbench-pane-scroll {
  flex: 1;
  overflow-y: auto;
  padding: 6px;
}

.workbench-pane-scroll--flush {
  padding: 0;
  overflow: auto;
}

/* Smart Business Views */
.smart-views-list {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.smart-view-btn {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  width: 100%;
  padding: 5px 8px;
  border: 1px solid transparent;
  border-radius: var(--radius-xs);
  background: transparent;
  font-size: 12px;
  text-align: left;
  color: var(--text-secondary);
  cursor: pointer;
}

.smart-view-btn:hover {
  background: var(--bg-hover);
  color: var(--text-primary);
}

.smart-view-btn.active {
  background: var(--bg-active);
  color: var(--accent);
  font-weight: 600;
}

.smart-view-btn--danger:not(.active) .smart-view-label {
  color: var(--danger);
  font-weight: 550;
}

.smart-view-label {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.left-section-divider {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin: 10px 4px 4px;
  padding-top: 8px;
  border-top: 1px solid var(--border-hairline);
  font-size: 11px;
  font-weight: 650;
  color: var(--text-muted);
}

.folder-tree-list {
  display: flex;
  flex-direction: column;
  gap: 1px;
}

.folder-node {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 4px;
  width: 100%;
  padding: 4px 8px;
  border: none;
  border-radius: var(--radius-xs);
  background: transparent;
  font-size: 12px;
  text-align: left;
  color: var(--text-secondary);
}

.folder-node:hover {
  background: var(--bg-hover);
  color: var(--text-primary);
}

.folder-node.active {
  background: var(--bg-active);
  color: var(--accent);
  font-weight: 600;
}

.nav-badge {
  font-family: var(--font-mono);
  font-size: 10.5px;
  font-weight: 600;
  padding: 0 5px;
  line-height: 17px;
  border-radius: 99px;
  background: var(--bg-code);
  color: var(--text-muted);
  flex-shrink: 0;
}

.nav-badge.accent {
  background: var(--accent-soft);
  color: var(--accent);
}

.nav-badge.warn {
  background: var(--warn-soft);
  color: var(--warn);
}

.nav-badge.danger {
  background: var(--danger-soft);
  color: var(--danger);
}

.nav-badge--empty {
  opacity: 0.65;
}

/* Summary Strip & Search Bar */
.workbench-summary-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px 12px;
  flex-wrap: wrap;
  padding: 8px 10px;
  background: var(--bg-surface);
  border-bottom: 1px solid var(--border-hairline);
}

.summary-chips {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
}

.summary-chip {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 4px 9px;
  border-radius: var(--radius-sm);
  border: 1px solid var(--border-hairline);
  background: var(--bg-surface-2);
  font-size: 11.5px;
  color: var(--text-secondary);
}

.summary-chip--btn {
  cursor: pointer;
}

.summary-chip--btn:hover {
  background: var(--bg-hover);
  border-color: var(--border-strong);
}

.summary-chip--warn {
  border-color: rgba(217, 119, 6, 0.35);
  background: var(--warn-soft);
  color: var(--warn);
}

.summary-chip--danger {
  border-color: rgba(220, 38, 38, 0.4);
  background: var(--danger-soft);
  color: var(--danger);
}

.summary-chip-label {
  font-weight: 500;
}

.summary-chip-val {
  font-size: 12px;
  font-weight: 700;
  color: var(--text-primary);
}

.summary-chip--warn .summary-chip-val {
  color: var(--warn);
}

.summary-chip--danger .summary-chip-val {
  color: var(--danger);
}

.summary-chip-val--ok {
  color: var(--ok);
}

.summary-chip-sub {
  font-size: 10.5px;
  color: var(--text-muted);
}

.workbench-search-wrap {
  position: relative;
  display: flex;
  align-items: center;
  flex: 1 1 220px;
  max-width: 320px;
  min-width: 180px;
}

.workbench-search-icon {
  position: absolute;
  left: 8px;
  color: var(--text-muted);
  pointer-events: none;
}

.workbench-search-input {
  width: 100%;
  padding-left: 26px;
  padding-right: 26px;
}

.workbench-search-clear {
  position: absolute;
  right: 3px;
  width: 20px;
  height: 20px;
}

.drop-zone-banner {
  margin: 6px 10px;
  padding: 7px 10px;
  border: 1px dashed var(--border-strong);
  border-radius: var(--radius-sm);
  background: var(--bg-surface-2);
  font-size: 11.5px;
  color: var(--text-secondary);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.drop-zone-banner.drag-over {
  border-color: var(--accent);
  background: var(--accent-soft);
  color: var(--accent);
}

.drop-target-hint {
  font-size: 10.5px;
  flex-shrink: 0;
}

/* Header / Filter Bar & Maintenance Forms */
.btn-toggle-active {
  border-color: var(--accent);
  color: var(--accent);
  background: var(--accent-soft);
}

.relocate-form-body {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.relocate-input {
  flex: 1;
  min-width: 200px;
}

.relocate-arrow {
  color: var(--text-muted);
  font-weight: 600;
}

.pending-reloc-card {
  border-color: rgba(217, 119, 6, 0.45);
}

.pending-reloc-head {
  background: var(--warn-soft);
  border-bottom-color: rgba(217, 119, 6, 0.25);
}

.pending-reloc-title {
  color: var(--warn);
}

.btn-ghost-xs {
  height: 24px;
  font-size: 11.5px;
}

.pending-reloc-body {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.pending-reloc-item {
  margin: 0;
}

.pending-reloc-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
  margin-bottom: 6px;
}

.pending-reloc-meta {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}

.pending-reloc-name {
  word-break: break-all;
}

.pending-reloc-path {
  font-size: 11px;
  color: var(--text-muted);
  word-break: break-all;
}

.cand-info {
  min-width: 0;
  flex: 1;
}

.cand-title-row {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}

.cand-path {
  font-size: 11.5px;
  word-break: break-all;
}

.btn-primary-xs {
  height: 24px;
  font-size: 11px;
  padding: 0 9px;
}

.empty-cand-hint {
  font-size: 11.5px;
  color: var(--text-muted);
}

/* Scan Alert Banner */
.scan-alert-card {
  margin-bottom: 12px;
}

.scan-alert-danger {
  border-color: var(--danger);
  background: var(--danger-soft);
}

.scan-alert-warn {
  border-color: var(--warn);
  background: var(--warn-soft);
}

.scan-alert-body {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
}

.scan-alert-main {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  min-width: 0;
  flex: 1;
}

.scan-alert-icon {
  flex-shrink: 0;
  margin-top: 2px;
}

.scan-alert-icon--danger {
  color: var(--danger);
}

.scan-alert-icon--warn {
  color: var(--warn);
}

.scan-alert-text {
  font-size: 12px;
  line-height: 1.5;
}

.scan-alert-title {
  font-weight: 650;
  color: var(--text-primary);
}

.scan-alert-title--danger {
  color: var(--danger);
}

.scan-alert-reason {
  color: var(--text-secondary);
  margin-top: 2px;
}

.btn-secondary-sm {
  height: 26px;
  font-size: 11.5px;
  flex-shrink: 0;
}

/* Empty Workspace */
.empty-workspace-body {
  padding: 44px 20px;
  text-align: center;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 10px;
}

.empty-workspace-title {
  font-size: 14px;
  font-weight: 650;
}

.empty-workspace-desc {
  font-size: 12px;
  color: var(--text-muted);
  max-width: 520px;
}

/* Directory Tree Controls */
.pane-head-meta {
  font-size: 10.5px;
  color: var(--text-muted);
}

.root-path-row {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 4px;
  padding: 2px 6px 6px;
}

.root-path-text {
  font-size: 10.5px;
  color: var(--text-muted);
  word-break: break-all;
}

.root-reveal-btn {
  width: 22px;
  height: 22px;
  flex-shrink: 0;
}

.folder-collapse-btn {
  width: 18px;
  height: 18px;
  flex-shrink: 0;
}

.folder-collapse-spacer {
  width: 18px;
  flex-shrink: 0;
}

.folder-select-btn {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  flex: 1;
  min-width: 0;
  padding: 0;
  border: 0;
  background: transparent;
  color: inherit;
  font: inherit;
  text-align: left;
  cursor: pointer;
}

.folder-label-text {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.staging-tag {
  font-size: 9.5px;
  color: var(--text-faint);
  margin-left: 3px;
}

.pane-title-truncate {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.pane-head-actions {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
  flex-wrap: wrap;
}

.btn-primary-compact {
  height: 24px;
  font-size: 11px;
  padding: 0 9px;
}

/* File Table & Business Attribution Pills */
.col-nowrap {
  white-space: nowrap;
}

.col-attribution {
  min-width: 260px;
}

.col-right {
  text-align: right;
}

.file-name-row {
  font-weight: 600;
  display: flex;
  align-items: flex-start;
  gap: 6px;
}

.file-emoji {
  flex-shrink: 0;
}

.file-name-text {
  word-break: break-word;
}

.pill-xs {
  font-size: 10px;
  flex-shrink: 0;
}

.file-relpath {
  font-size: 10.5px;
  color: var(--text-faint);
  margin-top: 2px;
  word-break: break-word;
}

.file-status-missing {
  font-size: 11px;
  color: var(--danger);
  margin-top: 2px;
}

.file-status-unsorted {
  font-size: 11px;
  color: var(--warn);
  margin-top: 2px;
}

.file-links-wrap {
  display: flex;
  gap: 5px;
  flex-wrap: wrap;
  align-items: center;
}

.attr-pill {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  max-width: 240px;
  padding: 2px 7px;
  border: 1px solid transparent;
  border-radius: var(--radius-xs);
  font-size: 11px;
  font-weight: 550;
  line-height: 1.35;
  cursor: pointer;
}

.attr-pill--item {
  background: var(--ok-soft);
  color: var(--ok);
}

.attr-pill--contract {
  background: var(--accent-soft);
  color: var(--accent);
}

.attr-pill--installment {
  background: var(--warn-soft);
  color: var(--warn);
}

.attr-pill--contract-dir {
  background: var(--bg-surface-2);
  border-color: var(--border-hairline);
  color: var(--accent);
}

.attr-pill--meeting {
  background: var(--violet-soft);
  color: var(--violet);
}

.attr-pill:hover {
  filter: brightness(0.95);
}

.file-link-label {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.file-link-unlink {
  border: none;
  background: transparent;
  padding: 0 1px;
  color: inherit;
  font-size: 11px;
  line-height: 1;
  cursor: pointer;
}

.btn-link-item {
  height: 21px;
  padding: 0 6px;
  font-size: 11px;
  color: var(--accent);
}

.btn-archive-quick {
  height: 21px;
  padding: 0 6px;
  font-size: 11px;
  color: var(--warn);
}

.mini-select-inline {
  height: 22px;
  font-size: 11px;
  max-width: 220px;
}

.file-link-picker {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  min-width: 0;
  max-width: 100%;
}

.file-link-select {
  min-width: 170px;
  max-width: 220px;
}

.file-link-cancel {
  padding: 2px 4px;
}

.file-meta-cell {
  font-size: 11px;
  color: var(--text-muted);
  white-space: nowrap;
}

.row-icon-warn {
  color: var(--warn);
}

.move-drawer-row {
  background: var(--bg-surface-2);
  cursor: default;
}

.move-drawer-cell {
  padding: 8px 10px;
}

.move-drawer-form {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.pill-noshrink {
  flex-shrink: 0;
}

.move-name-input {
  flex: 1;
  min-width: 180px;
}

.btn-compact-sm {
  height: 26px;
  font-size: 11.5px;
}

.table-empty-cell {
  text-align: center;
  padding: 32px;
  color: var(--text-muted);
}
</style>
