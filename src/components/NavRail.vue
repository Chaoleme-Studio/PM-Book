<script setup lang="ts">
import { computed, type Component } from 'vue';
import {
  CheckSquare,
  ChevronsUpDown,
  Clock,
  FileText,
  Folder,
  Inbox,
  LayoutDashboard,
  Menu,
  Mic,
  PanelLeftClose,
  PanelLeftOpen,
  Settings,
  Users,
} from 'lucide-vue-next';
import { usePmBookStore } from '@/stores/pmbook';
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
    .filter((w) => w.status !== '已完成' && w.status !== '已终止').length
);

const leadProjectCount = computed(() =>
  store.projects.filter((p) => p.myRole === '项目经理' || p.myRole === '项目负责人').length
);

const scopedMeetingLeftovers = computed(() => {
  const pid = store.activeTab.projectId;
  return store.meetings
    .filter((m) => !pid || m.projectId === pid || m.relatedProjectIds.includes(pid))
    .reduce((sum, m) => sum + m.candidates.filter((c) => !c.confirmed).length, 0);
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
        badge: store.projects.length,
      },
      {
        route: 'inbox',
        label: '信息收件箱',
        icon: Inbox,
        badge: store.signals.length > 0 ? store.signals.length : undefined,
        badgeTone: 'accent',
      },
    ],
  },
  {
    label: '核心台账',
    items: [
      {
        route: 'items',
        label: '事项台账',
        icon: CheckSquare,
        badge: scopedActiveCount.value,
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
        badge: store.people.length,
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
      {
        route: 'worklogs',
        label: '工作与工时',
        icon: Clock,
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
          {{ store.scopedProject ? store.scopedProject.name : `全部项目 (${store.projects.length})` }}
        </span>
        <ChevronsUpDown :size="13" style="flex-shrink: 0; color: var(--text-muted)" />
      </button>
      <div class="scope-subline tabular">
        <template v-if="store.scopedProject">
          {{ store.scopedProject.myRole }} · {{ store.scopedProject.phase }} · 活跃 {{ scopedActiveCount }} 项
        </template>
        <template v-else>
          我主责 {{ leadProjectCount }} · 参与 {{ Math.max(0, store.projects.length - leadProjectCount) }} · 待关注 {{ globalAttentionCount }}
        </template>
      </div>
    </div>

    <!-- Exact 9 Functional Routes (Settings lives in footer) -->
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
          <component :is="item.icon" :size="15" style="flex-shrink: 0" />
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
        <span class="tabular" style="color: var(--text-muted)">
          {{ store.pinnedProjects.length }} / {{ store.projects.length }}
        </span>
      </div>
      <div class="pinned-list">
        <template v-if="store.pinnedProjects.length > 0">
          <button
            v-for="proj in store.pinnedProjects"
            :key="proj.id"
            type="button"
            class="pinned-proj-btn"
            :class="{ active: store.activeTab.projectId === proj.id }"
            :title="`${proj.name} (${proj.myRole})`"
            @click="store.openInNewTab('items', proj.id)"
          >
            <span class="tab-proj-dot" :style="{ background: proj.color }" />
            <span style="overflow: hidden; text-overflow: ellipsis; white-space: nowrap; flex: 1">
              {{ proj.name }}
            </span>
            <span class="pinned-proj-role">{{ proj.myRole.slice(0, 2) }}</span>
          </button>
        </template>
        <button
          v-else
          type="button"
          class="pinned-proj-btn"
          style="color: var(--accent)"
          @click="store.newProjectModalOpen = true"
        >
          <span>+ 新建项目</span>
        </button>
      </div>
    </div>

    <!-- Footer: Local Sync Status + Settings & Collapse Controls -->
    <div class="nav-footer">
      <div class="sync-status">
        <span class="pulse-dot" />
        <span>本地目录已绑定 · 存储就绪</span>
      </div>
      <div
        class="nav-footer-actions"
        :style="
          store.railCollapsed
            ? { flexDirection: 'column', gap: '6px', alignItems: 'center', padding: '0' }
            : { alignItems: 'center' }
        "
      >
        <button
          type="button"
          class="icon-btn"
          :style="
            store.activeTab.route === 'settings'
              ? { color: 'var(--accent)', background: 'var(--accent-soft)' }
              : undefined
          "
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
