<script setup lang="ts">
import { computed, type Component } from 'vue';
import {
  BarChart3,
  CalendarDays,
  CheckSquare,
  ChevronsUpDown,
  ClipboardList,
  Clock,
  FileText,
  Flag,
  Folder,
  Inbox,
  LayoutDashboard,
  Menu,
  Mic,
  NotebookPen,
  PanelLeftClose,
  PanelLeftOpen,
  PieChart,
  Plus,
  Settings,
  ShieldAlert,
  Users,
} from 'lucide-vue-next';
import { usePmBookStore } from '@/stores/pmbook';
import { isActiveWorkItem } from '@/utils/workItemDisplay';
import type { RouteKey } from '@/types/pmbook';

const store = usePmBookStore();

interface NavItemDef {
  route: RouteKey;
  label: string;
  icon: Component;
  badge?: number;
  badgeTone?: 'accent' | 'warn' | 'danger';
}

interface NavGroupDef {
  label: string;
  items: NavItemDef[];
}

const globalAttentionCount = computed(() => store.getAttentionItems(null).length);

const scopedActiveCount = computed(() =>
  store
    .getScopedItems(store.activeTab.projectId)
    .filter((w) => isActiveWorkItem(w, store.currentDate)).length
);

const archivedProjectIds = computed(() => new Set(store.archivedProjects.map((p) => p.id)));

const leadProjectCount = computed(() =>
  store.activeProjects.filter((p) => p.myRole === '项目经理' || p.myRole === '项目负责人').length
);

const scopedMeetingLeftovers = computed(() => {
  const pid = store.activeTab.projectId;
  return store.meetings
    .filter((m) => !pid || m.projectId === pid || m.relatedProjectIds.includes(pid))
    .reduce((sum, m) => sum + m.candidates.filter((c) => store.isMeetingCandidateUnresolved(c)).length, 0);
});

const scopedActiveMilestoneCount = computed(() => {
  const pid = store.activeTab.projectId;
  return store.milestones.filter((m) => {
    if (m.status === '已完成') return false;
    if (pid) return m.projectId === pid;
    return !m.projectId || !archivedProjectIds.value.has(m.projectId);
  }).length;
});

const scopedOpenRiskCount = computed(() => {
  const pid = store.activeTab.projectId;
  return store.risks.filter((r) => {
    if (r.status === '已关闭' || r.status === '已缓解') return false;
    if (pid) return r.projectId === pid;
    return !r.projectId || !archivedProjectIds.value.has(r.projectId);
  }).length;
});

const fileIssueCount = computed(() => {
  const pid = store.activeTab.projectId;
  return store.files.filter(
    (f) => (!pid || f.projectId === pid) && (f.status === 'missing' || f.folder === '99-未归档')
  ).length;
});

