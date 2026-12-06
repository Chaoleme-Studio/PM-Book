import { app, BrowserWindow, dialog, ipcMain, Menu, nativeImage, net, protocol, shell, Tray } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import type { DatabaseSync } from 'node:sqlite';
import {
  computeFileQuickHash,
  exportDatabaseBackup,
  getDbPath,
  listBackups,
  openDatabase,
  readWorkspaceFromDb,
  runDailyBackupIfNeeded,
  saveWorkspaceSafe,
} from './db';
import {
  batchRelocateProjectFiles,
  checkPathsExist,
  initProjectFolders,
  listProjectSubfolders,
  listProjectSubfoldersWithStats,
  moveOrRenameDiskFile,
  scanProjectDirectory,
  scanProjectDirectoryWithStats,
  type TrackedFileInput,
} from './filesystem';
import { defaultSettings, isSettingForPlatform, readSettings, writeSettings, type SettingKey, type Settings } from './settings';
import { checkForUpdates, DEFAULT_UPDATE_REPO, isAllowedReleaseUrl } from './updater';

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
let lastOwnWriteMs = 0;
let dbWatcher: fs.FSWatcher | null = null;

app.setName(isDevelopment ? `${appName} Dev` : appName);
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
  return app.getPath('userData');
}

function closeActiveDb(): void {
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
    let debounceTimer: ReturnType<typeof setTimeout> | null = null;
    dbWatcher = fs.watch(path.dirname(targetPath), (_eventType, filename) => {
      if (!filename || !filename.startsWith(path.basename(targetPath))) return;
      if (Date.now() - lastOwnWriteMs < 800) return;
      if (debounceTimer) clearTimeout(debounceTimer);
      debounceTimer = setTimeout(() => {
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.send('workspace:external-change', { dbPath: targetPath, sampleMode });
        }
      }, 350);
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
  const appIconPath = path.join(brandingDirectory, 'app.png');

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

function registerIpc(): void {
  // Platform & System Integration Settings
  ipcMain.handle('settings:get', (event) => {
    if (!isMainFrame(event)) throw new Error('未授权调用。');
    return settings;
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
      writeSettings(app.getPath('userData'), next);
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
    const sampleMode = Boolean((options as { sampleMode?: boolean } | undefined)?.sampleMode);
    const { db, dbPath } = ensureActiveDb(sampleMode);
    const data = readWorkspaceFromDb(db);
    return {
      data,
      storagePath: dbPath,
      sampleMode,
      backups: listBackups(getEffectiveDataDir()),
    };
  });

  ipcMain.handle('workspace:save', (event, data: unknown, options?: unknown) => {
    if (!isMainFrame(event)) throw new Error('未授权调用。');
    const opts = (options as { sampleMode?: boolean; baseRevision?: number; baseSnapshot?: unknown } | undefined) ?? {};
    const sampleMode = Boolean(opts.sampleMode);
    const { db } = ensureActiveDb(sampleMode);
    lastOwnWriteMs = Date.now();
    const res = saveWorkspaceSafe(db, data, {
      baseRevision: typeof opts.baseRevision === 'number' ? opts.baseRevision : undefined,
      baseSnapshot: opts.baseSnapshot,
    });
    return {
      ok: true,
      savedAt: new Date().toISOString(),
      revision: res.revision,
      merged: res.merged,
      conflicts: res.conflicts,
      ...(res.idRemaps ? { idRemaps: res.idRemaps } : {}),
      data: res.data,
    };
  });

  ipcMain.handle('workspace:reset', (event, options?: unknown) => {
    if (!isMainFrame(event)) throw new Error('未授权调用。');
    const sampleMode = Boolean((options as { sampleMode?: boolean } | undefined)?.sampleMode);
    const dataDir = getEffectiveDataDir();
    const targetPath = getDbPath(dataDir, sampleMode);
    if (!sampleMode && activeDb) {
      // Safety backup before resetting real workspace
      try {
        const stamp = new Date().toISOString().replace(/[:.]/g, '-');
        exportDatabaseBackup(activeDb, path.join(dataDir, 'backups', `pmbook-before-reset-${stamp}.db`));
      } catch (backupErr) {
        console.warn('重置工作区前的安全备份失败:', backupErr);
      }
    }
    closeActiveDb();
    for (const suffix of ['', '-wal', '-shm']) {
      try {
        if (fs.existsSync(targetPath + suffix)) fs.unlinkSync(targetPath + suffix);
      } catch {
        // Ignore missing or already-removed WAL/SHM sidecar files
      }
    }
    ensureActiveDb(sampleMode);
    return { ok: true };
  });

  ipcMain.handle('workspace:export-backup', async (event) => {
    if (!isMainFrame(event) || !mainWindow) throw new Error('未授权调用。');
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
    return listBackups(getEffectiveDataDir());
  });

  ipcMain.handle('workspace:migrate-db-dir', async (event) => {
    if (!isMainFrame(event) || !mainWindow) throw new Error('未授权调用。');
    const result = await dialog.showOpenDialog(mainWindow, {
      title: '选择新的 SQLite 数据库存放目录',
      properties: ['openDirectory', 'createDirectory'],
    });
    if (result.canceled || result.filePaths.length === 0) return null;
    const newDir = path.resolve(result.filePaths[0]);
    const oldDir = getEffectiveDataDir();
    if (newDir === oldDir) return { dbPath: getDbPath(newDir, false), migrated: false };

    const { db } = ensureActiveDb(false);
    const newDbPath = getDbPath(newDir, false);
    if (fs.existsSync(newDbPath)) {
      throw new Error('目标目录已存在 pmbook.db 数据库文件。为防止覆盖已有数据，已取消迁移；请选择空目录或先移走目标目录中的旧库。');
    }
    exportDatabaseBackup(db, newDbPath);
    closeActiveDb();
    const nextSettings: Settings = { ...settings, dbDir: newDir };
    writeSettings(app.getPath('userData'), nextSettings);
    settings = nextSettings;
    ensureActiveDb(false);
    return { dbPath: newDbPath, migrated: true };
  });

  // Real Local Filesystem Mapping & Relocation
  ipcMain.handle('fs:select-directory', async (event) => {
    if (!isMainFrame(event) || !mainWindow) throw new Error('未授权调用。');
    const result = await dialog.showOpenDialog(mainWindow, {
      title: '选择项目本地根目录',
      properties: ['openDirectory', 'createDirectory'],
    });
    if (result.canceled || result.filePaths.length === 0) return null;
    return result.filePaths[0];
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
        : (process.env.PMBOOK_GITHUB_TOKEN || process.env.GITHUB_TOKEN || '').trim();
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
      settings = readSettings(app.getPath('userData'));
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
          const rawPath = url.searchParams.get('path');
          if (!rawPath) return new Response('Missing path', { status: 400 });
          const resolved = path.resolve(rawPath);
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
