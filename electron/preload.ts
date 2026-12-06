import { contextBridge, ipcRenderer } from 'electron';
import type { BackupInfo } from './db';
import type {
  BatchRelocateResult,
  ListSubfoldersResult,
  ScanDirectoryResult,
  ScannedDiskFile,
  TrackedFileInput,
} from './filesystem';
import type { SettingKey, Settings } from './settings';
import type { UpdateCheckResult } from './updater';

export interface SelectedDiskFile {
  name: string;
  ext: string;
  size: string;
  sizeBytes: number;
  mtimeMs: number;
  updatedAt: string;
  absolutePath: string;
  sha256Prefix: string;
}

if (process.isMainFrame) {
  contextBridge.exposeInMainWorld('desktop', {
    platform: process.platform,
    getSettings: (): Promise<Settings> => ipcRenderer.invoke('settings:get'),
    setSetting: (key: SettingKey, value: boolean): Promise<Settings> => ipcRenderer.invoke('settings:set', key, value),
    loadWorkspace: (options?: { sampleMode?: boolean }): Promise<{
      data: unknown | null;
      storagePath: string;
      sampleMode: boolean;
      backups: BackupInfo[];
    }> => ipcRenderer.invoke('workspace:load', options),
    saveWorkspace: (
      data: unknown,
      options?: { sampleMode?: boolean; baseRevision?: number; baseSnapshot?: unknown }
    ): Promise<{
      ok: boolean;
      savedAt: string;
      revision?: number;
      merged?: boolean;
      conflicts?: Array<{ collection: string; id: string; field: string; cliValue?: unknown; desktopValue?: unknown }>;
      idRemaps?: Record<string, Record<string, string>>;
      data?: unknown;
    }> => ipcRenderer.invoke('workspace:save', data, options),
    resetWorkspace: (options?: { sampleMode?: boolean }): Promise<{ ok: boolean }> =>
      ipcRenderer.invoke('workspace:reset', options),
    exportDatabaseBackup: (): Promise<{ filePath: string; backups: BackupInfo[] } | null> =>
      ipcRenderer.invoke('workspace:export-backup'),
    listBackups: (): Promise<BackupInfo[]> => ipcRenderer.invoke('workspace:list-backups'),
    migrateDbDir: (): Promise<{ dbPath: string; migrated: boolean } | null> =>
      ipcRenderer.invoke('workspace:migrate-db-dir'),
    selectDirectory: (): Promise<string | null> => ipcRenderer.invoke('fs:select-directory'),
    selectFiles: (): Promise<SelectedDiskFile[]> => ipcRenderer.invoke('fs:select-files'),
    scanDirectory: (rootPath: string): Promise<ScannedDiskFile[]> => ipcRenderer.invoke('fs:scan-directory', rootPath),
    scanDirectoryWithStats: (rootPath: string): Promise<ScanDirectoryResult> =>
      ipcRenderer.invoke('fs:scan-directory-stats', rootPath),
    listSubfolders: (rootPath: string): Promise<string[]> => ipcRenderer.invoke('fs:list-subfolders', rootPath),
    listSubfoldersWithStats: (rootPath: string): Promise<ListSubfoldersResult> =>
      ipcRenderer.invoke('fs:list-subfolders-stats', rootPath),
    batchRelocate: (newRootPath: string, trackedFiles: TrackedFileInput[]): Promise<BatchRelocateResult> =>
      ipcRenderer.invoke('fs:batch-relocate', newRootPath, trackedFiles),
    moveDiskFile: (
      oldAbsPath: string,
      newAbsPath: string,
      projectRootPath?: string
    ): Promise<{ absolutePath: string; relativePath: string; folder: string; name: string }> =>
      ipcRenderer.invoke('fs:move-file', oldAbsPath, newAbsPath, projectRootPath),
    trashDiskFile: (targetPath: string): Promise<{ ok: boolean }> => ipcRenderer.invoke('fs:trash-file', targetPath),
    watchProjectDir: (projectId: string, rootPath: string): Promise<void> =>
      ipcRenderer.invoke('fs:watch-project', projectId, rootPath),
    initProjectFolders: (rootPath: string, customFolders?: string[]): Promise<{ created: string[] }> =>
      ipcRenderer.invoke('fs:init-folders', rootPath, customFolders),
    checkPathsExist: (paths: string[]): Promise<Record<string, boolean>> => ipcRenderer.invoke('fs:check-paths', paths),
    openLocalPath: (targetPath: string): Promise<string> => ipcRenderer.invoke('fs:open-path', targetPath),
    revealLocalPath: (targetPath: string): Promise<void> => ipcRenderer.invoke('fs:reveal-path', targetPath),
    getAppVersion: (): Promise<string> => ipcRenderer.invoke('app:get-version'),
    checkForUpdates: (options?: { includePrerelease?: boolean; token?: string }): Promise<UpdateCheckResult> =>
      ipcRenderer.invoke('app:check-update', options),
    openExternalUrl: (url: string): Promise<void> => ipcRenderer.invoke('app:open-external', url),
    onExternalWorkspaceChange: (callback: (info: { dbPath: string; sampleMode: boolean }) => void): (() => void) => {
      const listener = (_e: Electron.IpcRendererEvent, info: { dbPath: string; sampleMode: boolean }): void =>
        callback(info);
      ipcRenderer.on('workspace:external-change', listener);
      return () => ipcRenderer.removeListener('workspace:external-change', listener);
    },
    onProjectDirChanged: (callback: (info: { projectId: string; rootPath: string }) => void): (() => void) => {
      const listener = (_e: Electron.IpcRendererEvent, info: { projectId: string; rootPath: string }): void =>
        callback(info);
      ipcRenderer.on('fs:project-changed', listener);
      return () => ipcRenderer.removeListener('fs:project-changed', listener);
    },
  });
}
