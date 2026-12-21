<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue';
import {
  Archive,
  ExternalLink,
  FolderOpen,
  FolderPlus,
  FolderSync,
  Pencil,
  Plus,
  RotateCcw,
  UserPlus,
  Users,
  X,
} from 'lucide-vue-next';
import { usePmBookStore } from '@/stores/pmbook';
import { isActiveWorkItem } from '@/utils/workItemDisplay';
import { parentDirectoryPath } from '@/utils/projectFolder';
import { clearFormDraft, guardDirtyFormClose, loadFormDraft, saveFormDraft } from '@/utils/drafts';
import type { Project, ProjectHealth, ProjectRole, WorkItem } from '@/types/pmbook';

type RoleFilterValue = '全部' | ProjectRole;
type HealthFilterValue = '全部' | ProjectHealth;

const store = usePmBookStore();

const archiveTab = ref<'active' | 'archived'>('active');
const viewMode = ref<'table' | 'cards'>('table');
const searchQuery = ref('');
const roleFilter = ref<RoleFilterValue>('全部');
const healthFilter = ref<HealthFilterValue>('全部');

const managingMembersProjId = ref<string | null>(null);
const selectedMemberPersonId = ref<string>('');
const customMemberRole = ref<string>('');

// Project basic info edit modal state
const phasePresets = ['启动筹备', '需求调研', '方案设计', '实施开发', '联调测试', '初验交付', '终验归档', '运维保障'];
const colorPresets = ['#3B5BDB', '#7C3AED', '#0D9488', '#D97706', '#2563EB', '#DC2626', '#059669', '#DB2777', '#475569'];
const healthOptions: ProjectHealth[] = ['正常', '关注', '风险'];

const editingProjectId = ref<string | null>(null);
const editName = ref('');
const editCode = ref('');
const editClient = ref('');
const editMyRole = ref<ProjectRole>('项目经理');
const editPhase = ref('启动筹备');
const editHealth = ref<ProjectHealth>('正常');
const editProgress = ref<string | number>(0);
const editBudgetDays = ref<string | number>('');
const editColor = ref('#3B5BDB');
const editFormError = ref('');
const editNameInputRef = ref<HTMLInputElement | null>(null);

interface EditProjectDraft {
  name: string;
  code: string;
  client: string;
  myRole: ProjectRole;
  phase: string;
  health: ProjectHealth;
  progress: string;
  budgetDays: string;
  color: string;
}

function editProjectDraftKey(projectId: string): string {
  return `edit-project:${projectId}`;
}

const editingProject = computed<Project | null>(() =>
  editingProjectId.value ? store.getProject(editingProjectId.value) : null
);

const isEditDirty = computed<boolean>(() => {
  const proj = editingProject.value;
  if (!proj) return false;
  const initialBudget = proj.budgetDays && proj.budgetDays > 0 ? String(proj.budgetDays) : '';
  const initialColor = proj.color || '#3B5BDB';
  return (
    editName.value !== proj.name ||
    editCode.value !== proj.code ||
    editClient.value !== proj.client ||
    editMyRole.value !== proj.myRole ||
    editPhase.value !== proj.phase ||
    editHealth.value !== proj.health ||
    String(editProgress.value ?? '') !== String(proj.progress) ||
    String(editBudgetDays.value ?? '') !== initialBudget ||
    editColor.value !== initialColor
  );
});

const externalActivePeople = computed(() =>
  store.activePeople.filter((p) => Boolean(p.external))
);

const assignablePeople = computed(() => [
  ...store.internalActivePeople,
  ...externalActivePeople.value,
]);

const editColorSwatches = computed<string[]>(() => {
  if (editColor.value && !colorPresets.includes(editColor.value)) {
    return [editColor.value, ...colorPresets];
  }
  return colorPresets;
});

const roles = computed<RoleFilterValue[]>(() => [
  '全部',
  ...new Set(store.projects.map((p) => p.myRole).filter((r): r is ProjectRole => Boolean(r && r.trim()))),
]);
const healths: HealthFilterValue[] = ['全部', '风险', '关注', '正常'];

watch(roles, (nextRoles) => {
  if (!nextRoles.includes(roleFilter.value)) {
    roleFilter.value = '全部';
  }
});

function isActiveItem(w: WorkItem): boolean {
  return isActiveWorkItem(w, store.currentDate);
}

function getActiveItemCount(projectId: string): number {
  return store.workItems.filter(
    (w) => (w.projectId === projectId || w.relatedProjectIds.includes(projectId)) && isActiveItem(w)
  ).length;
}

function healthTone(health: ProjectHealth): string {
  if (health === '风险') return 'danger';
  if (health === '关注') return 'warn';
  return 'ok';
}

const baseProjects = computed(() =>
  archiveTab.value === 'active' ? store.activeProjects : store.archivedProjects
);

const filteredProjects = computed(() => {
  const q = searchQuery.value.trim().toLowerCase();
  return baseProjects.value.filter((p) => {
    if (roleFilter.value !== '全部' && p.myRole !== roleFilter.value) return false;
    if (healthFilter.value !== '全部' && p.health !== healthFilter.value) return false;
    if (q && !(p.name + p.client + p.code + p.phase).toLowerCase().includes(q)) return false;
    return true;
  });
});

