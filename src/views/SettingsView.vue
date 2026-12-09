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
  Upload,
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

interface MigrationCandidateEntry {
  path?: string;
  filePath?: string;
  label?: string;
  name?: string;
  sizeBytes?: number;
}

const storeAnyForMigration = store as unknown as {
  importLegacyDatabase?: (
    targetPath?: string,
    options?: { allowRestoreMissingCustomDb?: boolean }
  ) => Promise<unknown> | void;
  migrationCandidates?: Array<string | MigrationCandidateEntry>;
};

const migrationCandidateList = computed(() => {
  const raw = storeAnyForMigration.migrationCandidates;
  if (!Array.isArray(raw)) return [];
  return raw
    .map((entry) => {
      if (typeof entry === 'string') {
        return { path: entry, label: entry, sizeBytes: undefined };
      }
      const p = entry.path || entry.filePath || '';
      return {
        path: p,
        label: entry.label || entry.name || p,
        sizeBytes: entry.sizeBytes,
      };
    })
    .filter((item) => Boolean(item.path));
});

function handleImportLegacyDatabase(targetPath?: string): void {
  if (store.workspaceTransitionLabel) {
    store.pushToast(`正在${store.workspaceTransitionLabel}，请等待完成后再操作`, 'warn');
    return;
  }
  if (store.isSampleMode) {
    store.pushToast('当前处于示例隔离工作区，为保护正式库数据请先切回正式工作区后再执行此操作', 'warn');
    return;
  }
  if (typeof storeAnyForMigration.importLegacyDatabase !== 'function') {
    store.pushToast('当前版本暂未启用旧库手动导入接口，请更新主程序后重试', 'warn');
    return;
  }
  const isMissingCustomDb = store.saveError.includes('自定义数据库目录');
  const customDbNotice = isMissingCustomDb
    ? `当前配置的自定义数据库目录（${store.storagePath}）缺少 pmbook.db。请先确认外置磁盘或同步目录已正常挂载，确认后将向该自定义数据库目录导入并恢复 pmbook.db。\n\n`
    : '';
  const baseMessage = targetPath
    ? `即将导入「${targetPath}」并替换当前工作区数据库。系统会先在 ~/.pmbook/backups/ 自动保存当前数据库的完整备份，确认继续吗？`
    : '选择外部或旧版 .db 文件后，将替换当前工作区数据库（系统会先在 ~/.pmbook/backups/ 自动保存当前数据库的完整备份）。确认继续选择文件吗？';

  store.openConfirmDialog({
    title: isMissingCustomDb
      ? '确认向自定义数据库目录导入恢复 pmbook.db？'
      : '确认备份并替换当前工作区数据库？',
    message: `${customDbNotice}${baseMessage}`,
    confirmText: isMissingCustomDb ? '确认目录已挂载并导入恢复' : '备份当前库并导入替换',
    danger: true,
    onConfirm: () => {
      if (isMissingCustomDb) {
        void storeAnyForMigration.importLegacyDatabase?.(targetPath, {
          allowRestoreMissingCustomDb: true,
        });
      } else {
        void storeAnyForMigration.importLegacyDatabase?.(targetPath);
      }
    },
  });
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
      <div class="settings-col-stack">
        <section class="panel-card panel-card--tight">
          <div class="panel-head">
            <div class="panel-title">系统集成与窗口行为</div>
            <span class="pill slate">{{ systemName }}</span>
          </div>

          <div class="panel-body">
            <div
              v-if="errorMsg"
              role="alert"
              class="settings-error-alert"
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
                <div class="tray-title-row">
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

            <div class="platform-note-box">
              <strong class="platform-note-label">平台兼容说明：</strong>
              {{ platformNote }}
            </div>
          </div>
        </section>

        <!-- Theme & Hours-Per-Day Card -->
        <section class="panel-card panel-card--tight">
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
                <div class="setting-title setting-title-row">
                  <Clock :size="13" class="icon-accent" />
                  <span>每日标准工时换算</span>
                </div>
                <div class="setting-desc">
                  用于将原始工时（小时）实时折算为项目人天与周期统计（范围 1–24 小时，默认 8 小时/人天）。
                </div>
              </div>
              <div class="inline-number-control">
                <input
                  v-model.number="hoursDraft"
                  type="number"
                  min="1"
                  max="24"
                  step="0.5"
                  class="mini-input tabular hours-number-input"
                  aria-label="每日标准工时（小时）"
                  @change="applyHoursPerDay"
                  @keydown.enter="applyHoursPerDay"
                />
                <span class="unit-label">小时/天</span>
                <button
                  v-if="hoursDraft !== store.hoursPerDay"
                  type="button"
                  class="btn-primary btn-apply-sm"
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
      <section class="panel-card panel-card--tight">
        <div class="panel-head">
          <div class="panel-title">
            <Database :size="14" class="icon-accent" />
            <span>本地 SQLite 数据库与备份</span>
          </div>
          <span class="pill" :class="store.isSampleMode ? 'warn' : 'ok'">
            {{ store.isSampleMode ? '示例隔离库' : 'SQLite · Local-First' }}
          </span>
        </div>

        <div class="panel-body">
          <!-- Local SQLite Storage Path + Actions -->
          <div class="setting-row setting-row--col">
            <div class="db-path-header">
              <div class="flex-1-min0">
                <div class="setting-title">当前 SQLite 数据库路径（默认主目录 .pmbook）</div>
                <div class="mono db-path-value">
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

            <div class="db-info-card">
              <div>
                <strong>统一存储位置：</strong>业务数据统一存放于当前操作系统用户主目录下的 <code>.pmbook</code> 目录
                （macOS / Linux 为 <code>~/.pmbook</code>，Windows 为 <code>%USERPROFILE%\.pmbook</code>），内含
                <code>pmbook.db</code>、<code>config.json</code>、<code>backups/</code>、<code>drafts/</code> 与 <code>logs/</code>。
              </div>
              <div class="db-info-sub">
                <strong>自动迁移与目录隔离：</strong>旧版 AppData 目录中的历史数据在首次启动时会自动先写入 <code>backups/</code> 备份再无损迁移至 <code>.pmbook</code>；应用数据库与你在项目中绑定的本地业务文件夹严格分离，绝不向项目业务目录写入数据库或系统配置文件。
              </div>
            </div>

            <div
              v-if="store.isSampleMode"
              role="status"
              class="sample-lock-notice"
            >
              当前处于示例隔离工作区（pmbook-sample.db）。为防止误操作覆盖正式数据，正式库备份导出、目录迁移与外部库导入替换已锁定；请先点击上方「退出示例库（切回真实数据）」后再操作。
            </div>

            <div class="db-actions-row">
              <button
                type="button"
                class="btn-primary"
                :disabled="!desktop?.exportDatabaseBackup || store.isSampleMode || Boolean(store.workspaceTransitionLabel)"
                @click="store.exportBackup()"
              >
                <Download :size="13" />
                <span>导出数据库备份 (.db)</span>
              </button>
              <button
                type="button"
                class="btn-secondary"
                :disabled="!desktop?.migrateDbDir || store.isSampleMode || Boolean(store.workspaceTransitionLabel)"
                @click="store.migrateDatabaseDirectory()"
              >
                <FolderInput :size="13" />
                <span>迁移数据库存放目录</span>
              </button>
              <button
                type="button"
                class="btn-secondary"
                :disabled="!isDesktop || store.isSampleMode || Boolean(store.workspaceTransitionLabel)"
                @click="handleImportLegacyDatabase()"
              >
                <Upload :size="13" />
                <span>导入并替换当前数据库 (.db)</span>
              </button>
            </div>

            <div class="db-footnote">
              注：导入外部或旧版 .db 将替换当前工作区数据库（系统会先在 ~/.pmbook/backups/ 自动备份当前库）。
            </div>

            <div
              v-if="migrationCandidateList.length > 0"
              class="migration-list-box"
            >
              <div class="migration-list-title">
                检测到以下历史旧库候选路径（多旧库并存时可按需指定为主库导入）：
              </div>
              <div
                v-for="cand in migrationCandidateList"
                :key="cand.path"
                class="migration-candidate-row"
              >
                <div class="flex-1-min0">
                  <div
                    class="mono migration-cand-label"
                    :title="cand.path"
                  >
                    {{ cand.label }}
                  </div>
                  <div
                    v-if="cand.label !== cand.path || cand.sizeBytes"
                    class="mono tabular migration-cand-path"
                  >
                    {{ cand.path }}{{ cand.sizeBytes ? ` · ${formatBytes(cand.sizeBytes)}` : '' }}
                  </div>
                </div>
                <button
                  type="button"
                  class="btn-secondary btn-import-cand"
                  :disabled="!isDesktop || store.isSampleMode || Boolean(store.workspaceTransitionLabel)"
                  @click="handleImportLegacyDatabase(cand.path)"
                >
                  导入此库
                </button>
              </div>
            </div>
          </div>

          <!-- Automatic Daily Backups List -->
          <div class="setting-row setting-row--col-tight">
            <div class="section-row-head">
              <div>
                <div class="setting-title setting-title-row">
                  <ShieldCheck :size="13" class="icon-ok" />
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
              class="backup-list-box"
            >
              <div
                v-for="bk in store.backups"
                :key="bk.filePath"
                class="backup-row"
              >
                <div class="flex-1-min0">
                  <div
                    class="mono backup-name"
                    :title="bk.filePath"
                  >
                    {{ bk.name }}
                  </div>
                  <div class="mono tabular backup-meta">
                    {{ formatBackupTime(bk.createdAt) }} · {{ formatBytes(bk.sizeBytes) }}
                  </div>
                </div>
                <button
                  v-if="desktop?.revealLocalPath"
                  type="button"
                  class="btn-ghost btn-reveal-sm"
                  @click="handleRevealPath(bk.filePath)"
                >
                  显示
                </button>
              </div>
            </div>
            <div
              v-else
              class="backup-empty-box"
            >
              暂无自动备份记录（桌面端每日首次读写 SQLite 时会自动生成，也可点击上方手动导出 .db 备份）。
            </div>
          </div>

          <!-- Isolated Sample Workspace Switch -->
          <div class="setting-row">
            <div>
              <div class="setting-title-row">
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
              :disabled="Boolean(store.workspaceTransitionLabel)"
              @click="handleToggleSampleWorkspace"
            >
              <ArrowLeftRight v-if="store.isSampleMode" :size="13" />
              <Sparkles v-else :size="13" />
              <span>{{ store.isSampleMode ? '切回真实生产工作区' : '进入隔离示例工作区' }}</span>
            </button>
          </div>

          <div v-if="store.isSampleMode" class="setting-row">
            <div>
              <div class="setting-title">补充周期任务、会议与功能时间轴示例</div>
              <div class="setting-desc">仅向匹配的示例项目补充缺少的周期任务、会议、工时、节点和跨天任务，不覆盖已有记录；重复操作不会重复添加。</div>
            </div>
            <button type="button" class="btn-secondary" :disabled="Boolean(store.workspaceTransitionLabel)" @click="store.supplementSampleTimeline()">
              补充示例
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
            <div class="inline-number-control">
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
                :class="confirmClear ? 'btn-clear-confirm' : 'btn-clear-idle'"
                :disabled="Boolean(store.workspaceTransitionLabel)"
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
    <section class="panel-card panel-card--top-gap">
      <div class="panel-head">
        <div class="panel-title">
          <FolderTree :size="14" class="icon-accent" />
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
        <div class="setting-row setting-row--col">
          <div class="section-head-wrap">
            <div>
              <div class="setting-title setting-title-row">
                <FolderTree :size="13" class="icon-accent" />
                <span>项目目录初始化模板清单</span>
                <span class="pill accent tabular">{{ store.workspaceConfig.folderTemplates.length }} 项</span>
              </div>
              <div class="setting-desc">
                新建项目或点击「按模板初始化目录」时将按此清单创建（支持多级嵌套路径，如 <code>03-合同与付款/发票</code>），支持直接行内改名或增删。
              </div>
            </div>
            <button
              type="button"
              class="btn-secondary btn-reset-sm"
              @click="store.resetFolderTemplates()"
            >
              <RotateCcw :size="12" />
              <span>恢复默认 {{ PM_LIFECYCLE_FOLDERS.length }} 段目录</span>
            </button>
          </div>

          <!-- Toggle: defaultAutoInitFolders -->
          <div class="auto-init-card">
            <div>
              <div class="auto-init-title">
                新建项目绑定目录后自动初始化目录结构
              </div>
              <div class="auto-init-desc">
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
          <div class="folder-template-grid">
            <div
              v-for="(folder, idx) in store.workspaceConfig.folderTemplates"
              :key="`${idx}-${folder}`"
              class="folder-template-item"
            >
              <span class="mono tabular folder-template-idx">
                #{{ String(idx + 1).padStart(2, '0') }}
              </span>
              <input
                type="text"
                class="mini-input mono folder-template-input"
                :value="folder"
                aria-label="编辑目录模板名称"
                @change="updateFolderTemplate(idx, $event)"
                @keydown.enter="($event.target as HTMLInputElement).blur()"
              />
              <button
                type="button"
                class="row-icon-btn danger btn-remove-22"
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
            class="template-add-form"
            @submit.prevent="addFolderTemplate"
          >
            <input
              v-model="newFolderDraft"
              type="text"
              class="mini-input mono folder-add-input"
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
        <div class="setting-row setting-row--col">
          <div class="section-head-wrap">
            <div>
              <div class="setting-title setting-title-row">
                <Users :size="13" class="icon-violet" />
                <span>自定义项目角色预设池</span>
                <span class="pill violet tabular">{{ store.workspaceConfig.rolePresets.length }} 个</span>
              </div>
              <div class="setting-desc">
                用于在「新建项目」及项目成员分配中提供快速下拉联想与预设选择。
              </div>
            </div>
            <button
              type="button"
              class="btn-ghost btn-ghost-reset"
              @click="resetRolePresets"
            >
              <RotateCcw :size="12" />
              <span>恢复默认角色池</span>
            </button>
          </div>

          <div class="chip-pool-wrap">
            <span
              v-for="(role, rIdx) in store.workspaceConfig.rolePresets"
              :key="`${role}-${rIdx}`"
              class="pill slate preset-chip"
            >
              <span>{{ role }}</span>
              <button
                type="button"
                class="icon-btn preset-chip-remove"
                title="移除该角色预设"
                aria-label="移除该角色预设"
                @click="removeRolePreset(rIdx)"
              >
                <X :size="11" />
              </button>
            </span>
            <span
              v-if="store.workspaceConfig.rolePresets.length === 0"
              class="empty-chip-hint"
            >
              暂无预设角色，请在下方添加或点击恢复默认。
            </span>
          </div>

          <form
            class="template-add-form"
            @submit.prevent="addRolePreset"
          >
            <input
              v-model="newRoleDraft"
              type="text"
              class="mini-input chip-add-input"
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
        <div class="setting-row setting-row--col">
          <div class="section-head-wrap">
            <div>
              <div class="setting-title setting-title-row">
                <Clock :size="13" class="icon-accent" />
                <span>自定义工时「工作类别」池</span>
                <span class="pill accent tabular">{{ configuredWorkCategories.length }} 类</span>
              </div>
              <div class="setting-desc">
                用于按工作活动维度（如需求沟通、研发实现、测试验收、会议协调）统计工时分布；未选择类别的记录统一归入「未分类」。
              </div>
            </div>
            <button
              type="button"
              class="btn-ghost btn-ghost-reset"
              @click="resetWorkCategories"
            >
              <RotateCcw :size="12" />
              <span>恢复默认工作类别</span>
            </button>
          </div>

          <div class="chip-pool-wrap">
            <span
              v-for="(cat, cIdx) in configuredWorkCategories"
              :key="`${cat}-${cIdx}`"
              class="pill slate preset-chip"
            >
              <span>{{ cat }}</span>
              <button
                type="button"
                class="icon-btn preset-chip-remove"
                title="移除该工作类别"
                aria-label="移除该工作类别"
                @click="removeWorkCategory(cIdx)"
              >
                <X :size="11" />
              </button>
            </span>
          </div>

          <form
            class="template-add-form"
            @submit.prevent="addWorkCategory"
          >
            <input
              v-model="newWorkCategoryDraft"
              type="text"
              class="mini-input chip-add-input"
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

        <!-- 3. Workhours Weekly Target & Auto Calendar Rules -->
        <div class="setting-row setting-row--col">
          <div class="section-head-wrap-lg">
            <div>
              <div class="setting-title setting-title-row">
                <Calendar :size="13" class="icon-ok" />
                <span>工时目标与法定日历</span>
                <span class="pill ok">自动生效 · 无需维护</span>
              </div>
              <div class="setting-desc">
                系统已内置国家法定节假日、调休补班与周末休息日规则，日历与工时看板开箱自动识别，日常无需人工维护。
              </div>
            </div>
            <div class="inline-number-control">
              <span class="target-label">每周参考目标</span>
              <input
                v-model.number="weeklyTargetDraft"
                type="number"
                min="1"
                max="168"
                step="1"
                class="mini-input tabular weekly-target-input"
                aria-label="每周目标工时（小时）"
                @change="applyWeeklyTargetHours"
                @keydown.enter="applyWeeklyTargetHours"
              />
              <span class="unit-label">小时/周</span>
              <button
                v-if="weeklyTargetDraft !== store.workspaceConfig.weeklyTargetHours"
                type="button"
                class="btn-primary btn-apply-sm"
                @click="applyWeeklyTargetHours"
              >
                应用
              </button>
            </div>
          </div>

          <details class="holiday-details">
            <summary class="holiday-summary">
              企业特殊假期 / 调休覆盖（可选，已内置 {{ sortedHolidayRules.length }} 条法定日期，默认无需调整）
            </summary>

            <div class="holiday-editor-body">
              <form
                class="template-add-form"
                @submit.prevent="addHolidayRule"
              >
                <input
                  v-model="holidayDateDraft"
                  type="date"
                  class="mini-input mono tabular holiday-date-input"
                  aria-label="日历规则日期"
                />
                <select
                  v-model="holidayTypeDraft"
                  class="mini-select holiday-type-select"
                  aria-label="日历规则类型"
                >
                  <option value="holiday">放假休息</option>
                  <option value="workday">调休上班</option>
                </select>
                <input
                  v-model="holidayLabelDraft"
                  type="text"
                  class="mini-input holiday-label-input"
                  placeholder="说明（如：司庆放假 / 内部调休）..."
                  aria-label="节日或调休说明"
                />
                <button type="submit" class="btn-secondary">
                  <Plus :size="13" />
                  <span>添加自定义覆盖</span>
                </button>
                <button
                  type="button"
                  class="btn-ghost btn-holiday-reset"
                  @click="store.resetDefaultHolidays()"
                >
                  <RotateCcw :size="11" />
                  <span>恢复默认法定日历</span>
                </button>
              </form>

              <div
                v-if="sortedHolidayRules.length > 0"
                class="holiday-rules-grid"
              >
                <div
                  v-for="[dateKey, rule] in sortedHolidayRules"
                  :key="dateKey"
                  class="source-row holiday-rule-row"
                >
                  <span class="mono tabular holiday-rule-date">
                    {{ dateKey }}
                  </span>
                  <span
                    class="pill pill-xs"
                    :class="rule.type === 'holiday' ? 'danger' : 'warn'"
                  >
                    {{ rule.type === 'holiday' ? '放假' : '补班' }}
                  </span>
                  <span
                    class="holiday-rule-label"
                    :title="rule.label"
                  >
                    {{ rule.label }}
                  </span>
                  <button
                    type="button"
                    class="row-icon-btn danger btn-remove-20"
                    title="移除该日期规则"
                    aria-label="移除该日期规则"
                    @click="removeHolidayRule(dateKey)"
                  >
                    <X :size="11" />
                  </button>
                </div>
              </div>
            </div>
          </details>
        </div>
      </div>
    </section>

    <!-- App Version & Update Check Panel -->
    <section class="panel-card panel-card--top-gap">
      <div class="panel-head">
        <div class="panel-title">
          <RefreshCw :size="14" class="icon-accent" />
          <span>应用版本与检查更新</span>
        </div>
        <span class="pill slate mono">v{{ appVersion }}</span>
      </div>
      <div class="panel-body">
        <div class="setting-row setting-row--wrap">
          <div>
            <div class="setting-title">检查 GitHub Releases 更新清单（免登录免认证）</div>
            <div class="setting-desc">
              直接获取公开版本发布的 <code>update.json</code> 元数据与 SHA-256 校验值；开启右侧开关可同时检测 RC / Beta 预发布版本（仅校元数据，不自动下载安装）。
            </div>
          </div>
          <div class="update-controls-group">
            <label class="prerelease-toggle-label">
              <span>包含预发布版本</span>
              <button
                type="button"
                role="switch"
                class="pm-switch"
                :aria-checked="includePrerelease"
                aria-label="包含预发布版本"
                @click="includePrerelease = !includePrerelease"
              >
                <span class="pm-switch-thumb" />
              </button>
            </label>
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

        <div v-if="updateResult" class="setting-row setting-row--col-tight">
          <div class="section-row-head-wrap">
            <div class="update-badges-row">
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
              <span v-if="updateResult.publishedAt" class="mono update-published-at">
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

          <div v-if="updateResult.ok && updateResult.hasUpdate" class="update-download-hint">
            点击右侧下载将通过系统浏览器打开 GitHub；若为私有仓库，请确保系统浏览器已登录有权限的 GitHub 账号（应用不会向浏览器传递令牌）。
          </div>
          <div v-if="updateResult.error" class="update-error-text">
            {{ updateResult.error }}
          </div>
          <div v-if="updateResult.sha256" class="mono update-sha-text">
            SHA-256: {{ updateResult.sha256 }}
          </div>
          <div v-else-if="updateResult.shaWarning" class="update-sha-warn">
            {{ updateResult.shaWarning }}
          </div>
          <div
            v-if="updateResult.notes"
            class="update-notes-box"
          >
            {{ updateResult.notes }}
          </div>
        </div>
      </div>
    </section>
  </div>
</template>

<style scoped>
.settings-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 14px;
  align-items: start;
}

