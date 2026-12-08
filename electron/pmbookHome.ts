import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  DB_FILENAME,
  SAMPLE_DB_FILENAME,
  DIR_MIGRATION_JOURNAL_FILENAME,
  activateMigrationTarget,
  exportDatabaseBackup,
  generateWorkspaceUid,
  readWorkspaceFromDb,
  replaceDatabaseContentsInPlace,
  type DirMigrationJournal,
} from './db';
import {
  CONFIG_FILENAME,
  defaultSettings,
  LEGACY_SETTINGS_FILENAME,
  readSettings,
  writeSettings,
  type Settings,
} from './settings';

const HOME_SUBDIRS = ['backups', 'drafts', 'cache', 'logs'] as const;

export interface LegacyMigrationResult {
  migrated: boolean;
  sourceDbPath?: string;
  targetDbPath?: string;
  backupPath?: string;
  legacyCustomDbDir?: string;
  reason?: string;
  blocked?: boolean;
  error?: string;
  candidates?: string[];
}

function normalizePathKey(p: string): string {
  const resolved = path.resolve(p);
  let cursor = resolved;
  const trailing: string[] = [];
  while (!fs.existsSync(cursor)) {
    const parent = path.dirname(cursor);
    if (parent === cursor) break;
    trailing.unshift(path.basename(cursor));
    cursor = parent;
  }
  let baseReal = cursor;
  try {
    if (fs.existsSync(cursor)) baseReal = fs.realpathSync(cursor);
  } catch {
    // Fall back to lexical path when realpath cannot be resolved
  }
  const combined = trailing.length > 0 ? path.join(baseReal, ...trailing) : baseReal;
  return process.platform === 'darwin' || process.platform === 'win32' ? combined.toLowerCase() : combined;
}

export function getPmbookHomeDir(): string {
  const override = process.env.PMBOOK_HOME;
  if (typeof override === 'string' && override.trim()) {
    return path.resolve(override.trim());
  }
  return path.join(os.homedir(), '.pmbook');
}

export function ensurePmbookHomeLayout(homeDir = getPmbookHomeDir()): string {
  const resolvedHome = path.resolve(homeDir);
  const existed = fs.existsSync(resolvedHome);
  fs.mkdirSync(resolvedHome, { recursive: true });
  for (const sub of HOME_SUBDIRS) {
    fs.mkdirSync(path.join(resolvedHome, sub), { recursive: true });
  }
  if (process.platform === 'win32' && !existed) {
    try {
      execFileSync('attrib', ['+h', resolvedHome], { windowsHide: true });
    } catch {
      // Best-effort hidden attribute on Windows; never block startup
    }
  }
  return resolvedHome;
}

function getDefaultLegacyParentDir(): string {
  if (process.platform === 'darwin') {
    return path.join(os.homedir(), 'Library', 'Application Support');
  }
  if (process.platform === 'win32') {
    return process.env.APPDATA && process.env.APPDATA.trim()
      ? path.resolve(process.env.APPDATA.trim())
      : path.join(os.homedir(), 'AppData', 'Roaming');
  }
  return process.env.XDG_CONFIG_HOME && process.env.XDG_CONFIG_HOME.trim()
    ? path.resolve(process.env.XDG_CONFIG_HOME.trim())
    : path.join(os.homedir(), '.config');
}