function toggleMembersPanel(projectId: string): void {
  if (managingMembersProjId.value === projectId) {
    managingMembersProjId.value = null;
    return;
  }
  managingMembersProjId.value = projectId;
  const proj = store.getProject(projectId);
  const existingIds = new Set(proj?.members.map((m) => m.personId) ?? []);
  const firstCandidate =
    assignablePeople.value.find((p) => !existingIds.has(p.id)) ?? assignablePeople.value[0];
  selectedMemberPersonId.value = firstCandidate?.id ?? '';
  customMemberRole.value = '';
}

function submitAddMember(projectId: string): void {
  if (!selectedMemberPersonId.value) {
    store.pushToast('请先从共享人员池选择成员', 'warn');
    return;
  }
  store.addProjectMember(projectId, selectedMemberPersonId.value, customMemberRole.value || '项目成员');
  customMemberRole.value = '';
}

async function bindFolder(projectId: string, currentPath: string): Promise<void> {
  if (!window.desktop?.selectDirectory || !window.desktop.batchRelocate) {
    store.pushToast('当前环境无法安全绑定项目目录，请使用桌面端重试。', 'warn');
    return;
  }
  try {
    const selected = await window.desktop.selectDirectory(currentPath ? parentDirectoryPath(currentPath) : undefined);
    if (!selected) return;
    const proj = store.getProject(projectId);
    const resolved = await store.resolveProjectFolderSelection(projectId, selected, {
      code: proj?.code,
      name: proj?.name,
      createIfNeeded: true,
    });
    if (!resolved) return;
    const relocated = await store.relocateProjectRoot(projectId, resolved.dir);
    if (!relocated) return;
    if (resolved.autoSubdir) {
      store.pushToast(`已在总目录下自动创建并绑定项目子目录：${resolved.dir}`, 'success');
    }
    if ((currentPath && resolved.dir === currentPath) || !window.desktop?.scanDirectory) return;
    const res = await store.syncProjectFilesFromDisk(projectId);
    if (!res.ok) {
      store.pushToast(`已绑定目录，但扫描失败：${res.scanError || '路径无效或不可读'}`, 'error');
    } else if (res.truncated && res.truncationReasons?.length) {
      store.pushToast(
        `目录扫描不完整（新增 ${res.added} 份，失联 ${res.missing} 份）：${res.truncationReasons.join('；')}`,
        'warn'
      );
    } else if (res.added > 0 || res.missing > 0) {
      store.pushToast(`已同步本地目录：新增 ${res.added} 份，失联 ${res.missing} 份`, 'info');
    }
  } catch {
    store.pushToast('项目目录处理失败，请检查系统权限后重试。', 'error');
  }
}

async function revealFolder(rootPath: string): Promise<void> {
  if (!rootPath) {
    store.pushToast('该项目尚未绑定本地文件夹', 'warn');
    return;
  }
  if (window.desktop?.revealLocalPath) {
    try {
      await window.desktop.revealLocalPath(rootPath);
    } catch {
      store.pushToast('无法打开本地路径，请确认目录是否存在', 'warn');
    }
    return;
  }
  store.pushToast(`本地路径：${rootPath}（在桌面端中可直接打开系统文件管理器）`, 'info');
}

function handleArchive(projectId: string): void {
  if (managingMembersProjId.value === projectId) {
    managingMembersProjId.value = null;
  }
  store.archiveProject(projectId);
}

function handleRestore(projectId: string): void {
  store.restoreProject(projectId);
}

async function openEditProjectModal(proj: Project): Promise<void> {
  editingProjectId.value = proj.id;
  const draft = loadFormDraft<EditProjectDraft>(editProjectDraftKey(proj.id));
  if (draft) {
    editName.value = draft.name ?? proj.name;
    editCode.value = draft.code ?? proj.code;
    editClient.value = draft.client ?? proj.client;
    editMyRole.value = draft.myRole ?? proj.myRole;
    editPhase.value = draft.phase ?? proj.phase;
    editHealth.value = draft.health ?? proj.health;
    editProgress.value = draft.progress ?? String(proj.progress);
    editBudgetDays.value =
      draft.budgetDays ?? (proj.budgetDays && proj.budgetDays > 0 ? String(proj.budgetDays) : '');
    editColor.value = draft.color ?? (proj.color || '#3B5BDB');
  } else {
    editName.value = proj.name;
    editCode.value = proj.code;
    editClient.value = proj.client;
    editMyRole.value = proj.myRole;
    editPhase.value = proj.phase;
    editHealth.value = proj.health;
    editProgress.value = proj.progress;
    editBudgetDays.value = proj.budgetDays && proj.budgetDays > 0 ? String(proj.budgetDays) : '';
    editColor.value = proj.color || '#3B5BDB';
  }
  editFormError.value = '';
  await nextTick();
  editNameInputRef.value?.focus();
}

