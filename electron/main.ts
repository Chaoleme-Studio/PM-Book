import { app, BrowserWindow, dialog, ipcMain, Menu, nativeImage, net, protocol, shell, Tray } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import type { DatabaseSync } from 'node:sqlite';
import {
  computeFileQuickHash,
  deleteNoteAtomic,
  deleteWorkItemAtomic,
  deleteWorklogAtomic,
  exportDatabaseBackup,
  getDbPath,
  getWorkspaceVersion,
  listBackups,
  migrateActiveDatabaseToDirectory,
  openDatabase,
  queryWorkspaceAnalyticsSummary,
  readWorkspaceFromDb,
  resetDatabaseContentsInPlace,
  runDailyBackupIfNeeded,
  saveWorkspaceSafe,
  ProtectedWorkspaceConflictError,
  searchWorkspaceFts,
  upsertNoteAtomic,
  upsertWorklogAtomic,
} from './db';
import {
  batchRelocateProjectFiles,
  checkPathsExist,
  ensureProjectSubdir,
  importFileToWorkDir,
  initProjectFolders,
  listProjectSubfolders,
  listProjectSubfoldersWithStats,
  moveOrRenameDiskFile,
  relocateWorkSubdirectory,
  saveDroppedFileBufferToWorkDir,
  savePastedImageToWorkDir,
  scanProjectDirectory,
  scanProjectDirectoryWithStats,
  type TrackedFileInput,
} from './filesystem';
import {
  clearDraftFile,
  acquireHomeAccessLease,
  ensurePmbookHomeLayout,
  getPmbookHomeDir,
  switchFullHome,
  validateFullHomeSelection,
  importSpecificDatabaseToHome,
  loadAllDraftFilesWithMeta,
  reconcilePendingDirMigration,
  saveDraftFile,
  validateConfiguredCustomDbDir,
  withMigrationLock,
} from './pmbookHome';
import { defaultSettings, isSettingForPlatform, readSettings, writeSettings, type SettingKey, type Settings } from './settings';
import { checkForUpdates, DEFAULT_UPDATE_REPO, isAllowedReleaseUrl } from './updater';
import { watchWorkspaceVersion } from './workspaceWatcher';
import { configureAppProfile } from './appProfile';
import { cancelProjectNoteMediaMove, cleanupStagedNoteMedia, commitStagedNoteMedia, copyNoteMedia, finishProjectNoteMediaMove, isRegisteredExternalMedia, prepareProjectNoteMediaMove,
  relocateNoteMedia, resolveNoteMedia, saveNoteMedia, stageNoteMedia,
  type CleanupStagedNoteMediaRequest, type CommitStagedNoteMediaRequest, type CopyNoteMediaRequest, type ProjectMediaMoveRequest,
  type RelocateNoteMediaRequest, type SaveNoteMediaRequest, type StageNoteMediaRequest } from './noteMedia';

const appName = 'PM Book';
const rendererDirectory = path.join(__dirname, '..', 'dist');
const isDevelopment = process.env.PMBOOK_DEV_MODE === '1' || !app.isPackaged;
const devServerUrl = (() => {
  if (!isDevelopment || !process.env.PMBOOK_DEV_SERVER_URL) return '';
  try {
    const url = new URL(process.env.PMBOOK_DEV_SERVER_URL);
    if (url.protocol === 'http:' && url.hostname === '127.0.0.1' && url.port && !url.username && !url.password) return url.href;
  } catch {
    // Invalid URL format falls through to explicit error below
  }
  throw new Error('开发服务器地址无效，必须使用本机 HTTP 地址。');
})();
const brandingDirectory = devServerUrl
  ? path.join(app.getAppPath(), 'public', 'branding')
  : path.join(rendererDirectory, 'branding');
let mainWindow: BrowserWindow | undefined;
let tray: Tray | undefined;
let settings: Settings = { ...defaultSettings };
let quitting = false;

let activeDb: DatabaseSync | null = null;
let activeSampleMode = false;
let activeDbPath = '';
let dbWatcher: { close: () => void } | null = null;
let lastInternalRevision: { dbPath: string; workspaceUid: string; revision: number } | null = null;

function markInternalRevision(dbPath: string, workspaceUid: string | undefined, revision: number | undefined): void {
  if (!dbPath || !workspaceUid || typeof revision !== 'number') return;
  lastInternalRevision = { dbPath, workspaceUid, revision };
}

app.setName(isDevelopment ? `${appName} Dev` : appName);
const homeSwitchArgIndex = process.argv.findIndex((value) => value.startsWith('--pmbook-move-home=') || value.startsWith('--pmbook-use-home='));
let homeSwitchError = '';
if (homeSwitchArgIndex >= 0) {
  const [argument] = process.argv.splice(homeSwitchArgIndex, 1);
  const mode = argument.startsWith('--pmbook-move-home=') ? 'move' : 'use';
  const target = argument.slice(argument.indexOf('=') + 1);
  try { switchFullHome(target, mode); }
  catch (error) { homeSwitchError = error instanceof Error ? error.message : '未知错误'; }
}
let homeAccessLease: { close(): void } | null = null;
try {
  homeAccessLease = acquireHomeAccessLease();
  configureAppProfile(app, ensurePmbookHomeLayout(getPmbookHomeDir()));
} catch (error) {
  homeAccessLease?.close();
  console.error('统一应用数据目录初始化失败，应用未启动：', error);
  dialog.showErrorBox('无法打开 PM Book 数据目录', error instanceof Error ? error.message : '请检查数据目录是否可访问。');
  app.exit(1);
  throw error;
}
if (typeof app.setAboutPanelOptions === 'function') {
  app.setAboutPanelOptions({ applicationName: appName, applicationVersion: app.getVersion() });
}
if (process.platform === 'win32') {
  app.setAppUserModelId(isDevelopment ? 'com.pmbook.app.dev' : 'com.pmbook.app');
}
if (process.platform === 'linux') {
  app.setDesktopName(isDevelopment ? 'com.pmbook.app.dev.desktop' : 'com.pmbook.app.desktop');
}

protocol.registerSchemesAsPrivileged([
  {
    scheme: 'pmbook-media',
    privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true },
  },
]);

function getEffectiveDataDir(): string {
  if (settings.dbDir && settings.dbDir.trim()) {
    return path.resolve(settings.dbDir.trim());
  }
  return getPmbookHomeDir();
}

function syncPendingDirMigration(homeDir = getPmbookHomeDir()): void {
  try {
    if (reconcilePendingDirMigration(homeDir)) {
      settings = readSettings(homeDir);
    }
  } catch (err) {
    console.error('协调未完成的目录迁移日志失败:', err);
    throw new Error('数据库迁移恢复尚未完成，已阻止访问以保护数据。', { cause: err });
  }
}

