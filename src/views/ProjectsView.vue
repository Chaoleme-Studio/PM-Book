<script setup lang="ts">
import { computed, ref } from 'vue';
import { Archive, ArchiveRestore, FolderOpen, FolderSync, UserPlus, Users, X } from 'lucide-vue-next';
import { usePmBookStore } from '@/stores/pmbook';
import type { ProjectHealth, ProjectRole, WorkItem } from '@/types/pmbook';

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

const roles: RoleFilterValue[] = ['全部', '项目经理', '项目负责人', '主管', '项目参与者', '技术顾问'];
const healths: HealthFilterValue[] = ['全部', '风险', '关注', '正常'];

function isActiveItem(w: WorkItem): boolean {
  return w.status !== '已完成' && w.status !== '已终止';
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
  const firstCandidate = store.people.find((p) => !existingIds.has(p.id)) ?? store.people[0];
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
  let selected: string | null = null;
  if (window.desktop?.selectDirectory) {
    try {
      selected = await window.desktop.selectDirectory();
    } catch {
      store.pushToast('选择目录失败，请重试', 'error');
      return;
    }
  } else {
    const manual = window.prompt('浏览器预览模式下请直接输入本地项目根目录路径：', currentPath);
    selected = manual && manual.trim() ? manual.trim() : null;
  }

  if (!selected) return;

  if (currentPath && window.desktop?.batchRelocate) {
    await store.relocateProjectRoot(projectId, selected);
  } else {
    store.updateProjectRootPath(projectId, selected);
    if (window.desktop?.scanDirectory) {
      const res = await store.syncProjectFilesFromDisk(projectId);
      if (res.added > 0 || res.missing > 0) {
        store.pushToast(`已同步本地目录：新增 ${res.added} 份，失联 ${res.missing} 份`, 'info');
      }
    }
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
          class="mini-input"
          style="width: 200px"
          placeholder="搜索项目名 / 编号 / 甲方..."
        />
        <select v-model="healthFilter" class="mini-select">
          <option v-for="h in healths" :key="h" :value="h">健康度：{{ h }}</option>
        </select>
        <button type="button" class="btn-primary" @click="store.newProjectModalOpen = true">
          + 新建项目
        </button>
      </div>
    </div>

    <div
      style="display: flex; align-items: center; justify-content: space-between; margin-bottom: 12px; gap: 8px; flex-wrap: wrap"
    >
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
      <span style="font-size: 11.5px; color: var(--text-muted)">
        点击项目行进入工作上下文；项目文件夹整体移动后，点击「重定位目录」可自动批量重映射所有本地文件引用。
      </span>
    </div>

    <!-- Empty workspace state -->
    <div v-if="store.projects.length === 0" class="panel-card">
      <div class="panel-body padded" style="padding: 36px 20px; text-align: center">
        <div style="font-size: 14px; font-weight: 650; margin-bottom: 6px">当前尚未录入任何项目</div>
        <p style="margin: 0 0 14px; font-size: 12px; color: var(--text-muted)">
          创建你的第一个项目并绑定本地磁盘根目录，或进入隔离示例工作区体验完整矩阵。
        </p>
        <div style="display: inline-flex; align-items: center; gap: 8px">
          <button type="button" class="btn-primary" @click="store.newProjectModalOpen = true">
            + 新建项目并绑定本地文件夹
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
              <th>项目名称 / 编号</th>
              <th>我在其中的角色</th>
              <th>当前阶段</th>
              <th>健康度</th>
              <th>进度</th>
              <th>活跃事项</th>
              <th>人天投入 (已用/预算)</th>
              <th>本地映射根目录</th>
              <th>操作</th>
            </tr>
          </thead>
          <tbody>
            <template v-if="filteredProjects.length">
              <template v-for="p in filteredProjects" :key="p.id">
                <tr @click="store.navigate('items', p.id)">
                  <td>
                    <div style="display: flex; align-items: center; gap: 7px">
                      <span class="tab-proj-dot" :style="{ background: p.color }" />
                      <div>
                        <div style="font-weight: 600; display: flex; align-items: center; gap: 5px; flex-wrap: wrap">
                          <span>{{ p.name }}</span>
                          <button
                            v-if="!p.archived"
                            type="button"
                            class="text-btn"
                            :style="{ color: p.pinned ? 'var(--warn)' : 'var(--text-faint)', fontSize: '12px' }"
                            :title="p.pinned ? '取消固定到左侧常用' : '固定到左侧常用'"
                            @click.stop="store.togglePinProject(p.id)"
                          >
                            {{ p.pinned ? '★' : '☆' }}
                          </button>
                          <span v-if="p.archived" class="pill slate">
                            已归档{{ p.archivedAt ? ` · ${p.archivedAt}` : '' }}
                          </span>
                        </div>
                        <div class="mono" style="font-size: 10.5px; color: var(--text-muted)">
                          {{ p.code }} · {{ p.client }} · 成员 {{ p.members.length }} 人
                        </div>
                      </div>
                    </div>
                  </td>
                  <td>
                    <span class="pill slate pill-square">{{ p.myRole }}</span>
                  </td>
                  <td style="font-size: 12px">{{ p.phase }}</td>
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
                      <span class="tabular" style="font-size: 11.5px">{{ p.progress }}%</span>
                    </div>
                  </td>
                  <td class="tabular">{{ getActiveItemCount(p.id) }}</td>
                  <td class="tabular">{{ store.getProjectUsedDays(p.id) }} / {{ p.budgetDays }} 天</td>
                  <td
                    class="mono"
                    style="font-size: 11px; color: var(--text-muted); max-width: 185px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap"
                    :title="p.rootPath || '尚未绑定本地目录'"
                  >
                    {{ p.rootPath || '未绑定本地目录' }}
                  </td>
                  <td style="white-space: nowrap" @click.stop>
                    <div style="display: inline-flex; align-items: center; gap: 4px">
                      <button
                        type="button"
                        class="btn-secondary"
                        style="height: 24px; font-size: 11px; padding: 0 8px"
                        @click="store.openInNewTab('items', p.id)"
                      >
                        新标签打开
                      </button>
                      <button
                        type="button"
                        class="btn-ghost"
                        style="height: 24px; font-size: 11px; padding: 0 7px"
                        :style="
                          managingMembersProjId === p.id
                            ? 'background: var(--accent-soft); color: var(--accent); font-weight: 600'
                            : undefined
                        "
                        title="查看与配置该项目成员及项目内角色"
                        @click="toggleMembersPanel(p.id)"
                      >
                        <Users :size="12" />
                        <span>成员管理 ({{ p.members.length }})</span>
                      </button>
                      <button
                        type="button"
                        class="btn-ghost"
                        style="height: 24px; font-size: 11px; padding: 0 7px"
                        :title="
                          p.rootPath
                            ? '项目目录移动后批量重定位所有本地文件引用'
                            : '绑定本地项目文件夹并自动扫描'
                        "
                        @click="bindFolder(p.id, p.rootPath)"
                      >
                        <FolderSync :size="12" />
                        <span>{{ p.rootPath ? '重定位目录' : '绑定目录' }}</span>
                      </button>
                      <button
                        v-if="p.rootPath"
                        type="button"
                        class="btn-ghost"
                        style="height: 24px; font-size: 11px; padding: 0 7px"
                        title="在系统文件管理器中显示该目录"
                        @click="revealFolder(p.rootPath)"
                      >
                        <FolderOpen :size="12" />
                        <span>打开目录</span>
                      </button>
                      <button
                        v-if="!p.archived"
                        type="button"
                        class="btn-ghost"
                        style="height: 24px; font-size: 11px; padding: 0 7px; color: var(--warn)"
                        title="归档该项目（完整保留历史事项与工时，随时可恢复）"
                        @click="handleArchive(p.id)"
                      >
                        <Archive :size="12" />
                        <span>归档</span>
                      </button>
                      <button
                        v-else
                        type="button"
                        class="btn-ghost"
                        style="height: 24px; font-size: 11px; padding: 0 7px; color: var(--ok)"
                        title="将该项目恢复到活跃项目列表"
                        @click="handleRestore(p.id)"
                      >
                        <ArchiveRestore :size="12" />
                        <span>恢复</span>
                      </button>
                    </div>
                  </td>
                </tr>

                <!-- Inline Shared Member Management Row -->
                <tr
                  v-if="managingMembersProjId === p.id"
                  style="background: var(--bg-surface-2); cursor: default"
                  @click.stop
                >
                  <td colspan="9" style="padding: 12px 14px">
                    <div style="display: flex; flex-direction: column; gap: 10px">
                      <div style="display: flex; align-items: center; justify-content: space-between; gap: 8px">
                        <div style="display: flex; align-items: center; gap: 6px; font-size: 12px; font-weight: 650">
                          <Users :size="13" style="color: var(--accent)" />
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
                      <div style="display: flex; flex-wrap: wrap; gap: 6px">
                        <div
                          v-for="m in p.members"
                          :key="m.personId"
                          style="
                            display: inline-flex;
                            align-items: center;
                            gap: 6px;
                            padding: 4px 8px;
                            border-radius: var(--radius-sm);
                            background: var(--bg-surface);
                            border: 1px solid var(--border-hairline);
                            font-size: 11.5px;
                          "
                        >
                          <span style="font-weight: 600">{{ store.getPerson(m.personId).name }}</span>
                          <span class="pill accent pill-square">{{ m.role }}</span>
                          <span class="mono" style="font-size: 10.5px; color: var(--text-muted)">{{ m.since }}</span>
                          <button
                            v-if="m.personId !== 'U-ME'"
                            type="button"
                            class="icon-btn"
                            style="width: 18px; height: 18px; color: var(--text-muted)"
                            title="移出该项目"
                            @click="store.removeProjectMember(p.id, m.personId)"
                          >
                            <X :size="11" />
                          </button>
                        </div>
                      </div>

                      <!-- Add Member Form -->
                      <form
                        style="display: flex; align-items: center; gap: 8px; flex-wrap: wrap"
                        @submit.prevent="submitAddMember(p.id)"
                      >
                        <select v-model="selectedMemberPersonId" class="mini-select" style="min-width: 170px">
                          <option v-for="person in store.people" :key="person.id" :value="person.id">
                            {{ person.name }}（{{ person.title || person.dept || '人员池' }}）
                          </option>
                        </select>
                        <input
                          v-model="customMemberRole"
                          type="text"
                          class="mini-input"
                          style="width: 220px"
                          placeholder="项目内自定义角色（如：架构师 / 甲方代表）"
                        />
                        <button type="submit" class="btn-primary" style="height: 28px; font-size: 11.5px">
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
              <td colspan="9" style="text-align: center; padding: 28px; color: var(--text-muted)">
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
            <div style="display: flex; align-items: center; justify-content: space-between; gap: 6px">
              <span
                style="font-weight: 650; font-size: 13px; display: flex; align-items: center; gap: 6px; min-width: 0"
              >
                <span class="tab-proj-dot" :style="{ background: p.color }" />
                <span style="overflow: hidden; text-overflow: ellipsis; white-space: nowrap">
                  {{ p.name }}
                </span>
                <button
                  v-if="!p.archived"
                  type="button"
                  class="text-btn"
                  :style="{ color: p.pinned ? 'var(--warn)' : 'var(--text-faint)', fontSize: '12px' }"
                  :title="p.pinned ? '取消固定到左侧常用' : '固定到左侧常用'"
                  @click.stop="store.togglePinProject(p.id)"
                >
                  {{ p.pinned ? '★' : '☆' }}
                </button>
              </span>
              <span v-if="p.archived" class="pill slate">已归档</span>
              <span v-else class="pill" :class="healthTone(p.health)">{{ p.health }}</span>
            </div>

            <div style="display: flex; align-items: center; gap: 6px; font-size: 11px; color: var(--text-muted)">
              <span class="pill slate pill-square">{{ p.myRole }}</span>
              <span>{{ p.phase }}</span>
              <span class="mono" style="margin-left: auto">{{ p.code }}</span>
            </div>

            <div class="progress-mini">
              <div class="progress-track" style="flex: 1">
                <div
                  class="progress-fill"
                  :class="healthTone(p.health)"
                  :style="{ width: `${p.progress}%` }"
                />
              </div>
              <span class="tabular" style="font-size: 11px; font-weight: 600">{{ p.progress }}%</span>
            </div>

            <div style="display: flex; justify-content: space-between; font-size: 11px; color: var(--text-muted)">
              <span>活跃事项 <strong class="tabular">{{ getActiveItemCount(p.id) }}</strong></span>
              <span class="tabular">{{ store.getProjectUsedDays(p.id) }} / {{ p.budgetDays }} 人天</span>
            </div>

            <div
              class="mono"
              style="font-size: 10.5px; color: var(--text-muted); overflow: hidden; text-overflow: ellipsis; white-space: nowrap"
              :title="p.rootPath || '尚未绑定本地目录'"
            >
              {{ p.rootPath || '未绑定本地目录' }}
            </div>

            <div
              style="display: flex; align-items: center; gap: 4px; padding-top: 6px; border-top: 1px solid var(--border-hairline); flex-wrap: wrap"
              @click.stop
            >
              <button
                type="button"
                class="btn-secondary"
                style="height: 23px; font-size: 11px; padding: 0 7px"
                @click="store.openInNewTab('items', p.id)"
              >
                新标签
              </button>
              <button
                type="button"
                class="btn-ghost"
                style="height: 23px; font-size: 11px; padding: 0 6px"
                :style="
                  managingMembersProjId === p.id
                    ? 'background: var(--accent-soft); color: var(--accent); font-weight: 600'
                    : undefined
                "
                @click="toggleMembersPanel(p.id)"
              >
                成员 ({{ p.members.length }})
              </button>
              <button
                type="button"
                class="btn-ghost"
                style="height: 23px; font-size: 11px; padding: 0 6px"
                @click="bindFolder(p.id, p.rootPath)"
              >
                {{ p.rootPath ? '重定位目录' : '绑定目录' }}
              </button>
              <button
                v-if="p.rootPath"
                type="button"
                class="btn-ghost"
                style="height: 23px; font-size: 11px; padding: 0 6px"
                @click="revealFolder(p.rootPath)"
              >
                打开
              </button>
              <button
                v-if="!p.archived"
                type="button"
                class="btn-ghost"
                style="height: 23px; font-size: 11px; padding: 0 6px; margin-left: auto; color: var(--warn)"
                @click="handleArchive(p.id)"
              >
                归档
              </button>
              <button
                v-else
                type="button"
                class="btn-ghost"
                style="height: 23px; font-size: 11px; padding: 0 6px; margin-left: auto; color: var(--ok)"
                @click="handleRestore(p.id)"
              >
                恢复
              </button>
            </div>

            <!-- Inline Member Management Panel inside Card -->
            <div
              v-if="managingMembersProjId === p.id"
              style="
                margin-top: 4px;
                padding-top: 8px;
                border-top: 1px dashed var(--border-hairline);
                display: flex;
                flex-direction: column;
                gap: 7px;
              "
              @click.stop
            >
              <div style="display: flex; flex-wrap: wrap; gap: 4px">
                <span
                  v-for="m in p.members"
                  :key="m.personId"
                  style="
                    display: inline-flex;
                    align-items: center;
                    gap: 4px;
                    padding: 2px 6px;
                    border-radius: var(--radius-xs);
                    background: var(--bg-surface-2);
                    border: 1px solid var(--border-hairline);
                    font-size: 11px;
                  "
                >
                  <strong>{{ store.getPerson(m.personId).name }}</strong>
                  <span style="color: var(--text-muted)">{{ m.role }}</span>
                  <button
                    v-if="m.personId !== 'U-ME'"
                    type="button"
                    class="text-btn"
                    style="color: var(--danger); font-size: 11px"
                    title="移出该项目"
                    @click="store.removeProjectMember(p.id, m.personId)"
                  >
                    ×
                  </button>
                </span>
              </div>

              <form style="display: flex; flex-direction: column; gap: 5px" @submit.prevent="submitAddMember(p.id)">
                <select v-model="selectedMemberPersonId" class="mini-select" style="width: 100%">
                  <option v-for="person in store.people" :key="person.id" :value="person.id">
                    {{ person.name }}（{{ person.title || person.dept || '人员池' }}）
                  </option>
                </select>
                <div style="display: flex; gap: 5px">
                  <input
                    v-model="customMemberRole"
                    type="text"
                    class="mini-input"
                    style="flex: 1; min-width: 0"
                    placeholder="项目角色（如：前端主程）"
                  />
                  <button type="submit" class="btn-primary" style="height: 28px; font-size: 11px; padding: 0 8px">
                    添加
                  </button>
                </div>
              </form>
            </div>
          </div>
        </div>
        <div v-else style="padding: 28px; text-align: center; color: var(--text-muted)">
          {{
            archiveTab === 'archived' && store.archivedProjects.length === 0
              ? '当前暂无已归档项目'
              : '当前筛选条件下暂无匹配项目'
          }}
        </div>
      </div>
    </div>
  </div>
</template>
