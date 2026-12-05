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
        <Bell :size="14" style="color: var(--accent)" />
        <span>通知中心 (历史消息)</span>
        <span v-if="store.notifications.length > 0" class="pill slate tabular">
          {{ store.notifications.length }}
        </span>
      </div>
      <div style="display: flex; align-items: center; gap: 4px">
        <button
          type="button"
          class="btn-ghost"
          style="height: 24px; padding: 0 7px; font-size: 11px"
          title="将全部历史消息标记为已读"
          :disabled="store.notifications.length === 0 || store.unreadNotificationCount === 0"
          @click="store.markAllNotificationsRead()"
        >
          <CheckCheck :size="12" />
          <span>全部已读</span>
        </button>
        <button
          type="button"
          class="btn-ghost"
          style="height: 24px; padding: 0 7px; font-size: 11px"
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
          class="ai-bubble"
          style="padding: 9px 11px; display: flex; flex-direction: column; gap: 6px"
        >
          <div style="display: flex; align-items: center; justify-content: space-between; gap: 8px">
            <div style="display: flex; align-items: center; gap: 6px">
              <span
                v-if="!item.read"
                title="未读消息"
                style="
                  width: 6px;
                  height: 6px;
                  border-radius: 99px;
                  background: var(--accent);
                  flex-shrink: 0;
                "
              />
              <span class="pill" :class="levelTone(item.level)">
                {{ levelLabel(item.level) }}
              </span>
            </div>
            <span class="mono tabular" style="font-size: 10.5px; color: var(--text-muted)">
              {{ item.timestamp }}
            </span>
          </div>
          <div style="font-size: 12px; color: var(--text-primary); line-height: 1.5; word-break: break-word">
            {{ item.message }}
          </div>
        </div>
      </template>

      <div
        v-else
        style="
          flex: 1;
          display: flex;
          flex-direction: column;
          align-items: center;
          justify-content: center;
          text-align: center;
          padding: 36px 18px;
          color: var(--text-muted);
          gap: 8px;
        "
      >
        <Bell :size="24" style="opacity: 0.35" />
        <div style="font-size: 13px; font-weight: 600; color: var(--text-secondary)">
          暂无历史通知消息
        </div>
        <div style="font-size: 11.5px; line-height: 1.5">
          系统提示、SQLite 备份记录、外部 CLI 同步与异常警告都会保留在这里，便于随时回查。
        </div>
      </div>
    </div>
  </aside>
</template>
