import { contextBridge, ipcRenderer, webUtils } from 'electron';
import type {
  AnalyticsQueryInput,
  BackupInfo,
  DeleteRecordRequest,
  DeleteWorkItemRequest,
  DeleteWorkItemResult,
  FtsSearchHit,
  FtsSearchInput,
  NoteSaveRequest,
  ProtectedWorkspaceConflict,
  RecordMutationResult,
  WorklogSaveRequest,
  WorkspaceAnalyticsSummary,
} from './db';
import type {
  BatchRelocateResult,
  ListSubfoldersResult,
  RelocateWorkDirResult,
  ScanDirectoryResult,
  ScannedDiskFile,
  TrackedFileInput,
} from './filesystem';
import type { SettingKey, Settings } from './settings';
import type { UpdateCheckResult } from './updater';
import type { CleanupStagedNoteMediaRequest, CommitStagedNoteMediaRequest, CopyNoteMediaRequest, ProjectMediaMoveRequest, RelocateNoteMediaRequest, SaveNoteMediaRequest, StageNoteMediaRequest } from './noteMedia';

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
    getHomeDir: (): Promise<string> => ipcRenderer.invoke('settings:get-home-dir'),
    switchHome: (mode: 'move' | 'use'): Promise<boolean> => ipcRenderer.invoke('settings:switch-home', mode),
    setSetting: (key: SettingKey, value: boolean): Promise<Settings> => ipcRenderer.invoke('settings:set', key, value),
    setProjectBaseDir: (dir: string): Promise<Settings> => ipcRenderer.invoke('settings:set-project-base', dir),
    loadWorkspace: (options?: { sampleMode?: boolean; background?: boolean }): Promise<{
      data: unknown | null;
      storagePath: string;
      sampleMode: boolean;
      backups: BackupInfo[];
      migrationError?: string;
    }> => ipcRenderer.invoke('workspace:load', options),
    saveWorkspace: (
      data: unknown,
      options?: {
        sampleMode?: boolean;
        background?: boolean;
        baseRevision?: number;
        baseSnapshot?: unknown;
        expectedWorkspaceUid?: string;
      }
    ): Promise<{
      ok: boolean;
      savedAt: string;
      error?: string;
      protectedConflicts?: ProtectedWorkspaceConflict[];
      revision?: number;
      workspaceUid?: string;
      merged?: boolean;
      conflicts?: Array<{ collection: string; id: string; field: string; cliValue?: unknown; desktopValue?: unknown }>;
      idRemaps?: Record<string, Record<string, string>>;
      data?: unknown;
    }> => ipcRenderer.invoke('workspace:save', data, options),
    deleteWorkItem: (request: DeleteWorkItemRequest): Promise<DeleteWorkItemResult> =>
      ipcRenderer.invoke('workspace:delete-item', request),
    resetWorkspace: (options?: {
      sampleMode?: boolean;
      emptyWorkspace?: unknown;
    }): Promise<{ ok: boolean; revision?: number; workspaceUid?: string }> =>
      ipcRenderer.invoke('workspace:reset', options),
    exportDatabaseBackup: (): Promise<{ filePath: string; backups: BackupInfo[] } | null> =>
      ipcRenderer.invoke('workspace:export-backup'),
    listBackups: (): Promise<BackupInfo[]> => ipcRenderer.invoke('workspace:list-backups'),
    migrateDbDir: (): Promise<{ dbPath: string; migrated: boolean } | null> =>
      ipcRenderer.invoke('workspace:migrate-db-dir'),
    importDatabase: (
      explicitPath?: string,
      options?: { allowRestoreMissingCustomDb?: boolean }
    ): Promise<{ ok: boolean; dbPath: string } | null> =>
      ipcRenderer.invoke('workspace:import-db', explicitPath, options),
    searchWorkspaceFts: (options: FtsSearchInput): Promise<FtsSearchHit[]> =>
      ipcRenderer.invoke('workspace:search-fts', options),
    getAnalyticsSummary: (options?: AnalyticsQueryInput): Promise<WorkspaceAnalyticsSummary> =>
      ipcRenderer.invoke('workspace:analytics-summary', options),
    saveWorklogRecord: (req: WorklogSaveRequest): Promise<RecordMutationResult> =>
      ipcRenderer.invoke('worklog:save', req),
    deleteWorklogRecord: (req: DeleteRecordRequest): Promise<RecordMutationResult> =>
      ipcRenderer.invoke('worklog:delete', req),
    saveNoteRecord: (req: NoteSaveRequest): Promise<RecordMutationResult> =>
      ipcRenderer.invoke('note:save', req),
    deleteNoteRecord: (req: DeleteRecordRequest): Promise<RecordMutationResult> =>
      ipcRenderer.invoke('note:delete', req),
    getPathForFile: (file: File): string => {
      try {
        return webUtils.getPathForFile(file) || '';
      } catch {
        return '';
      }
    },
    selectDirectory: (defaultPath?: string): Promise<string | null> =>
      ipcRenderer.invoke('fs:select-directory', defaultPath),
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
    ensureProjectSubdir: (parentDir: string, folderName: string): Promise<string> =>
      ipcRenderer.invoke('fs:ensure-project-subdir', parentDir, folderName),
    checkPathsExist: (paths: string[]): Promise<Record<string, boolean>> => ipcRenderer.invoke('fs:check-paths', paths),
    openLocalPath: (targetPath: string): Promise<string> => ipcRenderer.invoke('fs:open-path', targetPath),
    revealLocalPath: (targetPath: string): Promise<void> => ipcRenderer.invoke('fs:reveal-path', targetPath),
    savePastedImage: (
      projectRootPath: string,
      targetDirPath: string,
      dataUrl: string,
      suggestedName?: string
    ): Promise<ScannedDiskFile> =>
      ipcRenderer.invoke('fs:save-pasted-image', projectRootPath, targetDirPath, dataUrl, suggestedName),
    saveDroppedFileBuffer: (
      projectRootPath: string,
      targetDirPath: string,
      fileName: string,
      bytes: Uint8Array
    ): Promise<ScannedDiskFile> =>
      ipcRenderer.invoke('fs:save-file-buffer', projectRootPath, targetDirPath, fileName, bytes),
    saveNoteMedia: (request: SaveNoteMediaRequest): Promise<{ src: string; name: string }> =>
      ipcRenderer.invoke('note-media:save', request),
    stageNoteMedia: (request: StageNoteMediaRequest): Promise<{ stageId: string; fileName: string; sha256: string }> =>
      ipcRenderer.invoke('note-media:stage', request),
    commitStagedNoteMedia: (request: CommitStagedNoteMediaRequest): Promise<{ src: string; name: string }> =>
      ipcRenderer.invoke('note-media:commit-stage', request),
    cleanupStagedNoteMedia: (request: CleanupStagedNoteMediaRequest): Promise<{ removed: number; skipped: boolean }> =>
      ipcRenderer.invoke('note-media:cleanup-stage', request),
    relocateNoteMedia: (request: RelocateNoteMediaRequest): Promise<{ moved: number; cleanupWarnings: string[] }> =>
      ipcRenderer.invoke('note-media:relocate', request),
    copyNoteMedia: (request: CopyNoteMediaRequest): Promise<{ src: string; name: string }> =>
      ipcRenderer.invoke('note-media:copy', request),
    prepareProjectNoteMediaMove: (request: ProjectMediaMoveRequest): Promise<{ token: string; count: number }> =>
      ipcRenderer.invoke('note-media:prepare-project-move', request),
    finishProjectNoteMediaMove: (token: string): Promise<{ cleanupWarnings: string[] }> =>
      ipcRenderer.invoke('note-media:finish-project-move', token),
    cancelProjectNoteMediaMove: (token: string): Promise<void> =>
      ipcRenderer.invoke('note-media:cancel-project-move', token),
    importFileToWorkDir: (
      projectRootPath: string,
      targetDirPath: string,
      sourceAbsPath: string,
      mode: 'copy' | 'reference'
    ): Promise<ScannedDiskFile> =>
      ipcRenderer.invoke('fs:import-work-file', projectRootPath, targetDirPath, sourceAbsPath, mode),
    relocateWorkSubdirectory: (
      projectRootPath: string,
      oldDir: string,
      newRelDir: string
    ): Promise<RelocateWorkDirResult> =>
      ipcRenderer.invoke('fs:relocate-work-dir', projectRootPath, oldDir, newRelDir),
    loadAllDraftFiles: (): Promise<Record<string, unknown>> => ipcRenderer.invoke('draft:load-all'),
    saveDraftFile: (
      draftKey: string,
      payload: unknown,
      updatedAtMs?: number
    ): Promise<{ ok: boolean; filePath: string; skippedStale?: boolean }> =>
      ipcRenderer.invoke('draft:save', draftKey, payload, updatedAtMs),
    clearDraftFile: (draftKey: string, updatedAtMs?: number, expectedUpdatedAtMs?: number): Promise<{ ok: boolean; skippedStale?: boolean }> =>
      ipcRenderer.invoke('draft:clear', draftKey, updatedAtMs, expectedUpdatedAtMs),
    getAppVersion: (): Promise<string> => ipcRenderer.invoke('app:get-version'),
    checkForUpdates: (options?: { includePrerelease?: boolean; token?: string }): Promise<UpdateCheckResult> =>
      ipcRenderer.invoke('app:check-update', options),
    openExternalUrl: (url: string): Promise<void> => ipcRenderer.invoke('app:open-external', url),
    onExternalWorkspaceChange: (callback: (info: { dbPath: string; sampleMode: boolean; revision?: number; workspaceUid?: string }) => void): (() => void) => {
      const listener = (_e: Electron.IpcRendererEvent, info: { dbPath: string; sampleMode: boolean; revision?: number; workspaceUid?: string }): void =>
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
