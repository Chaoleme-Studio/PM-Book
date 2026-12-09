<script setup lang="ts">
import { computed, ref, watch } from 'vue';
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
  PanelRightClose,
  PanelRightOpen,
  RefreshCw,
  ShieldAlert,
  Trash2,
  Wrench,
} from 'lucide-vue-next';
import { PM_ACCEPTANCE_CHECKLIST, PM_LIFECYCLE_FOLDERS } from '@/data/seed';
import { usePmBookStore } from '@/stores/pmbook';
import { V2_LIFECYCLE_FOLDERS } from '@/utils/v2Migration';
import type { ActivityEntry, LocalFileRef, WorkItem } from '@/types/pmbook';

const store = usePmBookStore();

const viewMode = ref<'opus' | 'acceptance'>('opus');
const hideRightPane = ref(false);
const selectedProjectId = ref<string>(store.scopedProject?.id ?? store.projects[0]?.id ?? '');
const selectedFolder = ref<string>('ALL');
const selectedFileId = ref<string>('');
const fileFilterMode = ref<'all' | 'missing' | 'activity' | 'unlinked'>('all');
const isDragOver = ref(false);
const scanning = ref(false);
const checkingMissing = ref(false);
const diskSubfolders = ref<string[]>([]);
const subfolderTruncationReasons = ref<string[]>([]);
const subfolderScanError = ref<string>('');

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
  const configured = store.workspaceConfig.folderTemplates.length > 0
    ? store.workspaceConfig.folderTemplates
    : PM_LIFECYCLE_FOLDERS;
  return [...new Set([...V2_LIFECYCLE_FOLDERS, ...configured])];
});

interface FolderTreeNode {
  path: string;
  name: string;
  depth: number;
}