watch(
  [
    editingProject,
    editName,
    editCode,
    editClient,
    editMyRole,
    editPhase,
    editHealth,
    editProgress,
    editBudgetDays,
    editColor,
  ],
  ([proj]) => {
    if (!proj) return;
    const key = editProjectDraftKey(proj.id);
    if (isEditDirty.value) {
      saveFormDraft<EditProjectDraft>(key, {
        name: editName.value,
        code: editCode.value,
        client: editClient.value,
        myRole: editMyRole.value,
        phase: editPhase.value,
        health: editHealth.value,
        progress: String(editProgress.value ?? ''),
        budgetDays: String(editBudgetDays.value ?? ''),
        color: editColor.value,
      });
    } else {
      clearFormDraft(key);
    }
  }
);

function forceCloseEditProjectModal(): void {
  editingProjectId.value = null;
  editFormError.value = '';
}

function requestCloseEditProjectModal(): void {
  guardDirtyFormClose({
    isDirty: isEditDirty.value,
    openConfirmDialog: store.openConfirmDialog,
    onDiscardAndClose: forceCloseEditProjectModal,
  });
}

function handleWindowKeydown(e: KeyboardEvent): void {
  if (e.key === 'Escape' && editingProject.value && !store.confirmDialog) {
    e.preventDefault();
    requestCloseEditProjectModal();
  }
}

onMounted(() => {
  window.addEventListener('keydown', handleWindowKeydown);
});

onUnmounted(() => {
  window.removeEventListener('keydown', handleWindowKeydown);
});

function submitEditProject(): void {
  const projectId = editingProjectId.value;
  if (!projectId) return;

  const trimmedName = editName.value.trim();
  if (!trimmedName) {
    editFormError.value = '请输入项目名称。';
    editNameInputRef.value?.focus();
    return;
  }

  const rawProgress = String(editProgress.value ?? '').trim();
  let parsedProgress = 0;
  if (rawProgress !== '') {
    const p = Number(rawProgress);
    if (!Number.isFinite(p) || p < 0 || p > 100) {
      editFormError.value = '项目进度请输入 0 到 100 之间的数字。';
      return;
    }
    parsedProgress = Math.round(p);
  }

  const rawBudget = String(editBudgetDays.value ?? '').trim();
  let parsedBudget: number | null = null;
  if (rawBudget !== '') {
    const b = Number(rawBudget);
    if (!Number.isFinite(b) || b <= 0) {
      editFormError.value = '预算人天请输入大于 0 的数字，或留空表示未设预算。';
      return;
    }
    parsedBudget = b;
  }

  editFormError.value = '';
  store.updateProject(projectId, {
    name: trimmedName,
    code: editCode.value.trim() || undefined,
    client: editClient.value,
    myRole: editMyRole.value.trim() || undefined,
    phase: editPhase.value.trim() || undefined,
    health: editHealth.value,
    progress: parsedProgress,
    budgetDays: parsedBudget,
    color: editColor.value,
  });
  clearFormDraft(editProjectDraftKey(projectId));
  forceCloseEditProjectModal();
}
</script>