const navGroups = computed<NavGroupDef[]>(() => [
  {
    label: '全局指挥',
    items: [
      {
        route: 'cockpit',
        label: '指挥中心',
        icon: LayoutDashboard,
        badge: globalAttentionCount.value > 0 ? globalAttentionCount.value : undefined,
        badgeTone: 'warn',
      },
      {
        route: 'projects',
        label: '项目矩阵',
        icon: Menu,
        badge: store.activeProjects.length,
      },
      {
        route: 'inbox',
        label: '信息收件箱',
        icon: Inbox,
        badge: store.signals.length > 0 ? store.signals.length : undefined,
        badgeTone: 'accent',
      },
      {
        route: 'notes',
        label: '自由笔记',
        icon: NotebookPen,
        badge: store.notes.length > 0 ? store.notes.length : undefined,
      },
    ],
  },
  {
    label: '核心台账',
    items: [
      {
        route: 'items',
        label: '需求与任务',
        icon: CheckSquare,
        badge: scopedActiveCount.value,
      },
      {
        route: 'milestones',
        label: '里程碑与阶段',
        icon: Flag,
        badge: scopedActiveMilestoneCount.value > 0 ? scopedActiveMilestoneCount.value : undefined,
      },
      {
        route: 'risks',
        label: '风险与问题',
        icon: ShieldAlert,
        badge: scopedOpenRiskCount.value > 0 ? scopedOpenRiskCount.value : undefined,
        badgeTone: 'danger',
      },
      {
        route: 'meetings',
        label: '会议与纪要',
        icon: Mic,
        badge: scopedMeetingLeftovers.value > 0 ? scopedMeetingLeftovers.value : undefined,
        badgeTone: 'warn',
      },
      {
        route: 'people',
        label: '共享人员池',
        icon: Users,
        badge: store.internalActivePeople.length,
      },
    ],
  },
  {
    label: '统计分析与报告',
    items: [
      {
        route: 'calendar',
        label: '个人日历视图',
        icon: CalendarDays,
      },
      {
        route: 'worklogs',
        label: '工作与工时',
        icon: Clock,
      },
      {
        route: 'hours-dashboard',
        label: '工时数据看板',
        icon: BarChart3,
      },
      {
        route: 'project-analytics',
        label: '项目多维分析',
        icon: PieChart,
      },
      {
        route: 'reports',
        label: '工作报告',
        icon: ClipboardList,
      },
    ],
  },
  {
    label: '资料与履约',
    items: [
      {
        route: 'files',
        label: '本地资料映射',
        icon: Folder,
        badge: fileIssueCount.value > 0 ? fileIssueCount.value : undefined,
        badgeTone: 'danger',
      },
      {
        route: 'contracts',
        label: '合同与付款',
        icon: FileText,
      },
    ],
  },
]);
</script>