function closeActiveDb(): void {
  lastInternalRevision = null;
  if (dbWatcher) {
    try {
      dbWatcher.close();
    } catch {
      // Ignore already-closed watcher during shutdown
    }
    dbWatcher = null;
  }
  if (activeDb) {
    try {
      activeDb.close();
    } catch {
      // Ignore already-closed SQLite handle during shutdown
    }
    activeDb = null;
  }
}

function ensureActiveDb(sampleMode: boolean): { db: DatabaseSync; dbPath: string } {
  const dataDir = getEffectiveDataDir();
  const targetPath = getDbPath(dataDir, sampleMode);

  if (activeDb && activeDbPath === targetPath && activeSampleMode === sampleMode) {
    return { db: activeDb, dbPath: targetPath };
  }

  closeActiveDb();
  const db = openDatabase(targetPath);
  if (!sampleMode) {
    try {
      runDailyBackupIfNeeded(dataDir, db, 14);
    } catch (err) {
      console.error('每日自动备份失败:', err);
    }
  }

  activeDb = db;
  activeDbPath = targetPath;
  activeSampleMode = sampleMode;

  // Watch database file for external CLI writes so the desktop UI refreshes live
  try {
    dbWatcher = watchWorkspaceVersion(targetPath, () => getWorkspaceVersion(db), (version) => {
      if (activeDb !== db || activeDbPath !== targetPath || activeSampleMode !== sampleMode) return;
      if (
        version &&
        lastInternalRevision &&
        lastInternalRevision.dbPath === targetPath &&
        lastInternalRevision.workspaceUid === version.workspaceUid &&
        version.revision <= lastInternalRevision.revision
      ) {
        return;
      }
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('workspace:external-change', { dbPath: targetPath, sampleMode, ...version });
      }
    });
  } catch {
    /* directory watch is best-effort */
  }

  return { db, dbPath: targetPath };
}

const projectWatchers = new Map<string, { rootPath: string; watchers: fs.FSWatcher[] }>();

function closeProjectWatchers(): void {
  for (const entry of projectWatchers.values()) {
    for (const w of entry.watchers) {
      try {
        w.close();
      } catch {
        // Ignore already-closed project watcher
      }
    }
  }
  projectWatchers.clear();
}

function watchProjectDirectory(projectId: string, rootPath: string): void {
  const existing = projectWatchers.get(projectId);
  if (existing && existing.rootPath === rootPath) return;
  if (existing) {
    for (const w of existing.watchers) {
      try {
        w.close();
      } catch {
        // Ignore already-closed project watcher
      }
    }
    projectWatchers.delete(projectId);
  }
  if (!rootPath || !fs.existsSync(rootPath)) return;

  const watchers: fs.FSWatcher[] = [];
  let timer: ReturnType<typeof setTimeout> | null = null;
  const trigger = () => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('fs:project-changed', { projectId, rootPath });
      }
    }, 600);
  };

  try {
    if (process.platform !== 'linux') {
      watchers.push(fs.watch(rootPath, { recursive: true }, trigger));
    } else {
      // Linux fallback: watch root + discovered subdirectories (up to 64 dirs)
      watchers.push(fs.watch(rootPath, trigger));
      const subdirs = listProjectSubfolders(rootPath, 4, 64);
      for (const rel of subdirs) {
        try {
          watchers.push(fs.watch(path.join(rootPath, rel), trigger));
        } catch {
          // Skip unwatched subdir (permissions or inotify limit)
        }
      }
    }
    if (watchers.length > 0) {
      projectWatchers.set(projectId, { rootPath, watchers });
    }
  } catch {
    /* ignore unsupported watch errors */
  }
}

function loadTrayIcon(): Electron.NativeImage {
  const filename = process.platform === 'darwin' ? 'tray-macos.png' : 'tray.png';
  const iconPath = path.join(brandingDirectory, filename);
  const icon = nativeImage.createFromPath(iconPath);
  if (process.platform === 'darwin' && !icon.isEmpty()) {
    return icon.resize({ width: 18, height: 18 });
  }
  return icon;
}

function syncTray(visible: boolean): void {
  if (!visible) {
    tray?.destroy();
    tray = undefined;
    return;
  }
  if (tray) return;
  try {
    const icon = loadTrayIcon();
    if (icon.isEmpty()) return;
    tray = new Tray(icon);
    tray.setToolTip(appName);
    tray.setContextMenu(
      Menu.buildFromTemplate([
        { label: `打开 ${appName}`, click: openWindow },
        { type: 'separator' },
        {
          label: '退出',
          click: () => {
            quitting = true;
            app.quit();
          },
        },
      ])
    );
    if (process.platform !== 'darwin') {
      tray.on('click', openWindow);
    }
    tray.on('double-click', openWindow);
  } catch (error) {
    console.error('无法创建状态栏/托盘图标:', error);
    tray?.destroy();
    tray = undefined;
  }
}

function applySetting(key: SettingKey, value: boolean): void {
  if (key === 'showDock' && process.platform === 'darwin') {
    app.setActivationPolicy(value ? 'regular' : 'accessory');
    if (value) {
      const dockIconPath = path.join(brandingDirectory, 'app.png');
      if (fs.existsSync(dockIconPath) && app.dock) {
        const dockImg = nativeImage.createFromPath(dockIconPath);
        if (!dockImg.isEmpty()) app.dock.setIcon(dockImg);
      }
    }
  }
  if (key === 'showTray') {
    syncTray(value);
  }
  if (key === 'showTaskbar' && process.platform === 'win32' && mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.setSkipTaskbar(!value);
  }
}

function openWindow(): void {
  if (!mainWindow || mainWindow.isDestroyed()) {
    createWindow();
    return;
  }
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
}