<template>
  <div>
    <div class="view-header">
      <div>
        <div class="view-title-row">
          <h1 class="view-title">全部项目矩阵</h1>
          <span class="pill accent tabular">{{ filteredProjects.length }} / {{ baseProjects.length }}</span>
        </div>
        <p class="view-subtitle">
          支持按“我在项目中的不同身份”与健康度切片，管理项目共享成员与本地目录批量重定位；项目采用非破坏式归档，随时可恢复。
        </p>
      </div>
      <div class="view-toolbar">
        <div class="seg-group" role="tablist" aria-label="项目状态切换">
          <button
            type="button"
            class="seg-btn tabular"
            :class="{ active: archiveTab === 'active' }"
            @click="archiveTab = 'active'"
          >
            活跃项目 ({{ store.activeProjects.length }})
          </button>
          <button
            type="button"
            class="seg-btn tabular"
            :class="{ active: archiveTab === 'archived' }"
            @click="archiveTab = 'archived'"
          >
            已归档项目 ({{ store.archivedProjects.length }})
          </button>
        </div>

        <button type="button" class="btn-primary" @click="store.newProjectModalOpen = true">
          <Plus :size="13" />
          <span>新建项目</span>
        </button>
      </div>
    </div>

    <div class="view-filter-bar">
      <div class="filter-group filter-group-grow">
        <div class="seg-group">
          <button
            type="button"
            class="seg-btn"
            :class="{ active: viewMode === 'table' }"
            @click="viewMode = 'table'"
          >
            矩阵表
          </button>
          <button
            type="button"
            class="seg-btn"
            :class="{ active: viewMode === 'cards' }"
            @click="viewMode = 'cards'"
          >
            卡片
          </button>
        </div>
        <input
          v-model="searchQuery"
          type="text"
          class="mini-input filter-search-input"
          placeholder="搜索项目名 / 编号 / 甲方..."
        />
        <select v-model="healthFilter" class="mini-select">
          <option v-for="h in healths" :key="h" :value="h">健康度：{{ h }}</option>
        </select>
        <div class="seg-group">
          <button
            v-for="r in roles"
            :key="r"
            type="button"
            class="seg-btn"
            :class="{ active: roleFilter === r }"
            @click="roleFilter = r"
          >
            {{ r }}
          </button>
        </div>
      </div>
      <span class="filter-hint">
        点击项目行进入工作上下文；项目文件夹整体移动后，点击「重定位目录」图标可自动批量重映射所有本地文件引用。
      </span>
    </div>

    <!-- Empty workspace state -->
    <div v-if="store.projects.length === 0" class="panel-card">
      <div class="panel-body padded empty-workspace-box">
        <div class="empty-workspace-title">当前尚未录入任何项目</div>
        <p class="empty-workspace-desc">
          创建你的第一个项目并绑定本地磁盘根目录，或进入隔离示例工作区体验完整矩阵。
        </p>
        <div class="empty-workspace-actions">
          <button type="button" class="btn-primary" @click="store.newProjectModalOpen = true">
            <FolderPlus :size="13" />
            <span>新建项目并绑定本地文件夹</span>
          </button>
          <button type="button" class="btn-secondary" @click="store.enterSampleWorkspace()">
            进入隔离示例工作区
          </button>
        </div>
      </div>
    </div>

    <!-- High-density Table View -->
    <div v-else-if="viewMode === 'table'" class="panel-card">
      <div class="dense-table-wrap">
        <table class="dense-table">
          <thead>
            <tr>
              <th class="cell-wrap">项目名称 / 编号</th>
              <th>我在其中的角色</th>
              <th>当前阶段</th>
              <th>健康度</th>
              <th>进度</th>
              <th>活跃事项</th>
              <th>人天投入 (已用/预算)</th>
              <th>本地映射根目录</th>
              <th class="th-actions">操作</th>
            </tr>
          </thead>
          <tbody>
            <template v-if="filteredProjects.length">
              <template v-for="p in filteredProjects" :key="p.id">
                <tr @click="store.navigate('items', p.id)">
                  <td class="cell-wrap">
                    <div class="proj-cell-main">
                      <span class="tab-proj-dot" :style="{ background: p.color }" />
                      <div>
                        <div class="proj-cell-title-row">
                          <span>{{ p.name }}</span>
                          <button
                            v-if="!p.archived"
                            type="button"
                            class="text-btn pin-btn"
                            :class="{ 'is-pinned': p.pinned }"
                            :title="p.pinned ? '取消固定到左侧常用' : '固定到左侧常用'"
                            @click.stop="store.togglePinProject(p.id)"
                          >
                            {{ p.pinned ? '★' : '☆' }}
                          </button>
                          <span v-if="p.archived" class="pill slate">
                            已归档{{ p.archivedAt ? ` · ${p.archivedAt}` : '' }}
                          </span>
                        </div>
                        <div class="mono proj-cell-sub">
                          {{ p.code }} · {{ p.client }} · 成员 {{ p.members.length }} 人
                        </div>
                      </div>
                    </div>
                  </td>
                  <td>
                    <span class="pill slate pill-square">{{ p.myRole }}</span>
                  </td>
                  <td class="phase-cell">{{ p.phase }}</td>
                  <td>
                    <span class="pill" :class="healthTone(p.health)">{{ p.health }}</span>
                  </td>
                  <td>
                    <div class="progress-mini">
                      <div class="progress-track">
                        <div
                          class="progress-fill"
                          :class="healthTone(p.health)"
                          :style="{ width: `${p.progress}%` }"
                        />
                      </div>
                      <span class="tabular progress-pct-md">{{ p.progress }}%</span>
                    </div>
                  </td>
                  <td class="tabular">{{ getActiveItemCount(p.id) }}</td>
                  <td class="tabular">
                    {{ store.getProjectUsedDays(p.id) }} / {{ p.budgetDays && p.budgetDays > 0 ? `${p.budgetDays} 天` : '—' }}
                  </td>
                  <td
                    class="mono cell-wrap-sm root-path-cell"
                    :title="p.rootPath || '尚未绑定本地目录'"
                  >
                    {{ p.rootPath || '未绑定本地目录' }}
                  </td>
                  <td class="td-actions" @click.stop>
                    <div class="row-icon-actions">
                      <button
                        type="button"
                        class="row-icon-btn"
                        :class="{ active: editingProjectId === p.id }"
                        title="编辑项目基础信息"
                        aria-label="编辑项目基础信息"
                        @click="openEditProjectModal(p)"
                      >
                        <Pencil :size="13" />
                      </button>
                      <button
                        type="button"
                        class="row-icon-btn"
                        title="在新标签页中打开该项目"
                        @click="store.openInNewTab('items', p.id)"
                      >
                        <ExternalLink :size="13" />
                      </button>
                      <button
                        type="button"
                        class="row-icon-btn"
                        :class="{ active: managingMembersProjId === p.id }"
                        :title="`成员管理（当前 ${p.members.length} 人）`"
                        @click="toggleMembersPanel(p.id)"
                      >
                        <Users :size="13" />
                      </button>
                      <button
                        type="button"
                        class="row-icon-btn"
                        :title="
                          p.rootPath
                            ? '重新定位本地根目录（项目目录移动后批量重映射所有文件引用）'
                            : '绑定本地项目文件夹并自动扫描'
                        "
                        @click="bindFolder(p.id, p.rootPath)"
                      >
                        <FolderSync :size="13" />
                      </button>
                      <button
                        v-if="p.rootPath"
                        type="button"
                        class="row-icon-btn"
                        title="在系统文件管理器中定位该目录"
                        @click="revealFolder(p.rootPath)"
                      >
                        <FolderOpen :size="13" />
                      </button>
                      <button
                        v-if="!p.archived"
                        type="button"
                        class="row-icon-btn btn-archive-warn"
                        title="归档该项目（完整保留历史事项与工时，随时可恢复）"
                        @click="handleArchive(p.id)"
                      >
                        <Archive :size="13" />
                      </button>
                      <button
                        v-else
                        type="button"
                        class="row-icon-btn btn-restore-ok"
                        title="将该项目恢复到活跃项目列表"
                        @click="handleRestore(p.id)"
                      >
                        <RotateCcw :size="13" />
                      </button>
                    </div>
                  </td>
                </tr>

                <!-- Inline Shared Member Management Row -->
                <tr
                  v-if="managingMembersProjId === p.id"
                  class="members-inline-row"
                  @click.stop
                >
                  <td colspan="9" class="members-inline-cell">
                    <div class="members-panel-stack">
                      <div class="members-panel-head">
                        <div class="members-panel-title">
                          <Users :size="13" class="icon-accent" />
                          <span>「{{ p.name }}」共享成员管理</span>
                          <span class="pill slate tabular">{{ p.members.length }} 人</span>
                        </div>
                        <button
                          type="button"
                          class="icon-btn"
                          title="收起成员管理面板"
                          @click="managingMembersProjId = null"
                        >
                          <X :size="13" />
                        </button>
                      </div>

                      <!-- Member Chips -->
                      <div class="member-chips-wrap">
                        <div
                          v-for="m in p.members"
                          :key="m.personId"
                          class="member-chip"
                        >
                          <span class="member-chip-name">{{ store.getPerson(m.personId).name }}</span>
                          <span class="pill accent pill-square">{{ m.role }}</span>
                          <span class="mono member-chip-since">{{ m.since }}</span>
                          <button
                            v-if="m.personId !== 'U-ME'"
                            type="button"
                            class="icon-btn member-chip-remove"
                            title="移出该项目"
                            @click="store.removeProjectMember(p.id, m.personId)"
                          >
                            <X :size="11" />
                          </button>
                        </div>
                      </div>

                      <!-- Add Member Form -->
                      <form
                        class="member-add-form"
                        @submit.prevent="submitAddMember(p.id)"
                      >
                        <select v-model="selectedMemberPersonId" class="mini-select member-select">
                          <option v-if="assignablePeople.length === 0" value="" disabled>
                            暂无可用活跃成员
                          </option>
                          <optgroup v-if="store.internalActivePeople.length > 0" label="活跃项目成员">
                            <option v-for="person in store.internalActivePeople" :key="person.id" :value="person.id">
                              {{ person.name }}（{{ person.title || person.dept || '项目成员' }}）
                            </option>
                          </optgroup>
                          <optgroup v-if="externalActivePeople.length > 0" label="外部对接人">
                            <option v-for="person in externalActivePeople" :key="person.id" :value="person.id">
                              {{ person.name }}（{{ person.title || person.dept || '外部对接' }}）
                            </option>
                          </optgroup>
                        </select>
                        <input
                          v-model="customMemberRole"
                          type="text"
                          class="mini-input member-role-input"
                          placeholder="项目内自定义角色（如：架构师 / 甲方代表）"
                        />
                        <button type="submit" class="btn-primary btn-compact-md">
                          <UserPlus :size="12" />
                          <span>添加 / 更新成员</span>
                        </button>
                      </form>
                    </div>
                  </td>
                </tr>
              </template>
            </template>
            <tr v-else>
              <td colspan="9" class="empty-table-cell">
                {{
                  archiveTab === 'archived' && store.archivedProjects.length === 0
                    ? '当前暂无已归档项目'
                    : '当前筛选条件下暂无匹配项目'
                }}
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </div>

    <!-- Card Matrix View -->
    <div v-else class="panel-card">
      <div class="panel-body padded">
        <div v-if="filteredProjects.length" class="project-card-grid">
          <div
            v-for="p in filteredProjects"
            :key="p.id"
            class="proj-card"
            @click="store.navigate('items', p.id)"
          >
            <div class="proj-card-top">
              <span class="proj-card-name-wrap">
                <span class="tab-proj-dot" :style="{ background: p.color }" />
                <span class="proj-card-name-text">
                  {{ p.name }}
                </span>
                <button
                  v-if="!p.archived"
                  type="button"
                  class="text-btn pin-btn"
                  :class="{ 'is-pinned': p.pinned }"
                  :title="p.pinned ? '取消固定到左侧常用' : '固定到左侧常用'"
                  @click.stop="store.togglePinProject(p.id)"
                >
                  {{ p.pinned ? '★' : '☆' }}
                </button>
              </span>
              <span v-if="p.archived" class="pill slate">已归档</span>
              <span v-else class="pill" :class="healthTone(p.health)">{{ p.health }}</span>
            </div>

            <div class="proj-card-meta">
              <span class="pill slate pill-square">{{ p.myRole }}</span>
              <span>{{ p.phase }}</span>
              <span class="mono proj-card-code">{{ p.code }}</span>
            </div>

            <div class="progress-mini">
              <div class="progress-track progress-track-flex">
                <div
                  class="progress-fill"
                  :class="healthTone(p.health)"
                  :style="{ width: `${p.progress}%` }"
                />
              </div>
              <span class="tabular progress-pct">{{ p.progress }}%</span>
            </div>

            <div class="proj-card-foot">
              <span>活跃事项 <strong class="tabular">{{ getActiveItemCount(p.id) }}</strong></span>
              <span class="tabular">
                {{ store.getProjectUsedDays(p.id) }} / {{ p.budgetDays && p.budgetDays > 0 ? `${p.budgetDays} 人天` : '—（未设预算）' }}
              </span>
            </div>

            <div
              class="mono proj-card-path"
              :title="p.rootPath || '尚未绑定本地目录'"
            >
              {{ p.rootPath || '未绑定本地目录' }}
            </div>

            <div
              class="proj-card-actions"
              @click.stop
            >
              <div class="row-icon-actions">
                <button
                  type="button"
                  class="row-icon-btn"
                  :class="{ active: editingProjectId === p.id }"
                  title="编辑项目基础信息"
                  aria-label="编辑项目基础信息"
                  @click="openEditProjectModal(p)"
                >
                  <Pencil :size="13" />
                </button>
                <button
                  type="button"
                  class="row-icon-btn"
                  title="在新标签页中打开该项目"
                  @click="store.openInNewTab('items', p.id)"
                >
                  <ExternalLink :size="13" />
                </button>
                <button
                  type="button"
                  class="row-icon-btn"
                  :class="{ active: managingMembersProjId === p.id }"
                  :title="`成员管理（当前 ${p.members.length} 人）`"
                  @click="toggleMembersPanel(p.id)"
                >
                  <Users :size="13" />
                </button>
                <button
                  type="button"
                  class="row-icon-btn"
                  :title="
                    p.rootPath
                      ? '重新定位本地根目录（批量重映射文件引用）'
                      : '绑定本地项目文件夹并自动扫描'
                  "
                  @click="bindFolder(p.id, p.rootPath)"
                >
                  <FolderSync :size="13" />
                </button>
                <button
                  v-if="p.rootPath"
                  type="button"
                  class="row-icon-btn"
                  title="在系统文件管理器中定位该目录"
                  @click="revealFolder(p.rootPath)"
                >
                  <FolderOpen :size="13" />
                </button>
              </div>
              <div class="row-icon-actions">
                <button
                  v-if="!p.archived"
                  type="button"
                  class="row-icon-btn btn-archive-warn"
                  title="归档该项目（完整保留历史事项与工时，随时可恢复）"
                  @click="handleArchive(p.id)"
                >
                  <Archive :size="13" />
                </button>
                <button
                  v-else
                  type="button"
                  class="row-icon-btn btn-restore-ok"
                  title="将该项目恢复到活跃项目列表"
                  @click="handleRestore(p.id)"
                >
                  <RotateCcw :size="13" />
                </button>
              </div>
            </div>

            <!-- Inline Member Management Panel inside Card -->
            <div
              v-if="managingMembersProjId === p.id"
              class="card-members-panel"
              @click.stop
            >
              <div class="card-members-chips">
                <span
                  v-for="m in p.members"
                  :key="m.personId"
                  class="card-member-chip"
                >
                  <strong>{{ store.getPerson(m.personId).name }}</strong>
                  <span class="card-member-role">{{ m.role }}</span>
                  <button
                    v-if="m.personId !== 'U-ME'"
                    type="button"
                    class="text-btn card-member-remove"
                    title="移出该项目"
                    @click="store.removeProjectMember(p.id, m.personId)"
                  >
                    ×
                  </button>
                </span>
              </div>

              <form class="card-member-form" @submit.prevent="submitAddMember(p.id)">
                <select v-model="selectedMemberPersonId" class="mini-select card-member-select">
                  <option v-if="assignablePeople.length === 0" value="" disabled>
                    暂无可用活跃成员
                  </option>
                  <optgroup v-if="store.internalActivePeople.length > 0" label="活跃项目成员">
                    <option v-for="person in store.internalActivePeople" :key="person.id" :value="person.id">
                      {{ person.name }}（{{ person.title || person.dept || '项目成员' }}）
                    </option>
                  </optgroup>
                  <optgroup v-if="externalActivePeople.length > 0" label="外部对接人">
                    <option v-for="person in externalActivePeople" :key="person.id" :value="person.id">
                      {{ person.name }}（{{ person.title || person.dept || '外部对接' }}）
                    </option>
                  </optgroup>
                </select>
                <div class="card-member-input-row">
                  <input
                    v-model="customMemberRole"
                    type="text"
                    class="mini-input card-member-role-input"
                    placeholder="项目角色（如：前端主程）"
                  />
                  <button type="submit" class="btn-primary btn-compact-sm">
                    添加
                  </button>
                </div>
              </form>
            </div>
          </div>
        </div>
        <div v-else class="empty-table-cell">
          {{
            archiveTab === 'archived' && store.archivedProjects.length === 0
              ? '当前暂无已归档项目'
              : '当前筛选条件下暂无匹配项目'
          }}
        </div>
      </div>
    </div>

    <!-- Edit Project Basic Info Modal -->
    <div
      v-if="editingProject"
      class="modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="edit-project-modal-title"
      @keydown.esc.prevent.stop="requestCloseEditProjectModal"
    >
      <form
        class="action-modal-card edit-project-modal"
        @submit.prevent="submitEditProject"
      >
        <div class="modal-head">
          <div>
            <h3 id="edit-project-modal-title" class="modal-title">
              编辑项目基础信息
            </h3>
            <p class="modal-subtitle">
              修改后将自动同步已打开标签页标题、主题色与当前用户的项目角色
            </p>
          </div>
          <button
            type="button"
            class="icon-btn"
            title="关闭"
            aria-label="关闭编辑项目窗口"
            @click="requestCloseEditProjectModal"
          >
            <X :size="14" />
          </button>
        </div>

        <div class="form-grid-2 edit-project-grid">
          <div class="field-group">
            <label for="ep-name" class="field-label">
              项目名称 <span class="required-star">*</span>
            </label>
            <input
              id="ep-name"
              ref="editNameInputRef"
              v-model="editName"
              type="text"
              required
              class="field-input"
              placeholder="例如：智慧政务二期交付项目"
            />
          </div>

          <div class="field-group">
            <label for="ep-code" class="field-label">项目编号</label>
            <input
              id="ep-code"
              v-model="editCode"
              type="text"
              class="field-input mono"
              placeholder="如：PRJ-001"
            />
          </div>

          <div class="field-group">
            <label for="ep-client" class="field-label">甲方 / 业务部门</label>
            <input
              id="ep-client"
              v-model="editClient"
              type="text"
              class="field-input"
              placeholder="例如：数字政通事业部 / 客户单位"
            />
          </div>

          <div class="field-group">
            <label for="ep-role" class="field-label">我的角色</label>
            <input
              id="ep-role"
              v-model="editMyRole"
              type="text"
              list="ep-role-presets"
              class="field-input"
              placeholder="如：项目经理 / 架构师 / 交付经理..."
            />
            <datalist id="ep-role-presets">
              <option v-for="role in store.allProjectRoles" :key="role" :value="role" />
            </datalist>
          </div>

          <div class="field-group">
            <label for="ep-phase" class="field-label">当前阶段</label>
            <input
              id="ep-phase"
              v-model="editPhase"
              type="text"
              list="ep-phase-presets"
              class="field-input"
              placeholder="例如：实施开发"
            />
            <datalist id="ep-phase-presets">
              <option v-for="preset in phasePresets" :key="preset" :value="preset" />
            </datalist>
          </div>

          <div class="field-group">
            <label for="ep-health" class="field-label">健康度</label>
            <select id="ep-health" v-model="editHealth" class="field-select">
              <option v-for="h in healthOptions" :key="h" :value="h">{{ h }}</option>
            </select>
          </div>

          <div class="field-group">
            <label for="ep-progress" class="field-label">项目进度 (%)</label>
            <input
              id="ep-progress"
              v-model="editProgress"
              type="number"
              min="0"
              max="100"
              step="1"
              class="field-input tabular"
              placeholder="0 - 100"
            />
          </div>

          <div class="field-group">
            <label for="ep-budget" class="field-label">预算人天 (留空为未设预算)</label>
            <input
              id="ep-budget"
              v-model="editBudgetDays"
              type="number"
              min="0"
              step="any"
              class="field-input tabular"
              placeholder="留空表示未设预算"
            />
          </div>
        </div>

        <div class="field-group">
          <span class="field-label">项目主题色</span>
          <div class="color-swatch-row">
            <button
              v-for="swatch in editColorSwatches"
              :key="swatch"
              type="button"
              class="color-swatch"
              :class="{ active: editColor === swatch }"
              :aria-label="`选择主题色 ${swatch}`"
              :aria-pressed="editColor === swatch"
              :title="swatch"
              :style="{ background: swatch }"
              @click="editColor = swatch"
            />
            <span class="mono color-hex-label">
              {{ editColor }}
            </span>
          </div>
        </div>

        <div
          v-if="editFormError"
          role="alert"
          class="form-error-alert"
        >
          {{ editFormError }}
        </div>

        <div class="modal-footer-actions">
          <button type="button" class="btn-ghost" @click="requestCloseEditProjectModal">取消</button>
          <button type="submit" class="btn-primary" :disabled="!editName.trim()">保存修改</button>
        </div>
      </form>
    </div>
  </div>
