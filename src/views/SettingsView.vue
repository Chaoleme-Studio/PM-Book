<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue';
import {
  ArrowLeftRight,
  Calendar,
  Clock,
  Database,
  Download,
  ExternalLink,
  FolderInput,
  FolderOpen,
  FolderTree,
  Plus,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  Sparkles,
  Trash2,
  Users,
  X,
} from 'lucide-vue-next';
import { DEFAULT_PROJECT_ROLES, DEFAULT_WORK_CATEGORIES, PM_LIFECYCLE_FOLDERS } from '@/data/seed';
import { todayStr, usePmBookStore } from '@/stores/pmbook';
import type { SettingKey, Settings } from '../../electron/settings';
import type { UpdateCheckResult } from '../../electron/updater';

const store = usePmBookStore();

const desktop = window.desktop;
const platform = desktop?.platform;
const isDesktop = Boolean(desktop?.getSettings && desktop?.setSetting);

const settings = ref<Settings | null>(null);
const savingKey = ref<SettingKey | null>(null);
const errorMsg = ref('');
const confirmClear = ref(false);
const hoursDraft = ref<number>(store.hoursPerDay);

// Business Template & Workspace Config state
const newFolderDraft = ref('');
const newRoleDraft = ref('');
const newWorkCategoryDraft = ref('');
const weeklyTargetDraft = ref<number>(store.workspaceConfig.weeklyTargetHours);
const holidayDateDraft = ref<string>(todayStr());
const holidayTypeDraft = ref<'holiday' | 'workday'>('holiday');
const holidayLabelDraft = ref<string>('');

// App Update Check state
const appVersion = ref<string>('0.1.0');
const includePrerelease = ref<boolean>(false);
const githubTokenDraft = ref<string>('');
const checkingUpdate = ref<boolean>(false);
const updateResult = ref<UpdateCheckResult | null>(null);

