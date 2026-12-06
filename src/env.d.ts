import type { BackupInfo } from '../electron/db';
import type {
  BatchRelocateResult,
  ListSubfoldersResult,
  ScanDirectoryResult,
  ScannedDiskFile,
  TrackedFileInput,
} from '../electron/filesystem';
import type { SelectedDiskFile } from '../electron/preload';
import type { SettingKey, Settings } from '../electron/settings';
import type { UpdateCheckResult } from '../electron/updater';

export {};

declare global {
  interface Window {
    __pmbookPrepareDevRestart?: () => Promise<boolean>;
    desktop?: {
      platform: NodeJS.Platform;
      getSettings(): Promise<Settings>;
      setSetting(key: SettingKey, value: boolean): Promise<Settings>;
      loadWorkspace(options?: { sampleMode?: boolean }): Promise<{
        data: unknown | null;
        storagePath: string;
        sampleMode: boolean;
        backups: BackupInfo[];
      }>;
      saveWorkspace(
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
      }>;
      resetWorkspace(options?: { sampleMode?: boolean }): Promise<{ ok: boolean }>;
      exportDatabaseBackup(): Promise<{ filePath: string; backups: BackupInfo[] } | null>;
      listBackups(): Promise<BackupInfo[]>;
      migrateDbDir(): Promise<{ dbPath: string; migrated: boolean } | null>;
      selectDirectory(): Promise<string | null>;
      selectFiles(): Promise<SelectedDiskFile[]>;
      scanDirectory(rootPath: string): Promise<ScannedDiskFile[]>;
      scanDirectoryWithStats?(rootPath: string): Promise<ScanDirectoryResult>;
      listSubfolders(rootPath: string): Promise<string[]>;
      listSubfoldersWithStats?(rootPath: string): Promise<ListSubfoldersResult>;
      batchRelocate(newRootPath: string, trackedFiles: TrackedFileInput[]): Promise<BatchRelocateResult>;
      moveDiskFile(
        oldAbsPath: string,
        newAbsPath: string,
        projectRootPath?: string
      ): Promise<{ absolutePath: string; relativePath: string; folder: string; name: string }>;
      trashDiskFile(targetPath: string): Promise<{ ok: boolean }>;
      watchProjectDir(projectId: string, rootPath: string): Promise<void>;
      initProjectFolders(rootPath: string, customFolders?: string[]): Promise<{ created: string[] }>;
      checkPathsExist(paths: string[]): Promise<Record<string, boolean>>;
      openLocalPath(targetPath: string): Promise<string>;
      revealLocalPath(targetPath: string): Promise<void>;
      getAppVersion(): Promise<string>;
      checkForUpdates(options?: { includePrerelease?: boolean; token?: string }): Promise<UpdateCheckResult>;
      openExternalUrl(url: string): Promise<void>;
      onExternalWorkspaceChange(callback: (info: { dbPath: string; sampleMode: boolean }) => void): () => void;
      onProjectDirChanged(callback: (info: { projectId: string; rootPath: string }) => void): () => void;
    };
  }
}