<template>
  <aside
    class="nav-rail"
    :class="{ collapsed: store.railCollapsed }"
    aria-label="主导航栏"
  >
    <!-- Context Scope Switcher (Global vs Focused Project) -->
    <div class="scope-card">
      <div class="scope-label">
        <span>当前工作视角</span>
        <button
          type="button"
          class="text-btn"
          title="回到跨项目全局视角"
          @click="store.navigate(store.activeTab.route, null)"
        >
          全局
        </button>
      </div>
      <button
        type="button"
        class="scope-selector"
        title="切换项目视角 (⌘K)"
        @click="store.cmdPaletteOpen = true"
      >
        <span
          class="scope-dot"
          :style="{ background: store.scopedProject ? store.scopedProject.color : 'var(--accent)' }"
        />
        <span class="scope-text">
          {{ store.scopedProject ? store.scopedProject.name : `全部项目 (${store.activeProjects.length})` }}
        </span>
        <ChevronsUpDown :size="13" class="scope-chevron" />
      </button>
      <div class="scope-subline tabular">
        <template v-if="store.scopedProject">
          {{ store.scopedProject.myRole }} · {{ store.scopedProject.phase }} · 活跃 {{ scopedActiveCount }} 项
        </template>
        <template v-else>
          我主责 {{ leadProjectCount }} · 参与 {{ Math.max(0, store.activeProjects.length - leadProjectCount) }}<template v-if="store.archivedProjects.length > 0"> · 归档 {{ store.archivedProjects.length }}</template> · 待关注 {{ globalAttentionCount }}
        </template>
      </div>
    </div>

    <!-- Functional Navigation Groups (Settings lives in footer) -->
    <nav class="nav-groups">
      <template v-for="group in navGroups" :key="group.label">
        <div class="nav-group-label">{{ group.label }}</div>
        <button
          v-for="item in group.items"
          :key="item.route"
          type="button"
          class="nav-item"
          :class="{ active: store.activeTab.route === item.route }"
          :title="store.railCollapsed ? item.label : undefined"
          @click="store.navigate(item.route)"
        >
          <component :is="item.icon" :size="15" class="nav-icon" />
          <span class="nav-label">{{ item.label }}</span>
          <span
            v-if="item.badge !== undefined"
            class="nav-badge"
            :class="item.badgeTone"
          >
            {{ item.badge }}
          </span>
        </button>
      </template>
    </nav>

    <!-- Pinned Projects Quick Access -->
    <div class="pinned-section">
      <div class="nav-group-label">
        <span>常用聚焦项目</span>
        <span class="tabular pinned-count">
          {{ store.recommendedProjects.length }} / {{ store.activeProjects.length }}
        </span>
      </div>
      <div class="pinned-list">
        <template v-if="store.recommendedProjects.length > 0">
          <button
            v-for="proj in store.recommendedProjects"
            :key="proj.id"
            type="button"
            class="pinned-proj-btn"
            :class="{ active: store.activeTab.projectId === proj.id }"
            :title="`${proj.name} (${proj.myRole})`"
            @click="store.openInNewTab('items', proj.id)"
          >
            <span class="tab-proj-dot" :style="{ background: proj.color }" />
            <span class="pinned-proj-name">
              {{ proj.name }}
            </span>
            <span class="pinned-proj-role">{{ proj.myRole.slice(0, 2) }}</span>
          </button>
        </template>
        <button
          v-else
          type="button"
          class="pinned-proj-btn pinned-proj-add"
          @click="store.newProjectModalOpen = true"
        >
          <Plus :size="13" class="nav-icon" />
          <span>新建项目</span>
        </button>
      </div>
    </div>

    <!-- Footer: Local Sync Status + Settings & Collapse Controls -->
    <div class="nav-footer">
      <div class="sync-status">
        <span class="pulse-dot" />
        <span>本地目录已绑定 · 存储就绪</span>
      </div>
      <div class="nav-footer-actions">
        <button
          type="button"
          class="icon-btn nav-settings-btn"
          :class="{ active: store.activeTab.route === 'settings' }"
          title="系统设置"
          aria-label="系统设置"
          @click="store.navigate('settings')"
        >
          <Settings :size="15" />
        </button>
        <button
          type="button"
          class="icon-btn"
          :title="store.railCollapsed ? '展开侧栏 ([)' : '收起侧栏 ([)'"
          :aria-label="store.railCollapsed ? '展开侧栏' : '收起侧栏'"
          @click="store.railCollapsed = !store.railCollapsed"
        >
          <PanelLeftOpen v-if="store.railCollapsed" :size="15" />
          <PanelLeftClose v-else :size="15" />
        </button>
      </div>
    </div>
  </aside>
</template>

<style scoped>
.nav-rail {
  width: var(--rail-w);
  flex-shrink: 0;
  display: flex;
  flex-direction: column;
  height: 100%;
  background: var(--bg-shell);
  border-right: 1px solid var(--border-hairline);
  overflow: hidden;
  transition: width 0.16s ease;
}

.nav-rail.collapsed {
  width: 58px;
}

.nav-rail.collapsed .scope-card,
.nav-rail.collapsed .nav-group-label,
.nav-rail.collapsed .nav-label,
.nav-rail.collapsed .nav-badge,
.nav-rail.collapsed .pinned-section,
.nav-rail.collapsed .sync-status,
.nav-rail.collapsed #btnResetDemo {
  display: none;
}

.nav-rail.collapsed .nav-item {
  justify-content: center;
  padding: 0;
  width: 38px;
  height: 34px;
  margin: 0 auto 2px;
}

.nav-rail.collapsed .nav-footer-actions {
  flex-direction: column;
  gap: 6px;
  align-items: center;
  justify-content: center;
  padding: 0;
}

.scope-card {
  padding: 10px 10px 8px;
  border-bottom: 1px solid var(--border-hairline);
  flex-shrink: 0;
}

.scope-label {
  display: flex;
  align-items: center;
  justify-content: space-between;
  font-size: 10.5px;
  font-weight: 600;
  color: var(--text-muted);
  margin-bottom: 5px;
}

