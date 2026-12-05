<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue';
import {
  ArrowLeftRight,
  Clock,
  Database,
  Download,
  FolderInput,
  FolderOpen,
  ShieldCheck,
  Sparkles,
  Trash2,
} from 'lucide-vue-next';
import { usePmBookStore } from '@/stores/pmbook';
import type { SettingKey, Settings } from '../../electron/settings';

const store = usePmBookStore();

const desktop = window.desktop;
const platform = desktop?.platform;
const isDesktop = Boolean(desktop?.getSettings && desktop?.setSetting);

const settings = ref<Settings | null>(null);
const savingKey = ref<SettingKey | null>(null);
const errorMsg = ref('');
const confirmClear = ref(false);
const hoursDraft = ref<number>(store.hoursPerDay);

watch(
  () => store.hoursPerDay,
  (val) => {
    hoursDraft.value = val;
  }
);

const systemName = computed(() =>
  platform === 'darwin'
    ? 'macOS'
    : platform === 'win32'
      ? 'Windows'
      : platform === 'linux'
        ? 'Linux'
        : '浏览器预览'
);

const revealButtonLabel = computed(() =>
  platform === 'darwin'
    ? '在访达显示'
    : platform === 'win32'
      ? '在资源管理器显示'
      : '在访达/资源管理器显示'
);

const trayIconUrl = computed(() =>
  platform === 'darwin' ? './branding/tray-macos.png' : './branding/tray.png'
);

const platformNote = computed(() => {
  if (platform === 'darwin') {
    return 'macOS 采用原生交通灯标题栏与双击缩放；不能同时关闭 Dock 图标与顶部状态栏图标，至少需保留一个常驻入口。';
  }
  if (platform === 'win32') {
    return 'Windows 采用系统原生窗口边框与 Snap 贴靠；关闭「在任务栏中显示」后可通过系统托盘图标恢复主窗口。';
  }
  if (platform === 'linux') {
    return 'Linux 使用系统原生窗口边框，任务栏显示由桌面环境接管；托盘图标支持主流状态栏扩展。';
  }
  return '当前运行于浏览器预览环境，窗口、Dock 与系统托盘设置仅在 Electron 桌面客户端中生效。';
});

function formatIpcError(err: unknown): string {
  if (err instanceof Error && err.message) {
    return err.message.replace(/^Error invoking remote method '[^']+':\s*(Error:\s*)?/, '');
  }
  return '保存系统设置失败，请检查权限或重试。';
}

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function formatBackupTime(iso: string): string {
  if (!iso) return '';
  return iso.replace('T', ' ').slice(0, 19);
}

onMounted(async () => {
  if (desktop?.getSettings) {
    try {
      settings.value = await desktop.getSettings();
    } catch (err) {
      errorMsg.value = formatIpcError(err);
    }
  }
  if (desktop?.listBackups) {
    try {
      store.backups = await desktop.listBackups();
    } catch {
      // Keep existing backup list on transient read issue
    }
  }
});

async function toggleSetting(key: SettingKey): Promise<void> {
  if (!desktop?.setSetting || !settings.value || savingKey.value) return;
  const nextValue = !settings.value[key];
  savingKey.value = key;
  errorMsg.value = '';
  try {
    settings.value = await desktop.setSetting(key, nextValue);
  } catch (err) {
    errorMsg.value = formatIpcError(err);
  } finally {
    savingKey.value = null;
  }
}

async function handleRevealPath(targetPath: string): Promise<void> {
  if (!desktop?.revealLocalPath || !targetPath) return;
  try {
    await desktop.revealLocalPath(targetPath);
  } catch {
    store.pushToast('无法打开本地路径，请检查文件或目录是否存在', 'warn');
  }
}

function applyHoursPerDay(): void {
  const num = Number(hoursDraft.value);
  if (!Number.isFinite(num) || num < 1 || num > 24) {
    hoursDraft.value = store.hoursPerDay;
    store.pushToast('每日标准工时需在 1 ~ 24 小时之间', 'warn');
    return;
  }
  if (num !== store.hoursPerDay) {
    store.setHoursPerDay(num);
  }
}

async function handleToggleSampleWorkspace(): Promise<void> {
  confirmClear.value = false;
  if (store.isSampleMode) {
    await store.exitSampleWorkspace();
  } else {
    await store.enterSampleWorkspace();
  }
}

async function handleClearWorkspace(): Promise<void> {
  if (!confirmClear.value) {
    confirmClear.value = true;
    return;
  }
  await store.clearToEmptyWorkspace();
  confirmClear.value = false;
}
</script>

