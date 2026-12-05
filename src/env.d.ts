import type { BackupInfo, MigrationReport } from '../electron/db';
import type { BatchRelocateResult, ScannedDiskFile, TrackedFileInput } from '../electron/filesystem';
import type { SelectedDiskFile } from '../electron/preload';
import type { SettingKey, Settings } from '../electron/settings';

export {};

declare global {
  interface Window {
    desktop?: {
      platform: NodeJS.Platform;
      getSettings(): Promise<Settings>;
      setSetting(key: SettingKey, value: boolean): Promise<Settings>;
      loadWorkspace(options?: { sampleMode?: boolean }): Promise<{
        data: unknown | null;
        storagePath: string;
        sampleMode: boolean;
        migration: MigrationReport;
        backups: BackupInfo[];
      }>;
      saveWorkspace(data: unknown, options?: { sampleMode?: boolean }): Promise<{ ok: boolean; savedAt: string }>;
      resetWorkspace(options?: { sampleMode?: boolean }): Promise<{ ok: boolean }>;
      exportDatabaseBackup(): Promise<{ filePath: string; backups: BackupInfo[] } | null>;
      listBackups(): Promise<BackupInfo[]>;
      migrateDbDir(): Promise<{ dbPath: string; migrated: boolean } | null>;
      selectDirectory(): Promise<string | null>;
      selectFiles(): Promise<SelectedDiskFile[]>;
      scanDirectory(rootPath: string): Promise<ScannedDiskFile[]>;
      batchRelocate(newRootPath: string, trackedFiles: TrackedFileInput[]): Promise<BatchRelocateResult>;
      moveDiskFile(
        oldAbsPath: string,
        newAbsPath: string,
        projectRootPath?: string
      ): Promise<{ absolutePath: string; relativePath: string; folder: string; name: string }>;
      trashDiskFile(targetPath: string): Promise<{ ok: boolean }>;
      watchProjectDir(projectId: string, rootPath: string): Promise<void>;
      initProjectFolders(rootPath: string): Promise<{ created: string[] }>;
      checkPathsExist(paths: string[]): Promise<Record<string, boolean>>;
      openLocalPath(targetPath: string): Promise<string>;
      revealLocalPath(targetPath: string): Promise<void>;
      onExternalWorkspaceChange(callback: (info: { dbPath: string; sampleMode: boolean }) => void): () => void;
      onProjectDirChanged(callback: (info: { projectId: string; rootPath: string }) => void): () => void;
    };
  }
}
