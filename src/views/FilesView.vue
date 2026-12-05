<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import {
  AlertTriangle,
  ArrowRightLeft,
  Check,
  FilePlus2,
  FolderOpen,
  FolderPlus,
  FolderSearch,
  Pencil,
  RefreshCw,
  Trash2,
  Unlink,
  X,
} from 'lucide-vue-next';
import { PM_ACCEPTANCE_CHECKLIST, PM_LIFECYCLE_FOLDERS } from '@/data/seed';
import { usePmBookStore } from '@/stores/pmbook';
import type { LocalFileRef } from '@/types/pmbook';

const store = usePmBookStore();

const viewMode = ref<'opus' | 'acceptance'>('opus');
const selectedProjectId = ref<string>(store.scopedProject?.id ?? store.projects[0]?.id ?? '');
const selectedFolder = ref<string>('ALL');
const selectedFileId = ref<string>('');
const isDragOver = ref(false);
const scanning = ref(false);

// Subfolder batch rename mapping bar
const showSubfolderRelocate = ref(false);
const oldSubfolderPrefix = ref('');
const newSubfolderPrefix = ref('');

// Inline real disk move / rename editor state
const editingFileId = ref<string | null>(null);
const editTargetFolder = ref<string>('06-事项资料');
const editNewName = ref<string>('');
const movingFile = ref(false);

// 2-click confirm state for OS trash (strictly separated from unlink)
const confirmTrashFileId = ref<string | null>(null);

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

watch(
  () => activeProject.value?.id,
  () => {
    editingFileId.value = null;
    confirmTrashFileId.value = null;
  }
);

const projectFiles = computed<LocalFileRef[]>(() => {
  const proj = activeProject.value;
  if (!proj) return [];
  return store.files.filter((f) => f.projectId === proj.id);
});

const visibleFiles = computed<LocalFileRef[]>(() => {
  if (selectedFolder.value === 'ALL') return projectFiles.value;
  return projectFiles.value.filter((f) => f.folder === selectedFolder.value);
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
  return projectFiles.value.filter((f) => f.folder === folder).length;
}

function folderHasIssue(folder: string): boolean {
  return projectFiles.value.some(
    (f) => f.folder === folder && (f.status === 'missing' || folder === '99-未归档')
  );
}

const acceptanceStatusList = computed(() => {
  return PM_ACCEPTANCE_CHECKLIST.map((item) => {
    const matched = projectFiles.value.find((f) => f.acceptanceCode === item.code) ?? null;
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
        } finally {
          scanning.value = false;
        }
        return;
      }
      store.updateProjectRootPath(proj.id, dir);
      const res = await store.syncProjectFilesFromDisk(proj.id);
      store.pushToast(
        `目录已绑定并完成扫描：新增 ${res.added} 份，失联 ${res.missing} 份`,
        'success'
      );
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
  confirmTrashFileId.value = null;
  editingFileId.value = file.id;
  editTargetFolder.value = PM_LIFECYCLE_FOLDERS.includes(file.folder) ? file.folder : '06-事项资料';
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
    }
  } finally {
    movingFile.value = false;
  }
}

function handleUnlinkFile(file: LocalFileRef): void {
  confirmTrashFileId.value = null;
  if (editingFileId.value === file.id) editingFileId.value = null;
  store.unlinkFileRef(file.id);
}

async function handleTrashFileClick(file: LocalFileRef): Promise<void> {
  if (confirmTrashFileId.value !== file.id) {
    editingFileId.value = null;
    confirmTrashFileId.value = file.id;
    return;
  }
  confirmTrashFileId.value = null;
  await store.trashFileAndUnlink(file.id);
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
    store.pushToast(`扫描校验完成：新增映射 ${res.added} 份，路径失联 ${res.missing} 份`, 'info');
  } catch {
    store.pushToast('扫描本地目录失败，请确认本地目录存在且可读', 'error');
  } finally {
    scanning.value = false;
  }
}

