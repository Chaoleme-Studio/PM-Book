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
} from '../electron/db';
import type {
  BatchRelocateResult,
  ListSubfoldersResult,
  RelocateWorkDirResult,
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
      getHomeDir(): Promise<string>;
      switchHome(mode: 'move' | 'use'): Promise<boolean>;
      setSetting(key: SettingKey, value: boolean): Promise<Settings>;
      setProjectBaseDir(dir: string): Promise<Settings>;
      loadWorkspace(options?: { sampleMode?: boolean; background?: boolean }): Promise<{
        data: unknown | null;
        storagePath: string;
        sampleMode: boolean;
        backups: BackupInfo[];
        migrationError?: string;
      }>;
      saveWorkspace(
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
      }>;
      deleteWorkItem(request: DeleteWorkItemRequest): Promise<DeleteWorkItemResult>;
      resetWorkspace(options?: {
        sampleMode?: boolean;
        emptyWorkspace?: unknown;
      }): Promise<{ ok: boolean; revision?: number; workspaceUid?: string }>;
      exportDatabaseBackup(): Promise<{ filePath: string; backups: BackupInfo[] } | null>;
      listBackups(): Promise<BackupInfo[]>;
      migrateDbDir(): Promise<{ dbPath: string; migrated: boolean } | null>;
      importDatabase(
        explicitPath?: string,
        options?: { allowRestoreMissingCustomDb?: boolean }
      ): Promise<{ ok: boolean; dbPath: string } | null>;
      searchWorkspaceFts(options: FtsSearchInput): Promise<FtsSearchHit[]>;
      getAnalyticsSummary(options?: AnalyticsQueryInput): Promise<WorkspaceAnalyticsSummary>;
      saveWorklogRecord(req: WorklogSaveRequest): Promise<RecordMutationResult>;
      deleteWorklogRecord(req: DeleteRecordRequest): Promise<RecordMutationResult>;
      saveNoteRecord(req: NoteSaveRequest): Promise<RecordMutationResult>;
      deleteNoteRecord(req: DeleteRecordRequest): Promise<RecordMutationResult>;
      getPathForFile(file: File): string;
      selectDirectory(defaultPath?: string): Promise<string | null>;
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
      ensureProjectSubdir?(parentDir: string, folderName: string): Promise<string>;
      checkPathsExist(paths: string[]): Promise<Record<string, boolean>>;
      openLocalPath(targetPath: string): Promise<string>;
      revealLocalPath(targetPath: string): Promise<void>;
      savePastedImage(
        projectRootPath: string,
        targetDirPath: string,
        dataUrl: string,
        suggestedName?: string
      ): Promise<ScannedDiskFile>;
      saveDroppedFileBuffer(
        projectRootPath: string,
        targetDirPath: string,
        fileName: string,
        bytes: Uint8Array
      ): Promise<ScannedDiskFile>;
      saveNoteMedia(request: {
        workspaceUid: string; expectedRevision: number; kind: 'note' | 'report'; ownerId: string; projectId: string; fileName: string; bytes: Uint8Array;
      }): Promise<{ src: string; name: string }>;
      stageNoteMedia(request: { workspaceUid: string; fileName: string; bytes: Uint8Array }): Promise<{ stageId: string; fileName: string; sha256: string }>;
      commitStagedNoteMedia(request: {
        workspaceUid: string; expectedRevision: number; kind: 'note' | 'report'; ownerId: string;
        projectId: string; stageId: string; fileName: string;
      }): Promise<{ src: string; name: string }>;
      cleanupStagedNoteMedia(request: {
        workspaceUid: string; expectedRevision: number; kind: 'note' | 'report'; ownerId: string; stageIds: string[]; clearedAtMs: number;
      }): Promise<{ removed: number; skipped: boolean }>;
      relocateNoteMedia(request: {
        workspaceUid: string; expectedRevision: number; kind: 'note' | 'report'; ownerId: string; projectId: string;
      }): Promise<{ moved: number; cleanupWarnings: string[] }>;
      copyNoteMedia(request: {
        workspaceUid: string; expectedRevision: number; kind: 'note' | 'report'; ownerId: string; projectId: string; source: string;
      }): Promise<{ src: string; name: string }>;
      prepareProjectNoteMediaMove(request: {
        workspaceUid: string; expectedRevision: number; projectId: string; oldRootPath: string; newRootPath: string;
      }): Promise<{ token: string; count: number }>;
      finishProjectNoteMediaMove(token: string): Promise<{ cleanupWarnings: string[] }>;
      cancelProjectNoteMediaMove(token: string): Promise<void>;
      importFileToWorkDir(
        projectRootPath: string,
        targetDirPath: string,
        sourceAbsPath: string,
        mode: 'copy' | 'reference'
      ): Promise<ScannedDiskFile>;
      relocateWorkSubdirectory(
        projectRootPath: string,
        oldDir: string,
        newRelDir: string
      ): Promise<RelocateWorkDirResult>;
      loadAllDraftFiles(): Promise<Record<string, unknown>>;
      saveDraftFile(
        draftKey: string,
        payload: unknown,
        updatedAtMs?: number
      ): Promise<{ ok: boolean; filePath: string; skippedStale?: boolean }>;
      clearDraftFile(draftKey: string, updatedAtMs?: number, expectedUpdatedAtMs?: number): Promise<{ ok: boolean; skippedStale?: boolean }>;
      getAppVersion(): Promise<string>;
      checkForUpdates(options?: { includePrerelease?: boolean; token?: string }): Promise<UpdateCheckResult>;
      openExternalUrl(url: string): Promise<void>;
      onExternalWorkspaceChange(callback: (info: { dbPath: string; sampleMode: boolean; revision?: number; workspaceUid?: string }) => void): () => void;
      onProjectDirChanged(callback: (info: { projectId: string; rootPath: string }) => void): () => void;
    };
  }
}