@container main-canvas (max-width: 980px) {
  .settings-grid {
    grid-template-columns: 1fr;
  }
}

@media (max-width: 1024px) {
  .settings-grid {
    grid-template-columns: 1fr;
  }
}

.settings-col-stack {
  display: flex;
  flex-direction: column;
  gap: 14px;
}

.panel-card--tight {
  margin-bottom: 0;
}

.panel-card--top-gap {
  margin-top: 14px;
  margin-bottom: 0;
}

.setting-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 14px;
  padding: 12px 14px;
  border-bottom: 1px solid var(--border-hairline);
}

.setting-row:last-child {
  border-bottom: none;
}

.setting-row--col {
  flex-direction: column;
  align-items: stretch;
  gap: 10px;
}

.setting-row--col-tight {
  flex-direction: column;
  align-items: stretch;
  gap: 8px;
}

.setting-row--wrap {
  flex-wrap: wrap;
}

.setting-title {
  font-size: 12.5px;
  font-weight: 600;
  color: var(--text-primary);
}

.setting-title-row {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}

.setting-desc {
  font-size: 11.5px;
  color: var(--text-muted);
  margin-top: 2px;
  line-height: 1.5;
}

.tray-title-row {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
}

.tray-preview-chip {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  margin-left: 8px;
  padding: 2px 7px;
  border-radius: 99px;
  background: var(--bg-surface-2);
  border: 1px solid var(--border-hairline);
  font-size: 11px;
  color: var(--text-muted);
}