async function handleInitFolders(): Promise<void> {
  const proj = activeProject.value;
  if (!proj) return;
  if (!proj.rootPath) {
    store.pushToast('请先绑定本地项目根目录，再初始化 13 段目录', 'warn');
    return;
  }
  if (!window.desktop?.initProjectFolders) {
    store.pushToast('「初始化 13 段目录」需在 Electron 桌面端写入本地磁盘', 'warn');
    return;
  }
  try {
    const res = await window.desktop.initProjectFolders(proj.rootPath);
    store.pushToast(
      res.created.length > 0
        ? `已在 ${proj.rootPath} 创建 ${res.created.length} 个生命周期目录`
        : `已校验 ${proj.rootPath} 下的 13 段生命周期目录完整`,
      'success'
    );
  } catch {
    store.pushToast('初始化 13 段目录失败，请检查本地路径写入权限', 'error');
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
          <span>{{ activeProject.rootPath ? '重新定位根目录' : '绑定/重新定位根目录' }}</span>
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
          <span>初始化 13 段目录</span>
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

    <!-- Empty Workspace State -->
    <div v-if="!activeProject" class="panel-card">
      <div
        class="panel-body padded"
        style="padding: 44px 20px; text-align: center; display: flex; flex-direction: column; align-items: center; gap: 10px"
      >
        <div style="font-size: 14px; font-weight: 650">尚未创建项目，暂无可映射的本地目录</div>
        <div style="font-size: 12px; color: var(--text-muted); max-width: 480px">
          先新建一个项目并绑定本地硬盘文件夹，即可在此查看 13 段生命周期目录、扫描本地磁盘文件并对照 17 项软件验收清单。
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
          第01-05项落[项目档案] · 第06-12项落[研发与交付] · 第13-17项落[验收与移交]
        </span>
      </div>
      <div class="dense-table-wrap">
        <table class="dense-table">
          <thead>
            <tr>
              <th>编号</th>
              <th>验收材料名称</th>
              <th>规范归属目录</th>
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
    <div v-else class="opus-layout">
      <!-- Left Pane: 13 Lifecycle Directories -->
      <div class="opus-pane">
        <div class="opus-pane-head">
          <span>生命周期目录 (13段)</span>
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

          <button
            v-for="folder in PM_LIFECYCLE_FOLDERS"
            :key="folder"
            type="button"
            class="folder-node"
            :class="{ active: selectedFolder === folder }"
            @click="selectedFolder = folder"
          >
            <span style="overflow: hidden; text-overflow: ellipsis; white-space: nowrap">
              📁 {{ folder }}
            </span>
            <span
              class="nav-badge tabular"
              :class="{
                danger: folderHasIssue(folder) && folderCount(folder) > 0,
              }"
            >
              {{ folderCount(folder) }}
            </span>
          </button>
        </div>
      </div>

      <!-- Middle Pane: File Table + Drag-Drop Zone -->
      <div class="opus-pane">
        <div class="opus-pane-head">
          <span>
            {{ selectedFolder === 'ALL' ? '全部生命周期目录' : selectedFolder }}
            ({{ visibleFiles.length }} 个文件)
          </span>
          <button
            type="button"
            class="btn-primary"
            style="height: 23px; font-size: 11px"
            @click="handleAddLocalFiles"
          >
            + 添加本地文件引用
          </button>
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

        <div class="opus-pane-scroll" style="padding: 0">
          <table class="dense-table">
            <thead>
              <tr>
                <th>文件名</th>
                <th>业务关联引用 (多处共用一份)</th>
                <th>大小 / 更新</th>
                <th style="text-align: right">操作</th>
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
                  <td>
                    <div style="font-weight: 600; display: flex; align-items: center; gap: 6px">
                      <span>{{ fileIconEmoji(f.ext) }}</span>
                      <span style="word-break: break-all">{{ f.name }}</span>
                    </div>
                    <div
                      v-if="f.relativePath && f.relativePath !== f.name"
                      class="mono"
                      style="font-size: 10.5px; color: var(--text-faint); margin-top: 2px; word-break: break-all"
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
                  <td>
                    <div style="display: flex; gap: 4px; flex-wrap: wrap">
                      <span
                        v-for="itemId in f.linkedItems"
                        :key="itemId"
                        class="item-ref-tag"
                        @click.stop="store.openInspector('item', itemId)"
                      >
                        {{ itemId }}
                      </span>
                      <span v-if="f.acceptanceCode" class="pill ok pill-square">
                        验收#{{ f.acceptanceCode }}
                      </span>
                      <span
                        v-if="f.linkedItems.length === 0 && !f.acceptanceCode"
                        style="color: var(--text-faint); font-size: 11px"
                      >
                        暂无业务绑定
                      </span>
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
                    <div
                      style="display: inline-flex; align-items: center; gap: 4px; flex-wrap: wrap; justify-content: flex-end"
                    >
                      <button
                        v-if="f.status === 'missing'"
                        type="button"
                        class="btn-primary"
                        style="height: 22px; font-size: 11px; padding: 0 7px"
                        @click="store.relinkFile(f.id)"
                      >
                        修复路径
                      </button>
                      <button
                        v-if="f.folder === '99-未归档'"
                        type="button"
                        class="btn-secondary"
                        style="height: 22px; font-size: 11px; padding: 0 7px"
                        @click="store.archiveUnsortedFile(f.id)"
                      >
                        归档至06
                      </button>
                      <button
                        type="button"
                        class="btn-secondary"
                        style="height: 22px; font-size: 11px; padding: 0 7px"
                        title="在硬盘上真实移动目录或重命名文件，并同步更新数据库路径"
                        @click="openMoveRenameEditor(f)"
                      >
                        <Pencil :size="11" />
                        <span>移动/重命名</span>
                      </button>
                      <button
                        type="button"
                        class="btn-ghost"
                        style="height: 22px; font-size: 11px; padding: 0 6px"
                        title="仅移除 PM Book 关联记录，绝不删除本地硬盘原文件"
                        @click="handleUnlinkFile(f)"
                      >
                        <Unlink :size="11" />
                        <span>移除关联</span>
                      </button>
                      <template v-if="confirmTrashFileId === f.id">
                        <button
                          type="button"
                          class="btn-primary"
                          style="height: 22px; font-size: 11px; padding: 0 7px; background: var(--danger)"
                          title="二次确认：将硬盘真实文件移至系统回收站并清除关联"
                          @click="handleTrashFileClick(f)"
                        >
                          <Trash2 :size="11" />
                          <span>确认移入回收站</span>
                        </button>
                        <button
                          type="button"
                          class="btn-ghost"
                          style="height: 22px; font-size: 11px; padding: 0 5px"
                          @click="confirmTrashFileId = null"
                        >
                          <X :size="11" />
                        </button>
                      </template>
                      <button
                        v-else
                        type="button"
                        class="btn-ghost"
                        style="height: 22px; font-size: 11px; padding: 0 6px; color: var(--danger)"
                        title="危险操作（需二次确认）：将硬盘真实文件移至系统回收站并清除关联"
                        @click="handleTrashFileClick(f)"
                      >
                        <Trash2 :size="11" />
                        <span>移至回收站</span>
                      </button>
                      <button
                        type="button"
                        class="text-btn"
                        @click="selectAndInspectFile(f)"
                      >
                        QuickLook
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
                        <option v-for="dir in PM_LIFECYCLE_FOLDERS" :key="dir" :value="dir">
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
      <div class="opus-pane">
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
            <div style="margin-bottom: 8px">一键移入正式生命周期目录（06-事项资料）：</div>
            <button
              type="button"
              class="btn-primary"
              style="width: 100%"
              @click="store.archiveUnsortedFile(selectedFile.id, '06-事项资料')"
            >
              归档至 06-事项资料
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
                  {{ entry.item.folder }} · {{ entry.item.required ? '必备' : '按需' }}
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
