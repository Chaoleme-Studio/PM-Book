<script setup lang="ts">
import { computed, onMounted, onUnmounted, type Component } from 'vue';
import { AlertTriangle, RotateCw } from 'lucide-vue-next';
import { usePmBookStore } from '@/stores/pmbook';
import { guardDirtyFormClose, loadFormDraft } from '@/utils/drafts';
import type { RouteKey } from '@/types/pmbook';

import TitleBar from '@/components/TitleBar.vue';
import NavRail from '@/components/NavRail.vue';
import InspectorPanel from '@/components/InspectorPanel.vue';
import AiDrawer from '@/components/AiDrawer.vue';
import NotificationCenter from '@/components/NotificationCenter.vue';
import CliDrawer from '@/components/CliDrawer.vue';
import QuickCaptureModal from '@/components/QuickCaptureModal.vue';
import CommandPaletteModal from '@/components/CommandPaletteModal.vue';
import NewProjectModal from '@/components/NewProjectModal.vue';
import TerminationDialog from '@/components/TerminationDialog.vue';
import ConfirmModal from '@/components/ConfirmModal.vue';
import ToastStack from '@/components/ToastStack.vue';
import MeetingOccurrencePreview from '@/components/MeetingOccurrencePreview.vue';

import CockpitView from '@/views/CockpitView.vue';
import ProjectsView from '@/views/ProjectsView.vue';
import InboxView from '@/views/InboxView.vue';
import NotesView from '@/views/NotesView.vue';
import ItemsView from '@/views/ItemsView.vue';
import MilestonesView from '@/views/MilestonesView.vue';
import RisksView from '@/views/RisksView.vue';
import MeetingsView from '@/views/MeetingsView.vue';
import PeopleView from '@/views/PeopleView.vue';
import CalendarView from '@/views/CalendarView.vue';
import HoursDashboardView from '@/views/HoursDashboardView.vue';
import ProjectAnalyticsView from '@/views/ProjectAnalyticsView.vue';
import ReportsView from '@/views/ReportsView.vue';
import FilesView from '@/views/FilesView.vue';
import ContractsView from '@/views/ContractsView.vue';
import WorklogsView from '@/views/WorklogsView.vue';
import SettingsView from '@/views/SettingsView.vue';

const store = usePmBookStore();

const viewMap: Record<RouteKey, Component> = {
  cockpit: CockpitView,
  projects: ProjectsView,
  inbox: InboxView,
  notes: NotesView,
  items: ItemsView,
  milestones: MilestonesView,
  risks: RisksView,
  meetings: MeetingsView,
  people: PeopleView,
  calendar: CalendarView,
  'hours-dashboard': HoursDashboardView,
  'project-analytics': ProjectAnalyticsView,
  reports: ReportsView,
  files: FilesView,
  contracts: ContractsView,
  worklogs: WorklogsView,
  settings: SettingsView,
};

const activeView = computed(() => viewMap[store.activeTab.route] ?? CockpitView);

function handleKeydown(e: KeyboardEvent): void {
  if (store.workspaceTransitionLabel) return;
  const target = e.target as HTMLElement | null;
  const isTyping =
    target !== null &&
    (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable);

  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
    e.preventDefault();
    store.cmdPaletteOpen = !store.cmdPaletteOpen;
    if (store.cmdPaletteOpen) store.quickCaptureOpen = false;
    return;
  }

  if (e.ctrlKey && e.code === 'Space') {
    e.preventDefault();
    store.quickCaptureOpen = !store.quickCaptureOpen;
    if (store.quickCaptureOpen) store.cmdPaletteOpen = false;
    return;
  }

  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 't') {
    e.preventDefault();
    store.openInNewTab('cockpit', null);
    return;
  }

  if (!isTyping && e.key === '[') {
    store.railCollapsed = !store.railCollapsed;
    return;
  }

  if (!isTyping && e.key === '`') {
    e.preventDefault();
    store.cliOpen = !store.cliOpen;
    return;
  }

  if (e.key === 'Escape') {
    if (store.confirmDialog) store.closeConfirmDialog();
    else if (store.quickCaptureOpen) {
      const hasDraft = Boolean(loadFormDraft<{ rawText?: string }>('quick-capture')?.rawText?.trim());
      guardDirtyFormClose({
        isDirty: hasDraft,
        openConfirmDialog: store.openConfirmDialog,
        onDiscardAndClose: () => {
          store.quickCaptureOpen = false;
        },
      });
    } else if (store.cmdPaletteOpen) store.cmdPaletteOpen = false;
    else if (store.newProjectModalOpen) {
      const hasDraft = Boolean(loadFormDraft<Record<string, unknown>>('new-project'));
      guardDirtyFormClose({
        isDirty: hasDraft,
        openConfirmDialog: store.openConfirmDialog,
        onDiscardAndClose: () => {
          store.newProjectModalOpen = false;
        },
      });
    }
    else if (store.terminatingItemId) store.terminatingItemId = null;
    else if (store.notifOpen) store.notifOpen = false;
    else if (store.inspector) store.closeInspector();
  }
}