function createWindow(): void {
  const isMac = process.platform === 'darwin';
  // Windows also uses the executable's multi-resolution ICO for its taskbar
  // button. The PNG retains the extra inset intended for the macOS Dock.
  const preferredIconPath = path.join(brandingDirectory, process.platform === 'win32' ? 'app.ico' : 'app.png');
  const appIconPath = fs.existsSync(preferredIconPath) ? preferredIconPath : path.join(brandingDirectory, 'app.png');

  const win = new BrowserWindow({
    width: 1360,
    height: 860,
    minWidth: 960,
    minHeight: 620,
    title: appName,
    show: false,
    frame: true,
    ...(isMac
      ? {
          titleBarStyle: 'hiddenInset' as const,
          trafficLightPosition: { x: 14, y: 13 },
        }
      : {}),
    resizable: true,
    hasShadow: true,
    autoHideMenuBar: true,
    ...(process.platform === 'win32' ? { skipTaskbar: !settings.showTaskbar } : {}),
    ...(fs.existsSync(appIconPath) ? { icon: appIconPath } : {}),
    backgroundColor: '#f4f5f7',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  mainWindow = win;
  win.once('ready-to-show', () => win.show());
  win.on('close', (event) => {
    if (!quitting && settings.closeToTray && tray) {
      event.preventDefault();
      win.hide();
    }
  });
  win.on('closed', () => {
    if (mainWindow === win) mainWindow = undefined;
  });
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (event) => event.preventDefault());

  const load = devServerUrl ? win.loadURL(devServerUrl) : win.loadFile(path.join(rendererDirectory, 'index.html'));
  void load.catch((error) => {
    console.error('无法加载应用界面。', error);
    app.quit();
  });
}

function isMainFrame(event: Electron.IpcMainEvent | Electron.IpcMainInvokeEvent): boolean {
  return Boolean(
    mainWindow &&
      !mainWindow.isDestroyed() &&
      event.sender === mainWindow.webContents &&
      event.senderFrame === event.sender.mainFrame
  );
}

function withReadDb<T>(sampleModeInput: unknown, fn: (db: DatabaseSync) => T): T {
  const sampleMode = sampleModeInput === undefined ? (activeDb ? activeSampleMode : false) : Boolean(sampleModeInput);
  if (!sampleMode) {
    const customCheck = validateConfiguredCustomDbDir(settings, getPmbookHomeDir());
    if (!customCheck.ok) {
      throw new Error(customCheck.error || '自定义数据库目录不可用');
    }
  }
  if (activeDb && activeSampleMode === sampleMode) {
    return fn(activeDb);
  }
  const bgPath = getDbPath(getEffectiveDataDir(), sampleMode);
  const tempDb = openDatabase(bgPath);
  try {
    return fn(tempDb);
  } finally {
    try {
      tempDb.close();
    } catch {
      // Ignore close error on temporary read handle
    }
  }
}

function withRecordMutationDb<T extends { revision: number; workspaceUid: string }>(
  rawReq: unknown,
  fn: (db: DatabaseSync, req: unknown) => T
): T {
  if (!rawReq || typeof rawReq !== 'object' || Array.isArray(rawReq)) {
    throw new Error('无效的记录操作请求');
  }
  const reqObj = rawReq as { sampleMode?: unknown };
  const sampleMode = reqObj.sampleMode === undefined ? (activeDb ? activeSampleMode : false) : Boolean(reqObj.sampleMode);
  if (activeDb && activeSampleMode !== sampleMode) {
    throw new Error('当前工作区已切换，请刷新后重试');
  }
  if (!sampleMode) {
    const customCheck = validateConfiguredCustomDbDir(settings, getPmbookHomeDir());
    if (!customCheck.ok) {
      throw new Error(customCheck.error || '当前数据库不可用');
    }
  }
  const { db, dbPath } = ensureActiveDb(sampleMode);
  const res = fn(db, rawReq);
  markInternalRevision(dbPath, res.workspaceUid, res.revision);
  return res;
}

function registerIpc(): void {
  // Platform & System Integration Settings
  ipcMain.handle('settings:get', (event) => {
    if (!isMainFrame(event)) throw new Error('未授权调用。');
    syncPendingDirMigration();
    return settings;
  });

  ipcMain.handle('settings:get-home-dir', (event) => {
    if (!isMainFrame(event)) throw new Error('未授权调用。');
    return getPmbookHomeDir();
  });

  ipcMain.handle('settings:switch-home', async (event, mode: unknown) => {
    if (!isMainFrame(event) || !mainWindow || (mode !== 'move' && mode !== 'use')) throw new Error('无效的数据目录操作。');
    const choice = await dialog.showOpenDialog(mainWindow, {
      title: mode === 'move' ? '选择存放完整数据的空文件夹' : '选择已有的 PM Book 完整数据文件夹',
      properties: ['openDirectory', 'createDirectory'],
    });
    if (choice.canceled || !choice.filePaths.length) return false;
    const { target } = validateFullHomeSelection(choice.filePaths[0], mode);
    const confirmed = await dialog.showMessageBox(mainWindow, {
      type: 'question', buttons: ['继续并重启', '取消'], defaultId: 0, cancelId: 1,
      message: mode === 'move' ? '迁移完整数据目录' : '切换到已有数据目录',
      detail: mode === 'move'
        ? `应用将重启，并将数据库、备份、草稿、全局媒体和设置复制到：\n${target}\n\n原目录保留以便核对。项目资料目录仍由各项目单独管理。`
        : `应用将重启并打开：\n${target}\n\n两个数据目录不会自动合并。`,
    });
    if (confirmed.response !== 0) return false;
    app.relaunch({ args: [...process.argv.slice(1), `--pmbook-${mode}-home=${target}`] });
    setImmediate(() => { quitting = true; app.quit(); });
    return true;
  });

  ipcMain.handle('settings:set', (event, key: unknown, value: unknown) => {
    if (!isMainFrame(event) || !isSettingForPlatform(process.platform, key, value)) {
      throw new Error('不支持这个设置。');
    }
    const next: Settings = { ...settings, [key]: value as boolean };
    if (process.platform === 'darwin' && !next.showDock && !next.showTray) {
      throw new Error('macOS 不能同时隐藏 Dock 图标与顶部状态栏图标，请至少保留一个入口。');
    }
    try {
      applySetting(key, value as boolean);
      writeSettings(getPmbookHomeDir(), next);
      settings = next;
      return settings;
    } catch (error) {
      try {
        applySetting(key, settings[key]);
      } catch {
        // Best-effort rollback of live OS setting after persistence failure
      }
      console.error('无法保存设置。', error);
      throw new Error('无法保存设置，请检查应用数据目录权限。', { cause: error });
    }
  });

  // SQLite Workspace Persistence & Isolated Sample Workspace
  ipcMain.handle('workspace:load', (event, options?: unknown) => {
    if (!isMainFrame(event)) throw new Error('未授权调用。');
    syncPendingDirMigration();
    const opts = (options as { sampleMode?: boolean; background?: boolean } | undefined) ?? {};
    const sampleMode = Boolean(opts.sampleMode);
    const isBackground = Boolean(opts.background);
    const dataDir = getEffectiveDataDir();
    const mainDbPath = getDbPath(dataDir, false);
    if (!sampleMode) {
      const customCheck = validateConfiguredCustomDbDir(settings, getPmbookHomeDir());
      if (!customCheck.ok) {
        if (!isBackground) closeActiveDb();
        return {
          data: null,
          storagePath: customCheck.customDbPath ?? mainDbPath,
          sampleMode: false,
          backups: [],
          migrationError: customCheck.error,
        };
      }
    }
    if (isBackground && !(activeDb && activeSampleMode === sampleMode)) {
      const bgPath = getDbPath(dataDir, sampleMode);
      const tempDb = openDatabase(bgPath);
      try {
        const data = readWorkspaceFromDb(tempDb);
        return {
          data,
          storagePath: bgPath,
          sampleMode,
          backups: listBackups(dataDir),
        };
      } finally {
        try {
          tempDb.close();
        } catch {
          // Ignore close error on background read handle
        }
      }
    }
    const { db, dbPath } = ensureActiveDb(sampleMode);
    const data = readWorkspaceFromDb(db);
    return {
      data,
      storagePath: dbPath,
      sampleMode,
      backups: listBackups(dataDir),
    };
  });

  ipcMain.handle('workspace:save', (event, data: unknown, options?: unknown) => {
    if (!isMainFrame(event)) throw new Error('未授权调用。');
    syncPendingDirMigration();
    const opts =
      (options as
        | {
            sampleMode?: boolean;
            background?: boolean;
            baseRevision?: number;
            baseSnapshot?: unknown;
            expectedWorkspaceUid?: string;
          }
        | undefined) ?? {};
    const sampleMode = Boolean(opts.sampleMode);
    const trySave = (db: DatabaseSync) => {
      try {
        return { ok: true as const, result: saveWorkspaceSafe(db, data, {
          baseRevision: typeof opts.baseRevision === 'number' ? opts.baseRevision : undefined,
          baseSnapshot: opts.baseSnapshot,
          expectedWorkspaceUid: typeof opts.expectedWorkspaceUid === 'string' ? opts.expectedWorkspaceUid : undefined,
        }) };
      } catch (error) {
        if (error instanceof ProtectedWorkspaceConflictError) {
          return { ok: false as const, savedAt: '', error: error.message, protectedConflicts: error.protectedConflicts };
        }
        throw error;
      }
    };
    const isBackground = Boolean(opts.background) || (activeDb !== null && sampleMode !== activeSampleMode);
    if (!sampleMode) {
      const customCheck = validateConfiguredCustomDbDir(settings, getPmbookHomeDir());
      if (!customCheck.ok) {
        throw new Error(customCheck.error || '自定义数据库目录不可用，已阻止写入空库');
      }
    }
    if (isBackground && !(activeDb && activeSampleMode === sampleMode)) {
      const bgPath = getDbPath(getEffectiveDataDir(), sampleMode);
      const tempDb = openDatabase(bgPath);
      try {
        const saved = trySave(tempDb);
        if (!saved.ok) return saved;
        const res = saved.result;
        return {
          ok: true,
          savedAt: new Date().toISOString(),
          revision: res.revision,
          workspaceUid: res.workspaceUid,
          merged: res.merged,
          conflicts: res.conflicts,
          ...(res.idRemaps ? { idRemaps: res.idRemaps } : {}),
          data: res.data,
        };
      } finally {
        try {
          tempDb.close();
        } catch {
          // Ignore close error on background save handle
        }
      }
    }
    const { db, dbPath } = ensureActiveDb(sampleMode);
    const saved = trySave(db);
    if (!saved.ok) return saved;
    const res = saved.result;
    markInternalRevision(dbPath, res.workspaceUid, res.revision);
    return {
      ok: true,
      savedAt: new Date().toISOString(),
      revision: res.revision,
      workspaceUid: res.workspaceUid,
      merged: res.merged,
      conflicts: res.conflicts,
      ...(res.idRemaps ? { idRemaps: res.idRemaps } : {}),
      data: res.data,
    };
  });

  ipcMain.handle('workspace:delete-item', (event, rawRequest: unknown) => {
    if (!isMainFrame(event)) throw new Error('未授权调用。');
    syncPendingDirMigration();
    const request = rawRequest as {
      sampleMode?: boolean; itemId: string; expectedWorkspaceUid: string; expectedRevision: number;
      deleteChildren: boolean; deleteWorklogs: boolean;
    };
    if (!request || typeof request !== 'object') throw new Error('无效的删除请求');
    const sampleMode = Boolean(request.sampleMode);
    if (activeDb && activeSampleMode !== sampleMode) throw new Error('当前工作区已切换，请重新确认删除');
    if (!sampleMode) {
      const customCheck = validateConfiguredCustomDbDir(settings, getPmbookHomeDir());
      if (!customCheck.ok) {
        throw new Error(customCheck.error || '当前数据库不可用');
      }
    }
    const { db, dbPath } = ensureActiveDb(sampleMode);
    const res = deleteWorkItemAtomic(db, request);
    markInternalRevision(dbPath, res.workspaceUid, res.revision);
    return res;
  });

  ipcMain.handle('workspace:search-fts', (event, options?: unknown) => {
    if (!isMainFrame(event)) throw new Error('未授权调用。');
    syncPendingDirMigration();
    const opts = options && typeof options === 'object' && !Array.isArray(options)
      ? (options as { sampleMode?: unknown })
      : undefined;
    return withReadDb(opts?.sampleMode, (db) => searchWorkspaceFts(db, options));
  });

  ipcMain.handle('workspace:analytics-summary', (event, options?: unknown) => {
    if (!isMainFrame(event)) throw new Error('未授权调用。');
    syncPendingDirMigration();
    const opts = options && typeof options === 'object' && !Array.isArray(options)
      ? (options as { sampleMode?: unknown })
      : undefined;
    return withReadDb(opts?.sampleMode, (db) => queryWorkspaceAnalyticsSummary(db, options ?? {}));
  });

  ipcMain.handle('worklog:save', (event, rawReq: unknown) => {
    if (!isMainFrame(event)) throw new Error('未授权调用。');
    syncPendingDirMigration();
    return withRecordMutationDb(rawReq, upsertWorklogAtomic);
  });

  ipcMain.handle('worklog:delete', (event, rawReq: unknown) => {
    if (!isMainFrame(event)) throw new Error('未授权调用。');
    syncPendingDirMigration();
    return withRecordMutationDb(rawReq, deleteWorklogAtomic);
  });

  ipcMain.handle('note:save', (event, rawReq: unknown) => {
    if (!isMainFrame(event)) throw new Error('未授权调用。');
    syncPendingDirMigration();
    return withRecordMutationDb(rawReq, upsertNoteAtomic);
  });

  ipcMain.handle('note:delete', (event, rawReq: unknown) => {
    if (!isMainFrame(event)) throw new Error('未授权调用。');
    syncPendingDirMigration();
    return withRecordMutationDb(rawReq, deleteNoteAtomic);
  });

  ipcMain.handle('workspace:reset', (event, options?: unknown) => {
    if (!isMainFrame(event)) throw new Error('未授权调用。');
    syncPendingDirMigration();
    const opts = (options as { sampleMode?: boolean; emptyWorkspace?: Record<string, unknown> } | undefined) ?? {};
    const sampleMode = Boolean(opts.sampleMode);
    const dataDir = getEffectiveDataDir();
    if (!sampleMode) {
      const customCheck = validateConfiguredCustomDbDir(settings, getPmbookHomeDir());
      if (!customCheck.ok) {
        throw new Error(customCheck.error || '自定义数据库目录不可用，已阻止重置操作');
      }
    }
    const targetPath = getDbPath(dataDir, sampleMode);
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const currentBackupPath =
      !sampleMode && fs.existsSync(targetPath)
        ? path.join(dataDir, 'backups', `pmbook-before-reset-${stamp}.db`)
        : undefined;
    const resetRes = resetDatabaseContentsInPlace({
      targetDbPath: targetPath,
      currentBackupPath,
      emptyWorkspace: opts.emptyWorkspace,
    });
    if (!sampleMode && resetRes.backupPath && path.resolve(dataDir) !== path.resolve(getPmbookHomeDir())) {
      try {
        const homeBackupDir = path.join(getPmbookHomeDir(), 'backups');
        fs.mkdirSync(homeBackupDir, { recursive: true });
        fs.copyFileSync(resetRes.backupPath, path.join(homeBackupDir, path.basename(resetRes.backupPath)));
      } catch (copyErr) {
        console.warn('同步复制重置前备份到主目录失败（主备份已完整保留）:', copyErr);
      }
    }
    ensureActiveDb(sampleMode);
    return {
      ok: true,
      revision: resetRes.newRevision,
      workspaceUid: resetRes.workspaceUid,
      ...(resetRes.backupPath ? { backupPath: resetRes.backupPath } : {}),
    };
  });

  ipcMain.handle('workspace:export-backup', async (event) => {
    if (!isMainFrame(event) || !mainWindow) throw new Error('未授权调用。');
    syncPendingDirMigration();
    if (activeSampleMode === true) {
      throw new Error('当前处于示例隔离工作区，为保护正式数据请先切回正式工作区后再执行此操作。');
    }
    const customCheck = validateConfiguredCustomDbDir(settings, getPmbookHomeDir());
    if (!customCheck.ok) {
      throw new Error(customCheck.error || '自定义数据库目录不可用，已阻止导出空库');
    }
    const { db } = ensureActiveDb(false);
    const dateStr = new Date().toISOString().slice(0, 10);
    const result = await dialog.showSaveDialog(mainWindow, {
      title: '导出 PM Book SQLite 数据库备份',
      defaultPath: `pmbook-backup-${dateStr}.db`,
      filters: [{ name: 'SQLite Database', extensions: ['db', 'sqlite'] }],
    });
    if (result.canceled || !result.filePath) return null;
    exportDatabaseBackup(db, result.filePath);
    return { filePath: result.filePath, backups: listBackups(getEffectiveDataDir()) };
  });

  ipcMain.handle('workspace:list-backups', (event) => {
    if (!isMainFrame(event)) throw new Error('未授权调用。');
    syncPendingDirMigration();
    return listBackups(getEffectiveDataDir());
  });

  ipcMain.handle('workspace:migrate-db-dir', async (event) => {
    if (!isMainFrame(event) || !mainWindow) throw new Error('未授权调用。');
    if (activeSampleMode === true) {
      throw new Error('当前处于示例隔离工作区，为保护正式数据请先切回正式工作区后再执行此操作。');
    }
    const homeDir = getPmbookHomeDir();
    syncPendingDirMigration(homeDir);
    const customCheck = validateConfiguredCustomDbDir(settings, homeDir);
    if (!customCheck.ok) {
      throw new Error(customCheck.error || '当前自定义数据库目录不可用，请先恢复原目录后再迁移');
    }
    const result = await dialog.showOpenDialog(mainWindow, {
      title: '选择新的 SQLite 数据库存放目录',
      properties: ['openDirectory', 'createDirectory'],
    });
    if (result.canceled || result.filePaths.length === 0) return null;
    const newDir = path.resolve(result.filePaths[0]);
    if (newDir === getEffectiveDataDir()) {
      return { dbPath: getDbPath(newDir, false), migrated: false };
    }

    return withMigrationLock(homeDir, () => {
      syncPendingDirMigration(homeDir);
      if (activeSampleMode === true) {
        throw new Error('当前处于示例隔离工作区，为保护正式数据请先切回正式工作区后再执行此操作。');
      }
      const latestCheck = validateConfiguredCustomDbDir(settings, homeDir);
      if (!latestCheck.ok) {
        throw new Error(latestCheck.error || '当前自定义数据库目录不可用，请先恢复原目录后再迁移');
      }
      const oldDir = getEffectiveDataDir();
      if (newDir === oldDir) {
        return { dbPath: getDbPath(newDir, false), migrated: false };
      }
      const { db } = ensureActiveDb(false);
      const { newDbPath } = migrateActiveDatabaseToDirectory({
        activeProdDb: db,
        oldDir,
        newDir,
        homeDir,
        commitSettingsSwitch: () => {
          const nextSettings: Settings = { ...settings, dbDir: newDir };
          writeSettings(homeDir, nextSettings);
          settings = nextSettings;
        },
      });
      closeActiveDb();
      ensureActiveDb(false);
      return { dbPath: newDbPath, migrated: true };
    });
  });

  ipcMain.handle('workspace:import-db', async (event, explicitPath?: unknown, options?: unknown) => {
    if (!isMainFrame(event)) throw new Error('未授权调用。');
    if (activeSampleMode === true) {
      throw new Error('当前处于示例隔离工作区，为保护正式数据请先切回正式工作区后再执行此操作。');
    }
    syncPendingDirMigration();
    const allowRestoreMissingCustomDb = Boolean(
      (options as { allowRestoreMissingCustomDb?: boolean } | undefined)?.allowRestoreMissingCustomDb
    );
    let chosenPath = typeof explicitPath === 'string' && explicitPath.trim() ? explicitPath.trim() : '';
    if (!chosenPath) {
      if (!mainWindow) throw new Error('未授权调用。');
      const result = await dialog.showOpenDialog(mainWindow, {
        title: '选择要导入的 PM Book 数据库文件',
        properties: ['openFile'],
        filters: [{ name: 'SQLite Database', extensions: ['db', 'sqlite'] }],
      });
      if (result.canceled || result.filePaths.length === 0) return null;
      chosenPath = result.filePaths[0];
    }

    const homeDir = getPmbookHomeDir();
    closeActiveDb();
    const imported = importSpecificDatabaseToHome(chosenPath, {
      homeDir,
      allowRestoreMissingCustomDb,
    });
    settings = readSettings(homeDir);
    const { dbPath } = ensureActiveDb(false);
    return { ok: true, dbPath: imported.targetDbPath ?? dbPath };
  });

  // Real Local Filesystem Mapping & Relocation
  ipcMain.handle('fs:select-directory', async (event, defaultPath?: unknown) => {
    if (!isMainFrame(event) || !mainWindow) throw new Error('未授权调用。');
    let startDir = settings.projectBaseDir || undefined;
    if (typeof defaultPath === 'string' && defaultPath.trim()) {
      try {
        const candidate = path.resolve(defaultPath.trim());
        if (fs.existsSync(candidate) && fs.statSync(candidate).isDirectory()) {
          startDir = candidate;
        }
      } catch {
        // Ignore invalid defaultPath hints and keep settings.projectBaseDir
      }
    }
    const result = await dialog.showOpenDialog(mainWindow, {
      title: '选择项目本地根目录',
      ...(startDir ? { defaultPath: startDir } : {}),
      properties: ['openDirectory', 'createDirectory'],
    });
    if (result.canceled || result.filePaths.length === 0) return null;
    return result.filePaths[0];
  });

  ipcMain.handle('settings:set-project-base', (event, dir: unknown) => {
    if (!isMainFrame(event) || typeof dir !== 'string' || !dir.trim()) throw new Error('项目文件夹上级目录无效。');
    const projectBaseDir = fs.realpathSync(path.resolve(dir.trim()));
    if (!fs.statSync(projectBaseDir).isDirectory()) throw new Error('项目文件夹上级目录必须是现有文件夹。');
    const next: Settings = { ...settings, projectBaseDir };
    writeSettings(getPmbookHomeDir(), next);
    settings = next;
    return settings;
  });

  ipcMain.handle('fs:select-files', async (event) => {
    if (!isMainFrame(event) || !mainWindow) throw new Error('未授权调用。');
    const result = await dialog.showOpenDialog(mainWindow, {
      title: '选择本地文件（不复制，仅建立路径引用）',
      properties: ['openFile', 'multiSelections'],
    });
    if (result.canceled || result.filePaths.length === 0) return [];
    return result.filePaths.map((p) => {
      const stat = fs.statSync(p);
      const ext = path.extname(p).replace(/^\./, '').toLowerCase() || 'file';
      const kb = stat.size / 1024;
      const size = kb >= 1024 ? `${(kb / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(kb))} KB`;
      return {
        name: path.basename(p),
        ext,
        size,
        sizeBytes: stat.size,
        mtimeMs: Math.round(stat.mtimeMs),
        updatedAt: stat.mtime.toISOString().slice(0, 10),
        absolutePath: p,
        sha256Prefix: computeFileQuickHash(p),
      };
    });
  });

  ipcMain.handle('fs:scan-directory', (event, rootPath: unknown) => {
    if (!isMainFrame(event) || typeof rootPath !== 'string') throw new Error('非法路径参数。');
    const resolved = path.resolve(rootPath);
    if (!fs.existsSync(resolved) || !fs.statSync(resolved).isDirectory()) {
      throw new Error(`路径不是有效的本地目录：${rootPath}`);
    }
    return scanProjectDirectory(rootPath);
  });

  ipcMain.handle('fs:scan-directory-stats', (event, rootPath: unknown) => {
    if (!isMainFrame(event) || typeof rootPath !== 'string') throw new Error('非法路径参数。');
    const resolved = path.resolve(rootPath);
    if (!fs.existsSync(resolved) || !fs.statSync(resolved).isDirectory()) {
      throw new Error(`路径不是有效的本地目录：${rootPath}`);
    }
    return scanProjectDirectoryWithStats(rootPath);
  });

  ipcMain.handle('fs:list-subfolders', (event, rootPath: unknown) => {
    if (!isMainFrame(event) || typeof rootPath !== 'string') throw new Error('非法路径参数。');
    return listProjectSubfolders(rootPath);
  });

  ipcMain.handle('fs:list-subfolders-stats', (event, rootPath: unknown) => {
    if (!isMainFrame(event) || typeof rootPath !== 'string') throw new Error('非法路径参数。');
    const resolved = path.resolve(rootPath);
    if (!fs.existsSync(resolved) || !fs.statSync(resolved).isDirectory()) {
      throw new Error(`路径不是有效的本地目录：${rootPath}`);
    }
    return listProjectSubfoldersWithStats(rootPath);
  });

  ipcMain.handle('fs:batch-relocate', (event, newRootPath: unknown, trackedFiles: unknown) => {
    if (!isMainFrame(event) || typeof newRootPath !== 'string' || !Array.isArray(trackedFiles)) {
      throw new Error('非法重定位参数。');
    }
    return batchRelocateProjectFiles(newRootPath, trackedFiles as TrackedFileInput[]);
  });

  ipcMain.handle('fs:move-file', (event, oldAbsPath: unknown, newAbsPath: unknown, projectRootPath?: unknown) => {
    if (!isMainFrame(event) || typeof oldAbsPath !== 'string' || typeof newAbsPath !== 'string') {
      throw new Error('非法文件移动参数。');
    }
    return moveOrRenameDiskFile(
      oldAbsPath,
      newAbsPath,
      typeof projectRootPath === 'string' ? projectRootPath : undefined
    );
  });

  ipcMain.handle('fs:trash-file', async (event, targetPath: unknown) => {
    if (!isMainFrame(event) || typeof targetPath !== 'string') throw new Error('非法路径参数。');
    await shell.trashItem(targetPath);
    return { ok: true };
  });

  ipcMain.handle('fs:watch-project', (event, projectId: unknown, rootPath: unknown) => {
    if (!isMainFrame(event) || typeof projectId !== 'string' || typeof rootPath !== 'string') return;
    watchProjectDirectory(projectId, rootPath);
  });

  ipcMain.handle('fs:init-folders', (event, rootPath: unknown, customFolders?: unknown) => {
    if (!isMainFrame(event) || typeof rootPath !== 'string') throw new Error('非法路径参数。');
    const folders = Array.isArray(customFolders)
      ? customFolders.filter((f): f is string => typeof f === 'string')
      : undefined;
    return initProjectFolders(rootPath, folders);
  });

  ipcMain.handle('fs:ensure-project-subdir', (event, parentDir: unknown, folderName: unknown) => {
    if (!isMainFrame(event) || typeof parentDir !== 'string' || typeof folderName !== 'string') {
      throw new Error('非法子目录参数。');
    }
    return ensureProjectSubdir(parentDir, folderName);
  });

  ipcMain.handle('fs:check-paths', (event, paths: unknown) => {
    if (!isMainFrame(event) || !Array.isArray(paths)) throw new Error('非法路径参数。');
    return checkPathsExist(paths.filter((p): p is string => typeof p === 'string'));
  });

  ipcMain.handle('fs:open-path', async (event, targetPath: unknown) => {
    if (!isMainFrame(event) || typeof targetPath !== 'string') throw new Error('非法路径参数。');
    return shell.openPath(targetPath);
  });

  ipcMain.handle('fs:reveal-path', (event, targetPath: unknown) => {
    if (!isMainFrame(event) || typeof targetPath !== 'string') throw new Error('非法路径参数。');
    shell.showItemInFolder(targetPath);
  });

  ipcMain.handle(
    'fs:save-pasted-image',
    (event, projectRootPath: unknown, targetDirPath: unknown, dataUrl: unknown, suggestedName?: unknown) => {
      if (
        !isMainFrame(event) ||
        typeof projectRootPath !== 'string' ||
        typeof targetDirPath !== 'string' ||
        typeof dataUrl !== 'string'
      ) {
        throw new Error('非法截图保存参数。');
      }
      return savePastedImageToWorkDir(
        projectRootPath,
        targetDirPath,
        dataUrl,
        typeof suggestedName === 'string' ? suggestedName : undefined
      );
    }
  );

  ipcMain.handle(
    'fs:save-file-buffer',
    (event, projectRootPath: unknown, targetDirPath: unknown, fileName: unknown, bytes: unknown) => {
      const normalizedBytes =
        bytes instanceof Uint8Array
          ? bytes
          : bytes instanceof ArrayBuffer
            ? new Uint8Array(bytes)
            : null;
      if (
        !isMainFrame(event) ||
        typeof projectRootPath !== 'string' ||
        typeof targetDirPath !== 'string' ||
        typeof fileName !== 'string' ||
        !normalizedBytes
      ) {
        throw new Error('非法文件落盘参数。');
      }
      return saveDroppedFileBufferToWorkDir(projectRootPath, targetDirPath, fileName, normalizedBytes);
    }
  );

  ipcMain.handle('note-media:save', (event, request: SaveNoteMediaRequest) => {
    if (!isMainFrame(event) || !activeDb) throw new Error('当前工作区不可用，图片未保存。');
    return saveNoteMedia(activeDb, getPmbookHomeDir(), request);
  });

  ipcMain.handle('note-media:stage', (event, request: StageNoteMediaRequest) => {
    if (!isMainFrame(event) || !activeDb) throw new Error('当前工作区不可用，图片未暂存。');
    return stageNoteMedia(activeDb, getPmbookHomeDir(), request);
  });

  ipcMain.handle('note-media:commit-stage', (event, request: CommitStagedNoteMediaRequest) => {
    if (!isMainFrame(event) || !activeDb) throw new Error('当前工作区不可用，图片未保存。');
    return commitStagedNoteMedia(activeDb, getPmbookHomeDir(), request);
  });

  ipcMain.handle('note-media:cleanup-stage', (event, request: CleanupStagedNoteMediaRequest) => {
    if (!isMainFrame(event) || !activeDb) throw new Error('当前工作区不可用，图片暂存未清理。');
    return cleanupStagedNoteMedia(activeDb, getPmbookHomeDir(), request, activeSampleMode);
  });

  ipcMain.handle('note-media:relocate', (event, request: RelocateNoteMediaRequest) => {
    if (!isMainFrame(event) || !activeDb) throw new Error('当前工作区不可用，媒体未移动。');
    return relocateNoteMedia(activeDb, getPmbookHomeDir(), request);
  });

  ipcMain.handle('note-media:copy', (event, request: CopyNoteMediaRequest) => {
    if (!isMainFrame(event) || !activeDb) throw new Error('当前工作区不可用，图片未复制。');
    return copyNoteMedia(activeDb, getPmbookHomeDir(), request);
  });

  ipcMain.handle('note-media:prepare-project-move', (event, request: ProjectMediaMoveRequest) => {
    if (!isMainFrame(event) || !activeDb) throw new Error('当前工作区不可用，媒体未移动。');
    return prepareProjectNoteMediaMove(activeDb, request);
  });

  ipcMain.handle('note-media:finish-project-move', (event, token: unknown) => {
    if (!isMainFrame(event) || !activeDb || typeof token !== 'string') throw new Error('无效的媒体迁移请求。');
    return finishProjectNoteMediaMove(activeDb, token);
  });

  ipcMain.handle('note-media:cancel-project-move', (event, token: unknown) => {
    if (!isMainFrame(event) || !activeDb || typeof token !== 'string') throw new Error('无效的媒体迁移请求。');
    cancelProjectNoteMediaMove(activeDb, token);
  });

  ipcMain.handle(
    'fs:import-work-file',
    (event, projectRootPath: unknown, targetDirPath: unknown, sourceAbsPath: unknown, mode: unknown) => {
      if (
        !isMainFrame(event) ||
        typeof projectRootPath !== 'string' ||
        typeof targetDirPath !== 'string' ||
        typeof sourceAbsPath !== 'string' ||
        (mode !== 'copy' && mode !== 'reference')
      ) {
        throw new Error('非法工作文件导入参数。');
      }
      return importFileToWorkDir(projectRootPath, targetDirPath, sourceAbsPath, mode);
    }
  );

  ipcMain.handle(
    'fs:relocate-work-dir',
    (event, projectRootPath: unknown, oldDir: unknown, newRelDir: unknown, allowedOldRootPath?: unknown) => {
      if (
        !isMainFrame(event) ||
        typeof projectRootPath !== 'string' ||
        typeof oldDir !== 'string' ||
        typeof newRelDir !== 'string'
      ) {
        throw new Error('非法工作目录迁移参数。');
      }
      return relocateWorkSubdirectory(
        projectRootPath,
        oldDir,
        newRelDir,
        typeof allowedOldRootPath === 'string' ? allowedOldRootPath : undefined
      );
    }
  );

  ipcMain.handle('draft:load-all', (event) => {
    if (!isMainFrame(event)) throw new Error('未授权调用。');
    return loadAllDraftFilesWithMeta();
  });

  ipcMain.handle('draft:save', (event, draftKey: unknown, payload: unknown, updatedAtMs?: unknown) => {
    if (!isMainFrame(event) || typeof draftKey !== 'string' || !draftKey.trim()) {
      throw new Error('非法草稿保存参数。');
    }
    return saveDraftFile(
      draftKey,
      payload,
      getPmbookHomeDir(),
      typeof updatedAtMs === 'number' ? updatedAtMs : undefined
    );
  });

  ipcMain.handle('draft:clear', (event, draftKey: unknown, updatedAtMs?: unknown, expectedUpdatedAtMs?: unknown) => {
    if (!isMainFrame(event) || typeof draftKey !== 'string' || !draftKey.trim()) {
      throw new Error('非法草稿清理参数。');
    }
    return clearDraftFile(
      draftKey,
      getPmbookHomeDir(),
      typeof updatedAtMs === 'number' ? updatedAtMs : undefined,
      typeof expectedUpdatedAtMs === 'number' ? expectedUpdatedAtMs : undefined
    );
  });

  // App Version & GitHub Releases Update Check
  ipcMain.handle('app:get-version', (event) => {
    if (!isMainFrame(event)) throw new Error('未授权调用。');
    return app.getVersion();
  });

  ipcMain.handle('app:check-update', async (event, options?: unknown) => {
    if (!isMainFrame(event)) throw new Error('未授权调用。');
    const opts = (options as { includePrerelease?: boolean; token?: string } | undefined) ?? {};
    const token =
      typeof opts.token === 'string' && opts.token.trim()
        ? opts.token.trim()
        : (process.env.PMBOOK_GITHUB_TOKEN || '').trim();
    return checkForUpdates({
      currentVersion: app.getVersion(),
      includePrerelease: Boolean(opts.includePrerelease),
      token: token || undefined,
      platform: process.platform,
      arch: process.arch,
      repo: DEFAULT_UPDATE_REPO,
      fetchFn: (input, init) => net.fetch(String(input), init as RequestInit),
    });
  });

  ipcMain.handle('app:open-external', async (event, rawUrl: unknown) => {
    if (!isMainFrame(event) || typeof rawUrl !== 'string') throw new Error('非法链接参数。');
    if (!isAllowedReleaseUrl(rawUrl, DEFAULT_UPDATE_REPO)) {
      throw new Error('仅允许打开 PM Book 官方 GitHub Releases 链接（已拦截非官方路径或路径遍历）。');
    }
    await shell.openExternal(rawUrl.trim());
  });
}

const hasLock = app.requestSingleInstanceLock();
if (!hasLock) {
  console.error('未取得统一应用目录的单实例锁；PM Book 的开发版或正式版可能已在运行。');
  app.quit();
} else {
  if (devServerUrl && typeof process.send === 'function') {
    let restarting = false;
    // Ctrl+C reaches both processes in a terminal; let the launcher stop the app.
    process.on('SIGINT', () => { if (!process.connected) app.quit(); });
    process.once('disconnect', () => app.quit());
    process.on('message', (message: unknown) => {
      if (!message || typeof message !== 'object' || !('type' in message)) return;
      if (message.type === 'pmbook-dev-exit') {
        app.quit();
        return;
      }
      if (message.type !== 'pmbook-dev-restart' || restarting) return;
      restarting = true;
      void (async () => {
        const win = mainWindow;
        if (win && !win.isDestroyed()) {
          let timeout: ReturnType<typeof setTimeout> | undefined;
          try {
            const ready = await Promise.race([
              win.webContents.executeJavaScript(
                'typeof window.__pmbookPrepareDevRestart === "function" ? window.__pmbookPrepareDevRestart() : false'
              ),
              new Promise<boolean>((resolve) => { timeout = setTimeout(() => resolve(false), 10000); }),
            ]);
            if (ready !== true) throw new Error('界面未就绪或待保存的数据写入失败。');
          } catch (error) {
            if (!win.isDestroyed()) {
              void win.webContents.executeJavaScript('document.documentElement.inert = false').catch(() => {});
            }
            restarting = false;
            if (process.connected) process.send?.({ type: 'pmbook-dev-restart-cancelled' });
            console.error('未重启开发应用：', error);
            return;
          } finally {
            if (timeout) clearTimeout(timeout);
          }
        }
        app.quit();
      })();
    });
  }
  app.on('second-instance', () => {
    if (app.isReady() && !quitting) openWindow();
  });
  app.on('activate', () => {
    if (app.isReady() && !quitting) openWindow();
  });
  app.on('before-quit', () => {
    quitting = true;
    closeProjectWatchers();
    closeActiveDb();
  });
  app.on('window-all-closed', () => {
    if (!tray && process.platform !== 'darwin') app.quit();
  });

  void app
    .whenReady()
    .then(() => {
      if (homeSwitchError) dialog.showErrorBox('完整数据目录切换未完成', `${homeSwitchError}\n\n原数据未删除。`);
      const homeDir = getPmbookHomeDir();
      ensurePmbookHomeLayout(homeDir);
      try {
        reconcilePendingDirMigration(homeDir);
      } catch (reconcileErr) {
        console.error('恢复未完成的目录迁移失败:', reconcileErr);
      }
      settings = readSettings(homeDir);
      if (process.platform === 'darwin') {
        Menu.setApplicationMenu(
          Menu.buildFromTemplate([
            { label: appName, submenu: [{ role: 'about', label: `关于 ${appName}` }, { type: 'separator' }, { role: 'hide', label: `隐藏 ${appName}` }, { role: 'unhide', label: '显示全部' }, { type: 'separator' }, { role: 'quit', label: `退出 ${appName}` }] },
            { role: 'editMenu' },
            { role: 'windowMenu' },
          ])
        );
        applySetting('showDock', settings.showDock);
      } else {
        Menu.setApplicationMenu(null);
      }
      applySetting('showTray', settings.showTray);
      protocol.handle('pmbook-media', (request) => {
        try {
          const url = new URL(request.url);
          if (!activeDb) return new Response('Workspace unavailable', { status: 404 });
          if (url.hostname === 'asset') {
            const resolved = resolveNoteMedia(activeDb, getPmbookHomeDir(), url);
            return resolved ? net.fetch(pathToFileURL(resolved).href) : new Response('File not found', { status: 404 });
          }
          if (url.hostname !== 'local') return new Response('Invalid media host', { status: 400 });
          const rawPath = url.searchParams.get('path');
          if (!rawPath) return new Response('Missing path', { status: 400 });
          const resolved = path.resolve(rawPath);
          if (!isRegisteredExternalMedia(activeDb, resolved)) return new Response('Media not authorized', { status: 403 });
          if (!fs.existsSync(resolved) || !fs.statSync(resolved).isFile()) {
            return new Response('File not found', { status: 404 });
          }
          return net.fetch(pathToFileURL(resolved).href);
        } catch {
          return new Response('Invalid media request', { status: 400 });
        }
      });
      registerIpc();
      createWindow();
    })
    .catch((error) => {
      console.error('应用启动失败。', error);
      app.quit();
    });
}