<template>
  <div>
    <!-- View Header (1:1 native style.css) -->
    <div class="view-header">
      <div>
        <div class="view-title-row">
          <h1 class="view-title">系统设置与本地工作区</h1>
          <span class="pill accent">{{ systemName }}</span>
          <span v-if="store.isSampleMode" class="pill warn">示例隔离工作区 (pmbook-sample.db)</span>
          <span class="pill slate tabular">
            项目 {{ store.activeProjects.length }}（归档 {{ store.archivedProjects.length }}）· 事项 {{ store.workItems.length }}
          </span>
        </div>
        <p class="view-subtitle">
          配置跨平台桌面系统集成行为、主题与每日工时折算标准，以及本地 SQLite 数据库备份、目录迁移与示例库隔离。
        </p>
      </div>
    </div>

    <!-- 2-Column Settings Grid -->
    <div class="settings-grid">
      <!-- Left Column: System Integration + Theme & Worklog Preferences -->
      <div style="display: flex; flex-direction: column; gap: 14px">
        <section class="panel-card" style="margin-bottom: 0">
          <div class="panel-head">
            <div class="panel-title">系统集成与窗口行为</div>
            <span class="pill slate">{{ systemName }}</span>
          </div>

          <div class="panel-body">
            <div
              v-if="errorMsg"
              role="alert"
              style="
                margin: 10px 14px 0;
                padding: 8px 10px;
                border-radius: var(--radius-sm);
                background: var(--danger-soft);
                color: var(--danger);
                font-size: 12px;
              "
            >
              {{ errorMsg }}
            </div>

            <!-- macOS Dock -->
            <div v-if="platform === 'darwin' || !platform" class="setting-row">
              <div>
                <div class="setting-title">macOS Dock 图标</div>
                <div class="setting-desc">
                  关闭后应用转为菜单栏常驻模式，不占用程序坞与 ⌘Tab 切换列表。
                </div>
              </div>
              <button
                type="button"
                role="switch"
                class="pm-switch"
                :aria-checked="settings?.showDock ?? true"
                aria-label="在 macOS Dock 中显示图标"
                :disabled="!isDesktop || !settings || savingKey !== null"
                @click="toggleSetting('showDock')"
              >
                <span class="pm-switch-thumb" />
              </button>
            </div>

            <!-- Tray / Menu Bar Icon -->
            <div class="setting-row">
              <div>
                <div style="display: flex; align-items: center; flex-wrap: wrap">
                  <span class="setting-title">
                    {{ platform === 'darwin' ? '顶部状态栏图标' : '顶部状态栏 / 系统托盘图标' }}
                  </span>
                  <span class="tray-preview-chip">
                    <img
                      :src="trayIconUrl"
                      :alt="platform === 'darwin' ? 'macOS 状态栏图标预览' : '系统托盘图标预览'"
                    />
                    <span>图标预览</span>
                  </span>
                </div>
                <div class="setting-desc">
                  {{
                    platform === 'darwin'
                      ? '在屏幕右上角系统状态栏显示 PM Book 快捷入口，支持一键唤起与退出。'
                      : '在系统通知区域常驻托盘图标，点击即可快速唤醒工作台。'
                  }}
                </div>
              </div>
              <button
                type="button"
                role="switch"
                class="pm-switch"
                :aria-checked="settings?.showTray ?? true"
                aria-label="显示顶部状态栏或系统托盘图标"
                :disabled="!isDesktop || !settings || savingKey !== null"
                @click="toggleSetting('showTray')"
              >
                <span class="pm-switch-thumb" />
              </button>
            </div>

            <!-- Windows Taskbar -->
            <div v-if="platform === 'win32' || !platform" class="setting-row">
              <div>
                <div class="setting-title">Windows 任务栏显示</div>
                <div class="setting-desc">
                  控制主窗口是否在 Windows 底部任务栏呈现独立应用按钮。
                </div>
              </div>
              <button
                type="button"
                role="switch"
                class="pm-switch"
                :aria-checked="settings?.showTaskbar ?? true"
                aria-label="在 Windows 任务栏中显示"
                :disabled="!isDesktop || !settings || savingKey !== null"
                @click="toggleSetting('showTaskbar')"
              >
                <span class="pm-switch-thumb" />
              </button>
            </div>

            <!-- Close to Tray -->
            <div class="setting-row">
              <div>
                <div class="setting-title">关闭窗口时收起到托盘</div>
                <div class="setting-desc">
                  {{
                    settings && !settings.showTray
                      ? '需先开启上方状态栏/托盘图标，方可启用关闭窗口收起驻留行为。'
                      : '点击窗口关闭按钮时隐藏主窗口并保持后台常驻，而非直接退出进程。'
                  }}
                </div>
              </div>
              <button
                type="button"
                role="switch"
                class="pm-switch"
                :aria-checked="settings?.closeToTray ?? true"
                aria-label="关闭窗口时收起到托盘"
                :disabled="!isDesktop || !settings || !settings.showTray || savingKey !== null"
                @click="toggleSetting('closeToTray')"
              >
                <span class="pm-switch-thumb" />
              </button>
            </div>

            <div
              style="
                padding: 10px 14px;
                background: var(--bg-surface-2);
                border-top: 1px solid var(--border-hairline);
                font-size: 11.5px;
                color: var(--text-muted);
              "
            >
              <strong style="color: var(--text-secondary)">平台兼容说明：</strong>
              {{ platformNote }}
            </div>
          </div>
        </section>

        <!-- Theme & Hours-Per-Day Card -->
        <section class="panel-card" style="margin-bottom: 0">
          <div class="panel-head">
            <div class="panel-title">外观主题与工时换算</div>
            <span class="pill accent tabular">{{ store.hoursPerDay }}h / 人天</span>
          </div>

          <div class="panel-body">
            <!-- Theme Switch -->
            <div class="setting-row">
              <div>
                <div class="setting-title">外观主题（Obsidian Dark / Precision Light）</div>
                <div class="setting-desc">
                  当前：{{
                    store.theme === 'dark'
                      ? 'Obsidian Dark 护眼暗色主题'
                      : 'Precision Light 精密日光浅色主题'
                  }}，切换后即时生效并本地记忆。
                </div>
              </div>
              <button
                type="button"
                role="switch"
                class="pm-switch"
                :aria-checked="store.theme === 'dark'"
                aria-label="切换深色外观主题"
                @click="store.toggleTheme()"
              >
                <span class="pm-switch-thumb" />
              </button>
            </div>

            <!-- Hours Per Day Conversion -->
            <div class="setting-row">
              <div>
                <div class="setting-title" style="display: flex; align-items: center; gap: 6px">
                  <Clock :size="13" style="color: var(--accent)" />
                  <span>每日标准工时换算</span>
                </div>
                <div class="setting-desc">
                  用于将原始工时（小时）实时折算为项目人天与周报快照（范围 1–24 小时，默认 8 小时/人天）。
                </div>
              </div>
              <div style="display: flex; align-items: center; gap: 6px; flex-shrink: 0">
                <input
                  v-model.number="hoursDraft"
                  type="number"
                  min="1"
                  max="24"
                  step="0.5"
                  class="mini-input tabular"
                  style="width: 72px; text-align: right"
                  aria-label="每日标准工时（小时）"
                  @change="applyHoursPerDay"
                  @keydown.enter="applyHoursPerDay"
                />
                <span style="font-size: 11.5px; color: var(--text-muted)">小时/天</span>
                <button
                  v-if="hoursDraft !== store.hoursPerDay"
                  type="button"
                  class="btn-primary"
                  style="height: 28px; padding: 0 9px; font-size: 11.5px"
                  @click="applyHoursPerDay"
                >
                  应用
                </button>
              </div>
            </div>
          </div>
        </section>
      </div>

      <!-- Right Column: Local SQLite Database & Backups -->
      <section class="panel-card" style="margin-bottom: 0">
        <div class="panel-head">
          <div class="panel-title">
            <Database :size="14" style="color: var(--accent)" />
            <span>本地 SQLite 数据库与备份</span>
          </div>
          <span class="pill" :class="store.isSampleMode ? 'warn' : 'ok'">
            {{ store.isSampleMode ? '示例隔离库' : 'SQLite · Local-First' }}
          </span>
        </div>

        <div class="panel-body">
          <!-- Local SQLite Storage Path + Actions -->
          <div class="setting-row" style="flex-direction: column; align-items: stretch; gap: 10px">
            <div style="display: flex; align-items: flex-start; justify-content: space-between; gap: 12px">
              <div style="min-width: 0; flex: 1">
                <div class="setting-title">当前 SQLite 数据库路径</div>
                <div
                  class="mono"
                  style="
                    font-size: 11px;
                    color: var(--text-muted);
                    margin-top: 4px;
                    word-break: break-all;
                    user-select: all;
                  "
                >
                  {{ store.storagePath }}
                </div>
              </div>
              <button
                type="button"
                class="btn-secondary"
                :disabled="!desktop?.revealLocalPath"
                @click="handleRevealPath(store.storagePath)"
              >
                <FolderOpen :size="13" />
                <span>{{ revealButtonLabel }}</span>
              </button>
            </div>

            <div style="display: flex; align-items: center; gap: 8px; flex-wrap: wrap">
              <button
                type="button"
                class="btn-primary"
                :disabled="!desktop?.exportDatabaseBackup"
                @click="store.exportBackup()"
              >
                <Download :size="13" />
                <span>导出数据库备份 (.db)</span>
              </button>
              <button
                type="button"
                class="btn-secondary"
                :disabled="!desktop?.migrateDbDir"
                @click="store.migrateDatabaseDirectory()"
              >
                <FolderInput :size="13" />
                <span>迁移数据库存放目录</span>
              </button>
            </div>
          </div>

          <!-- Automatic Daily Backups List -->
          <div class="setting-row" style="flex-direction: column; align-items: stretch; gap: 8px">
            <div style="display: flex; align-items: center; justify-content: space-between; gap: 8px">
              <div>
                <div class="setting-title" style="display: flex; align-items: center; gap: 6px">
                  <ShieldCheck :size="13" style="color: var(--ok)" />
                  <span>自动每日备份</span>
                </div>
                <div class="setting-desc">
                  每日自动保留最近 14 份，只备份数据库不复制项目原文件。
                </div>
              </div>
              <span class="pill slate tabular">{{ store.backups.length }} / 14 份</span>
            </div>

            <div
              v-if="store.backups.length > 0"
              style="
                max-height: 170px;
                overflow-y: auto;
                border: 1px solid var(--border-hairline);
                border-radius: var(--radius-sm);
                background: var(--bg-surface-2);
              "
            >
              <div
                v-for="bk in store.backups"
                :key="bk.filePath"
                style="
                  display: flex;
                  align-items: center;
                  justify-content: space-between;
                  gap: 8px;
                  padding: 6px 10px;
                  border-bottom: 1px solid var(--border-hairline);
                  font-size: 11.5px;
                "
              >
                <div style="min-width: 0; flex: 1">
                  <div
                    class="mono"
                    style="
                      font-size: 11px;
                      color: var(--text-primary);
                      overflow: hidden;
                      text-overflow: ellipsis;
                      white-space: nowrap;
                    "
                    :title="bk.filePath"
                  >
                    {{ bk.name }}
                  </div>
                  <div class="mono tabular" style="font-size: 10.5px; color: var(--text-muted)">
                    {{ formatBackupTime(bk.createdAt) }} · {{ formatBytes(bk.sizeBytes) }}
                  </div>
                </div>
                <button
                  v-if="desktop?.revealLocalPath"
                  type="button"
                  class="btn-ghost"
                  style="height: 23px; padding: 0 7px; font-size: 11px"
                  @click="handleRevealPath(bk.filePath)"
                >
                  显示
                </button>
              </div>
            </div>
            <div
              v-else
              style="
                padding: 10px 12px;
                border-radius: var(--radius-sm);
                background: var(--bg-surface-2);
                border: 1px dashed var(--border-hairline);
                font-size: 11.5px;
                color: var(--text-muted);
              "
            >
              暂无自动备份记录（桌面端每日首次读写 SQLite 时会自动生成，也可点击上方手动导出 .db 备份）。
            </div>
          </div>

          <!-- Isolated Sample Workspace Switch -->
          <div class="setting-row">
            <div>
              <div style="display: flex; align-items: center; gap: 6px; flex-wrap: wrap">
                <span class="setting-title">隔离示例工作区</span>
                <span class="pill" :class="store.isSampleMode ? 'warn' : 'slate'">
                  {{ store.isSampleMode ? '当前：示例库' : '当前：真实生产库' }}
                </span>
              </div>
              <div class="setting-desc">
                示例工作区使用独立 <code>pmbook-sample.db</code>，绝不覆盖你的真实数据库，随时可一键切回。
              </div>
            </div>
            <button
              type="button"
              :class="store.isSampleMode ? 'btn-primary' : 'btn-secondary'"
              @click="handleToggleSampleWorkspace"
            >
              <ArrowLeftRight v-if="store.isSampleMode" :size="13" />
              <Sparkles v-else :size="13" />
              <span>{{ store.isSampleMode ? '切回真实生产工作区' : '进入隔离示例工作区' }}</span>
            </button>
          </div>

          <!-- Backup & Clear Workspace (2-step confirmation) -->
          <div class="setting-row">
            <div>
              <div class="setting-title">备份并清空当前工作区</div>
              <div class="setting-desc">
                清空前会自动备份当前数据库文件，再恢复零数据纯净状态（绝不影响硬盘上的任何项目原文件）。
              </div>
            </div>
            <div style="display: flex; align-items: center; gap: 6px; flex-shrink: 0">
              <button
                v-if="confirmClear"
                type="button"
                class="btn-ghost"
                @click="confirmClear = false"
              >
                取消
              </button>
              <button
                type="button"
                class="btn-secondary"
                :style="
                  confirmClear
                    ? 'background: var(--danger); color: #fff; border-color: var(--danger)'
                    : 'color: var(--danger)'
                "
                @click="handleClearWorkspace"
              >
                <Trash2 :size="13" />
                <span>{{ confirmClear ? '再次点击确认清空' : '备份并清空当前工作区' }}</span>
              </button>
            </div>
          </div>
        </div>
      </section>
    </div>
  </div>
</template>