async function handleCheckUpdates(): Promise<void> {
  if (!desktop?.checkForUpdates) {
    store.pushToast('检查更新仅在 Electron 桌面端可用', 'warn');
    return;
  }
  checkingUpdate.value = true;
  try {
    const res = await desktop.checkForUpdates({
      includePrerelease: includePrerelease.value,
      token: githubTokenDraft.value.trim() || undefined,
    });
    updateResult.value = res;
    if (!res.ok) {
      store.pushToast(res.error || '检查更新失败', 'error');
    } else if (res.noStableRelease) {
      store.pushToast('暂未发现正式版发布，可开启「包含预发布版本」检查 RC 版本', 'info');
    } else if (res.hasUpdate) {
      store.pushToast(`发现新版本 ${res.tag}`, 'success');
    } else {
      store.pushToast(`当前已是最新版本 v${res.currentVersion}`, 'info');
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : '检查更新失败';
    store.pushToast(msg, 'error');
  } finally {
    checkingUpdate.value = false;
  }
}

async function handleOpenReleaseUrl(url: string): Promise<void> {
  if (!url) return;
  if (desktop?.openExternalUrl) {
    try {
      await desktop.openExternalUrl(url);
    } catch (err) {
      store.pushToast(err instanceof Error ? err.message : '无法打开外部链接', 'error');
    }
  }
}

watch(
  () => store.hoursPerDay,
  (val) => {
    hoursDraft.value = val;
  }
);

watch(
  () => store.workspaceConfig.weeklyTargetHours,
  (val) => {
    weeklyTargetDraft.value = val;
  }
);

const sortedHolidayRules = computed(() =>
  Object.entries(store.workspaceConfig.holidays).sort((a, b) => a[0].localeCompare(b[0]))
);

function normalizeFolderPath(raw: string): string {
  return raw.trim().replace(/\\+/g, '/').replace(/^\/+|\/+$/g, '');
}

function addFolderTemplate(): void {
  const clean = normalizeFolderPath(newFolderDraft.value);
  if (!clean) return;
  if (store.workspaceConfig.folderTemplates.includes(clean)) {
    store.pushToast(`目录「${clean}」已存在于模板清单中`, 'warn');
    return;
  }
  store.updateWorkspaceConfig({
    folderTemplates: [...store.workspaceConfig.folderTemplates, clean],
  });
  newFolderDraft.value = '';
}

function updateFolderTemplate(index: number, event: Event): void {
  const inputEl = event.target as HTMLInputElement;
  const clean = normalizeFolderPath(inputEl.value);
  const current = store.workspaceConfig.folderTemplates[index];
  if (!clean) {
    inputEl.value = current;
    store.pushToast('目录模板名称不能为空', 'warn');
    return;
  }
  if (clean === current) return;
  if (store.workspaceConfig.folderTemplates.some((f, idx) => idx !== index && f === clean)) {
    inputEl.value = current;
    store.pushToast(`目录「${clean}」已存在`, 'warn');
    return;
  }
  const next = [...store.workspaceConfig.folderTemplates];
  next[index] = clean;
  store.updateWorkspaceConfig({ folderTemplates: next });
}

function removeFolderTemplate(index: number): void {
  const next = store.workspaceConfig.folderTemplates.filter((_, idx) => idx !== index);
  if (next.length === 0) {
    store.pushToast('至少保留一个目录模板，或点击「恢复默认 13 段目录」', 'warn');
    return;
  }
  store.updateWorkspaceConfig({ folderTemplates: next });
}

function toggleDefaultAutoInitFolders(): void {
  store.updateWorkspaceConfig({
    defaultAutoInitFolders: !store.workspaceConfig.defaultAutoInitFolders,
  });
}

function addRolePreset(): void {
  const clean = newRoleDraft.value.trim();
  if (!clean) return;
  if (store.workspaceConfig.rolePresets.includes(clean)) {
    store.pushToast(`角色「${clean}」已存在于预设池中`, 'warn');
    return;
  }
  store.updateWorkspaceConfig({
    rolePresets: [...store.workspaceConfig.rolePresets, clean],
  });
  newRoleDraft.value = '';
}

function removeRolePreset(index: number): void {
  const next = store.workspaceConfig.rolePresets.filter((_, idx) => idx !== index);
  store.updateWorkspaceConfig({ rolePresets: next });
}

function resetRolePresets(): void {
  store.updateWorkspaceConfig({ rolePresets: [...DEFAULT_PROJECT_ROLES] });
}

const configuredWorkCategories = computed<string[]>(() =>
  store.workspaceConfig.workCategories && store.workspaceConfig.workCategories.length > 0
    ? store.workspaceConfig.workCategories
    : DEFAULT_WORK_CATEGORIES
);

function addWorkCategory(): void {
  const clean = newWorkCategoryDraft.value.trim();
  if (!clean) return;
  if (configuredWorkCategories.value.includes(clean)) {
    store.pushToast(`工作类别「${clean}」已存在`, 'warn');
    return;
  }
  store.updateWorkspaceConfig({
    workCategories: [...configuredWorkCategories.value, clean],
  });
  newWorkCategoryDraft.value = '';
}

function removeWorkCategory(index: number): void {
  const next = configuredWorkCategories.value.filter((_, idx) => idx !== index);
  store.updateWorkspaceConfig({ workCategories: next });
}

function resetWorkCategories(): void {
  store.updateWorkspaceConfig({ workCategories: [...DEFAULT_WORK_CATEGORIES] });
}

function applyWeeklyTargetHours(): void {
  const num = Number(weeklyTargetDraft.value);
  if (!Number.isFinite(num) || num < 1 || num > 168) {
    weeklyTargetDraft.value = store.workspaceConfig.weeklyTargetHours;
    store.pushToast('每周目标工时需在 1 ~ 168 小时之间', 'warn');
    return;
  }
  if (num !== store.workspaceConfig.weeklyTargetHours) {
    store.updateWorkspaceConfig({ weeklyTargetHours: num });
  }
}

function addHolidayRule(): void {
  const dateStr = holidayDateDraft.value.trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) {
    store.pushToast('请选择有效的日期', 'warn');
    return;
  }
  const label =
    holidayLabelDraft.value.trim() ||
    (holidayTypeDraft.value === 'holiday' ? '法定节假日' : '调休补班');
  store.setHolidayRule(dateStr, {
    type: holidayTypeDraft.value,
    label,
  });
  holidayLabelDraft.value = '';
  store.pushToast(`已保存日历规则：${dateStr} ${label}`, 'success');
}