</template>

<style scoped>
.filter-group-grow {
  flex: 1 1 560px;
}

.filter-search-input {
  flex: 1 1 200px;
  max-width: 280px;
}

.filter-hint {
  font-size: 11.5px;
  color: var(--text-muted);
}

.empty-workspace-box {
  padding: 36px 20px;
  text-align: center;
}

.empty-workspace-title {
  font-size: 14px;
  font-weight: 650;
  margin-bottom: 6px;
}

.empty-workspace-desc {
  margin: 0 0 14px;
  font-size: 12px;
  color: var(--text-muted);
}

.empty-workspace-actions {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.th-actions {
  text-align: right;
}

.td-actions {
  white-space: nowrap;
  text-align: right;
}

.proj-cell-main {
  display: flex;
  align-items: center;
  gap: 7px;
}

.proj-cell-title-row {
  font-weight: 600;
  display: flex;
  align-items: center;
  gap: 5px;
  flex-wrap: wrap;
}

.proj-cell-sub {
  font-size: 10.5px;
  color: var(--text-muted);
}

.pin-btn {
  color: var(--text-faint);
  font-size: 12px;
}

.pin-btn.is-pinned {
  color: var(--warn);
}

.phase-cell {
  font-size: 12px;
}

.progress-pct-md {
  font-size: 11.5px;
}

.root-path-cell {
  font-size: 11px;
  color: var(--text-muted);
}

.btn-archive-warn {
  color: var(--warn);
}

.btn-restore-ok {
  color: var(--ok);
}

.members-inline-row,
.members-inline-row:hover {
  background: var(--bg-surface-2);
  cursor: default;
}

.members-inline-cell {
  padding: 12px 14px;
  white-space: normal;
}

.members-panel-stack {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.members-panel-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.members-panel-title {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  font-weight: 650;
}

.icon-accent {
  color: var(--accent);
}

.member-chips-wrap {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.member-chip {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 4px 8px;
  border-radius: var(--radius-sm);
  background: var(--bg-surface);
  border: 1px solid var(--border-hairline);
  font-size: 11.5px;
}

.member-chip-name {
  font-weight: 600;
}

.member-chip-since {
  font-size: 10.5px;
  color: var(--text-muted);
}

.member-chip-remove {
  width: 18px;
  height: 18px;
  color: var(--text-muted);
}

.member-add-form {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.member-select {
  min-width: 170px;
}

.member-role-input {
  width: 220px;
}

.btn-compact-md {
  height: 28px;
  font-size: 11.5px;
}

.btn-compact-sm {
  height: 28px;
  font-size: 11px;
  padding: 0 8px;
}

.empty-table-cell {
  text-align: center;
  padding: 28px;
  color: var(--text-muted);
}

.project-card-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(260px, 1fr));
  gap: 12px;
}

.proj-card {
  background: var(--bg-surface-2);
  border: 1px solid var(--border-hairline);
  border-radius: var(--radius-md);
  padding: 12px;
  display: flex;
  flex-direction: column;
  gap: 8px;
  cursor: pointer;
  transition: border-color 0.12s, background-color 0.12s;
}

.proj-card:hover {
  border-color: var(--border-strong);
  background: var(--bg-surface);
}

.proj-card-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
}

.proj-card-name-wrap {
  font-weight: 650;
  font-size: 13px;
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}

.proj-card-name-text {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.proj-card-meta {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 11px;
  color: var(--text-muted);
}

.proj-card-code {
  margin-left: auto;
}

.progress-track-flex {
  flex: 1;
}

.progress-pct {
  font-size: 11px;
  font-weight: 600;
}

.proj-card-foot {
  display: flex;
  justify-content: space-between;
  gap: 6px;
  font-size: 11px;
  color: var(--text-muted);
}

.proj-card-path {
  font-size: 10.5px;
  color: var(--text-muted);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.proj-card-actions {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  padding-top: 6px;
  border-top: 1px solid var(--border-hairline);
}

.card-members-panel {
  margin-top: 4px;
  padding-top: 8px;
  border-top: 1px dashed var(--border-hairline);
  display: flex;
  flex-direction: column;
  gap: 7px;
}

.card-members-chips {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
}

.card-member-chip {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 2px 6px;
  border-radius: var(--radius-xs);
  background: var(--bg-surface-2);
  border: 1px solid var(--border-hairline);
  font-size: 11px;
}

.card-member-role {
  color: var(--text-muted);
}

.card-member-remove {
  color: var(--danger);
  font-size: 11px;
}

.card-member-form {
  display: flex;
  flex-direction: column;
  gap: 5px;
}

.card-member-select {
  width: 100%;
}

.card-member-input-row {
  display: flex;
  gap: 5px;
}

.card-member-role-input {
  flex: 1;
  min-width: 0;
}

.edit-project-modal {
  width: min(600px, 92vw);
  max-height: 84vh;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 14px;
}

.edit-project-grid {
  gap: 12px;
}

.modal-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 10px;
}

.modal-title {
  margin: 0;
  font-size: 15px;
  font-weight: 650;
}

.modal-subtitle {
  margin: 3px 0 0;
  font-size: 11.5px;
  color: var(--text-muted);
}

.required-star {
  color: var(--danger);
}

.color-swatch-row {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.color-swatch {
  width: 24px;
  height: 24px;
  border-radius: 6px;
  border: 1px solid var(--border-hairline);
  cursor: pointer;
  padding: 0;
  flex-shrink: 0;
}

.color-swatch.active {
  border: 2px solid var(--text-primary);
  box-shadow: 0 0 0 2px var(--bg-surface) inset;
}

.color-hex-label {
  font-size: 11px;
  color: var(--text-muted);
  margin-left: 4px;
}

.form-error-alert {
  padding: 8px 10px;
  border-radius: var(--radius-sm);
  background: var(--danger-soft);
  color: var(--danger);
  font-size: 12px;
}

.modal-footer-actions {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 8px;
}
</style>