.tray-preview-chip img {
  width: 14px;
  height: 14px;
  object-fit: contain;
  display: block;
}

.settings-error-alert {
  margin: 10px 14px 0;
  padding: 8px 10px;
  border-radius: var(--radius-sm);
  background: var(--danger-soft);
  color: var(--danger);
  font-size: 12px;
}

.platform-note-box {
  padding: 10px 14px;
  background: var(--bg-surface-2);
  border-top: 1px solid var(--border-hairline);
  font-size: 11.5px;
  color: var(--text-muted);
}

.platform-note-label {
  color: var(--text-secondary);
}

.icon-accent {
  color: var(--accent);
}

.icon-ok {
  color: var(--ok);
}

.icon-violet {
  color: var(--violet);
}

.inline-number-control {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
}

.hours-number-input,
.weekly-target-input {
  width: 84px;
  text-align: right;
}

.unit-label {
  font-size: 11.5px;
  color: var(--text-muted);
}

.target-label {
  font-size: 12px;
  color: var(--text-secondary);
}

.btn-apply-sm {
  height: 28px;
  padding: 0 9px;
  font-size: 11.5px;
}

.flex-1-min0 {
  min-width: 0;
  flex: 1;
}

.db-path-header {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
}

.db-path-value {
  font-size: 11px;
  color: var(--text-muted);
  margin-top: 4px;
  word-break: break-all;
  user-select: all;
}

