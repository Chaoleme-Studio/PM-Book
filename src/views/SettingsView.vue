<script lang="ts">
// The active workspace can replace the main tab and remount this view. Keep
// the selected settings category for this application session.
let rememberedSettingsTab: 'general' | 'standards' | 'storage' | 'about' = 'general';
</script>

<script setup lang="ts">
import { computed, nextTick, onMounted, ref, watch, type Component } from 'vue';
import {
  AlertTriangle,
  ArrowLeftRight,
  Calendar,
  Check,
  Clock,
  Database,
  Download,
  ExternalLink,
  FolderInput,
  FolderOpen,
  FolderTree,
  Moon,
  Plus,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  Sun,
  Trash2,
  Upload,
  Users,
  X,
} from 'lucide-vue-next';
import { DEFAULT_PROJECT_ROLES, DEFAULT_WORK_CATEGORIES, PM_LIFECYCLE_FOLDERS } from '@/data/seed';
import { todayStr, usePmBookStore } from '@/stores/pmbook';
import type { SettingKey, Settings } from '../../electron/settings';
import type { UpdateCheckResult } from '../../electron/updater';

type SettingsTabKey = 'general' | 'standards' | 'storage' | 'about';

interface SettingsTabDef {
  key: SettingsTabKey;
  label: string;
  icon: Component;
}

const SETTINGS_TABS: SettingsTabDef[] = [
  { key: 'general', label: '通用与桌面', icon: SlidersHorizontal },
  { key: 'standards', label: '工时与业务规范', icon: Clock },
  { key: 'storage', label: '数据存储与工作区', icon: Database },
  { key: 'about', label: '关于与版本更新', icon: RefreshCw },
];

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

interface MigrationCandidateEntry {
  path?: string;
  filePath?: string;
  label?: string;
  name?: string;
  sizeBytes?: number;
}