.scope-selector {
  width: 100%;
  display: flex;
  align-items: center;
  gap: 7px;
  height: 30px;
  padding: 0 8px;
  border: 1px solid var(--border-hairline);
  border-radius: var(--radius-sm);
  background: var(--bg-surface);
  font-size: 12px;
  font-weight: 600;
  color: var(--text-primary);
  text-align: left;
  transition: border-color 0.12s, background-color 0.12s;
}

.scope-selector:hover {
  border-color: var(--border-strong);
  background: var(--bg-hover);
}

.scope-dot {
  width: 7px;
  height: 7px;
  border-radius: 99px;
  flex-shrink: 0;
}

.scope-text {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.scope-chevron {
  flex-shrink: 0;
  color: var(--text-muted);
}

.scope-subline {
  margin-top: 5px;
  font-size: 10.5px;
  color: var(--text-muted);
  line-height: 1.35;
}

.nav-groups {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 8px 8px 6px;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.nav-group-label {
  flex-shrink: 0;
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 8px 8px 3px;
  font-size: 10.5px;
  font-weight: 650;
  color: var(--text-faint);
  letter-spacing: 0.02em;
}

.nav-group-label:first-child {
  padding-top: 2px;
}

.nav-item {
  flex-shrink: 0;
  width: 100%;
  display: flex;
  align-items: center;
  gap: 8px;
  height: 30px;
  padding: 0 8px;
  border: none;
  border-radius: var(--radius-sm);
  background: transparent;
  color: var(--text-secondary);
  font-size: 12.5px;
  font-weight: 500;
  text-align: left;
  transition: background-color 0.1s, color 0.1s;
}

.nav-item:hover {
  background: var(--bg-hover);
  color: var(--text-primary);
}

.nav-item.active {
  background: var(--bg-active);
  color: var(--accent);
  font-weight: 600;
}

.nav-icon {
  flex-shrink: 0;
}

.nav-label {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.nav-badge {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 18px;
  height: 16px;
  padding: 0 5px;
  border-radius: 99px;
  font-size: 10.5px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
  background: var(--bg-code);
  color: var(--text-secondary);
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

.pinned-section {
  padding: 6px 8px 8px;
  border-top: 1px solid var(--border-hairline);
  flex-shrink: 0;
}

.pinned-count {
  color: var(--text-muted);
}

.pinned-list {
  display: flex;
  flex-direction: column;
  gap: 2px;
  max-height: 132px;
  overflow-y: auto;
}

.pinned-proj-btn {
  width: 100%;
  display: flex;
  align-items: center;
  gap: 7px;
  height: 26px;
  padding: 0 8px;
  border: none;
  border-radius: var(--radius-sm);
  background: transparent;
  color: var(--text-secondary);
  font-size: 12px;
  text-align: left;
  transition: background-color 0.1s, color 0.1s;
}

.pinned-proj-btn:hover {
  background: var(--bg-hover);
  color: var(--text-primary);
}

.pinned-proj-btn.active {
  background: var(--bg-active);
  color: var(--accent);
  font-weight: 600;
}

.pinned-proj-name {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  flex: 1;
}

.pinned-proj-role {
  font-size: 10px;
  color: var(--text-faint);
  flex-shrink: 0;
}

.pinned-proj-add {
  color: var(--accent);
}

.nav-footer {
  padding: 8px 10px;
  border-top: 1px solid var(--border-hairline);
  display: flex;
  flex-direction: column;
  gap: 6px;
  flex-shrink: 0;
}

.sync-status {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 10.5px;
  color: var(--text-muted);
}

.pulse-dot {
  width: 7px;
  height: 7px;
  border-radius: 99px;
  background: var(--ok);
  box-shadow: 0 0 0 2px var(--ok-soft);
  flex-shrink: 0;
}

.nav-footer-actions {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
}

.nav-settings-btn.active {
  color: var(--accent);
  background: var(--accent-soft);
}
</style>