.db-info-card {
  padding: 9px 11px;
  border-radius: var(--radius-sm);
  background: var(--bg-surface-2);
  border: 1px solid var(--border-hairline);
  font-size: 11.5px;
  color: var(--text-secondary);
  line-height: 1.6;
}

.db-info-sub {
  margin-top: 4px;
}

.sample-lock-notice {
  padding: 8px 10px;
  border-radius: var(--radius-sm);
  background: var(--warn-soft, var(--bg-surface-2));
  border: 1px solid var(--warn);
  font-size: 11.5px;
  color: var(--warn);
  line-height: 1.55;
}

.db-actions-row {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.db-footnote {
  font-size: 11px;
  color: var(--text-muted);
  line-height: 1.5;
}

.migration-list-box {
  padding: 9px 11px;
  border-radius: var(--radius-sm);
  background: var(--bg-surface-2);
  border: 1px solid var(--border-hairline);
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.migration-list-title {
  font-size: 11.5px;
  font-weight: 600;
  color: var(--text-secondary);
}

.migration-candidate-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 6px 8px;
  border-radius: var(--radius-xs);
  background: var(--bg-surface);
  border: 1px solid var(--border-hairline);
}

.migration-cand-label {
  font-size: 11px;
  color: var(--text-primary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.migration-cand-path {
  font-size: 10.5px;
  color: var(--text-muted);
  word-break: break-all;
}

.btn-import-cand {
  height: 24px;
  padding: 0 8px;
  font-size: 11px;
  flex-shrink: 0;
}

.section-row-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.section-row-head-wrap {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
}

.backup-list-box {
  max-height: 170px;
  overflow-y: auto;
  border: 1px solid var(--border-hairline);
  border-radius: var(--radius-sm);
  background: var(--bg-surface-2);
}

.backup-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 6px 10px;
  border-bottom: 1px solid var(--border-hairline);
  font-size: 11.5px;
}

.backup-row:last-child {
  border-bottom: none;
}

.backup-name {
  font-size: 11px;
  color: var(--text-primary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.backup-meta {
  font-size: 10.5px;
  color: var(--text-muted);
}

.btn-reveal-sm {
  height: 23px;
  padding: 0 7px;
  font-size: 11px;
}

.backup-empty-box {
  padding: 10px 12px;
  border-radius: var(--radius-sm);
  background: var(--bg-surface-2);
  border: 1px dashed var(--border-hairline);
  font-size: 11.5px;
  color: var(--text-muted);
}

.btn-clear-idle {
  color: var(--danger);
}

.btn-clear-confirm {
  background: var(--danger);
  color: #fff;
  border-color: var(--danger);
}

.section-head-wrap {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
}

.section-head-wrap-lg {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  flex-wrap: wrap;
}

.btn-reset-sm {
  height: 27px;
  font-size: 11.5px;
}

.btn-ghost-reset {
  height: 26px;
  font-size: 11.5px;
}

.auto-init-card {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 9px 12px;
  border-radius: var(--radius-sm);
  background: var(--bg-surface-2);
  border: 1px solid var(--border-hairline);
}

.auto-init-title {
  font-size: 12.5px;
  font-weight: 600;
}

.auto-init-desc {
  font-size: 11px;
  color: var(--text-muted);
  margin-top: 2px;
}

.folder-template-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(240px, 1fr));
  gap: 7px;
}

.folder-template-item {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 4px 6px;
  border-radius: var(--radius-sm);
  background: var(--bg-surface-2);
  border: 1px solid var(--border-hairline);
}

.folder-template-idx {
  font-size: 10.5px;
  color: var(--text-faint);
  flex-shrink: 0;
}

.folder-template-input {
  flex: 1;
  min-width: 0;
  height: 24px;
  font-size: 11.5px;
  border-color: transparent;
  background: transparent;
}

.btn-remove-22 {
  width: 22px;
  height: 22px;
}

.btn-remove-20 {
  width: 20px;
  height: 20px;
}

.template-add-form {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.folder-add-input {
  flex: 1 1 240px;
  min-width: 240px;
}

.chip-pool-wrap {
  display: flex;
  flex-wrap: wrap;
  gap: 7px;
}

.preset-chip {
  padding: 3px 6px 3px 9px;
  gap: 5px;
  font-size: 11.5px;
}

.preset-chip-remove {
  width: 16px;
  height: 16px;
  border-radius: 99px;
}

.empty-chip-hint {
  font-size: 11.5px;
  color: var(--text-muted);
}

.chip-add-input {
  flex: 1 1 220px;
  min-width: 220px;
  max-width: 360px;
}

.holiday-details {
  border: 1px solid var(--border-hairline);
  border-radius: var(--radius-sm);
  background: var(--bg-surface-2);
  padding: 7px 10px;
}

.holiday-summary {
  cursor: pointer;
  font-size: 11.5px;
  color: var(--text-secondary);
  user-select: none;
}

.holiday-editor-body {
  margin-top: 10px;
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.holiday-date-input {
  width: 148px;
}

.holiday-type-select {
  width: 120px;
}

.holiday-label-input {
  flex: 1 1 180px;
  min-width: 180px;
}

.btn-holiday-reset {
  height: 28px;
  font-size: 11.5px;
}

.holiday-rules-grid {
  max-height: 160px;
  overflow-y: auto;
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(210px, 1fr));
  gap: 6px;
}

.holiday-rule-row {
  padding: 4px 7px;
  gap: 6px;
  background: var(--bg-surface);
}

.holiday-rule-date {
  font-size: 11px;
  color: var(--text-secondary);
}

.pill-xs {
  font-size: 10px;
  padding: 1px 5px;
}

.holiday-rule-label {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 11.5px;
}

.update-controls-group {
  display: flex;
  align-items: center;
  gap: 12px;
  flex-wrap: wrap;
}

.prerelease-toggle-label {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  font-size: 12px;
  color: var(--text-secondary);
  cursor: pointer;
}

.update-badges-row {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.update-published-at {
  font-size: 11px;
  color: var(--text-muted);
}

.update-download-hint {
  font-size: 11px;
  color: var(--text-muted);
}

.update-error-text {
  font-size: 12px;
  color: var(--danger);
}

.update-sha-text {
  font-size: 11px;
  color: var(--text-muted);
  word-break: break-all;
}

.update-sha-warn {
  font-size: 11.5px;
  color: var(--warn);
}

.update-notes-box {
  font-size: 12px;
  color: var(--text-secondary);
  white-space: pre-wrap;
  max-height: 140px;
  overflow-y: auto;
  padding: 8px 10px;
  border-radius: var(--radius-sm);
  background: var(--bg-surface-2);
  border: 1px solid var(--border-hairline);
}
</style>
