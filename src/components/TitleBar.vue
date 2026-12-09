<script setup lang="ts">
import { Bell, FolderPlus, Moon, Plus, Search, Sparkles, Sun, Terminal } from 'lucide-vue-next';
import { usePmBookStore } from '@/stores/pmbook';

const store = usePmBookStore();
const isMac = window.desktop?.platform === 'darwin';

function selectTab(tabId: string): void {
  store.selectTab(tabId);
}

function toggleNotifications(): void {
  const next = !store.notifOpen;
  store.notifOpen = next;
  if (next) {
    store.markAllNotificationsRead();
  }
}
</script>

<template>
  <header class="titlebar drag-region" :class="{ 'is-mac': isMac }">
    <div class="titlebar-brand">
      <img
        :src="'./branding/app.png'"
        class="brand-mark-img"
        alt="PM Book"
        title="PM Book · Project Manager Book"
      />
      <span class="brand-name">PM Book</span>
      <span class="brand-badge">LOCAL-FIRST</span>
    </div>

    <!-- Multi-Tab Bar (IDE / Directory Opus Style) -->
    <div class="tab-strip no-drag" role="tablist" aria-label="工作区标签页">
      <div
        v-for="tab in store.tabs"
        :key="tab.id"
        class="workspace-tab"
        :class="{ active: tab.id === store.activeTabId }"
        role="tab"
        :aria-selected="tab.id === store.activeTabId"
        @click="selectTab(tab.id)"
      >
        <span class="tab-proj-dot" :style="{ background: tab.color || 'var(--accent)' }" />
        <span class="tab-title" :title="tab.label">{{ tab.label }}</span>
        <button
          v-if="store.tabs.length > 1"
          type="button"
          class="tab-close"
          title="关闭标签"
          aria-label="关闭标签"
          @click.stop="store.closeTab(tab.id)"
        >
          ×
        </button>
      </div>
    </div>

    <button
      type="button"
      class="icon-btn tab-add-btn no-drag"
      title="新建工作区标签 (⌘T)"
      aria-label="新建工作区标签"
      @click="store.openInNewTab('cockpit', null)"
    >
      <Plus :size="14" />
    </button>

    <!-- Global Actions Right (NO fake window buttons) -->
    <div class="titlebar-actions no-drag">
      <button
        v-if="store.isSampleMode"
        type="button"
        class="pill warn sample-mode-pill"
        title="当前处于隔离示例数据库 (pmbook-sample.db)，点击切回真实生产数据库"
        @click="store.exitSampleWorkspace()"
      >
        示例工作区 · 切回真实库
      </button>

      <button
        type="button"
        class="cmd-trigger"
        title="全局命令与检索 (Ctrl+K / Cmd+K)"
        @click="store.cmdPaletteOpen = true"
      >
        <Search :size="13" />
        <span>跳项目 / 搜事项 / 命令…</span>
        <kbd>⌘K</kbd>
      </button>

      <button
        type="button"
        class="tool-toggle"
        title="新建项目并映射本地目录"
        @click="store.newProjectModalOpen = true"
      >
        <FolderPlus :size="13" />
        <span>新建项目</span>
      </button>

      <button
        type="button"
        class="capture-pill"
        title="随时随地低负担速记 (Ctrl+Space)"
        @click="store.quickCaptureOpen = true"
      >
        <Plus :size="13" />
        <span>速记</span>
        <kbd>⌃Space</kbd>
      </button>

      <button
        type="button"
        class="tool-toggle"
        :class="{ active: store.cliOpen }"
        title="切换 PM Book 本地 CLI 控制台 (`)"
        @click="store.cliOpen = !store.cliOpen"
      >
        <Terminal :size="14" />
        <span>CLI</span>
      </button>

      <button
        type="button"
        class="tool-toggle ai-toggle"
        :class="{ active: store.aiOpen }"
        title="打开 AI 项目记忆助手"
        @click="store.aiOpen = !store.aiOpen"
      >
        <Sparkles :size="14" />
        <span>AI 记忆</span>
      </button>

      <button
        type="button"
        class="icon-btn notif-trigger"
        :class="{ active: store.notifOpen }"
        title="通知中心 (历史消息)"
        aria-label="通知中心"
        @click="toggleNotifications"
      >
        <Bell :size="15" />
        <span
          v-if="store.unreadNotificationCount > 0"
          class="tabular notif-unread-badge"
        >
          {{ store.unreadNotificationCount > 99 ? '99+' : store.unreadNotificationCount }}
        </span>
      </button>

      <button
        type="button"
        class="icon-btn"
        :title="store.theme === 'light' ? '切换深色主题 (Obsidian Dark)' : '切换浅色主题 (Precision Light)'"
        aria-label="切换明暗主题"
        @click="store.toggleTheme()"
      >
        <Sun v-if="store.theme === 'light'" :size="15" />
        <Moon v-else :size="15" />
      </button>
    </div>
  </header>
</template>

<style scoped>
.titlebar {
  height: var(--titlebar-h);
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 0 12px;
  background: var(--bg-shell);
  border-bottom: 1px solid var(--border-hairline);
  flex-shrink: 0;
  user-select: none;
  overflow: hidden;
}

.titlebar.is-mac {
  padding-left: 78px;
}