function removeHolidayRule(dateStr: string): void {
  store.setHolidayRule(dateStr, null);
  store.pushToast(`已移除日历规则：${dateStr}`, 'info');
}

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
  if (desktop?.getAppVersion) {
    try {
      appVersion.value = await desktop.getAppVersion();
    } catch {
      // Keep default fallback version when IPC version probe is unavailable
    }
  }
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

    <!-- Full-Width Business Templates & Workspace Configuration Card -->
    <section class="panel-card" style="margin-top: 14px; margin-bottom: 0">
      <div class="panel-head">
        <div class="panel-title">
          <FolderTree :size="14" style="color: var(--accent)" />
          <span>业务模板与目录配置</span>
        </div>
        <span class="pill slate tabular">
          {{ store.workspaceConfig.folderTemplates.length }} 个目录 ·
          {{ store.workspaceConfig.rolePresets.length }} 个角色 ·
          周目标 {{ store.workspaceConfig.weeklyTargetHours }}h
        </span>
      </div>

      <div class="panel-body">
        <!-- 1. Project Folder Templates -->
        <div class="setting-row" style="flex-direction: column; align-items: stretch; gap: 10px">
          <div style="display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap">
            <div>
              <div class="setting-title" style="display: flex; align-items: center; gap: 6px">
                <FolderTree :size="13" style="color: var(--accent)" />
                <span>项目目录初始化模板清单</span>
                <span class="pill accent tabular">{{ store.workspaceConfig.folderTemplates.length }} 项</span>
              </div>
              <div class="setting-desc">
                新建项目或点击「按模板初始化目录」时将按此清单创建（支持多级嵌套路径，如 <code>03-合同与付款/发票</code>），支持直接行内改名或增删。
              </div>
            </div>
            <button
              type="button"
              class="btn-secondary"
              style="height: 27px; font-size: 11.5px"
              @click="store.resetFolderTemplates()"
            >
              <RotateCcw :size="12" />
              <span>恢复默认 {{ PM_LIFECYCLE_FOLDERS.length }} 段目录</span>
            </button>
          </div>

          <!-- Toggle: defaultAutoInitFolders -->
          <div
            style="
              display: flex;
              align-items: center;
              justify-content: space-between;
              gap: 12px;
              padding: 9px 12px;
              border-radius: var(--radius-sm);
              background: var(--bg-surface-2);
              border: 1px solid var(--border-hairline);
            "
          >
            <div>
              <div style="font-size: 12.5px; font-weight: 600">
                新建项目绑定目录后自动初始化目录结构
              </div>
              <div style="font-size: 11px; color: var(--text-muted); margin-top: 2px">
                开启后，在「新建项目」弹窗填写或选择本地根目录时将默认勾选自动按模板创建目录（<code>defaultAutoInitFolders</code>）。
              </div>
            </div>
            <button
              type="button"
              role="switch"
              class="pm-switch"
              :aria-checked="store.workspaceConfig.defaultAutoInitFolders"
              aria-label="新建项目绑定目录后自动初始化目录结构"
              @click="toggleDefaultAutoInitFolders"
            >
              <span class="pm-switch-thumb" />
            </button>
          </div>

          <!-- Editable/Removable Folder List -->
          <div
            style="
              display: grid;
              grid-template-columns: repeat(auto-fill, minmax(240px, 1fr));
              gap: 7px;
            "
          >
            <div
              v-for="(folder, idx) in store.workspaceConfig.folderTemplates"
              :key="`${idx}-${folder}`"
              style="
                display: flex;
                align-items: center;
                gap: 6px;
                padding: 4px 6px;
                border-radius: var(--radius-sm);
                background: var(--bg-surface-2);
                border: 1px solid var(--border-hairline);
              "
            >
              <span class="mono tabular" style="font-size: 10.5px; color: var(--text-faint); flex-shrink: 0">
                #{{ String(idx + 1).padStart(2, '0') }}
              </span>
              <input
                type="text"
                class="mini-input mono"
                style="flex: 1; min-width: 0; height: 24px; font-size: 11.5px; border-color: transparent; background: transparent"
                :value="folder"
                aria-label="编辑目录模板名称"
                @change="updateFolderTemplate(idx, $event)"
                @keydown.enter="($event.target as HTMLInputElement).blur()"
              />
              <button
                type="button"
                class="row-icon-btn danger"
                style="width: 22px; height: 22px"
                title="移除该目录模板"
                aria-label="移除该目录模板"
                @click="removeFolderTemplate(idx)"
              >
                <X :size="12" />
              </button>
            </div>
          </div>

          <!-- Add New Folder Form -->
          <form
            style="display: flex; align-items: center; gap: 8px; flex-wrap: wrap"
            @submit.prevent="addFolderTemplate"
          >
            <input
              v-model="newFolderDraft"
              type="text"
              class="mini-input mono"
              style="flex: 1; min-width: 240px"
              placeholder="输入新目录名或嵌套路径（例如：03-合同与付款/发票）..."
              aria-label="新增目录模板"
            />
            <button
              type="submit"
              class="btn-primary"
              :disabled="!newFolderDraft.trim()"
            >
              <Plus :size="13" />
              <span>添加到目录模板</span>
            </button>
          </form>
        </div>

        <!-- 2. Custom Project Role Presets Pool -->
        <div class="setting-row" style="flex-direction: column; align-items: stretch; gap: 10px">
          <div style="display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap">
            <div>
              <div class="setting-title" style="display: flex; align-items: center; gap: 6px">
                <Users :size="13" style="color: var(--violet)" />
                <span>自定义项目角色预设池</span>
                <span class="pill violet tabular">{{ store.workspaceConfig.rolePresets.length }} 个</span>
              </div>
              <div class="setting-desc">
                用于在「新建项目」及项目成员分配中提供快速下拉联想与预设选择。
              </div>
            </div>
            <button
              type="button"
              class="btn-ghost"
              style="height: 26px; font-size: 11.5px"
              @click="resetRolePresets"
            >
              <RotateCcw :size="12" />
              <span>恢复默认角色池</span>
            </button>
          </div>

          <div style="display: flex; flex-wrap: wrap; gap: 7px">
            <span
              v-for="(role, rIdx) in store.workspaceConfig.rolePresets"
              :key="`${role}-${rIdx}`"
              class="pill slate"
              style="padding: 3px 6px 3px 9px; gap: 5px; font-size: 11.5px"
            >
              <span>{{ role }}</span>
              <button
                type="button"
                class="icon-btn"
                style="width: 16px; height: 16px; border-radius: 99px"
                title="移除该角色预设"
                aria-label="移除该角色预设"
                @click="removeRolePreset(rIdx)"
              >
                <X :size="11" />
              </button>
            </span>
            <span
              v-if="store.workspaceConfig.rolePresets.length === 0"
              style="font-size: 11.5px; color: var(--text-muted)"
            >
              暂无预设角色，请在下方添加或点击恢复默认。
            </span>
          </div>

          <form
            style="display: flex; align-items: center; gap: 8px; flex-wrap: wrap"
            @submit.prevent="addRolePreset"
          >
            <input
              v-model="newRoleDraft"
              type="text"
              class="mini-input"
              style="flex: 1; min-width: 220px; max-width: 360px"
              placeholder="新增项目角色预设（例如：安全合规官 / 实施顾问）..."
              aria-label="新增项目角色预设"
            />
            <button
              type="submit"
              class="btn-secondary"
              :disabled="!newRoleDraft.trim()"
            >
              <Plus :size="13" />
              <span>添加角色预设</span>
            </button>
          </form>
        </div>

        <!-- 2b. Configurable Work Categories Pool -->
        <div class="setting-row" style="flex-direction: column; align-items: stretch; gap: 10px">
          <div style="display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap">
            <div>
              <div class="setting-title" style="display: flex; align-items: center; gap: 6px">
                <Clock :size="13" style="color: var(--accent)" />
                <span>自定义工时「工作类别」池</span>
                <span class="pill accent tabular">{{ configuredWorkCategories.length }} 类</span>
              </div>
              <div class="setting-desc">
                用于按工作活动维度（如需求沟通、研发实现、测试验收、会议协调）统计工时分布；未选择类别的记录统一归入「未分类」。
              </div>
            </div>
            <button
              type="button"
              class="btn-ghost"
              style="height: 26px; font-size: 11.5px"
              @click="resetWorkCategories"
            >
              <RotateCcw :size="12" />
              <span>恢复默认工作类别</span>
            </button>
          </div>

          <div style="display: flex; flex-wrap: wrap; gap: 7px">
            <span
              v-for="(cat, cIdx) in configuredWorkCategories"
              :key="`${cat}-${cIdx}`"
              class="pill slate"
              style="padding: 3px 6px 3px 9px; gap: 5px; font-size: 11.5px"
            >
              <span>{{ cat }}</span>
              <button
                type="button"
                class="icon-btn"
                style="width: 16px; height: 16px; border-radius: 99px"
                title="移除该工作类别"
                aria-label="移除该工作类别"
                @click="removeWorkCategory(cIdx)"
              >
                <X :size="11" />
              </button>
            </span>
          </div>

          <form
            style="display: flex; align-items: center; gap: 8px; flex-wrap: wrap"
            @submit.prevent="addWorkCategory"
          >
            <input
              v-model="newWorkCategoryDraft"
              type="text"
              class="mini-input"
              style="flex: 1; min-width: 220px; max-width: 360px"
              placeholder="新增工作类别（例如：商务投标 / 培训宣贯）..."
              aria-label="新增工作类别"
            />
            <button
              type="submit"
              class="btn-secondary"
              :disabled="!newWorkCategoryDraft.trim()"
            >
              <Plus :size="13" />
              <span>添加工作类别</span>
            </button>
          </form>
        </div>

        <!-- 3. Workhours Weekly Target & Calendar Holiday/Workday Rules -->
        <div class="setting-row" style="flex-direction: column; align-items: stretch; gap: 12px">
          <div style="display: flex; align-items: center; justify-content: space-between; gap: 16px; flex-wrap: wrap">
            <div>
              <div class="setting-title" style="display: flex; align-items: center; gap: 6px">
                <Calendar :size="13" style="color: var(--ok)" />
                <span>工时与日历口径</span>
              </div>
              <div class="setting-desc">
                配置每周标准目标工时（默认 40h）以及法定放假 / 调休补班日历规则，个人日历与工时饱和度看板将实时同步应用。
              </div>
            </div>
            <div style="display: flex; align-items: center; gap: 6px; flex-shrink: 0">
              <span style="font-size: 12px; color: var(--text-secondary)">每周目标工时</span>
              <input
                v-model.number="weeklyTargetDraft"
                type="number"
                min="1"
                max="168"
                step="1"
                class="mini-input tabular"
                style="width: 72px; text-align: right"
                aria-label="每周目标工时（小时）"
                @change="applyWeeklyTargetHours"
                @keydown.enter="applyWeeklyTargetHours"
              />
              <span style="font-size: 11.5px; color: var(--text-muted)">小时/周</span>
              <button
                v-if="weeklyTargetDraft !== store.workspaceConfig.weeklyTargetHours"
                type="button"
                class="btn-primary"
                style="height: 28px; padding: 0 9px; font-size: 11.5px"
                @click="applyWeeklyTargetHours"
              >
                应用
              </button>
            </div>
          </div>

          <!-- Quick Holiday / Workday Rule Adder -->
          <form
            style="display: flex; align-items: center; gap: 8px; flex-wrap: wrap"
            @submit.prevent="addHolidayRule"
          >
            <input
              v-model="holidayDateDraft"
              type="date"
              class="mini-input mono tabular"
              style="width: 142px"
              aria-label="日历规则日期"
            />
            <select
              v-model="holidayTypeDraft"
              class="mini-select"
              style="width: 118px"
              aria-label="日历规则类型"
            >
              <option value="holiday">法定放假</option>
              <option value="workday">调休补班</option>
            </select>
            <input
              v-model="holidayLabelDraft"
              type="text"
              class="mini-input"
              style="flex: 1; min-width: 180px"
              placeholder="节日/补班说明（如：国庆节假期 / 国庆补班）..."
              aria-label="节日或调休说明"
            />
            <button type="submit" class="btn-secondary">
              <Plus :size="13" />
              <span>添加 / 覆盖日期规则</span>
            </button>
          </form>

          <!-- Configured Holiday & Workday Rules List -->
          <div
            style="
              border: 1px solid var(--border-hairline);
              border-radius: var(--radius-sm);
              background: var(--bg-surface-2);
              padding: 8px 10px;
            "
          >
            <div style="display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap; margin-bottom: 8px">
              <div style="display: flex; align-items: center; gap: 8px; flex-wrap: wrap">
                <span style="font-size: 11.5px; font-weight: 600; color: var(--text-secondary)">
                  已配置的放假与调休规则
                </span>
                <span class="pill slate tabular">{{ sortedHolidayRules.length }} 条</span>
                <span style="font-size: 11px; color: var(--text-muted)">
                  已删除或修改的规则将永久生效，重启不会覆盖；点击右侧按钮仅补齐缺失/已删的 2025-2027 内置默认日期，并保留你的自定义规则。
                </span>
              </div>
              <button
                type="button"
                class="btn-ghost"
                style="height: 25px; font-size: 11px; padding: 0 8px"
                @click="store.resetDefaultHolidays()"
              >
                <RotateCcw :size="11" />
                <span>补齐 2025-2027 默认节假日</span>
              </button>
            </div>

            <div
              v-if="sortedHolidayRules.length > 0"
              style="
                max-height: 190px;
                overflow-y: auto;
                display: grid;
                grid-template-columns: repeat(auto-fill, minmax(220px, 1fr));
                gap: 6px;
              "
            >
              <div
                v-for="[dateKey, rule] in sortedHolidayRules"
                :key="dateKey"
                class="source-row"
                style="padding: 4px 7px; gap: 6px; background: var(--bg-surface)"
              >
                <span class="mono tabular" style="font-size: 11px; color: var(--text-secondary)">
                  {{ dateKey }}
                </span>
                <span
                  class="pill"
                  :class="rule.type === 'holiday' ? 'danger' : 'warn'"
                  style="font-size: 10px; padding: 1px 5px"
                >
                  {{ rule.type === 'holiday' ? '放假' : '补班' }}
                </span>
                <span
                  style="flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 11.5px"
                  :title="rule.label"
                >
                  {{ rule.label }}
                </span>
                <button
                  type="button"
                  class="row-icon-btn danger"
                  style="width: 20px; height: 20px"
                  title="移除该日期规则"
                  aria-label="移除该日期规则"
                  @click="removeHolidayRule(dateKey)"
                >
                  <X :size="11" />
                </button>
              </div>
            </div>
            <div
              v-else
              style="font-size: 11.5px; color: var(--text-muted); padding: 6px 2px"
            >
              暂未配置节假日或调休补班规则，可使用上方表单快速添加。
            </div>
          </div>
        </div>
      </div>
    </section>

    <!-- App Version & Update Check Panel -->
    <section class="panel-card" style="margin-top: 14px; margin-bottom: 0">
      <div class="panel-head">
        <div class="panel-title">
          <RefreshCw :size="14" style="color: var(--accent)" />
          <span>应用版本与检查更新</span>
        </div>
        <span class="pill slate mono">v{{ appVersion }}</span>
      </div>
      <div class="panel-body">
        <div class="setting-row" style="flex-wrap: wrap">
          <div>
            <div class="setting-title">包含预发布版本（RC / Beta）</div>
            <div class="setting-desc">
              检测 GitHub Releases 并校验 <code>update.json</code> 元数据清单与 SHA-256 声明（仅校元数据，下载安装包后请另行核对文件哈希）。
            </div>
          </div>
          <div style="display: flex; align-items: center; gap: 10px">
            <button
              type="button"
              role="switch"
              class="pm-switch"
              :aria-checked="includePrerelease"
              @click="includePrerelease = !includePrerelease"
            >
              <span class="pm-switch-thumb" />
            </button>
            <button
              type="button"
              class="btn-primary"
              :disabled="checkingUpdate || !isDesktop"
              @click="handleCheckUpdates"
            >
              <RefreshCw :size="13" />
              <span>{{ checkingUpdate ? '正在检查...' : '检查更新' }}</span>
            </button>
          </div>
        </div>

        <div class="setting-row" style="flex-wrap: wrap">
          <div>
            <div class="setting-title">GitHub 访问令牌（私有仓库可选）</div>
            <div class="setting-desc">
              若发布仓库为私有，请在此临时填入具备 Releases 只读权限的 Token（仅本次会话内存使用，绝不写入数据库），或配置环境变量 <code>PMBOOK_GITHUB_TOKEN</code>。
            </div>
          </div>
          <input
            v-model="githubTokenDraft"
            type="password"
            class="mini-input mono"
            style="width: 240px"
            autocomplete="off"
            placeholder="ghp_...（公开仓库可留空）"
            aria-label="GitHub 访问令牌"
          />
        </div>

        <div v-if="updateResult" class="setting-row" style="flex-direction: column; align-items: stretch; gap: 8px">
          <div style="display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap">
            <div style="display: flex; align-items: center; gap: 8px; flex-wrap: wrap">
              <span
                class="pill"
                :class="!updateResult.ok ? 'danger' : updateResult.noStableRelease ? 'warn' : updateResult.hasUpdate ? 'accent' : 'ok'"
              >
                {{
                  !updateResult.ok
                    ? '检查失败'
                    : updateResult.noStableRelease
                      ? '暂无正式版发布'
                      : updateResult.hasUpdate
                        ? `发现新版本 ${updateResult.tag}`
                        : `已是最新版本 v${updateResult.currentVersion}`
                }}
              </span>
              <span v-if="updateResult.prerelease" class="pill warn">预发布</span>
              <span v-if="updateResult.ok && !updateResult.noStableRelease" class="pill slate">
                {{ updateResult.manifestValidated ? 'update.json 元数据已校验（未下载安装包）' : '兼容旧版 Release 资产' }}
              </span>
              <span v-if="updateResult.publishedAt" class="mono" style="font-size: 11px; color: var(--text-muted)">
                发布于 {{ updateResult.publishedAt.slice(0, 10) }}
              </span>
            </div>
            <button
              v-if="updateResult.ok && updateResult.hasUpdate"
              type="button"
              class="btn-secondary"
              @click="handleOpenReleaseUrl(updateResult.downloadUrl || updateResult.releaseUrl)"
            >
              <ExternalLink :size="13" />
              <span>{{ updateResult.assetName ? `下载 ${updateResult.assetName}` : '前往 GitHub 发布页' }}</span>
            </button>
          </div>

          <div v-if="updateResult.ok && updateResult.hasUpdate" style="font-size: 11px; color: var(--text-muted)">
            点击右侧下载将通过系统浏览器打开 GitHub；若为私有仓库，请确保系统浏览器已登录有权限的 GitHub 账号（应用不会向浏览器传递令牌）。
          </div>
          <div v-if="updateResult.error" style="font-size: 12px; color: var(--danger)">
            {{ updateResult.error }}
          </div>
          <div v-if="updateResult.sha256" class="mono" style="font-size: 11px; color: var(--text-muted); word-break: break-all">
            SHA-256: {{ updateResult.sha256 }}
          </div>
          <div v-else-if="updateResult.shaWarning" style="font-size: 11.5px; color: var(--warn)">
            {{ updateResult.shaWarning }}
          </div>
          <div
            v-if="updateResult.notes"
            style="font-size: 12px; color: var(--text-secondary); white-space: pre-wrap; max-height: 140px; overflow-y: auto; padding: 8px 10px; border-radius: var(--radius-sm); background: var(--bg-surface-2); border: 1px solid var(--border-hairline)"
          >
            {{ updateResult.notes }}
          </div>
        </div>
      </div>
    </section>
  </div>
</template>