const storeAnyForMigration = store as unknown as {
  importDatabase?: (
    targetPath?: string,
    options?: { allowRestoreMissingCustomDb?: boolean }
  ) => Promise<unknown> | void;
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

function needsStorageRecovery(): boolean {
  return migrationCandidateList.value.length > 0 || store.saveError.includes('自定义数据库目录');
}

const activeTab = ref<SettingsTabKey>(needsStorageRecovery() ? 'storage' : rememberedSettingsTab);
const tabButtonRefs = ref<Partial<Record<SettingsTabKey, HTMLButtonElement>>>({});

function setTabButtonRef(key: SettingsTabKey, el: unknown): void {
  if (el && typeof (el as HTMLButtonElement).focus === 'function') {
    tabButtonRefs.value[key] = el as HTMLButtonElement;
  } else {
    delete tabButtonRefs.value[key];
  }
}

function setActiveTab(tab: SettingsTabKey): void {
  if (activeTab.value !== tab) {
    confirmClear.value = false;
  }
  activeTab.value = tab;
}

watch(activeTab, (tab) => {
  rememberedSettingsTab = tab;
  confirmClear.value = false;
});

async function onSettingsTabKeydown(event: KeyboardEvent, idx: number): Promise<void> {
  const len = SETTINGS_TABS.length;
  let nextIdx = -1;
  if (event.key === 'ArrowRight') nextIdx = (idx + 1) % len;
  else if (event.key === 'ArrowLeft') nextIdx = (idx - 1 + len) % len;
  else if (event.key === 'Home') nextIdx = 0;
  else if (event.key === 'End') nextIdx = len - 1;
  if (nextIdx >= 0) {
    event.preventDefault();
    const targetKey = SETTINGS_TABS[nextIdx].key;
    setActiveTab(targetKey);
    await nextTick();
    tabButtonRefs.value[targetKey]?.focus();
  }
}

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
    store.pushToast(
      `至少保留一个目录模板，或点击「恢复默认 ${PM_LIFECYCLE_FOLDERS.length} 段目录」`,
      'warn'
    );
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

const aboutStats = computed(() => [
  { label: '活跃项目', value: store.activeProjects.length },
  { label: '归档项目', value: store.archivedProjects.length },
  { label: '需求与任务', value: store.workItems.length },
  { label: '合同', value: store.contracts.length },
  { label: '会议记录', value: store.meetings.length },
  { label: '工时记录', value: store.worklogs.length },
]);

onMounted(async () => {
  if (needsStorageRecovery()) {
    activeTab.value = 'storage';
  }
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

function selectTheme(target: 'light' | 'dark'): void {
  if (store.theme !== target) {
    store.toggleTheme();
  }
}

async function handleToggleSampleWorkspace(): Promise<void> {
  confirmClear.value = false;
  const wasSampleMode = store.isSampleMode;
  if (wasSampleMode) {
    await store.exitSampleWorkspace();
  } else {
    await store.enterSampleWorkspace();
  }
  if (store.isSampleMode !== wasSampleMode && store.activeTab.route !== 'settings') {
    store.navigate('settings');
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

function handleImportDatabase(targetPath?: string): void {
  if (store.workspaceTransitionLabel) {
    store.pushToast(`正在${store.workspaceTransitionLabel}，请等待完成后再操作`, 'warn');
    return;
  }
  if (store.isSampleMode) {
    store.pushToast('当前处于示例隔离工作区，为保护正式库数据请先切回正式工作区后再执行此操作', 'warn');
    return;
  }
  const importFn = storeAnyForMigration.importDatabase ?? storeAnyForMigration.importLegacyDatabase;
  if (typeof importFn !== 'function') {
    store.pushToast('当前版本暂未启用数据库手动导入接口，请更新主程序后重试', 'warn');
    return;
  }
  const isMissingCustomDb = store.saveError.includes('自定义数据库目录');
  const customDbNotice = isMissingCustomDb
    ? `当前配置的自定义数据库目录（${store.storagePath}）缺少 pmbook.db。请先确认外置磁盘或同步目录已正常挂载，确认后将向该自定义数据库目录导入并恢复 pmbook.db。\n\n`
    : '';
  const baseMessage = targetPath
    ? `即将导入「${targetPath}」并替换当前工作区数据库。系统会先在 ~/.pmbook/backups/ 自动保存当前数据库的完整备份，确认继续吗？`
    : '选择备份或外部数据库 (.db) 文件后，将替换当前工作区数据库（系统会先在 ~/.pmbook/backups/ 自动保存当前数据库的完整备份）。确认继续选择文件吗？';

  store.openConfirmDialog({
    title: isMissingCustomDb
      ? '确认向自定义数据库目录导入恢复 pmbook.db？'
      : '确认备份并替换当前工作区数据库？',
    message: `${customDbNotice}${baseMessage}`,
    confirmText: isMissingCustomDb ? '确认目录已挂载并导入恢复' : '备份当前库并导入替换',
    danger: true,
    onConfirm: () => {
      if (isMissingCustomDb) {
        void importFn(targetPath, {
          allowRestoreMissingCustomDb: true,
        });
      } else {
        void importFn(targetPath);
      }
    },
  });
}
</script>

<template>
  <div class="settings-shell">
    <!-- Compact View Header -->
    <div class="view-header">
      <div>
        <div class="view-title-row">
          <h1 class="view-title">系统设置</h1>
          <span class="pill accent">{{ systemName }}</span>
          <span class="pill slate mono">v{{ appVersion }}</span>
        </div>
        <p class="view-subtitle">
          集中配置桌面常驻与主题外观、工时折算与业务模板，以及本地 SQLite 数据库存储、备份与版本更新。
        </p>
      </div>
      <div class="view-toolbar">
        <button
          type="button"
          class="pill workspace-env-pill"
          :class="[
            store.isSampleMode ? 'warn' : 'ok',
            { 'is-clickable': activeTab !== 'storage' },
          ]"
          :title="activeTab === 'storage' ? '当前工作区环境' : '点击跳转到数据存储与工作区'"
          @click="activeTab !== 'storage' && setActiveTab('storage')"
        >
          <Database :size="12" />
          <span>{{ store.isSampleMode ? '示例隔离工作区 (pmbook-sample.db)' : '真实生产工作区' }}</span>
        </button>
      </div>
    </div>

    <!-- Accessible Settings Category Tab Bar -->
    <div
      class="settings-tabbar"
      role="tablist"
      aria-label="设置分类标签"
    >
      <button
        v-for="(tab, idx) in SETTINGS_TABS"
        :id="`settings-tab-${tab.key}`"
        :ref="(el) => setTabButtonRef(tab.key, el)"
        :key="tab.key"
        type="button"
        role="tab"
        class="settings-tab-btn"
        :class="{ active: activeTab === tab.key }"
        :aria-selected="activeTab === tab.key"
        :aria-controls="`settings-panel-${tab.key}`"
        :tabindex="activeTab === tab.key ? 0 : -1"
        @click="setActiveTab(tab.key)"
        @keydown="onSettingsTabKeydown($event, idx)"
      >
        <component :is="tab.icon" :size="14" class="settings-tab-icon" />
        <span>{{ tab.label }}</span>
      </button>
    </div>

    <!-- TAB 1: 通用与桌面 -->
    <div
      v-if="activeTab === 'general'"
      id="settings-panel-general"
      role="tabpanel"
      aria-labelledby="settings-tab-general"
      class="settings-tab-panel"
    >
      <!-- Card A: 界面外观与主题 -->
      <section class="panel-card panel-card--tight">
        <div class="panel-head">
          <div class="panel-title">
            <SlidersHorizontal :size="14" class="icon-accent" />
            <span>界面外观与主题</span>
          </div>
          <div class="panel-head-actions">
            <span class="theme-switch-label">
              {{ store.theme === 'dark' ? '深色模式' : '浅色模式' }}
            </span>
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
        </div>

        <div class="panel-body padded">
          <div class="theme-cards-grid">
            <button
              type="button"
              class="theme-option-card"
              :class="{ active: store.theme === 'light' }"
              :aria-pressed="store.theme === 'light'"
              @click="selectTheme('light')"
            >
              <div class="theme-preview theme-preview--light" aria-hidden="true">
                <div class="theme-preview-rail" />
                <div class="theme-preview-main">
                  <div class="theme-preview-bar" />
                  <div class="theme-preview-box" />
                </div>
              </div>
              <div class="theme-card-info">
                <div class="theme-card-head">
                  <span class="theme-card-title">
                    <Sun :size="13" class="icon-warn" />
                    <span>Precision Light · 日光浅色</span>
                  </span>
                  <span v-if="store.theme === 'light'" class="pill accent pill-xs">
                    <Check :size="10" />
                    <span>当前使用</span>
                  </span>
                </div>
                <div class="theme-card-desc">
                  高对比度精密日光浅色面板，适合明亮办公环境长时间阅读表格与文档。
                </div>
              </div>
            </button>

            <button
              type="button"
              class="theme-option-card"
              :class="{ active: store.theme === 'dark' }"
              :aria-pressed="store.theme === 'dark'"
              @click="selectTheme('dark')"
            >
              <div class="theme-preview theme-preview--dark" aria-hidden="true">
                <div class="theme-preview-rail" />
                <div class="theme-preview-main">
                  <div class="theme-preview-bar" />
                  <div class="theme-preview-box" />
                </div>
              </div>
              <div class="theme-card-info">
                <div class="theme-card-head">
                  <span class="theme-card-title">
                    <Moon :size="13" class="icon-accent" />
                    <span>Obsidian Dark · 护眼深色</span>
                  </span>
                  <span v-if="store.theme === 'dark'" class="pill accent pill-xs">
                    <Check :size="10" />
                    <span>当前使用</span>
                  </span>
                </div>
                <div class="theme-card-desc">
                  低眩光护眼暗色画布，切换后即时生效并自动本地记忆。
                </div>
              </div>
            </button>
          </div>
        </div>
      </section>

      <!-- Card B: 桌面系统集成与窗口常驻 -->
      <section class="panel-card panel-card--tight">
        <div class="panel-head">
          <div class="panel-title">桌面系统集成与窗口常驻</div>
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
    </div>

    <!-- TAB 2: 工时与业务规范 -->
    <div
      v-else-if="activeTab === 'standards'"
      id="settings-panel-standards"
      role="tabpanel"
      aria-labelledby="settings-tab-standards"
      class="settings-tab-panel"
    >
      <!-- Card A: 工时折算与法定日历 -->
      <section class="panel-card panel-card--tight">
        <div class="panel-head">
          <div class="panel-title">
            <Clock :size="14" class="icon-accent" />
            <span>工时折算与法定日历</span>
          </div>
          <span class="pill ok">自动生效 · 无需维护</span>
        </div>

        <div class="panel-body">
          <div class="workhour-metrics-grid">
            <div class="workhour-metric-box">
              <div class="workhour-metric-head">
                <span class="setting-title">每日标准工时换算</span>
                <span class="pill accent tabular">{{ store.hoursPerDay }}h = 1 人天</span>
              </div>
              <div class="setting-desc">
                将工时（小时）实时折算为项目人天与周期统计（1–24 小时）。
              </div>
              <div class="inline-number-control workhour-input-row">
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

            <div class="workhour-metric-box">
              <div class="workhour-metric-head">
                <span class="setting-title">每周参考目标工时</span>
                <span class="pill slate tabular">周目标 {{ store.workspaceConfig.weeklyTargetHours }}h</span>
              </div>
              <div class="setting-desc">
                用于工时看板与周报统计评估工作饱和度（1–168 小时）。
              </div>
              <div class="inline-number-control workhour-input-row">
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
          </div>

          <div class="setting-row setting-row--col">
            <div class="calendar-status-row">
              <Calendar :size="13" class="icon-ok" />
              <span class="calendar-status-text">
                系统已内置国家法定节假日与调休补班规则，日历与工时看板自动识别。
              </span>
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

      <!-- Card B: 项目标准目录初始化模板 -->
      <section class="panel-card panel-card--tight">
        <div class="panel-head">
          <div class="panel-title">
            <FolderTree :size="14" class="icon-accent" />
            <span>项目标准目录初始化模板</span>
            <span class="pill accent tabular">{{ store.workspaceConfig.folderTemplates.length }} 项</span>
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

        <div class="panel-body">
          <div class="setting-row setting-row--col">
            <div class="auto-init-card">
              <div>
                <div class="auto-init-title">
                  新建项目绑定目录后自动初始化目录结构
                </div>
                <div class="auto-init-desc">
                  开启后，在「新建项目」弹窗填写或选择本地根目录时将默认勾选按模板创建目录（支持多级嵌套路径如 <code>03-合同与付款/发票</code>）。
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
        </div>
      </section>

      <!-- 2-Column Side-by-Side Dictionary Grid -->
      <div class="standards-dict-grid">
        <!-- Left Card: 项目成员角色预设池 -->
        <section class="panel-card panel-card--tight">
          <div class="panel-head">
            <div class="panel-title">
              <Users :size="14" class="icon-violet" />
              <span>项目成员角色预设池</span>
              <span class="pill violet tabular">{{ store.workspaceConfig.rolePresets.length }} 个</span>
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

          <div class="panel-body">
            <div class="setting-row setting-row--col">
              <div class="setting-desc">
                用于在「新建项目」及项目成员分配中提供快速下拉联想与预设选择。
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
                  placeholder="新增项目角色预设（例如：安全合规官）..."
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
          </div>
        </section>

        <!-- Right Card: 工时「工作类别」预设池 -->
        <section class="panel-card panel-card--tight">
          <div class="panel-head">
            <div class="panel-title">
              <Clock :size="14" class="icon-accent" />
              <span>工时「工作类别」预设池</span>
              <span class="pill accent tabular">{{ configuredWorkCategories.length }} 类</span>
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

          <div class="panel-body">
            <div class="setting-row setting-row--col">
              <div class="setting-desc">
                用于按工作活动维度统计工时分布；未选择类别的记录统一归入「未分类」。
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
                  placeholder="新增工作类别（例如：商务投标）..."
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
          </div>
        </section>
      </div>
    </div>

    <!-- TAB 3: 数据存储与工作区 -->
    <div
      v-else-if="activeTab === 'storage'"
      id="settings-panel-storage"
      role="tabpanel"
      aria-labelledby="settings-tab-storage"
      class="settings-tab-panel"
    >
      <!-- Card A: 工作区环境切换（正式库 / 隔离示例库） -->
      <section class="panel-card panel-card--tight">
        <div class="panel-head">
          <div class="panel-title">
            <Sparkles :size="14" class="icon-accent" />
            <span>工作区环境切换（正式库 / 隔离示例库）</span>
          </div>
          <span class="pill" :class="store.isSampleMode ? 'warn' : 'ok'">
            {{ store.isSampleMode ? '当前：示例隔离工作区 pmbook-sample.db' : '当前：真实生产工作区' }}
          </span>
        </div>

        <div class="panel-body">
          <div class="setting-row">
            <div>
              <div class="setting-title">
                {{ store.isSampleMode ? '示例隔离工作区已激活' : '隔离示例工作区' }}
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
              <div class="setting-desc">
                仅向匹配的示例项目补充缺少的周期任务、会议、工时、节点和跨天任务，不覆盖已有记录；重复操作不会重复添加。
              </div>
            </div>
            <button
              type="button"
              class="btn-secondary"
              :disabled="Boolean(store.workspaceTransitionLabel)"
              @click="store.supplementSampleTimeline()"
            >
              补充示例
            </button>
          </div>

          <div
            v-if="store.isSampleMode"
            role="status"
            class="sample-lock-notice sample-lock-notice--banner"
          >
            当前处于示例隔离工作区（pmbook-sample.db）。为防止误操作覆盖正式数据，正式库备份导出、目录迁移与外部库导入替换已锁定；请先切回真实生产工作区后再执行存储维护操作。
          </div>
        </div>
      </section>

      <!-- Card B: 本地 SQLite 数据库存储与迁移 -->
      <section class="panel-card panel-card--tight">
        <div class="panel-head">
          <div class="panel-title">
            <Database :size="14" class="icon-accent" />
            <span>本地 SQLite 数据库存储与迁移</span>
          </div>
          <span class="pill ok">SQLite · Local-First</span>
        </div>

        <div class="panel-body">
          <div class="setting-row setting-row--col">
            <div class="db-path-header">
              <div class="flex-1-min0">
                <div class="setting-title">当前 SQLite 数据库路径</div>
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
                @click="handleImportDatabase()"
              >
                <Upload :size="13" />
                <span>导入并替换当前数据库 (.db)</span>
              </button>
            </div>

            <div class="db-footnote">
              默认存放于用户主目录 <code>~/.pmbook</code>，与各项目本地业务资料文件夹严格物理分离；导入或迁移前均自动在 <code>backups/</code> 生成安全备份。
            </div>

            <div
              v-if="migrationCandidateList.length > 0"
              class="migration-list-box"
            >
              <div class="migration-list-title">
                检测到以下备份或外部数据库候选路径（多库并存时可按需指定为主库导入）：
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
                  @click="handleImportDatabase(cand.path)"
                >
                  导入此库
                </button>
              </div>
            </div>
          </div>
        </div>
      </section>

      <!-- Card C: 自动每日备份记录 -->
      <section class="panel-card panel-card--tight">
        <div class="panel-head">
          <div class="panel-title">
            <ShieldCheck :size="14" class="icon-ok" />
            <span>自动每日备份记录</span>
          </div>
          <span class="pill slate tabular">{{ store.backups.length }} / 14 份</span>
        </div>

        <div class="panel-body padded">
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
      </section>

      <!-- Card D: 危险操作区 -->
      <section class="panel-card panel-card--tight danger-zone-card">
        <div class="panel-head danger-zone-head">
          <div class="panel-title danger-zone-title">
            <AlertTriangle :size="14" />
            <span>危险操作区</span>
          </div>
          <span class="pill danger pill-xs">谨慎操作</span>
        </div>

        <div class="panel-body">
          <div class="setting-row">
            <div>
              <div class="setting-title">备份并清空当前工作区</div>
              <div class="setting-desc">
                清空前会自动在备份目录生成当前 SQLite 数据库副本，随后将工作区恢复为零数据纯净状态（绝不删除硬盘上的任何本地项目业务原文件）。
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

    <!-- TAB 4: 关于与版本更新 -->
    <div
      v-else
      id="settings-panel-about"
      role="tabpanel"
      aria-labelledby="settings-tab-about"
      class="settings-tab-panel"
    >
      <!-- Card A: 应用概览与当前工作区规模 -->
      <section class="panel-card panel-card--tight">
        <div class="panel-head">
          <div class="panel-title">
            <Database :size="14" class="icon-accent" />
            <span>应用概览与当前工作区规模</span>
          </div>
          <div class="panel-head-actions">
            <span class="pill slate mono">v{{ appVersion }}</span>
            <span class="pill accent">{{ systemName }}</span>
          </div>
        </div>

        <div class="panel-body padded">
          <div class="about-overview-banner">
            <div class="about-brand-title">PM Book · 本地优先多项目交付管理工作台</div>
            <div class="about-brand-sub">
              运行环境 {{ systemName }} · 客户端版本 v{{ appVersion }} ·
              {{ store.isSampleMode ? '示例隔离工作区' : '真实生产工作区' }}
            </div>
          </div>

          <div class="about-stats-grid">
            <div
              v-for="stat in aboutStats"
              :key="stat.label"
              class="about-stat-tile"
            >
              <div class="about-stat-val tabular">{{ stat.value }}</div>
              <div class="about-stat-label">{{ stat.label }}</div>
            </div>
          </div>
        </div>
      </section>

      <!-- Card B: 版本发布与免登录检查更新 -->
      <section class="panel-card panel-card--tight">
        <div class="panel-head">
          <div class="panel-title">
            <RefreshCw :size="14" class="icon-accent" />
            <span>版本发布与免登录检查更新</span>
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
                  {{ updateResult.manifestValidated ? 'update.json 元数据已校验（未下载安装包）' : 'GitHub Releases 资产' }}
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
  </div>
</template>

<style scoped>
.settings-shell {
  max-width: 1040px;
}

.workspace-env-pill {
  border: 1px solid transparent;
  cursor: default;
}

.workspace-env-pill.is-clickable {
  cursor: pointer;
  transition: filter 0.12s, transform 0.12s;
}

.workspace-env-pill.is-clickable:hover {
  filter: brightness(0.95);
}

/* Horizontal Settings Tab Bar */
.settings-tabbar {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 5px;
  margin-bottom: 16px;
  border-radius: var(--radius-md);
  background: var(--bg-surface-2);
  border: 1px solid var(--border-hairline);
  overflow-x: auto;
}

.settings-tab-btn {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 32px;
  padding: 0 13px;
  border: 1px solid transparent;
  border-radius: var(--radius-sm);
  background: transparent;
  color: var(--text-secondary);
  font-size: 12.5px;
  font-weight: 550;
  white-space: nowrap;
  cursor: pointer;
  flex-shrink: 0;
  transition: background-color 0.12s, color 0.12s, border-color 0.12s, box-shadow 0.12s;
}

.settings-tab-btn:hover {
  background: var(--bg-hover);
  color: var(--text-primary);
}

.settings-tab-btn.active {
  background: var(--bg-surface);
  color: var(--text-primary);
  border-color: var(--border-hairline);
  box-shadow: 0 1px 2px rgba(15, 23, 42, 0.06);
}

.settings-tab-btn:focus-visible {
  outline: 2px solid var(--border-focus);
  outline-offset: 1px;
}

.settings-tab-icon {
  color: var(--text-muted);
  flex-shrink: 0;
}

.settings-tab-btn.active .settings-tab-icon {
  color: var(--accent);
}

.settings-tab-panel {
  display: flex;
  flex-direction: column;
  gap: 14px;
}

.panel-card--tight {
  margin-bottom: 0;
}

/* Theme Visual Option Cards */
.theme-switch-label {
  font-size: 11.5px;
  color: var(--text-muted);
}

.theme-cards-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 12px;
}

.theme-option-card {
  display: flex;
  align-items: stretch;
  gap: 12px;
  padding: 11px 12px;
  border-radius: var(--radius-md);
  border: 1.5px solid var(--border-hairline);
  background: var(--bg-surface-2);
  text-align: left;
  cursor: pointer;
  transition: border-color 0.14s, background-color 0.14s;
}

.theme-option-card:hover {
  border-color: var(--border-strong);
  background: var(--bg-hover);
}

.theme-option-card.active {
  border-color: var(--accent);
  background: var(--accent-soft);
}

.theme-preview {
  width: 64px;
  height: 46px;
  border-radius: var(--radius-sm);
  display: flex;
  overflow: hidden;
  flex-shrink: 0;
  border: 1px solid var(--border-strong);
}

.theme-preview--light {
  background: #f4f5f7;
}

.theme-preview--light .theme-preview-rail {
  width: 18px;
  background: #ffffff;
  border-right: 1px solid rgba(15, 23, 42, 0.08);
}

.theme-preview--light .theme-preview-bar {
  height: 9px;
  background: #ffffff;
  border-bottom: 1px solid rgba(15, 23, 42, 0.08);
}

.theme-preview--light .theme-preview-box {
  flex: 1;
  margin: 5px;
  border-radius: 3px;
  background: #ffffff;
  border: 1px solid rgba(15, 23, 42, 0.08);
}

.theme-preview--dark {
  background: #0d0f12;
}

.theme-preview--dark .theme-preview-rail {
  width: 18px;
  background: #171a21;
  border-right: 1px solid rgba(255, 255, 255, 0.08);
}

.theme-preview--dark .theme-preview-bar {
  height: 9px;
  background: #171a21;
  border-bottom: 1px solid rgba(255, 255, 255, 0.08);
}

.theme-preview--dark .theme-preview-box {
  flex: 1;
  margin: 5px;
  border-radius: 3px;
  background: #1c2028;
  border: 1px solid rgba(255, 255, 255, 0.1);
}

.theme-preview-main {
  flex: 1;
  display: flex;
  flex-direction: column;
}

.theme-card-info {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.theme-card-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
}

.theme-card-title {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: 12.5px;
  font-weight: 600;
  color: var(--text-primary);
}

.theme-card-desc {
  font-size: 11.5px;
  color: var(--text-muted);
  line-height: 1.45;
}

/* Standards Tab Grids */
.workhour-metrics-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  border-bottom: 1px solid var(--border-hairline);
}

.workhour-metric-box {
  padding: 13px 14px;
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.workhour-metric-box + .workhour-metric-box {
  border-left: 1px solid var(--border-hairline);
}

.workhour-metric-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
}

.workhour-input-row {
  margin-top: 2px;
}

.calendar-status-row {
  display: flex;
  align-items: center;
  gap: 7px;
}

.calendar-status-text {
  font-size: 12px;
  color: var(--text-secondary);
}

.standards-dict-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 14px;
  align-items: start;
}

@container main-canvas (max-width: 860px) {
  .theme-cards-grid,
  .workhour-metrics-grid,
  .standards-dict-grid {
    grid-template-columns: 1fr;
  }

  .workhour-metric-box + .workhour-metric-box {
    border-left: none;
    border-top: 1px solid var(--border-hairline);
  }
}

@media (max-width: 920px) {
  .theme-cards-grid,
  .workhour-metrics-grid,
  .standards-dict-grid {
    grid-template-columns: 1fr;
  }

  .workhour-metric-box + .workhour-metric-box {
    border-left: none;
    border-top: 1px solid var(--border-hairline);
  }
}

/* Shared Setting Rows */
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

.icon-warn {
  color: var(--warn);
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

.btn-apply-sm {
  height: 28px;
  padding: 0 9px;
  font-size: 11.5px;
}

.flex-1-min0 {
  min-width: 0;
  flex: 1;
}

/* Storage Tab */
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

.sample-lock-notice {
  padding: 9px 12px;
  border-radius: var(--radius-sm);
  background: var(--warn-soft, var(--bg-surface-2));
  border: 1px solid var(--warn);
  font-size: 11.5px;
  color: var(--warn);
  line-height: 1.55;
}

.sample-lock-notice--banner {
  margin: 0 14px 12px;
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

.section-row-head-wrap {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
}

.backup-list-box {
  max-height: 190px;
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

.danger-zone-card {
  border-color: var(--danger);
}

.danger-zone-head {
  background: var(--danger-soft);
}

.danger-zone-title {
  color: var(--danger);
}

.btn-clear-idle {
  color: var(--danger);
}

.btn-clear-confirm {
  background: var(--danger);
  color: #fff;
  border-color: var(--danger);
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
  grid-template-columns: repeat(auto-fill, minmax(230px, 1fr));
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
  min-width: 220px;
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
  flex: 1 1 180px;
  min-width: 160px;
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

/* About Tab */
.about-overview-banner {
  margin-bottom: 12px;
}

.about-brand-title {
  font-size: 14px;
  font-weight: 650;
  color: var(--text-primary);
}

.about-brand-sub {
  font-size: 11.5px;
  color: var(--text-muted);
  margin-top: 3px;
}

.about-stats-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(130px, 1fr));
  gap: 9px;
}

.about-stat-tile {
  padding: 10px 12px;
  border-radius: var(--radius-sm);
  background: var(--bg-surface-2);
  border: 1px solid var(--border-hairline);
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.about-stat-val {
  font-size: 20px;
  font-weight: 700;
  color: var(--text-primary);
  line-height: 1.2;
}

.about-stat-label {
  font-size: 11.5px;
  color: var(--text-muted);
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