.titlebar-brand {
  display: flex;
  align-items: center;
  gap: 7px;
  flex-shrink: 0;
  padding-right: 4px;
}

.brand-mark-img {
  width: 20px;
  height: 20px;
  border-radius: var(--radius-xs);
  object-fit: cover;
  flex-shrink: 0;
}

.brand-name {
  font-size: 13px;
  font-weight: 700;
  letter-spacing: -0.02em;
  color: var(--text-primary);
  white-space: nowrap;
}

.brand-badge {
  font-family: var(--font-mono);
  font-size: 9.5px;
  font-weight: 600;
  letter-spacing: 0.04em;
  padding: 1px 5px;
  border-radius: var(--radius-xs);
  background: var(--bg-code);
  color: var(--text-muted);
  border: 1px solid var(--border-hairline);
  white-space: nowrap;
}

.tab-strip {
  display: flex;
  align-items: center;
  gap: 4px;
  flex: 1;
  min-width: 0;
  height: 100%;
  overflow-x: auto;
  overflow-y: hidden;
  scrollbar-width: none;
}

.tab-strip::-webkit-scrollbar {
  display: none;
}

.workspace-tab {
  position: relative;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 30px;
  max-width: 200px;
  min-width: 96px;
  padding: 0 8px 0 10px;
  border-radius: var(--radius-sm);
  font-size: 12px;
  font-weight: 500;
  color: var(--text-secondary);
  cursor: pointer;
  flex-shrink: 0;
  transition: background-color 0.12s, color 0.12s;
}

.workspace-tab:hover {
  background: var(--bg-hover);
  color: var(--text-primary);
}

.workspace-tab.active {
  background: var(--bg-surface);
  color: var(--text-primary);
  font-weight: 600;
  box-shadow: 0 1px 2px rgba(15, 23, 42, 0.06), 0 0 0 1px var(--border-hairline);
}

.workspace-tab.active::after {
  content: '';
  position: absolute;
  left: 8px;
  right: 8px;
  bottom: -1px;
  height: 2px;
  border-radius: 2px 2px 0 0;
  background: var(--accent);
}

.tab-title {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.tab-close {
  display: inline-grid;
  place-items: center;
  width: 16px;
  height: 16px;
  padding: 0;
  border: none;
  border-radius: var(--radius-xs);
  background: transparent;
  color: var(--text-muted);
  font-size: 13px;
  line-height: 1;
  flex-shrink: 0;
  opacity: 0.7;
}

.workspace-tab:hover .tab-close,
.workspace-tab.active .tab-close {
  opacity: 1;
}

.tab-close:hover {
  background: var(--bg-hover);
  color: var(--text-primary);
}

.tab-add-btn {
  flex-shrink: 0;
}

.titlebar-actions {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
  margin-left: auto;
}

.sample-mode-pill {
  border: 1px solid var(--warn);
  height: 27px;
  padding: 0 9px;
  font-size: 11.5px;
  font-weight: 600;
  flex-shrink: 0;
}

.cmd-trigger {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: var(--ctrl-h-sm);
  padding: 0 8px;
  border: 1px solid var(--border-hairline);
  border-radius: var(--radius-sm);
  background: var(--bg-surface);
  color: var(--text-muted);
  font-size: 11.5px;
  white-space: nowrap;
  flex-shrink: 0;
  transition: border-color 0.12s, background-color 0.12s, color 0.12s;
}

.cmd-trigger:hover {
  border-color: var(--border-strong);
  color: var(--text-primary);
  background: var(--bg-hover);
}

.capture-pill {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: var(--ctrl-h-sm);
  padding: 0 9px;
  border: 1px solid transparent;
  border-radius: var(--radius-sm);
  background: var(--accent);
  color: #fff;
  font-size: 11.5px;
  font-weight: 550;
  white-space: nowrap;
  flex-shrink: 0;
  transition: background-color 0.12s;
}

.capture-pill:hover {
  background: var(--accent-hover);
}

.capture-pill kbd {
  background: rgba(255, 255, 255, 0.18);
  border-color: rgba(255, 255, 255, 0.25);
  color: #fff;
}

.tool-toggle {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: var(--ctrl-h-sm);
  padding: 0 8px;
  border: 1px solid var(--border-hairline);
  border-radius: var(--radius-sm);
  background: var(--bg-surface);
  color: var(--text-secondary);
  font-size: 11.5px;
  font-weight: 500;
  white-space: nowrap;
  flex-shrink: 0;
  transition: background-color 0.12s, border-color 0.12s, color 0.12s;
}

.tool-toggle:hover {
  background: var(--bg-hover);
  border-color: var(--border-strong);
  color: var(--text-primary);
}

.tool-toggle.active {
  background: var(--accent-soft);
  border-color: var(--accent);
  color: var(--accent);
  font-weight: 600;
}

.ai-toggle.active {
  background: var(--violet-soft);
  border-color: var(--violet);
  color: var(--violet);
}

.notif-trigger {
  position: relative;
}

.notif-trigger.active {
  background: var(--accent-soft);
  color: var(--accent);
}

.notif-unread-badge {
  position: absolute;
  top: -3px;
  right: -3px;
  min-width: 15px;
  height: 15px;
  padding: 0 3px;
  border-radius: 99px;
  background: var(--danger);
  color: #fff;
  font-size: 9.5px;
  font-weight: 700;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  line-height: 1;
}
</style>