function discoverDefaultLegacyDirs(): string[] {
  const parentDir = getDefaultLegacyParentDir();
  const candidates = [path.join(parentDir, 'PM Book'), path.join(parentDir, 'PM Book Dev')];
  const seen = new Set(candidates.map((c) => normalizePathKey(c)));
  try {
    if (fs.existsSync(parentDir) && fs.statSync(parentDir).isDirectory()) {
      for (const entry of fs.readdirSync(parentDir, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue;
        if (entry.name.startsWith('PM Book')) {
          const full = path.join(parentDir, entry.name);
          const key = normalizePathKey(full);
          if (!seen.has(key)) {
            seen.add(key);
            candidates.push(full);
          }
        }
      }
    }
  } catch {
    // Ignore unreadable parent directory
  }
  return candidates;
}

interface LegacyDbCandidate {
  dbPath: string;
  settingsDir: string;
  customDbDir: string;
  mtimeMs: number;
}

function getEffectiveDbMtimeMs(dbPath: string): number {
  let maxMtime = 0;
  try {
    maxMtime = Math.max(maxMtime, fs.statSync(dbPath).mtimeMs);
  } catch {
    return 0;
  }
  const walPath = `${dbPath}-wal`;
  try {
    if (fs.existsSync(walPath)) {
      maxMtime = Math.max(maxMtime, fs.statSync(walPath).mtimeMs);
    }
  } catch {
    // Ignore unreadable WAL stat
  }
  return maxMtime;
}

function readLegacyCustomDbDir(dir: string): string {
  for (const filename of [LEGACY_SETTINGS_FILENAME, CONFIG_FILENAME]) {
    const filePath = path.join(dir, filename);
    if (!fs.existsSync(filePath)) continue;
    try {
      const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8')) as { dbDir?: unknown };
      if (typeof parsed?.dbDir === 'string' && parsed.dbDir.trim()) {
        return path.resolve(parsed.dbDir.trim());
      }
    } catch {
      // Ignore malformed legacy settings
    }
  }
  return '';
}

function writeMigratedConfig(
  homeDir: string,
  migratedSettings: Settings,
  sourceDbPath: string,
  options?: { preserveDbDir?: boolean }
): void {
  const configPath = path.join(homeDir, CONFIG_FILENAME);
  let existing: Record<string, unknown> = {};
  try {
    if (fs.existsSync(configPath)) {
      const parsed = JSON.parse(fs.readFileSync(configPath, 'utf8')) as unknown;
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        existing = parsed as Record<string, unknown>;
      }
    }
  } catch {
    // Ignore malformed existing config when overwriting
  }
  const payload = {
    ...existing,
    showDock: migratedSettings.showDock,
    showTray: migratedSettings.showTray,
    showTaskbar: migratedSettings.showTaskbar,
    closeToTray: migratedSettings.closeToTray,
    dbDir: options?.preserveDbDir ? migratedSettings.dbDir || '' : '',
    migratedAt: new Date().toISOString(),
    migratedFrom: sourceDbPath,
  };
  const tmpPath = `${configPath}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(payload, null, 2), { encoding: 'utf8', mode: 0o600 });
  try {
    if (process.platform !== 'win32') fs.chmodSync(tmpPath, 0o600);
  } catch {
    // Best-effort permission lock
  }
  fs.renameSync(tmpPath, configPath);
}

function isAccessibleDirectory(dirPath: string): boolean {
  try {
    return fs.existsSync(dirPath) && fs.statSync(dirPath).isDirectory();
  } catch {
    return false;
  }
}

function isValidLegacyDbFile(dbPath: string): boolean {
  let db: DatabaseSync | null = null;
  try {
    const st = fs.statSync(dbPath);
    if (!st.isFile() || st.size <= 0) return false;
    db = new DatabaseSync(dbPath, { readOnly: true });
    const quickCheck = db.prepare('PRAGMA quick_check').get() as { quick_check?: unknown } | undefined;
    if (quickCheck?.quick_check !== 'ok') return false;
    const workspaceData = readWorkspaceFromDb(db);
    return Boolean(workspaceData && typeof workspaceData === 'object');
  } catch {
    return false;
  } finally {
    if (db) {
      try {
        db.close();
      } catch {
        // Ignore close error
      }
    }
  }
}

function safeUnlinkPostCommit(filePath: string): void {
  try {
    if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
  } catch (err) {
    console.warn('清理临时迁移文件失败（数据库已完成替换，不影响正式数据）:', err);
  }
}

/**
 * Validates that an active custom `dbDir` setting points to an accessible directory
 * containing a valid `pmbook.db` file so startup/save will never silently create an empty DB.
 */
export function validateConfiguredCustomDbDir(
  settings: Settings,
  homeDir = getPmbookHomeDir()
): { ok: boolean; customDbPath?: string; error?: string } {
  if (!settings.dbDir || !settings.dbDir.trim()) {
    return { ok: true };
  }
  const resolvedDir = path.resolve(settings.dbDir.trim());
  if (normalizePathKey(resolvedDir) === normalizePathKey(homeDir)) {
    return { ok: true };
  }
  const customDbPath = path.join(resolvedDir, DB_FILENAME);
  if (!isAccessibleDirectory(resolvedDir) || !fs.existsSync(customDbPath) || !isValidLegacyDbFile(customDbPath)) {
    return {
      ok: false,
      customDbPath,
      error:
        '已配置的自定义数据库目录不可访问或缺少有效的 pmbook.db（' +
        customDbPath +
        '）。为防止静默新建空库导致误以为历史数据丢失，已阻止自动初始化；请确认磁盘挂载状态，或在「系统设置」中重新迁移目录 / 手动导入已有数据库。',
    };
  }
  return { ok: true, customDbPath };
}

const heldFilePathLocks = new Set<string>();

function acquireFilePathLockWithMessage<T>(
  lockFilePath: string,
  fn: () => T,
  timeoutMs: number,
  timeoutMessage: string
): T {
  const resolvedLockPath = `${path.resolve(lockFilePath)}.sqlite`;
  const lockKey = normalizePathKey(resolvedLockPath);
  if (heldFilePathLocks.has(lockKey)) {
    return fn();
  }
  fs.mkdirSync(path.dirname(resolvedLockPath), { recursive: true });
  const db = new DatabaseSync(resolvedLockPath);
  let acquired = false;
  try {
    try {
      db.exec(`PRAGMA busy_timeout = ${Math.max(0, Math.floor(timeoutMs))}; CREATE TABLE IF NOT EXISTS mutex (id INTEGER); BEGIN IMMEDIATE`);
    } catch (err) {
      if (/locked|busy/i.test(String(err))) throw new Error(timeoutMessage, { cause: err });
      throw err;
    }
    acquired = true;
    heldFilePathLocks.add(lockKey);
    const result = fn();
    db.exec('COMMIT');
    acquired = false;
    return result;
  } finally {
    if (acquired) {
      try { db.exec('ROLLBACK'); } catch { /* connection close releases the lock */ }
    }
    heldFilePathLocks.delete(lockKey);
    db.close();
  }
}

export function withFilePathLock<T>(lockFilePath: string, fn: () => T, timeoutMs = 3000): T {
  return acquireFilePathLockWithMessage(
    lockFilePath,
    fn,
    timeoutMs,
    '另一进程正在并发写入同一文件，请稍后重试。'
  );
}

export function withMigrationLock<T>(homeDir: string, fn: () => T): T {
  fs.mkdirSync(homeDir, { recursive: true });
  const lockPath = path.join(homeDir, `${DB_FILENAME}.migrate.lock`);
  return acquireFilePathLockWithMessage(
    lockPath,
    fn,
    3000,
    '另一进程正在执行数据库迁移或导入，请稍后重试。'
  );
}

function findPendingDirMigrationJournalPath(resolvedHome: string): string | null {
  const primary = path.join(resolvedHome, DIR_MIGRATION_JOURNAL_FILENAME);
  if (fs.existsSync(primary)) return primary;
  const configuredCustomDir = readLegacyCustomDbDir(resolvedHome);
  if (configuredCustomDir && normalizePathKey(configuredCustomDir) !== normalizePathKey(resolvedHome)) {
    const secondary = path.join(configuredCustomDir, DIR_MIGRATION_JOURNAL_FILENAME);
    if (fs.existsSync(secondary)) return secondary;
  }
  return null;
}

function readDbCommittedMigratedTo(dbPath: string): string {
  if (!fs.existsSync(dbPath)) return '';
  let db: DatabaseSync | null = null;
  try {
    try {
      db = new DatabaseSync(dbPath);
      db.exec('PRAGMA busy_timeout = 5000;');
    } catch {
      db = new DatabaseSync(dbPath, { readOnly: true });
    }
    const row = db.prepare("SELECT value FROM meta WHERE key = 'migrated_to_db_path'").get() as
      | { value?: unknown }
      | undefined;
    return typeof row?.value === 'string' ? row.value.trim() : '';
  } catch (err) {
    throw new Error(`无法确认数据库迁移标记：${dbPath}`, { cause: err });
  } finally {
    if (db) {
      try {
        db.close();
      } catch {
        // Ignore close error
      }
    }
  }
}

function clearExpectedMigrationTombstone(dbPath: string, migratedToPath: string): void {
  const db = new DatabaseSync(dbPath);
  let inTx = false;
  try {
    db.exec('PRAGMA busy_timeout = 5000; BEGIN IMMEDIATE');
    inTx = true;
    const row = db.prepare("SELECT value FROM meta WHERE key = 'migrated_to_db_path'").get() as
      | { value?: string }
      | undefined;
    if (row?.value && normalizePathKey(row.value) !== normalizePathKey(migratedToPath)) {
      throw new Error('示例数据库已指向另一迁移目标，不能自动撤销退役标记');
    }
    if (row?.value) db.prepare("DELETE FROM meta WHERE key = 'migrated_to_db_path' AND value = ?").run(row.value);
    db.exec('COMMIT');
    inTx = false;
  } finally {
    if (inTx) {
      try { db.exec('ROLLBACK'); } catch { /* retain recovery journal */ }
    }
    db.close();
  }
}

function isReadableSqliteDbFile(dbPath: string): boolean {
  let db: DatabaseSync | null = null;
  try {
    if (!fs.existsSync(dbPath)) return false;
    const st = fs.statSync(dbPath);
    if (!st.isFile() || st.size <= 0) return false;
    try {
      db = new DatabaseSync(dbPath);
      db.exec('PRAGMA busy_timeout = 5000;');
    } catch {
      db = new DatabaseSync(dbPath, { readOnly: true });
    }
    const quickCheck = db.prepare('PRAGMA quick_check').get() as { quick_check?: unknown } | undefined;
    return quickCheck?.quick_check === 'ok';
  } catch {
    return false;
  } finally {
    if (db) {
      try {
        db.close();
      } catch {
        // Ignore close error
      }
    }
  }
}

function readRecoveryWorkspaceUid(dbPath: string): string {
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try {
    const row = db.prepare("SELECT value FROM meta WHERE key = 'workspace_uid'").get() as { value?: unknown } | undefined;
    return typeof row?.value === 'string' ? row.value.trim() : '';
  } finally {
    db.close();
  }
}

function assertRecoveryTargetOwned(dbPath: string, journalPath: string): void {
  if (!fs.existsSync(dbPath)) return;
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try {
    const row = db.prepare("SELECT value FROM meta WHERE key = 'migration_pending'").get() as { value?: unknown } | undefined;
    if (typeof row?.value !== 'string' || normalizePathKey(row.value) !== normalizePathKey(journalPath)) {
      throw new Error('未完成迁移的目标文件缺少匹配标记，已保留该文件并阻止自动清理。');
    }
  } finally { db.close(); }
}

function cleanupUncommittedDbFiles(dbFilePath: string): void {
  for (const suffix of ['', '-wal', '-shm']) {
    const candidate = `${dbFilePath}${suffix}`;
    try {
      if (fs.existsSync(candidate)) fs.unlinkSync(candidate);
    } catch {
      // Best-effort cleanup of uncommitted database artifacts
    }
  }
}

/**
 * Reconciles an interrupted directory migration using `dir-migration-journal.json`:
 * - Rolls forward (`settings.dbDir = newDir` + tombstones) once `oldProdDb` committed `migrated_to_db_path`
 *   (or `settings.dbDir` already switched) and `newProdDbPath` exists.
 * - Rolls back uncommitted `newProdDbPath` / `newSampleDbPath` if crash occurred before `oldProdDb` committed.
 */
export function reconcilePendingDirMigration(homeDir = getPmbookHomeDir()): boolean {
  const resolvedHome = path.resolve(homeDir);
  if (!findPendingDirMigrationJournalPath(resolvedHome)) {
    return false;
  }

  return withMigrationLock(resolvedHome, () => {
    const journalPath = findPendingDirMigrationJournalPath(resolvedHome);
    if (!journalPath) {
      return false;
    }

    let journal: Partial<DirMigrationJournal>;
    try {
      journal = JSON.parse(fs.readFileSync(journalPath, 'utf8')) as Partial<DirMigrationJournal>;
    } catch (err) {
      throw new Error(`数据库迁移恢复日志无法读取，已阻止继续访问：${journalPath}`, { cause: err });
    }

    if (
      !journal ||
      typeof journal !== 'object' ||
      typeof journal.newDir !== 'string' ||
      !journal.newDir.trim() ||
      typeof journal.oldDir !== 'string' ||
      !journal.oldDir.trim() ||
      typeof journal.oldProdDbPath !== 'string' ||
      !journal.oldProdDbPath.trim() ||
      typeof journal.newProdDbPath !== 'string' ||
      !journal.newProdDbPath.trim()
    ) {
      throw new Error(`数据库迁移恢复日志不完整，已阻止继续访问：${journalPath}`);
    }

    const resolvedNewDir = path.resolve(journal.newDir.trim());
    const resolvedOldDir = path.resolve(journal.oldDir.trim());
    const oldProdDbPath = path.resolve(journal.oldProdDbPath.trim());
    const newProdDbPath = path.resolve(journal.newProdDbPath.trim());
    const oldSampleDbPath =
      typeof journal.oldSampleDbPath === 'string' && journal.oldSampleDbPath.trim()
        ? path.resolve(journal.oldSampleDbPath.trim())
        : '';
    const newSampleDbPath =
      typeof journal.newSampleDbPath === 'string' && journal.newSampleDbPath.trim()
        ? path.resolve(journal.newSampleDbPath.trim())
        : '';
    const hasSample = Boolean(journal.hasSample);
    if (normalizePathKey(oldProdDbPath) !== normalizePathKey(path.join(resolvedOldDir, DB_FILENAME)) ||
        normalizePathKey(newProdDbPath) !== normalizePathKey(path.join(resolvedNewDir, DB_FILENAME)) ||
        (hasSample && (!oldSampleDbPath || !newSampleDbPath ||
          normalizePathKey(oldSampleDbPath) !== normalizePathKey(path.join(resolvedOldDir, SAMPLE_DB_FILENAME)) ||
          normalizePathKey(newSampleDbPath) !== normalizePathKey(path.join(resolvedNewDir, SAMPLE_DB_FILENAME))))) {
      throw new Error('数据库迁移日志中的路径不一致，已保留文件并阻止继续访问。');
    }

    const settings = readSettings(resolvedHome);
    const currentEffectiveDir =
      settings.dbDir && settings.dbDir.trim() ? path.resolve(settings.dbDir.trim()) : resolvedHome;
    const settingsPointsToNewDir = normalizePathKey(currentEffectiveDir) === normalizePathKey(resolvedNewDir);
    if (!settingsPointsToNewDir && normalizePathKey(currentEffectiveDir) !== normalizePathKey(resolvedOldDir)) {
      throw new Error('当前数据库目录与迁移日志不一致，已保留文件并阻止继续访问。');
    }

    const oldProdMigratedTo = readDbCommittedMigratedTo(oldProdDbPath);
    const oldProdCommitted =
      Boolean(oldProdMigratedTo) && normalizePathKey(oldProdMigratedTo) === normalizePathKey(newProdDbPath);

    if (settingsPointsToNewDir && !oldProdCommitted) {
      throw new Error('迁移配置已切换但旧数据库没有退役标记，无法安全判断后续写入，请保留两份数据库并检查迁移日志。');
    }
    if (oldProdCommitted) {
      if (!isReadableSqliteDbFile(newProdDbPath)) {
        throw new Error('迁移目标数据库缺失或损坏，已保留迁移日志及旧数据库并阻止继续访问。');
      }
      const oldUid = readRecoveryWorkspaceUid(oldProdDbPath);
      if (!oldUid || oldUid !== readRecoveryWorkspaceUid(newProdDbPath)) {
        throw new Error('迁移目标数据库与原工作区身份不一致，已保留两份数据库并阻止继续访问。');
      }
      if (hasSample) {
        const sampleTarget = oldSampleDbPath ? readDbCommittedMigratedTo(oldSampleDbPath) : '';
        if (!newSampleDbPath || !isReadableSqliteDbFile(newSampleDbPath) || !sampleTarget ||
            normalizePathKey(sampleTarget) !== normalizePathKey(newSampleDbPath)) {
          throw new Error('示例数据库迁移状态不完整，已保留两份数据库并阻止继续访问。');
        }
        const oldSampleUid = readRecoveryWorkspaceUid(oldSampleDbPath);
        if (!oldSampleUid || oldSampleUid !== readRecoveryWorkspaceUid(newSampleDbPath)) {
          throw new Error('示例数据库迁移目标身份不一致，已保留两份数据库并阻止继续访问。');
        }
      }
      if (!settingsPointsToNewDir || (settings.dbDir || '').trim() !== resolvedNewDir) {
        writeSettings(resolvedHome, { ...settings, dbDir: resolvedNewDir });
      }
      activateMigrationTarget(newProdDbPath, journalPath);
      if (hasSample && newSampleDbPath) activateMigrationTarget(newSampleDbPath, journalPath);
      try {
        if (fs.existsSync(journalPath)) fs.unlinkSync(journalPath);
      } catch {
        // Ignore journal cleanup error
      }
      return true;
    }

    if (!oldProdCommitted && !settingsPointsToNewDir) {
      if (!isReadableSqliteDbFile(oldProdDbPath) || oldProdMigratedTo) {
        throw new Error('原数据库无法安全读取或已指向其他迁移目标，已保留迁移日志。');
      }
      assertRecoveryTargetOwned(newProdDbPath, journalPath);
      if (hasSample) assertRecoveryTargetOwned(newSampleDbPath, journalPath);
      if (hasSample) {
        if (!oldSampleDbPath || !newSampleDbPath || !isReadableSqliteDbFile(oldSampleDbPath)) {
          throw new Error('原示例数据库无法安全读取，已保留迁移日志。');
        }
        clearExpectedMigrationTombstone(oldSampleDbPath, newSampleDbPath);
      }
      cleanupUncommittedDbFiles(newProdDbPath);
      if (hasSample && newSampleDbPath) cleanupUncommittedDbFiles(newSampleDbPath);
      try {
        if (fs.existsSync(journalPath)) fs.unlinkSync(journalPath);
      } catch {
        // Ignore journal cleanup error
      }
      return false;
    }

    throw new Error('数据库迁移状态不完整，已保留迁移日志并阻止继续访问。');
  });
}

/**
 * Safely backs up, compacts via VACUUM INTO, verifies integrity, and atomically switches
 * a legacy SQLite database into `~/.pmbook/pmbook.db`.
 */
function migrateDatabaseFileToHome(params: {
  homeDir: string;
  sourceDbPath: string;
  targetDbPath: string;
  migratedSettings: Settings;
  backupPrefix: string;
  logTitle: string;
  logDetails: string[];
  allowOverwriteTarget?: boolean;
}): { backupPath: string; alreadyExisted?: boolean } {
  const {
    homeDir,
    sourceDbPath,
    targetDbPath,
    migratedSettings,
    backupPrefix,
    logTitle,
    logDetails,
    allowOverwriteTarget = false,
  } = params;
  const migratingPath = path.join(homeDir, `${DB_FILENAME}.migrating`);
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const backupPath = path.join(homeDir, 'backups', `${backupPrefix}${stamp}.db`);
  let oldDb: DatabaseSync | null = null;
  let verifyDb: DatabaseSync | null = null;
  let targetCommitted = false;

  try {
    oldDb = new DatabaseSync(sourceDbPath);
    // Step 1: Safety backup of the source database before migrating
    exportDatabaseBackup(oldDb, backupPath);

    // Step 2: Export via VACUUM INTO to compact WAL into a clean single-file migrating DB
    if (fs.existsSync(migratingPath)) fs.unlinkSync(migratingPath);
    exportDatabaseBackup(oldDb, migratingPath);
    oldDb.close();
    oldDb = null;

    verifyDb = new DatabaseSync(migratingPath, { readOnly: true });
    const quickCheck = verifyDb.prepare('PRAGMA quick_check').get() as { quick_check?: unknown } | undefined;
    if (quickCheck?.quick_check !== 'ok') {
      throw new Error(`PRAGMA quick_check 校验失败: ${String(quickCheck?.quick_check ?? 'unknown')}`);
    }
    const workspaceData = readWorkspaceFromDb(verifyDb);
    if (!workspaceData || typeof workspaceData !== 'object') {
      throw new Error('旧库工作区数据尚未初始化或无法读取');
    }
    verifyDb.close();
    verifyDb = null;

    // Step 3: Switch migrating DB into targetDbPath without overwriting a concurrently created target
    if (allowOverwriteTarget) {
      fs.renameSync(migratingPath, targetDbPath);
      targetCommitted = true;
    } else {
      try {
        fs.copyFileSync(migratingPath, targetDbPath, fs.constants.COPYFILE_EXCL);
        targetCommitted = true;
        safeUnlinkPostCommit(migratingPath);
      } catch (copyErr) {
        if ((copyErr as NodeJS.ErrnoException)?.code === 'EEXIST') {
          try {
            if (fs.existsSync(migratingPath)) fs.unlinkSync(migratingPath);
          } catch {
            // Ignore cleanup error
          }
          try {
            if (fs.existsSync(backupPath)) fs.unlinkSync(backupPath);
          } catch {
            // Ignore cleanup error
          }
          return { backupPath: '', alreadyExisted: true };
        }
        throw copyErr;
      }
    }

    try {
      writeMigratedConfig(homeDir, migratedSettings, sourceDbPath);
    } catch (configErr) {
      console.warn('写入迁移配置失败（数据库已成功导入且备份已完整保留）:', configErr);
    }

    const logPath = path.join(homeDir, 'logs', 'migration.log');
    const logEntry = [
      `[${new Date().toISOString()}] ${logTitle}`,
      ...logDetails,
      `  backupPath: ${backupPath}`,
      `  targetDbPath: ${targetDbPath}`,
      '',
    ].join('\n');
    try {
      fs.mkdirSync(path.dirname(logPath), { recursive: true });
      fs.appendFileSync(logPath, logEntry, 'utf8');
    } catch (logErr) {
      console.warn('写入迁移日志失败（数据库已成功导入且备份已完整保留）:', logErr);
    }

    return { backupPath };
  } catch (err) {
    if (verifyDb) {
      try {
        verifyDb.close();
      } catch {
        // Ignore close error
      }
    }
    if (oldDb) {
      try {
        oldDb.close();
      } catch {
        // Ignore close error
      }
    }
    try {
      if (fs.existsSync(migratingPath)) fs.unlinkSync(migratingPath);
    } catch {
      // Ignore cleanup error
    }
    if (!targetCommitted) {
      try {
        if (fs.existsSync(backupPath)) fs.unlinkSync(backupPath);
      } catch {
        // Ignore cleanup error
      }
    }
    throw err;
  }
}

export function migrateLegacyAppDataIfNeeded(options?: {
  homeDir?: string;
  legacyDirs?: string[];
}): LegacyMigrationResult {
  const homeDir = ensurePmbookHomeLayout(options?.homeDir ?? getPmbookHomeDir());
  try {
    reconcilePendingDirMigration(homeDir);
  } catch {
    // Best-effort reconciliation before inspecting legacy migration state
  }
  const targetDbPath = path.join(homeDir, DB_FILENAME);
  const configPath = path.join(homeDir, CONFIG_FILENAME);

  if (fs.existsSync(targetDbPath)) {
    return { migrated: false, targetDbPath, reason: 'target-db-exists' };
  }

  if (fs.existsSync(configPath)) {
    try {
      const existingCfg = JSON.parse(fs.readFileSync(configPath, 'utf8')) as {
        migratedAt?: unknown;
        dbDir?: unknown;
      };
      const hasMigratedAt = typeof existingCfg?.migratedAt === 'string' && existingCfg.migratedAt.trim().length > 0;
      const hasCustomDbDir = typeof existingCfg?.dbDir === 'string' && existingCfg.dbDir.trim().length > 0;
      if (hasMigratedAt || hasCustomDbDir) {
        return { migrated: false, targetDbPath, reason: 'already-configured' };
      }
    } catch {
      // Malformed config.json does not block checking legacy data
    }
  }

  const homeKey = normalizePathKey(homeDir);
  const candidateDirs = (options?.legacyDirs ?? discoverDefaultLegacyDirs()).map((d) => path.resolve(d));
  const candidatesByDbPath = new Map<string, LegacyDbCandidate>();

  const considerDb = (dbPath: string, settingsDir: string, customDbDir: string): LegacyMigrationResult | null => {
    const resolvedDb = path.resolve(dbPath);
    if (normalizePathKey(path.dirname(resolvedDb)) === homeKey) return null;
    if (fs.existsSync(resolvedDb) && !isValidLegacyDbFile(resolvedDb)) {
      return {
        migrated: false,
        blocked: true,
        targetDbPath,
        candidates: [resolvedDb],
        reason: 'corrupt-legacy-db',
        error:
          '检测到旧版数据库文件损坏或无法读取（' +
          resolvedDb +
          '），为防止误初始化空工作区造成数据混淆，已暂停自动迁移。请检查文件完整性，或在系统设置中从备份恢复。',
      };
    }
    if (!fs.existsSync(resolvedDb)) return null;
    const key = normalizePathKey(resolvedDb);
    const mtimeMs = getEffectiveDbMtimeMs(resolvedDb);
    if (mtimeMs <= 0) return null;
    const prev = candidatesByDbPath.get(key);
    if (!prev || mtimeMs > prev.mtimeMs) {
      candidatesByDbPath.set(key, { dbPath: resolvedDb, settingsDir, customDbDir, mtimeMs });
    }
    return null;
  };

  for (const dir of candidateDirs) {
    if (normalizePathKey(dir) === homeKey) continue;
    const customDbDir = readLegacyCustomDbDir(dir);
    if (customDbDir) {
      if (normalizePathKey(customDbDir) !== homeKey) {
        const customDbPath = path.join(customDbDir, DB_FILENAME);
        if (!isAccessibleDirectory(customDbDir) || !isValidLegacyDbFile(customDbPath)) {
          return {
            migrated: false,
            blocked: true,
            targetDbPath,
            legacyCustomDbDir: customDbDir,
            reason: 'legacy-custom-dir-unavailable',
            error:
              '检测到旧版配置了自定义数据库目录（' +
              customDbDir +
              '），但该目录当前不可访问或缺少 pmbook.db。为防止误回退到旧默认副本或写入新空库，已阻止自动迁移；请检查磁盘挂载状态，或在系统设置中手动选择要导入的数据库文件。',
          };
        }
        const blockedRes = considerDb(customDbPath, dir, customDbDir);
        if (blockedRes) return blockedRes;
      }
      continue;
    }
    const blockedRes = considerDb(path.join(dir, DB_FILENAME), dir, '');
    if (blockedRes) return blockedRes;
  }

  const sortedCandidates = [...candidatesByDbPath.values()].sort((a, b) => b.mtimeMs - a.mtimeMs);
  if (sortedCandidates.length === 0) {
    return { migrated: false, targetDbPath, reason: 'no-legacy-db' };
  }

  if (sortedCandidates.length > 1) {
    return {
      migrated: false,
      blocked: true,
      targetDbPath,
      candidates: sortedCandidates.map((c) => c.dbPath),
      reason: 'ambiguous-legacy-dbs',
      error:
        '检测到多份旧版数据库（' +
        sortedCandidates.map((c) => c.dbPath).join('；') +
        '），为防止自动选错库已暂停自动迁移。请在「系统设置」中点击「导入指定旧版数据库」手动选择正确的数据文件。',
    };
  }

  const candidate = sortedCandidates[0];
  try {
    return withMigrationLock(homeDir, () => {
      if (fs.existsSync(targetDbPath)) {
        return { migrated: false, targetDbPath, reason: 'target-db-exists' };
      }
      const hasLegacySettings = fs.existsSync(path.join(candidate.settingsDir, LEGACY_SETTINGS_FILENAME));
      const migratedSettings = hasLegacySettings ? readSettings(candidate.settingsDir) : { ...defaultSettings };
      const { backupPath, alreadyExisted } = migrateDatabaseFileToHome({
        homeDir,
        sourceDbPath: candidate.dbPath,
        targetDbPath,
        migratedSettings,
        backupPrefix: 'legacy-before-migrate-',
        logTitle: 'Legacy AppData migration completed',
        logDetails: [
          `  sourceDbPath: ${candidate.dbPath}`,
          `  legacySettingsDir: ${candidate.settingsDir}`,
          `  legacyCustomDbDir: ${candidate.customDbDir || '(default)'}`,
        ],
        allowOverwriteTarget: false,
      });

      if (alreadyExisted) {
        return { migrated: false, targetDbPath, reason: 'target-db-exists' };
      }

      return {
        migrated: true,
        sourceDbPath: candidate.dbPath,
        targetDbPath,
        backupPath,
        ...(candidate.customDbDir ? { legacyCustomDbDir: candidate.customDbDir } : {}),
      };
    });
  } catch (err) {
    console.warn(`旧版数据库迁移失败 (${candidate.dbPath}):`, err);
    return {
      migrated: false,
      blocked: true,
      targetDbPath,
      candidates: [candidate.dbPath],
      reason: 'migration-failed',
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

/**
 * Imports a user-selected SQLite database file into `~/.pmbook/pmbook.db`,
 * backing up any existing target database and the selected source database first,
 * and replacing an existing target database in place to preserve open SQLite inodes.
 */
export function importSpecificDatabaseToHome(
  sourceDbPath: string,
  options?: { homeDir?: string; allowRestoreMissingCustomDb?: boolean }
): LegacyMigrationResult {
  const rawSource = String(sourceDbPath ?? '').trim();
  if (!rawSource) {
    throw new Error('请选择有效的旧版数据库文件路径。');
  }
  const resolvedSource = path.resolve(rawSource);
  if (!fs.existsSync(resolvedSource) || !fs.statSync(resolvedSource).isFile()) {
    throw new Error(`所选数据库文件不存在或不是有效文件：${sourceDbPath}`);
  }

  const homeDir = ensurePmbookHomeLayout(options?.homeDir ?? getPmbookHomeDir());
  reconcilePendingDirMigration(homeDir);
  const currentSettings = readSettings(homeDir);
  const activeDataDir =
    currentSettings.dbDir && currentSettings.dbDir.trim()
      ? path.resolve(currentSettings.dbDir.trim())
      : homeDir;
  const isCustomDataDir = normalizePathKey(activeDataDir) !== normalizePathKey(homeDir);
  const targetDbPath = path.join(activeDataDir, DB_FILENAME);
  if (isCustomDataDir) {
    if (!isAccessibleDirectory(activeDataDir)) {
      throw new Error(
        `已配置的自定义数据库目录当前不存在或不可访问（${activeDataDir}），为防止写入错误位置已中止导入；请先确认磁盘挂载状态。`
      );
    }
    const customCheck = validateConfiguredCustomDbDir(currentSettings, homeDir);
    if (!customCheck.ok && !options?.allowRestoreMissingCustomDb) {
      throw new Error(
        customCheck.error ||
          `已配置的自定义数据库目录缺少有效的 pmbook.db（${targetDbPath}），为防止误写入未挂载的空目录已中止导入；请先确认磁盘挂载状态，或显式确认恢复初始化。`
      );
    }
  }
  if (normalizePathKey(resolvedSource) === normalizePathKey(targetDbPath)) {
    throw new Error('所选数据库文件即为当前正在使用的主数据库，无需重复导入。');
  }
  fs.mkdirSync(activeDataDir, { recursive: true });
  fs.mkdirSync(path.join(activeDataDir, 'backups'), { recursive: true });
  const runWithLocks = <T>(fn: () => T): T =>
    withMigrationLock(homeDir, () => {
      if (isCustomDataDir) {
        return withMigrationLock(activeDataDir, fn);
      }
      return fn();
    });

  return runWithLocks(() => {
    if (isCustomDataDir && !options?.allowRestoreMissingCustomDb) {
      const lockedCheck = validateConfiguredCustomDbDir(currentSettings, homeDir);
      if (!lockedCheck.ok) {
        throw new Error(
          lockedCheck.error ||
            `已配置的自定义数据库目录缺少有效的 pmbook.db（${targetDbPath}），为防止误写入未挂载的空目录已中止导入；请先确认磁盘挂载状态，或显式确认恢复初始化。`
        );
      }
    }
    const migratingPath = path.join(activeDataDir, `${DB_FILENAME}.migrating`);
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const backupPath = path.join(homeDir, 'backups', `manual-import-source-${stamp}.db`);
    const currentBackupPath = path.join(homeDir, 'backups', `before-import-current-${stamp}.db`);
    let sourceDb: DatabaseSync | null = null;
    let verifyDb: DatabaseSync | null = null;
    let targetCommitted = false;

    try {
      sourceDb = new DatabaseSync(resolvedSource);
      exportDatabaseBackup(sourceDb, backupPath);

      if (fs.existsSync(migratingPath)) fs.unlinkSync(migratingPath);
      exportDatabaseBackup(sourceDb, migratingPath);
      sourceDb.close();
      sourceDb = null;

      verifyDb = new DatabaseSync(migratingPath, { readOnly: true });
      const quickCheck = verifyDb.prepare('PRAGMA quick_check').get() as { quick_check?: unknown } | undefined;
      if (quickCheck?.quick_check !== 'ok') {
        throw new Error(`PRAGMA quick_check 校验失败: ${String(quickCheck?.quick_check ?? 'unknown')}`);
      }
      const workspaceData = readWorkspaceFromDb(verifyDb);
      if (!workspaceData || typeof workspaceData !== 'object') {
        throw new Error('旧库工作区数据尚未初始化或无法读取');
      }
      verifyDb.close();
      verifyDb = null;

      const prepDb = new DatabaseSync(migratingPath);
      try {
        prepDb.exec("DELETE FROM meta WHERE key = 'migrated_to_db_path'");
        const upsertMeta = prepDb.prepare(
          'INSERT INTO meta(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value'
        );
        upsertMeta.run('workspace_uid', generateWorkspaceUid());
        upsertMeta.run('workspace_uid_rotated', '1');
      } finally {
        prepDb.close();
      }

      if (fs.existsSync(targetDbPath)) {
        replaceDatabaseContentsInPlace({
          targetDbPath,
          validatedSourceDbPath: migratingPath,
          currentBackupPath,
        });
        targetCommitted = true;
        safeUnlinkPostCommit(migratingPath);
      } else {
        try {
          fs.copyFileSync(migratingPath, targetDbPath, fs.constants.COPYFILE_EXCL);
          targetCommitted = true;
          safeUnlinkPostCommit(migratingPath);
        } catch (copyErr) {
          if ((copyErr as NodeJS.ErrnoException)?.code === 'EEXIST') {
            replaceDatabaseContentsInPlace({
              targetDbPath,
              validatedSourceDbPath: migratingPath,
              currentBackupPath,
            });
            targetCommitted = true;
            safeUnlinkPostCommit(migratingPath);
          } else {
            throw copyErr;
          }
        }
      }

      if (isCustomDataDir && fs.existsSync(currentBackupPath)) {
        const customCurrentBackupPath = path.join(activeDataDir, 'backups', path.basename(currentBackupPath));
        try {
          fs.copyFileSync(currentBackupPath, customCurrentBackupPath);
        } catch (copyBackupErr) {
          console.warn('同步复制导入前备份到自定义数据目录失败（主备份已完整保留）:', copyBackupErr);
        }
      }

      try {
        writeMigratedConfig(homeDir, currentSettings, resolvedSource, { preserveDbDir: true });
      } catch (configErr) {
        console.warn('写入迁移配置失败（数据库已成功导入且备份已完整保留）:', configErr);
      }

      const logPath = path.join(homeDir, 'logs', 'migration.log');
      const logEntry = [
        `[${new Date().toISOString()}] Manual legacy database import completed`,
        `  sourceDbPath: ${resolvedSource}`,
        `  backupPath: ${backupPath}`,
        `  targetDbPath: ${targetDbPath}`,
        '',
      ].join('\n');
      try {
        fs.mkdirSync(path.dirname(logPath), { recursive: true });
        fs.appendFileSync(logPath, logEntry, 'utf8');
      } catch (logErr) {
        console.warn('写入迁移日志失败（数据库已成功导入且备份已完整保留）:', logErr);
      }

      return {
        migrated: true,
        sourceDbPath: resolvedSource,
        targetDbPath,
        backupPath,
      };
    } catch (err) {
      if (verifyDb) {
        try {
          verifyDb.close();
        } catch {
          // Ignore close error
        }
      }
      if (sourceDb) {
        try {
          sourceDb.close();
        } catch {
          // Ignore close error
        }
      }
      const cleanupPaths = targetCommitted ? [migratingPath] : [migratingPath, backupPath, currentBackupPath];
      for (const cleanupPath of cleanupPaths) {
        try {
          if (fs.existsSync(cleanupPath)) fs.unlinkSync(cleanupPath);
        } catch {
          // Ignore cleanup error
        }
      }
      throw err;
    }
  });
}

function resolveDraftFilePath(draftKey: string, homeDir = getPmbookHomeDir()): string {
  const trimmed = String(draftKey ?? '').trim();
  if (!trimmed) {
    throw new Error('草稿标识不能为空。');
  }
  const draftsDir = path.join(ensurePmbookHomeLayout(homeDir), 'drafts');
  const cleaned = trimmed
    .replace(/[^a-zA-Z0-9._-]/g, '_')
    .replace(/^\.+/, '')
    .slice(0, 100);
  const safeStem =
    cleaned && cleaned === trimmed && cleaned !== '.' && cleaned !== '..'
      ? cleaned
      : `${cleaned || 'draft'}_${crypto.createHash('sha1').update(trimmed).digest('hex').slice(0, 8)}`;
  const filePath = path.resolve(draftsDir, `${safeStem}.json`);
  const rel = path.relative(draftsDir, filePath);
  if (rel.startsWith('..') || path.isAbsolute(rel)) {
    throw new Error('非法的草稿存储路径。');
  }
  return filePath;
}

function readExistingDraftMeta(filePath: string): { updatedAtMs: number; deleted: boolean } {
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8')) as {
      updatedAtMs?: unknown;
      updatedAt?: unknown;
      deleted?: unknown;
    };
    let updatedAtMs = 0;
    if (typeof parsed?.updatedAtMs === 'number' && Number.isFinite(parsed.updatedAtMs)) {
      updatedAtMs = parsed.updatedAtMs;
    } else if (typeof parsed?.updatedAt === 'string') {
      updatedAtMs = Date.parse(parsed.updatedAt) || 0;
    }
    return {
      updatedAtMs,
      deleted: Boolean(parsed?.deleted),
    };
  } catch {
    // Malformed or unreadable draft is treated as stale so newer writes succeed
    return { updatedAtMs: 0, deleted: false };
  }
}

export function saveDraftFile(
  draftKey: string,
  payload: unknown,
  homeDir = getPmbookHomeDir(),
  clientUpdatedAtMs?: number
): { ok: true; filePath: string; skippedStale?: boolean } {
  const filePath = resolveDraftFilePath(draftKey, homeDir);
  return withFilePathLock(`${filePath}.lock`, () => {
    const incomingTs =
      typeof clientUpdatedAtMs === 'number' && Number.isFinite(clientUpdatedAtMs) && clientUpdatedAtMs > 0
        ? clientUpdatedAtMs
        : Date.now();
    if (fs.existsSync(filePath)) {
      const existing = readExistingDraftMeta(filePath);
      if (existing.updatedAtMs > incomingTs || (existing.updatedAtMs === incomingTs && existing.deleted)) {
        return { ok: true, filePath, skippedStale: true };
      }
    }
    const tmpPath = `${filePath}.tmp-${process.pid}-${Date.now()}-${crypto.randomUUID().slice(0, 8)}`;
    const serialized = JSON.stringify(
      {
        key: draftKey,
        updatedAt: new Date(incomingTs).toISOString(),
        updatedAtMs: incomingTs,
        deleted: false,
        payload,
      },
      null,
      2
    );
    try {
      fs.writeFileSync(tmpPath, serialized, { encoding: 'utf8', mode: 0o600 });
      try {
        if (process.platform !== 'win32') fs.chmodSync(tmpPath, 0o600);
      } catch {
        // Best-effort permission lock
      }
      fs.renameSync(tmpPath, filePath);
    } finally {
      try {
        if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
      } catch {
        // Best-effort temp draft cleanup on failure
      }
    }
    return { ok: true, filePath };
  });
}

export function clearDraftFile(
  draftKey: string,
  homeDir = getPmbookHomeDir(),
  clientClearedAtMs?: number
): { ok: true; skippedStale?: boolean } {
  const filePath = resolveDraftFilePath(draftKey, homeDir);
  return withFilePathLock(`${filePath}.lock`, () => {
    const incomingTs =
      typeof clientClearedAtMs === 'number' && Number.isFinite(clientClearedAtMs) && clientClearedAtMs > 0
        ? clientClearedAtMs
        : Date.now();
    if (fs.existsSync(filePath)) {
      const existing = readExistingDraftMeta(filePath);
      if (existing.updatedAtMs > incomingTs) {
        return { ok: true, skippedStale: true };
      }
    }
    const tmpPath = `${filePath}.tmp-${process.pid}-${Date.now()}-${crypto.randomUUID().slice(0, 8)}`;
    const serialized = JSON.stringify(
      {
        key: draftKey,
        updatedAt: new Date(incomingTs).toISOString(),
        updatedAtMs: incomingTs,
        deleted: true,
        payload: null,
      },
      null,
      2
    );
    try {
      fs.writeFileSync(tmpPath, serialized, { encoding: 'utf8', mode: 0o600 });
      try {
        if (process.platform !== 'win32') fs.chmodSync(tmpPath, 0o600);
      } catch {
        // Best-effort permission lock
      }
      fs.renameSync(tmpPath, filePath);
    } finally {
      try {
        if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
      } catch {
        // Best-effort temp tombstone cleanup on failure
      }
    }
    return { ok: true };
  });
}

export interface DraftFileEnvelope {
  __pmbookDraftEnvelope: 1;
  updatedAtMs: number;
  deleted?: boolean;
  payload: unknown;
}

function readDraftEntries(
  homeDir = getPmbookHomeDir()
): Array<{ key: string; updatedAtMs: number; deleted: boolean; payload: unknown }> {
  const draftsDir = path.join(ensurePmbookHomeLayout(homeDir), 'drafts');
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(draftsDir, { withFileTypes: true });
  } catch {
    return [];
  }
  const byKey = new Map<string, { key: string; updatedAtMs: number; deleted: boolean; payload: unknown }>();
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith('.json')) continue;
    const filePath = path.join(draftsDir, entry.name);
    try {
      const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8')) as {
        key?: unknown;
        updatedAt?: unknown;
        updatedAtMs?: unknown;
        deleted?: unknown;
        payload?: unknown;
      };
      if (
        parsed &&
        typeof parsed === 'object' &&
        typeof parsed.key === 'string' &&
        parsed.key.trim() &&
        ('payload' in parsed || Boolean(parsed.deleted))
      ) {
        const ts =
          typeof parsed.updatedAtMs === 'number' && Number.isFinite(parsed.updatedAtMs)
            ? parsed.updatedAtMs
            : typeof parsed.updatedAt === 'string'
              ? Date.parse(parsed.updatedAt) || 0
              : 0;
        const isDeleted = Boolean(parsed.deleted);
        const prev = byKey.get(parsed.key);
        if (!prev || ts > prev.updatedAtMs || (ts === prev.updatedAtMs && isDeleted)) {
          byKey.set(parsed.key, {
            key: parsed.key,
            updatedAtMs: ts,
            deleted: isDeleted,
            payload: isDeleted ? null : parsed.payload,
          });
        }
      }
    } catch {
      // Ignore individual corrupted draft file
    }
  }
  return [...byKey.values()];
}

/**
 * Loads all persisted draft JSON files under `~/.pmbook/drafts`, skipping temp files,
 * tombstoned deletions, and individual corrupted entries.
 */
export function loadAllDraftFiles(homeDir = getPmbookHomeDir()): Record<string, unknown> {
  const result: Record<string, unknown> = {};
  for (const entry of readDraftEntries(homeDir)) {
    if (entry.deleted) continue;
    result[entry.key] = entry.payload;
  }
  return result;
}

/**
 * Loads all persisted draft JSON files with timestamp metadata envelopes (including deletion tombstones) for restart recovery.
 */
export function loadAllDraftFilesWithMeta(homeDir = getPmbookHomeDir()): Record<string, DraftFileEnvelope> {
  const result: Record<string, DraftFileEnvelope> = {};
  for (const entry of readDraftEntries(homeDir)) {
    result[entry.key] = {
      __pmbookDraftEnvelope: 1,
      updatedAtMs: entry.updatedAtMs,
      ...(entry.deleted ? { deleted: true } : {}),
      payload: entry.deleted ? null : entry.payload,
    };
  }
  return result;
}
