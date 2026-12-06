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
        class="pill warn"
        style="
          border: 1px solid var(--warn);
          height: 27px;
          padding: 0 9px;
          font-size: 11.5px;
          font-weight: 600;
          flex-shrink: 0;
        "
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
        class="icon-btn"
        style="position: relative"
        :style="store.notifOpen ? 'background: var(--accent-soft); color: var(--accent)' : undefined"
        title="通知中心 (历史消息)"
        aria-label="通知中心"
        @click="toggleNotifications"
      >
        <Bell :size="15" />
        <span
          v-if="store.unreadNotificationCount > 0"
          class="tabular"
          style="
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
          "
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