onMounted(() => {
  void store.hydrate();
  window.addEventListener('keydown', handleKeydown);
});

onUnmounted(() => {
  window.removeEventListener('keydown', handleKeydown);
});
</script>

<template>
  <div class="app-shell" :inert="Boolean(store.workspaceTransitionLabel)">
    <!-- Top Desktop Titlebar + Multi-Tab Workspace Strip -->
    <TitleBar />

    <!-- Atomic Workspace Transition Lock Banner -->
    <div
      v-if="store.workspaceTransitionLabel"
      role="status"
      aria-live="polite"
      class="transition-lock-banner"
    >
      <RotateCw :size="13" class="banner-icon" />
      <span>正在{{ store.workspaceTransitionLabel }}，请稍候…</span>
    </div>

    <!-- Main Workbench Body -->
    <div class="workbench-body">
      <!-- Left Functional Navigation Rail -->
      <NavRail />

      <!-- Main Viewport + Resizable Inspector Split -->
      <main class="workspace-stage">
        <div class="main-canvas">
          <div
            v-if="store.saveError"
            role="alert"
            class="save-error-banner"
          >
            <div class="save-error-content">
              <AlertTriangle :size="16" class="banner-icon" />
              <span class="save-error-text">{{ store.saveError }}</span>
            </div>
            <button v-if="store.protectedSaveConflicts.length" type="button" class="btn-secondary save-error-retry" @click="store.showProtectedSaveConflicts()">
              查看并处理冲突
            </button>
            <button
              v-else
              type="button"
              class="btn-secondary save-error-retry"
              @click="store.retrySyncOrHydrate()"
            >
              <RotateCw :size="12" />
              <span>重试读取</span>
            </button>
          </div>

          <component :is="activeView" :key="`${store.activeTab.id}-${store.activeTab.route}`" />
        </div>

        <InspectorPanel />
      </main>

      <!-- AI Project Memory Slide-over Drawer -->
      <AiDrawer />

      <!-- Notification History Slide-over Drawer -->
      <NotificationCenter />
    </div>

    <!-- Bottom Optional CLI Console Drawer -->
    <CliDrawer />

    <!-- Floating Modals -->
    <QuickCaptureModal />
    <CommandPaletteModal />
    <NewProjectModal />
    <TerminationDialog />
    <MeetingOccurrencePreview />
    <ConfirmModal />

    <!-- Toast Container -->
    <ToastStack />
  </div>
</template>

<style scoped>
.app-shell {
  display: flex;
  flex-direction: column;
  height: 100vh;
  width: 100vw;
  overflow: hidden;
  background: var(--bg-app);
}

.transition-lock-banner {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  padding: 7px 14px;
  background: var(--accent-soft, var(--bg-surface-2));
  border-bottom: 1px solid var(--accent);
  color: var(--accent);
  font-size: 12px;
  font-weight: 600;
  flex-shrink: 0;
}

.banner-icon {
  flex-shrink: 0;
}

.workbench-body {
  display: flex;
  flex: 1;
  min-height: 0;
  overflow: hidden;
  position: relative;
}

.workspace-stage {
  display: flex;
  flex: 1;
  min-width: 0;
  min-height: 0;
  background: var(--bg-surface);
  overflow: hidden;
}

.main-canvas {
  flex: 1;
  min-width: 360px;
  height: 100%;
  overflow-y: auto;
  padding: 18px 22px 28px;
  background: var(--bg-surface);
  container-type: inline-size;
  container-name: main-canvas;
}

.save-error-banner {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 10px 14px;
  margin-bottom: 14px;
  border-radius: var(--radius-md);
  background: var(--danger-soft);
  border: 1px solid var(--danger);
  color: var(--danger);
  font-size: 12.5px;
  font-weight: 550;
}

.save-error-content {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.save-error-text {
  word-break: break-word;
}

.save-error-retry {
  border-color: var(--danger);
  color: var(--danger);
  height: 26px;
  font-size: 11.5px;
}

.save-error-retry:hover:not(:disabled) {
  border-color: var(--danger);
  background: rgba(220, 38, 38, 0.08);
}
</style>
