import { app, BrowserWindow, dialog, ipcMain, Menu, nativeImage, shell, Tray } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import {
  computeFileQuickHash,
  exportDatabaseBackup,
  getDbPath,
  listBackups,
  migrateLegacyJsonIfNeeded,
  openDatabase,
  readWorkspaceFromDb,
  runDailyBackupIfNeeded,
  writeWorkspaceToDb,
} from './db';
import {
  batchRelocateProjectFiles,
  checkPathsExist,
  initProjectFolders,
  moveOrRenameDiskFile,
  scanProjectDirectory,
  type TrackedFileInput,
} from './filesystem';
import { defaultSettings, isSettingForPlatform, readSettings, writeSettings, type SettingKey, type Settings } from './settings';

const appName = 'PM Book';
const rendererDirectory = path.join(__dirname, '..', 'dist');
const brandingDirectory = path.join(rendererDirectory, 'branding');
let mainWindow: BrowserWindow | undefined;
let tray: Tray | undefined;
let settings: Settings = { ...defaultSettings };
let quitting = false;

let activeDb: DatabaseSync | null = null;
let activeSampleMode = false;
let activeDbPath = '';
let lastOwnWriteMs = 0;
let dbWatcher: fs.FSWatcher | null = null;
let projectWatcher: fs.FSWatcher | null = null;
let watchedProjectPath = '';

app.setName(app.isPackaged ? appName : `${appName} Dev`);
if (typeof app.setAboutPanelOptions === 'function') {
  app.setAboutPanelOptions({ applicationName: appName, applicationVersion: app.getVersion() });
}
if (process.platform === 'win32') {
  app.setAppUserModelId(app.isPackaged ? 'com.pmbook.app' : 'com.pmbook.app.dev');
}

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
    } catch {}
    dbWatcher = null;
  }
  if (activeDb) {
    try {
      activeDb.close();
    } catch {}
    activeDb = null;
  }
}

function ensureActiveDb(sampleMode: boolean): { db: DatabaseSync; dbPath: string; migration: ReturnType<typeof migrateLegacyJsonIfNeeded> } {
  const dataDir = getEffectiveDataDir();
  const targetPath = getDbPath(dataDir, sampleMode);

  if (activeDb && activeDbPath === targetPath && activeSampleMode === sampleMode) {
    return { db: activeDb, dbPath: targetPath, migration: { migrated: false } };
  }

  closeActiveDb();
  const db = openDatabase(targetPath);
  let migration: ReturnType<typeof migrateLegacyJsonIfNeeded> = { migrated: false };
  if (!sampleMode) {
    migration = migrateLegacyJsonIfNeeded(dataDir, db);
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

  return { db, dbPath: targetPath, migration };
}

function watchProjectDirectory(projectId: string, rootPath: string): void {
  if (watchedProjectPath === rootPath && projectWatcher) return;
  if (projectWatcher) {
    try {
      projectWatcher.close();
    } catch {}
    projectWatcher = null;
  }
  watchedProjectPath = '';
  if (!rootPath || !fs.existsSync(rootPath)) return;

  try {
    let timer: ReturnType<typeof setTimeout> | null = null;
    projectWatcher = fs.watch(rootPath, { recursive: process.platform !== 'linux' }, () => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.send('fs:project-changed', { projectId, rootPath });
        }
      }, 600);
    });
    watchedProjectPath = rootPath;
  } catch {
    /* ignore unsupported recursive watch errors */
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

  void win.loadFile(path.join(rendererDirectory, 'index.html')).catch((error) => {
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
      } catch {}
      console.error('无法保存设置。', error);
      throw new Error('无法保存设置，请检查应用数据目录权限。');
    }
  });

  // SQLite Workspace Persistence & Isolated Sample Workspace
  ipcMain.handle('workspace:load', (event, options?: unknown) => {
    if (!isMainFrame(event)) throw new Error('未授权调用。');
    const sampleMode = Boolean((options as { sampleMode?: boolean } | undefined)?.sampleMode);
    const { db, dbPath, migration } = ensureActiveDb(sampleMode);
    const data = readWorkspaceFromDb(db);
    return {
      data,
      storagePath: dbPath,
      sampleMode,
      migration,
      backups: listBackups(getEffectiveDataDir()),
    };
  });

  ipcMain.handle('workspace:save', (event, data: unknown, options?: unknown) => {
    if (!isMainFrame(event)) throw new Error('未授权调用。');
    const sampleMode = Boolean((options as { sampleMode?: boolean } | undefined)?.sampleMode);
    const { db } = ensureActiveDb(sampleMode);
    lastOwnWriteMs = Date.now();
    writeWorkspaceToDb(db, data);
    return { ok: true, savedAt: new Date().toISOString() };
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
      } catch {}
    }
    closeActiveDb();
    for (const suffix of ['', '-wal', '-shm']) {
      try {
        if (fs.existsSync(targetPath + suffix)) fs.unlinkSync(targetPath + suffix);
      } catch {}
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
    if (!fs.existsSync(newDbPath)) {
      exportDatabaseBackup(db, newDbPath);
    }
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
    return scanProjectDirectory(rootPath);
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

  ipcMain.handle('fs:init-folders', (event, rootPath: unknown) => {
    if (!isMainFrame(event) || typeof rootPath !== 'string') throw new Error('非法路径参数。');
    return initProjectFolders(rootPath);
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
}

const hasLock = app.requestSingleInstanceLock();
if (!hasLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (app.isReady() && !quitting) openWindow();
  });
  app.on('activate', () => {
    if (app.isReady() && !quitting) openWindow();
  });
  app.on('before-quit', () => {
    quitting = true;
    if (projectWatcher) {
      try {
        projectWatcher.close();
      } catch {}
    }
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
      registerIpc();
      createWindow();
    })
    .catch((error) => {
      console.error('应用启动失败。', error);
      app.quit();
    });
}
