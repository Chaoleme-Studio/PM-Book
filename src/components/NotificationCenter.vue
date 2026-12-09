<script setup lang="ts">
import { Bell, CheckCheck, Trash2, X } from 'lucide-vue-next';
import { usePmBookStore } from '@/stores/pmbook';
import type { NotificationLevel } from '@/types/pmbook';

const store = usePmBookStore();

function levelTone(level: NotificationLevel): string {
  switch (level) {
    case 'error':
      return 'danger';
    case 'warn':
      return 'warn';
    case 'success':
      return 'ok';
    default:
      return 'accent';
  }
}

function levelLabel(level: NotificationLevel): string {
  switch (level) {
    case 'error':
      return '错误';
    case 'warn':
      return '提醒';
    case 'success':
      return '成功';
    default:
      return '消息';
  }
}
</script>

<template>
  <aside v-if="store.notifOpen" class="ai-drawer" aria-label="通知中心">
    <div class="panel-head">
      <div class="panel-title">
        <Bell :size="14" class="notif-title-icon" />
        <span>通知中心 (历史消息)</span>
        <span v-if="store.notifications.length > 0" class="pill slate tabular">
          {{ store.notifications.length }}
        </span>
      </div>
      <div class="notif-head-actions">
        <button
          type="button"
          class="btn-ghost notif-action-btn"
          title="将全部历史消息标记为已读"
          :disabled="store.notifications.length === 0 || store.unreadNotificationCount === 0"
          @click="store.markAllNotificationsRead()"
        >
          <CheckCheck :size="12" />
          <span>全部已读</span>
        </button>
        <button
          type="button"
          class="btn-ghost notif-action-btn"
          title="清空历史通知消息"
          :disabled="store.notifications.length === 0"
          @click="store.clearNotifications()"
        >
          <Trash2 :size="12" />
          <span>清空</span>
        </button>
        <button
          type="button"
          class="icon-btn"
          title="关闭通知中心"
          aria-label="关闭通知中心"
          @click="store.notifOpen = false"
        >
          <X :size="14" />
        </button>
      </div>
    </div>

    <div class="ai-messages">
      <template v-if="store.notifications.length > 0">
        <div
          v-for="item in store.notifications"
          :key="item.id"
          class="ai-bubble notif-item"
        >
          <div class="notif-item-meta">
            <div class="notif-item-badges">
              <span
                v-if="!item.read"
                title="未读消息"
                class="notif-unread-dot"
              />
              <span class="pill" :class="levelTone(item.level)">
                {{ levelLabel(item.level) }}
              </span>
            </div>
            <span class="mono tabular notif-time">
              {{ item.timestamp }}
            </span>
          </div>
          <div class="notif-msg">
            {{ item.message }}
          </div>
        </div>
      </template>

      <div v-else class="notif-empty">
        <Bell :size="24" class="notif-empty-icon" />
        <div class="notif-empty-title">
          暂无历史通知消息
        </div>
        <div class="notif-empty-desc">
          系统提示、SQLite 备份记录、外部 CLI 同步与异常警告都会保留在这里，便于随时回查。
        </div>
      </div>
    </div>
  </aside>
</template>

<style scoped>
.ai-drawer {
  width: 340px;
  flex-shrink: 0;
  border-left: 1px solid var(--border-hairline);
  background: var(--bg-shell);
  display: flex;
  flex-direction: column;
  height: 100%;
}

.notif-title-icon {
  color: var(--accent);
}

.notif-head-actions {
  display: flex;
  align-items: center;
  gap: 4px;
}

.notif-action-btn {
  height: 24px;
  padding: 0 7px;
  font-size: 11px;
}

.ai-messages {
  flex: 1;
  overflow-y: auto;
  padding: 12px;
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.ai-bubble {
  padding: 10px 11px;
  border-radius: var(--radius-md);
  font-size: 12.5px;
  line-height: 1.5;
  border: 1px solid var(--border-hairline);
  background: var(--bg-surface);
}

.ai-bubble.user {
  background: var(--accent-soft);
  border-color: rgba(59, 91, 219, 0.22);
  align-self: flex-end;
  max-width: 90%;
}

.notif-item {
  padding: 9px 11px;
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.notif-item-meta {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.notif-item-badges {
  display: flex;
  align-items: center;
  gap: 6px;
}

.notif-unread-dot {
  width: 6px;
  height: 6px;
  border-radius: 99px;
  background: var(--accent);
  flex-shrink: 0;
}

.notif-time {
  font-size: 10.5px;
  color: var(--text-muted);
}

.notif-msg {
  font-size: 12px;
  color: var(--text-primary);
  line-height: 1.5;
  word-break: break-word;
}

.notif-empty {
  flex: 1;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  text-align: center;
  padding: 36px 18px;
  color: var(--text-muted);
  gap: 8px;
}

.notif-empty-icon {
  opacity: 0.35;
}

.notif-empty-title {
  font-size: 13px;
  font-weight: 600;
  color: var(--text-secondary);
}

.notif-empty-desc {
  font-size: 11.5px;
  line-height: 1.5;
}
</style>