function normalizeDirPath(raw: string): string {
  return raw.trim().replace(/\\+/g, '/').replace(/^\/+|\/+$/g, '');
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

const projectFiles = computed<LocalFileRef[]>(() => {
  const proj = activeProject.value;
  if (!proj) return [];
  return store.files.filter((f) => f.projectId === proj.id);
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
const foldersWithChildren = computed(() => new Set(folderTree.value.flatMap((node) => {
  const slash = node.path.lastIndexOf('/');
  return slash >= 0 ? [node.path.slice(0, slash)] : [];
})));
const visibleFolderTree = computed(() => folderTree.value.filter((node) => {
  let slash = node.path.lastIndexOf('/');
  while (slash >= 0) {
    const parent = node.path.slice(0, slash);
    if (collapsedFolders.value.has(parent)) return false;
    slash = parent.lastIndexOf('/');
  }
  return true;
}));

function toggleFolderCollapse(path: string): void {
  const next = new Set(collapsedFolders.value);
  if (next.has(path)) next.delete(path);
  else next.add(path);
  collapsedFoldersByProject.value = { ...collapsedFoldersByProject.value, [folderStateKey.value]: [...next] };
}

watch(folderTree, (nodes) => {
  if (selectedFolder.value !== 'ALL' && !nodes.some((n) => n.path === selectedFolder.value)) {
    selectedFolder.value = 'ALL';
  }
});

const folderScopedFiles = computed<LocalFileRef[]>(() => {
  if (selectedFolder.value === 'ALL') return projectFiles.value;
  return projectFiles.value.filter((f) => matchesFolder(f, selectedFolder.value));
});

const missingFilesCount = computed<number>(
  () => folderScopedFiles.value.filter((f) => f.status === 'missing').length
);

const activityFilesCount = computed<number>(
  () => folderScopedFiles.value.filter((f) => Boolean(f.activityId)).length
);

const unlinkedFilesCount = computed<number>(
  () => folderScopedFiles.value.filter((f) => getFileLinkedItemIds(f).length === 0).length
);

const visibleFiles = computed<LocalFileRef[]>(() => {
  const base = folderScopedFiles.value;
  if (fileFilterMode.value === 'missing') return base.filter((f) => f.status === 'missing');
  if (fileFilterMode.value === 'activity') return base.filter((f) => Boolean(f.activityId));
  if (fileFilterMode.value === 'unlinked') return base.filter((f) => getFileLinkedItemIds(f).length === 0);
  return base;
});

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

const acceptanceStatusList = computed(() => {
  return PM_ACCEPTANCE_CHECKLIST.map((item) => {
    const matchingFiles = projectFiles.value.filter((f) => f.acceptanceCode === item.code);
    const matched = matchingFiles.find((f) => f.status === 'ok') ?? matchingFiles[0] ?? null;
    let state: 'ready' | 'repair' | 'missing' = 'missing';
    if (matched) {
      state = matched.status === 'ok' ? 'ready' : 'repair';
    }
    return { item, matched, state };
  });
});

const acceptanceReadyCount = computed(
  () => acceptanceStatusList.value.filter((entry) => entry.state === 'ready').length
);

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

function getFileLinkedItemIds(file: LocalFileRef): string[] {
  const fromItems = store.workItems
    .filter((w) => w.fileIds.includes(file.id))
    .map((w) => w.id);
  return [...new Set([...(file.linkedItems ?? []), ...fromItems])];
}

function getFileLinkedWorkItems(file: LocalFileRef): WorkItem[] {
  const ids = getFileLinkedItemIds(file);
  return ids
    .map((id) => store.workItems.find((w) => w.id === id))
    .filter((w): w is WorkItem => Boolean(w));
}

function availableItemsToLinkForFile(file: LocalFileRef): WorkItem[] {
  const linkedSet = new Set(getFileLinkedItemIds(file));
  return store.workItems
    .filter((w) => !linkedSet.has(w.id))
    .sort((a, b) => {
      const aSame = a.projectId === file.projectId ? 2 : a.relatedProjectIds.includes(file.projectId) ? 1 : 0;
      const bSame = b.projectId === file.projectId ? 2 : b.relatedProjectIds.includes(file.projectId) ? 1 : 0;
      if (bSame !== aSame) return bSame - aSame;
      return String(a.id || '').localeCompare(String(b.id || ''));
    });
}

function handleQuickLinkFileToItem(file: LocalFileRef, event: Event): void {
  const targetId = (event.target as HTMLSelectElement).value;
  if (!targetId) return;
  store.toggleWorkItemFileLink(targetId, file.id);
  linkingFileId.value = null;
}

function findActivityMeta(file: LocalFileRef): { item: WorkItem; act: ActivityEntry } | null {
  if (!file.activityId) return null;
  const linked = getFileLinkedWorkItems(file);
  const candidates = linked.length > 0 ? linked : store.workItems.filter((w) => w.projectId === file.projectId);
  for (const w of candidates) {
    const hit = w.activities.find((a) => a.id === file.activityId);
    if (hit) return { item: w, act: hit };
  }
  return null;
}

function isLegacyFolderName(folderPath: string): boolean {
  const top = normalizeDirPath(folderPath).split('/')[0] || '';
  if (!top) return false;
  if (top === '99-未归档') return true;
  return /^\d{2}-/.test(top) && !V2_LIFECYCLE_FOLDERS.includes(top);
}

async function handleCheckMissingFiles(): Promise<void> {
  const proj = activeProject.value;
  if (!proj) return;
  if (window.desktop?.checkPathsExist) {
    checkingMissing.value = true;
    try {
      const withPaths = projectFiles.value.filter((f) => Boolean(f.absolutePath));
      if (withPaths.length === 0) {
        store.pushToast('当前项目暂无绑定磁盘绝对路径的文件，可先执行「扫描校验磁盘」', 'info');
        return;
      }
      const checks = await window.desktop.checkPathsExist(withPaths.map((f) => f.absolutePath as string));
      let missing = 0;
      let okCount = 0;
      for (const f of withPaths) {
        const exists = checks[f.absolutePath as string];
        if (exists === false) {
          f.status = 'missing';
          missing += 1;
        } else if (exists === true) {
          f.status = 'ok';
          okCount += 1;
        }
      }
      store.pushToast(
        missing > 0
          ? `失联检测完成：${okCount} 份路径有效，${missing} 份文件已失联（可点击一键修复或批量重定位根目录）`
          : `失联检测完成：全部 ${okCount} 份磁盘路径均有效`,
        missing > 0 ? 'warn' : 'success'
      );
      if (missing > 0) {
        fileFilterMode.value = 'missing';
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
}

async function handleBindOrRelocateDirectory(): Promise<void> {
  const proj = activeProject.value;
  if (!proj) return;
  if (window.desktop?.selectDirectory) {
    try {
      const dir = await window.desktop.selectDirectory();
      if (!dir) return;
      if (proj.rootPath && projectFiles.value.length > 0) {
        scanning.value = true;
        try {
          await store.relocateProjectRoot(proj.id, dir);
          await loadDiskSubfolders();
        } finally {
          scanning.value = false;
        }
        return;
      }
      store.updateProjectRootPath(proj.id, dir);
      const res = await store.syncProjectFilesFromDisk(proj.id);
      await loadDiskSubfolders();
      if (!res.ok) {
        const missingSuffix = res.missing > 0 ? `（既有映射中检测到 ${res.missing} 份路径失联）` : '';
        store.pushToast(`目录已绑定，但磁盘扫描失败：${res.scanError || '路径无效或无权限'}${missingSuffix}`, 'error');
      } else {
        const allReasons = [...new Set([...(res.truncationReasons ?? []), ...subfolderTruncationReasons.value])];
        if (allReasons.length > 0) {
          store.pushToast(
            `目录已绑定，但扫描不完整（新增 ${res.added} 份，失联 ${res.missing} 份）：${allReasons.join('；')}`,
            'warn'
          );
        } else {
          store.pushToast(
            `目录已绑定并完成扫描：新增 ${res.added} 份，失联 ${res.missing} 份`,
            'success'
          );
        }
      }
    } catch {
      store.pushToast('目录选择或重定位失败，请检查系统权限', 'error');
    }
    return;
  }
  const manual = window.prompt('浏览器预览模式请输入本地项目目录路径：', proj.rootPath);
  if (manual && manual.trim()) {
    store.updateProjectRootPath(proj.id, manual.trim());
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
            {{
              activeProject
                ? `${activeProject.name} · 本地文件映射 (Directory Opus 风格)`
                : '本地文件映射中心 (Directory Opus 风格)'
            }}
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
          物理文件留在本地磁盘原处（不写 EXIF、不建软链接、不做 NAS 拷贝）；目录迁移可整树批量重定位，严格区分「移除关联」与「移至系统回收站」。
        </p>
      </div>

      <div v-if="activeProject" class="view-toolbar">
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
          <span>{{ activeProject.rootPath ? '批量重定位根目录' : '绑定/重定位根目录' }}</span>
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
          :style="
            showSubfolderRelocate
              ? { borderColor: 'var(--accent)', color: 'var(--accent)', background: 'var(--accent-soft)' }
              : {}
          "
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
        <button type="button" class="btn-primary" @click="handleAddLocalFiles">
          <FilePlus2 :size="13" />
          <span>添加本地文件引用</span>
        </button>
        <div class="seg-group">
          <button
            type="button"
            class="seg-btn"
            :class="{ active: viewMode === 'opus' }"
            @click="viewMode = 'opus'"
          >
            三栏目录与核验
          </button>
          <button
            type="button"
            class="seg-btn"
            :class="{ active: viewMode === 'acceptance' }"
            @click="viewMode = 'acceptance'"
          >
            17类验收材料矩阵
          </button>
        </div>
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
      <div
        class="panel-body padded"
        style="display: flex; align-items: center; gap: 8px; flex-wrap: wrap"
      >
        <input
          v-model="oldSubfolderPrefix"
          type="text"
          class="mini-input mono"
          style="flex: 1; min-width: 200px"
          placeholder="旧子目录前缀（例如：06-事项资料/一期需求）"
          aria-label="旧子目录前缀"
        />
        <span style="color: var(--text-muted); font-weight: 600">→</span>
        <input
          v-model="newSubfolderPrefix"
          type="text"
          class="mini-input mono"
          style="flex: 1; min-width: 200px"
          placeholder="新子目录前缀（例如：06-事项资料/V2需求）"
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
      class="panel-card"
      style="border-color: rgba(217, 119, 6, 0.45)"
    >
      <div
        class="panel-head"
        style="background: var(--warn-soft); border-bottom-color: rgba(217, 119, 6, 0.25)"
      >
        <div class="panel-title" style="color: var(--warn)">
          <AlertTriangle :size="14" />
          <span>
            批量重定位待确认项（{{ activePendingRelocation.unresolved.length }} 份文件未能自动精确匹配，拒绝静默误判，请逐一确认关联）
          </span>
        </div>
        <button
          type="button"
          class="btn-ghost"
          style="height: 24px; font-size: 11.5px"
          @click="store.pendingRelocation = null"
        >
          暂缓处理
        </button>
      </div>
      <div
        class="panel-body padded"
        style="display: flex; flex-direction: column; gap: 10px"
      >
        <div
          v-for="item in activePendingRelocation.unresolved"
          :key="item.fileId"
          class="section-block"
          style="margin: 0"
        >
          <div
            style="display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap; margin-bottom: 6px"
          >
            <div style="display: flex; align-items: center; gap: 6px; min-width: 0">
              <span class="pill danger pill-square mono">{{ item.fileId }}</span>
              <strong style="word-break: break-all">{{ item.oldName }}</strong>
              <span class="mono" style="font-size: 11px; color: var(--text-muted); word-break: break-all">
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
              <div style="min-width: 0; flex: 1">
                <div style="display: flex; align-items: center; gap: 6px; flex-wrap: wrap">
                  <strong class="mono" style="font-size: 11.5px; word-break: break-all">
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
                class="btn-primary"
                style="height: 24px; font-size: 11px; padding: 0 9px"
                @click="store.applyRelocationCandidate(item.fileId, cand)"
              >
                <Check :size="12" />
                <span>确认关联</span>
              </button>
            </div>
          </div>
          <div v-else style="font-size: 11.5px; color: var(--text-muted)">
            新根目录中未发现内容指纹或同名候选文件；可检查文件是否已被移出项目目录，或在下方列表中选择「移除关联」。
          </div>
        </div>
      </div>
    </div>

    <!-- Scan Failure or Truncation Inline Alert Banner -->
    <div
      v-if="activeProject && activeScanAlert"
      role="alert"
      class="panel-card"
      :style="
        activeScanAlert.level === 'danger'
          ? 'border-color: var(--danger); background: var(--danger-soft); margin-bottom: 12px'
          : 'border-color: var(--warn); background: var(--warn-soft); margin-bottom: 12px'
      "
    >
      <div
        class="panel-body padded"
        style="display: flex; align-items: flex-start; justify-content: space-between; gap: 10px; flex-wrap: wrap"
      >
        <div style="display: flex; align-items: flex-start; gap: 8px; min-width: 0; flex: 1">
          <AlertTriangle
            :size="15"
            :style="{ color: activeScanAlert.level === 'danger' ? 'var(--danger)' : 'var(--warn)', flexShrink: 0, marginTop: '2px' }"
          />
          <div style="font-size: 12px; line-height: 1.5">
            <div
              style="font-weight: 650"
              :style="{ color: activeScanAlert.level === 'danger' ? 'var(--danger)' : 'var(--text-primary)' }"
            >
              {{ activeScanAlert.title }}
            </div>
            <div
              v-for="(reason, rIdx) in activeScanAlert.reasons"
              :key="rIdx"
              style="color: var(--text-secondary); margin-top: 2px"
            >
              · {{ reason }}
            </div>
          </div>
        </div>
        <button
          type="button"
          class="btn-secondary"
          style="height: 26px; font-size: 11.5px; flex-shrink: 0"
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
      <div
        class="panel-body padded"
        style="padding: 44px 20px; text-align: center; display: flex; flex-direction: column; align-items: center; gap: 10px"
      >
        <div style="font-size: 14px; font-weight: 650">尚未创建项目，暂无可映射的本地目录</div>
        <div style="font-size: 12px; color: var(--text-muted); max-width: 480px">
          先新建一个项目并绑定本地硬盘文件夹，即可使用 V2 六段生命周期目录（含 <code>04 工作记录/&lt;合同&gt;/&lt;模块&gt;/&lt;需求或任务&gt;</code>）、扫描本地磁盘文件并对照 17 项软件验收清单。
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

    <!-- Mode B: Full-Width 17-Class Acceptance Matrix -->
    <div v-else-if="viewMode === 'acceptance'" class="panel-card">
      <div class="panel-head">
        <div class="panel-title">
          📋 软件项目 17 类标准验收材料映射矩阵（直接引用磁盘文件，无需重复复制）
        </div>
        <span style="font-size: 11.5px; color: var(--text-muted)">
          建议归入「04 工作记录」；按验收编号匹配，已有目录无需移动
        </span>
      </div>
      <div class="dense-table-wrap">
        <table class="dense-table">
          <thead>
            <tr>
              <th>编号</th>
              <th>验收材料名称</th>
              <th title="仅为建议，验收材料按编号关联，旧目录仍可使用">建议目录</th>
              <th>是否必备</th>
              <th>映射本地真实文件</th>
              <th>就绪状态</th>
            </tr>
          </thead>
          <tbody>
            <tr
              v-for="entry in acceptanceStatusList"
              :key="entry.item.code"
              @click="entry.matched && selectAndInspectFile(entry.matched)"
            >
              <td class="mono">{{ entry.item.code }}</td>
              <td style="font-weight: 600">{{ entry.item.name }}</td>
              <td>
                <span class="pill slate pill-square">{{ entry.item.folder }}</span>
              </td>
              <td>
                <span v-if="entry.item.required" class="pill accent">必备</span>
                <span v-else style="color: var(--text-muted)">按需</span>
              </td>
              <td>
                <button
                  v-if="entry.matched"
                  type="button"
                  class="text-btn mono"
                  @click.stop="selectAndInspectFile(entry.matched)"
                >
                  {{ entry.matched.name }}
                </button>
                <span v-else style="color: var(--text-faint)">暂未关联本地文件</span>
              </td>
              <td>
                <span v-if="entry.state === 'ready'" class="pill ok">已就绪</span>
                <span v-else-if="entry.state === 'repair'" class="pill danger">路径待修复</span>
                <span
                  v-else
                  class="pill"
                  :class="entry.item.required ? 'warn' : 'slate'"
                >
                  {{ entry.item.required ? '缺口待补' : '可裁剪' }}
                </span>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </div>

    <!-- Mode A: Directory Opus 3-Pane Layout -->
    <div
      v-else
      class="opus-layout"
      :class="{ 'inspector-open': Boolean(store.inspector) || hideRightPane }"
    >
      <!-- Left Pane: Merged Multi-Level Directory Tree -->
      <div class="opus-pane">
        <div class="opus-pane-head">
          <span>项目目录树 ({{ folderTree.length }})</span>
          <span class="mono" style="font-size: 10.5px; color: var(--text-muted)">本地根目录</span>
        </div>
        <div class="opus-pane-scroll">
          <div
            style="display: flex; align-items: flex-start; justify-content: space-between; gap: 4px; padding: 3px 6px 7px"
          >
            <span
              class="mono"
              style="font-size: 10.5px; color: var(--text-muted); word-break: break-all"
            >
              {{ activeProject.rootPath || '尚未绑定本地目录' }}
            </span>
            <button
              v-if="activeProject.rootPath"
              type="button"
              class="icon-btn"
              style="width: 22px; height: 22px; flex-shrink: 0"
              title="在文件管理器中显示根目录"
              @click="handleRevealPath(activeProject.rootPath)"
            >
              <FolderSearch :size="12" />
            </button>
          </div>

          <button
            type="button"
            class="folder-node"
            :class="{ active: selectedFolder === 'ALL' }"
            @click="selectedFolder = 'ALL'"
          >
            <span style="overflow: hidden; text-overflow: ellipsis; white-space: nowrap">
              📂 全部目录
            </span>
            <span class="nav-badge tabular">{{ projectFiles.length }}</span>
          </button>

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
              class="icon-btn"
              style="width: 18px; height: 18px; flex-shrink: 0"
              :aria-label="`${collapsedFolders.has(node.path) ? '展开' : '收起'}目录 ${node.name}`"
              :aria-expanded="!collapsedFolders.has(node.path)"
              @click.stop="toggleFolderCollapse(node.path)"
            >
              <ChevronRight v-if="collapsedFolders.has(node.path)" :size="12" />
              <ChevronDown v-else :size="12" />
            </button>
            <span v-else style="width: 18px; flex-shrink: 0" aria-hidden="true" />
            <button
              type="button"
              style="display: flex; align-items: center; justify-content: space-between; gap: 6px; flex: 1; min-width: 0; padding: 0; border: 0; background: transparent; color: inherit; font: inherit; text-align: left; cursor: pointer"
              :aria-label="`筛选目录 ${node.path}`"
              @click="selectedFolder = node.path"
            >
              <span style="overflow: hidden; text-overflow: ellipsis; white-space: nowrap">
                📁 {{ node.name }}
                <span
                  v-if="node.depth === 0 && isLegacyFolderName(node.path)"
                  style="font-size: 9.5px; color: var(--text-faint); margin-left: 3px"
                  title="兼容保留的历史目录映射"
                >
                  (历史)
                </span>
              </span>
              <span
                class="nav-badge tabular"
                :class="{ danger: folderHasIssue(node.path) && folderCount(node.path) > 0 }"
                :style="folderCount(node.path) === 0 ? { opacity: 0.65 } : undefined"
              >
                {{ folderCount(node.path) }}
              </span>
            </button>
          </div>
        </div>
      </div>

      <!-- Middle Pane: File Table + Drag-Drop Zone -->
      <div class="opus-pane" style="min-width: 0">
        <div class="opus-pane-head" style="gap: 6px; flex-wrap: wrap">
          <span style="overflow: hidden; text-overflow: ellipsis; white-space: nowrap">
            {{ selectedFolder === 'ALL' ? '全部目录 (V2规范 + 兼容历史目录)' : selectedFolder }}
            ({{ visibleFiles.length }}/{{ folderScopedFiles.length }})
          </span>
          <div style="display: inline-flex; align-items: center; gap: 6px; flex-shrink: 0; flex-wrap: wrap">
            <div class="seg-group">
              <button
                type="button"
                class="seg-btn"
                style="padding: 1px 6px; font-size: 10.5px"
                :class="{ active: fileFilterMode === 'all' }"
                @click="fileFilterMode = 'all'"
              >
                全部
              </button>
              <button
                type="button"
                class="seg-btn"
                style="padding: 1px 6px; font-size: 10.5px"
                :style="missingFilesCount > 0 && fileFilterMode !== 'missing' ? { color: 'var(--danger)' } : undefined"
                :class="{ active: fileFilterMode === 'missing' }"
                @click="fileFilterMode = 'missing'"
              >
                失联({{ missingFilesCount }})
              </button>
              <button
                type="button"
                class="seg-btn"
                style="padding: 1px 6px; font-size: 10.5px"
                :class="{ active: fileFilterMode === 'activity' }"
                @click="fileFilterMode = 'activity'"
              >
                推进附件({{ activityFilesCount }})
              </button>
              <button
                type="button"
                class="seg-btn"
                style="padding: 1px 6px; font-size: 10.5px"
                :class="{ active: fileFilterMode === 'unlinked' }"
                @click="fileFilterMode = 'unlinked'"
              >
                未关联({{ unlinkedFilesCount }})
              </button>
            </div>
            <button
              type="button"
              class="btn-primary"
              style="height: 23px; font-size: 11px; padding: 0 8px"
              @click="handleAddLocalFiles"
            >
              <FilePlus2 :size="12" />
              <span>添加本地文件引用</span>
            </button>
            <button
              v-if="!store.inspector"
              type="button"
              class="row-icon-btn"
              :class="{ active: !hideRightPane }"
              :title="hideRightPane ? '展开右侧 17 项验收清单' : '隐藏右侧 17 项验收清单'"
              @click="hideRightPane = !hideRightPane"
            >
              <PanelRightOpen v-if="hideRightPane" :size="14" />
              <PanelRightClose v-else :size="14" />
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
          <span class="mono" style="font-size: 10.5px; flex-shrink: 0">
            → {{ selectedFolder === 'ALL' ? '99-未归档' : selectedFolder }}
          </span>
        </div>

        <div class="opus-pane-scroll" style="padding: 0; overflow: auto">
          <table class="dense-table">
            <thead>
              <tr>
                <th class="cell-wrap">文件名</th>
                <th style="white-space: nowrap">业务关联引用</th>
                <th style="white-space: nowrap">大小 / 更新</th>
                <th style="text-align: right; white-space: nowrap">操作</th>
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
                    <div style="font-weight: 600; display: flex; align-items: flex-start; gap: 6px">
                      <span style="flex-shrink: 0">{{ fileIconEmoji(f.ext) }}</span>
                      <span style="word-break: break-word">{{ f.name }}</span>
                      <span
                        v-if="f.activityId"
                        class="pill violet pill-square"
                        style="font-size: 10px; flex-shrink: 0"
                        :title="
                          findActivityMeta(f)
                            ? `单次推进附件 · ${findActivityMeta(f)?.act.date}：${findActivityMeta(f)?.act.text}`
                            : `单次推进附件 (${f.activityId})`
                        "
                      >
                        推进附件
                      </span>
                    </div>
                    <div
                      v-if="f.relativePath && f.relativePath !== f.name"
                      class="mono"
                      style="font-size: 10.5px; color: var(--text-faint); margin-top: 2px; word-break: break-word"
                    >
                      {{ f.relativePath }}
                    </div>
                    <div
                      v-if="f.status === 'missing'"
                      style="font-size: 11px; color: var(--danger); margin-top: 2px"
                    >
                      ⚠ 本地原路径已变更/失联
                    </div>
                    <div
                      v-else-if="f.folder === '99-未归档'"
                      style="font-size: 11px; color: var(--warn); margin-top: 2px"
                    >
                      ● 99-未归档暂存文件
                    </div>
                  </td>
                  <td class="cell-wrap-sm" @click.stop>
                    <div style="display: flex; gap: 4px; flex-wrap: wrap; align-items: center">
                      <span
                        v-for="wi in getFileLinkedWorkItems(f)"
                        :key="wi.id"
                        class="item-ref-tag"
                        style="max-width: 210px; gap: 3px"
                        :title="`[${wi.type}] ${wi.id} · ${wi.title}`"
                        @click="store.openInspector('item', wi.id)"
                      >
                        <span style="overflow: hidden; text-overflow: ellipsis; white-space: nowrap">
                          {{ wi.type }}·{{ wi.id }} {{ wi.title }}
                        </span>
                        <button
                          type="button"
                          title="解除关联"
                          aria-label="解除关联"
                          style="border: none; background: transparent; padding: 0 1px; color: inherit; font-size: 11px; line-height: 1"
                          @click.stop="store.toggleWorkItemFileLink(wi.id, f.id)"
                        >
                          ×
                        </button>
                      </span>
                      <span
                        v-for="rawId in getFileLinkedItemIds(f).filter((id) => !store.workItems.some((w) => w.id === id))"
                        :key="rawId"
                        class="item-ref-tag"
                        @click="store.openInspector('item', rawId)"
                      >
                        {{ rawId }}
                      </span>
                      <span v-if="f.acceptanceCode" class="pill ok pill-square">
                        验收#{{ f.acceptanceCode }}
                      </span>
                      <button
                        v-if="availableItemsToLinkForFile(f).length > 0 && linkingFileId !== f.id"
                        type="button"
                        class="btn-ghost"
                        style="height: 20px; padding: 0 5px; font-size: 10.5px; color: var(--accent)"
                        title="将该文件关联到需求或任务"
                        @click="linkingFileId = f.id"
                      >
                        <Link2 :size="11" />
                        <span>关联需求/任务</span>
                      </button>
                      <select
                        v-if="linkingFileId === f.id"
                        class="mini-select"
                        style="height: 22px; font-size: 11px; max-width: 210px"
                        aria-label="选择要关联的需求或任务"
                        @change="handleQuickLinkFileToItem(f, $event)"
                        @blur="linkingFileId = null"
                      >
                        <option value="">+ 选择需求/任务...</option>
                        <option
                          v-for="cand in availableItemsToLinkForFile(f)"
                          :key="cand.id"
                          :value="cand.id"
                        >
                          [{{ cand.type }}] {{ cand.id }} · {{ cand.title }}
                        </option>
                      </select>
                    </div>
                  </td>
                  <td
                    class="tabular"
                    style="font-size: 11px; color: var(--text-muted); white-space: nowrap"
                  >
                    <div>{{ f.size }}</div>
                    <div>{{ f.updatedAt.slice(5) }}</div>
                  </td>
                  <td style="text-align: right; white-space: nowrap" @click.stop>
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
                        v-if="f.folder === '99-未归档'"
                        type="button"
                        class="row-icon-btn"
                        style="color: var(--warn)"
                        title="归档至 04 工作记录"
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
                  style="background: var(--bg-surface-2); cursor: default"
                  @click.stop
                >
                  <td colspan="4" style="padding: 8px 10px">
                    <form
                      style="display: flex; align-items: center; gap: 8px; flex-wrap: wrap"
                      @submit.prevent="submitMoveRename(f)"
                    >
                      <span class="pill accent pill-square" style="flex-shrink: 0">
                        磁盘移动/重命名
                      </span>
                      <select
                        v-model="editTargetFolder"
                        class="mini-select"
                        aria-label="目标生命周期目录"
                      >
                        <option v-for="dir in allFolderPaths" :key="dir" :value="dir">
                          {{ dir }}
                        </option>
                      </select>
                      <input
                        v-model="editNewName"
                        type="text"
                        class="mini-input mono"
                        style="flex: 1; min-width: 180px"
                        placeholder="输入新文件名（含扩展名）"
                        aria-label="新文件名"
                      />
                      <button
                        type="submit"
                        class="btn-primary"
                        style="height: 26px; font-size: 11.5px"
                        :disabled="movingFile || !editNewName.trim()"
                      >
                        <Check :size="12" />
                        <span>{{ movingFile ? '移动中...' : '确认移动并更新路径' }}</span>
                      </button>
                      <button
                        type="button"
                        class="btn-secondary"
                        style="height: 26px; font-size: 11.5px"
                        @click="editingFileId = null"
                      >
                        取消
                      </button>
                    </form>
                  </td>
                </tr>
              </template>
              <tr v-if="visibleFiles.length === 0">
                <td
                  colspan="4"
                  style="text-align: center; padding: 30px; color: var(--text-muted)"
                >
                  当前目录按需留空（拒绝无效空文件夹堆积）
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>

      <!-- Right Pane: 17-Item Software Acceptance Checklist + Contextual Repair/Archive Action -->
      <div class="opus-pane opus-pane-right">
        <div class="opus-pane-head">
          <span>📋 17 项软件验收齐套清单</span>
          <span class="pill accent tabular">
            {{ acceptanceReadyCount }} / {{ PM_ACCEPTANCE_CHECKLIST.length }}
          </span>
        </div>

        <div
          class="opus-pane-scroll"
          style="padding: 10px; display: flex; flex-direction: column; gap: 8px"
        >
          <!-- Active Missing / Unfiled Callout -->
          <div
            v-if="selectedFile && selectedFile.status === 'missing'"
            style="padding: 10px; border-radius: var(--radius-sm); background: var(--danger-soft); border: 1px solid rgba(220, 38, 38, 0.25); font-size: 12px"
          >
            <div style="font-weight: 650; color: var(--danger); margin-bottom: 4px">
              ⚠ 本地路径已变更（关联关系仍完好）
            </div>
            <div style="margin-bottom: 8px; word-break: break-all">
              {{ selectedFile.detectedCandidate || selectedFile.expectedPath || selectedFile.name }}
            </div>
            <button
              type="button"
              class="btn-primary"
              style="width: 100%"
              @click="store.relinkFile(selectedFile.id)"
            >
              智能定位修复至新路径
            </button>
          </div>

          <div
            v-if="selectedFile && selectedFile.folder === '99-未归档'"
            style="padding: 10px; border-radius: var(--radius-sm); background: var(--warn-soft); border: 1px solid rgba(217, 119, 6, 0.25); font-size: 12px"
          >
            <div style="font-weight: 650; color: var(--warn); margin-bottom: 4px">
              📥 待归档本地新文件：{{ selectedFile.name }}
            </div>
            <div style="margin-bottom: 8px">一键移入 V2 正式工作目录（04 工作记录）：</div>
            <button
              type="button"
              class="btn-primary"
              style="width: 100%"
              @click="store.archiveUnsortedFile(selectedFile.id, '04 工作记录')"
            >
              归档至 04 工作记录
            </button>
          </div>

          <!-- 17-Item Software Acceptance Checklist -->
          <div class="source-chip-list">
            <div
              v-for="entry in acceptanceStatusList"
              :key="entry.item.code"
              class="source-row"
              :style="{ cursor: entry.matched ? 'pointer' : 'default' }"
              @click="entry.matched && selectAndInspectFile(entry.matched)"
            >
              <div style="min-width: 0; flex: 1">
                <div style="display: flex; align-items: center; gap: 5px">
                  <span class="mono" style="font-size: 11px; color: var(--text-muted)">
                    {{ entry.item.code }}
                  </span>
                  <span
                    style="font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap"
                  >
                    {{ entry.item.name }}
                  </span>
                </div>
                <div style="font-size: 10.5px; color: var(--text-muted); margin-top: 2px">
                  建议：{{ entry.item.folder }} · {{ entry.item.required ? '必备' : '按需' }}
                  <span v-if="entry.matched" class="mono" style="margin-left: 4px">
                    · {{ entry.matched.name }}
                  </span>
                </div>
              </div>

              <span v-if="entry.state === 'ready'" class="pill ok">已就绪</span>
              <span v-else-if="entry.state === 'repair'" class="pill danger">待修复</span>
              <span
                v-else
                class="pill"
                :class="entry.item.required ? 'warn' : 'slate'"
              >
                {{ entry.item.required ? '缺口' : '可裁剪' }}
              </span>
            </div>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>
