import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export const DB_FILENAME = 'pmbook.db';
export const SAMPLE_DB_FILENAME = 'pmbook-sample.db';
export const LEGACY_JSON_FILENAME = 'pmbook-workspace.json';

export interface MigrationReport {
  migrated: boolean;
  backupPath?: string;
  counts?: Record<string, number>;
  warnings?: string[];
}

export interface BackupInfo {
  name: string;
  filePath: string;
  sizeBytes: number;
  createdAt: string;
}

export function getDbPath(dataDir: string, sampleMode = false): string {
  return path.join(dataDir, sampleMode ? SAMPLE_DB_FILENAME : DB_FILENAME);
}

export function openDatabase(dbPath: string): DatabaseSync {
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA journal_mode = WAL;');
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec('PRAGMA busy_timeout = 5000;');
  initSchema(db);
  return db;
}

export function initSchema(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS meta (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS projects (
      id TEXT PRIMARY KEY,
      code TEXT NOT NULL,
      name TEXT NOT NULL,
      archived INTEGER NOT NULL DEFAULT 0,
      sort_order INTEGER NOT NULL DEFAULT 0,
      payload TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS people (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      sort_order INTEGER NOT NULL DEFAULT 0,
      payload TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS work_items (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL,
      owner_id TEXT NOT NULL DEFAULT '',
      last_moved_at TEXT NOT NULL DEFAULT '',
      sort_order INTEGER NOT NULL DEFAULT 0,
      payload TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS signals (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL DEFAULT '',
      sort_order INTEGER NOT NULL DEFAULT 0,
      payload TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS meetings (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL DEFAULT '',
      sort_order INTEGER NOT NULL DEFAULT 0,
      payload TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS files (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL DEFAULT '',
      folder TEXT NOT NULL DEFAULT '',
      relative_path TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'ok',
      sort_order INTEGER NOT NULL DEFAULT 0,
      payload TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS contracts (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL DEFAULT '',
      direction TEXT NOT NULL DEFAULT 'receivable',
      sort_order INTEGER NOT NULL DEFAULT 0,
      payload TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS worklogs (
      id TEXT PRIMARY KEY,
      date TEXT NOT NULL,
      person_id TEXT NOT NULL DEFAULT 'U-ME',
      project_id TEXT NOT NULL DEFAULT '',
      item_id TEXT NOT NULL DEFAULT '',
      hours REAL,
      sort_order INTEGER NOT NULL DEFAULT 0,
      payload TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS report_snapshots (
      id TEXT PRIMARY KEY,
      period TEXT NOT NULL,
      sort_order INTEGER NOT NULL DEFAULT 0,
      payload TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS notifications (
      id TEXT PRIMARY KEY,
      timestamp TEXT NOT NULL,
      read INTEGER NOT NULL DEFAULT 0,
      sort_order INTEGER NOT NULL DEFAULT 0,
      payload TEXT NOT NULL
    );
  `);
}

function getMeta(db: DatabaseSync, key: string): string | null {
  const row = db.prepare('SELECT value FROM meta WHERE key = ?').get(key) as { value?: string } | undefined;
  return typeof row?.value === 'string' ? row.value : null;
}

function setMeta(db: DatabaseSync, key: string, value: string): void {
  db.prepare('INSERT INTO meta(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(
    key,
    value
  );
}

export function allocateNextId(db: DatabaseSync, prefix: string, existingIds: string[] = [], padWidth = 3): string {
  const metaKey = `seq:${prefix}`;
  const stored = Number(getMeta(db, metaKey) || '0');
  const re = new RegExp(`^${prefix}-(\\d+)$`);
  let maxExisting = stored;
  for (const id of existingIds) {
    const m = re.exec(id);
    if (m) {
      const n = Number(m[1]);
      if (n > maxExisting) maxExisting = n;
    }
  }
  const next = maxExisting + 1;
  setMeta(db, metaKey, String(next));
  return `${prefix}-${String(next).padStart(padWidth, '0')}`;
}

function syncSequencesFromData(db: DatabaseSync, data: Record<string, unknown>): void {
  const pairs: Array<[string, unknown, number]> = [
    ['P', data.projects, 3],
    ['U', data.people, 2],
    ['WI', data.workItems, 3],
    ['MTG', data.meetings, 3],
    ['F', data.files, 3],
    ['CT', data.contracts, 3],
    ['SIG', data.signals, 3],
    ['WL', data.worklogs, 3],
  ];
  for (const [prefix, list] of pairs) {
    if (!Array.isArray(list)) continue;
    const metaKey = `seq:${prefix}`;
    let maxNum = Number(getMeta(db, metaKey) || '0');
    const re = new RegExp(`^${prefix}-(\\d+)$`);
    for (const item of list) {
      const id = (item as { id?: unknown })?.id;
      if (typeof id === 'string') {
        const m = re.exec(id);
        if (m) {
          const n = Number(m[1]);
          if (n > maxNum) maxNum = n;
        }
      }
    }
    setMeta(db, metaKey, String(maxNum));
  }
}

export function writeWorkspaceToDb(db: DatabaseSync, rawData: unknown): void {
  if (!rawData || typeof rawData !== 'object') {
    throw new Error('无效的工作区数据，拒绝写入数据库。');
  }
  const data = rawData as Record<string, unknown>;

  db.exec('BEGIN IMMEDIATE');
  try {
    const tables = [
      'projects',
      'people',
      'work_items',
      'signals',
      'meetings',
      'files',
      'contracts',
      'worklogs',
      'report_snapshots',
      'notifications',
    ];
    for (const t of tables) {
      db.exec(`DELETE FROM ${t}`);
    }

    const insertProject = db.prepare(
      'INSERT INTO projects(id, code, name, archived, sort_order, payload) VALUES(?, ?, ?, ?, ?, ?)'
    );
    if (Array.isArray(data.projects)) {
      data.projects.forEach((p, idx) => {
        const obj = p as Record<string, unknown>;
        insertProject.run(
          String(obj.id || `P-${idx + 1}`),
          String(obj.code || ''),
          String(obj.name || ''),
          obj.archived ? 1 : 0,
          idx,
          JSON.stringify(obj)
        );
      });
    }

    const insertPerson = db.prepare('INSERT INTO people(id, name, sort_order, payload) VALUES(?, ?, ?, ?)');
    if (Array.isArray(data.people)) {
      data.people.forEach((p, idx) => {
        const obj = p as Record<string, unknown>;
        insertPerson.run(String(obj.id || `U-${idx + 1}`), String(obj.name || ''), idx, JSON.stringify(obj));
      });
    }

    const insertWorkItem = db.prepare(
      'INSERT INTO work_items(id, project_id, status, owner_id, last_moved_at, sort_order, payload) VALUES(?, ?, ?, ?, ?, ?, ?)'
    );
    if (Array.isArray(data.workItems)) {
      data.workItems.forEach((w, idx) => {
        const obj = w as Record<string, unknown>;
        insertWorkItem.run(
          String(obj.id || `WI-${idx + 1}`),
          String(obj.projectId || ''),
          String(obj.status || '未开始'),
          String(obj.ownerId || ''),
          String(obj.lastMovedAt || ''),
          idx,
          JSON.stringify(obj)
        );
      });
    }

    const insertSignal = db.prepare('INSERT INTO signals(id, project_id, sort_order, payload) VALUES(?, ?, ?, ?)');
    if (Array.isArray(data.signals)) {
      data.signals.forEach((s, idx) => {
        const obj = s as Record<string, unknown>;
        insertSignal.run(String(obj.id || `SIG-${idx + 1}`), String(obj.projectId || ''), idx, JSON.stringify(obj));
      });
    }

    const insertMeeting = db.prepare('INSERT INTO meetings(id, project_id, sort_order, payload) VALUES(?, ?, ?, ?)');
    if (Array.isArray(data.meetings)) {
      data.meetings.forEach((m, idx) => {
        const obj = m as Record<string, unknown>;
        insertMeeting.run(String(obj.id || `MTG-${idx + 1}`), String(obj.projectId || ''), idx, JSON.stringify(obj));
      });
    }

    const insertFile = db.prepare(
      'INSERT INTO files(id, project_id, folder, relative_path, status, sort_order, payload) VALUES(?, ?, ?, ?, ?, ?, ?)'
    );
    if (Array.isArray(data.files)) {
      data.files.forEach((f, idx) => {
        const obj = f as Record<string, unknown>;
        insertFile.run(
          String(obj.id || `F-${idx + 1}`),
          String(obj.projectId || ''),
          String(obj.folder || ''),
          String(obj.relativePath || ''),
          String(obj.status || 'ok'),
          idx,
          JSON.stringify(obj)
        );
      });
    }

    const insertContract = db.prepare(
      'INSERT INTO contracts(id, project_id, direction, sort_order, payload) VALUES(?, ?, ?, ?, ?)'
    );
    if (Array.isArray(data.contracts)) {
      data.contracts.forEach((c, idx) => {
        const obj = c as Record<string, unknown>;
        insertContract.run(
          String(obj.id || `CT-${idx + 1}`),
          String(obj.projectId || ''),
          String(obj.direction || 'receivable'),
          idx,
          JSON.stringify(obj)
        );
      });
    }

    const insertWorklog = db.prepare(
      'INSERT INTO worklogs(id, date, person_id, project_id, item_id, hours, sort_order, payload) VALUES(?, ?, ?, ?, ?, ?, ?, ?)'
    );
    if (Array.isArray(data.worklogs)) {
      data.worklogs.forEach((wl, idx) => {
        const obj = wl as Record<string, unknown>;
        const hrs = obj.hours === null || obj.hours === undefined || obj.hours === '' ? null : Number(obj.hours);
        insertWorklog.run(
          String(obj.id || `WL-${idx + 1}`),
          String(obj.date || ''),
          String(obj.personId || 'U-ME'),
          String(obj.projectId || ''),
          String(obj.itemId || ''),
          Number.isFinite(hrs) ? hrs : null,
          idx,
          JSON.stringify(obj)
        );
      });
    }

    const insertSnapshot = db.prepare(
      'INSERT INTO report_snapshots(id, period, sort_order, payload) VALUES(?, ?, ?, ?)'
    );
    if (Array.isArray(data.reportSnapshots)) {
      data.reportSnapshots.forEach((snap, idx) => {
        const obj = snap as Record<string, unknown>;
        insertSnapshot.run(String(obj.id || `SNAP-${idx + 1}`), String(obj.period || ''), idx, JSON.stringify(obj));
      });
    }

    const insertNotif = db.prepare(
      'INSERT INTO notifications(id, timestamp, read, sort_order, payload) VALUES(?, ?, ?, ?, ?)'
    );
    if (Array.isArray(data.notifications)) {
      data.notifications.slice(0, 200).forEach((n, idx) => {
        const obj = n as Record<string, unknown>;
        insertNotif.run(
          String(obj.id || `N-${idx + 1}`),
          String(obj.timestamp || ''),
          obj.read ? 1 : 0,
          idx,
          JSON.stringify(obj)
        );
      });
    }

    setMeta(
      db,
      'ui_state',
      JSON.stringify({
        theme: data.theme === 'dark' ? 'dark' : 'light',
        tabs: Array.isArray(data.tabs) ? data.tabs : [],
        activeTabId: typeof data.activeTabId === 'string' ? data.activeTabId : 'T-1',
        hoursPerDay: typeof data.hoursPerDay === 'number' && data.hoursPerDay > 0 ? data.hoursPerDay : 8,
      })
    );
    setMeta(db, 'initialized', '1');
    setMeta(db, 'updated_at', new Date().toISOString());
    syncSequencesFromData(db, data);

    db.exec('COMMIT');
  } catch (error) {
    try {
      db.exec('ROLLBACK');
    } catch {}
    throw error;
  }
}

export function readWorkspaceFromDb(db: DatabaseSync): Record<string, unknown> | null {
  if (getMeta(db, 'initialized') !== '1') {
    return null;
  }
  const readRows = (table: string): unknown[] =>
    (db.prepare(`SELECT payload FROM ${table} ORDER BY sort_order ASC`).all() as Array<{ payload: string }>).map((r) =>
      JSON.parse(r.payload)
    );

  let uiState: Record<string, unknown> = {};
  try {
    const rawUi = getMeta(db, 'ui_state');
    if (rawUi) uiState = JSON.parse(rawUi) as Record<string, unknown>;
  } catch {}

  const seqMap: Record<string, number> = {};
  const seqRows = db.prepare("SELECT key, value FROM meta WHERE key LIKE 'seq:%'").all() as Array<{
    key: string;
    value: string;
  }>;
  for (const row of seqRows) {
    seqMap[row.key.slice(4)] = Number(row.value) || 0;
  }

  return {
    projects: readRows('projects'),
    people: readRows('people'),
    workItems: readRows('work_items'),
    signals: readRows('signals'),
    meetings: readRows('meetings'),
    files: readRows('files'),
    contracts: readRows('contracts'),
    worklogs: readRows('worklogs'),
    reportSnapshots: readRows('report_snapshots'),
    notifications: readRows('notifications'),
    theme: uiState.theme === 'dark' ? 'dark' : 'light',
    tabs: Array.isArray(uiState.tabs) ? uiState.tabs : undefined,
    activeTabId: typeof uiState.activeTabId === 'string' ? uiState.activeTabId : undefined,
    hoursPerDay: typeof uiState.hoursPerDay === 'number' && uiState.hoursPerDay > 0 ? uiState.hoursPerDay : 8,
    idSequences: seqMap,
  };
}

/**
 * Safe, auditable JSON -> SQLite migration.
 * Never modifies or deletes original pmbook-workspace.json; writes a timestamped .bak first.
 */
export function migrateLegacyJsonIfNeeded(dataDir: string, db: DatabaseSync): MigrationReport {
  if (getMeta(db, 'initialized') === '1') {
    return { migrated: false };
  }
  const legacyPath = path.join(dataDir, LEGACY_JSON_FILENAME);
  if (!fs.existsSync(legacyPath)) {
    return { migrated: false };
  }

  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const backupPath = path.join(dataDir, `${LEGACY_JSON_FILENAME}.bak.${stamp}`);
  fs.copyFileSync(legacyPath, backupPath);

  const rawText = fs.readFileSync(legacyPath, 'utf8');
  const parsed = JSON.parse(rawText) as Record<string, unknown>;
  const warnings: string[] = [];

  if (!Array.isArray(parsed.projects)) warnings.push('旧 JSON 缺少 projects 数组，已按空数组导入');
  if (!Array.isArray(parsed.workItems)) warnings.push('旧 JSON 缺少 workItems 数组，已按空数组导入');

  writeWorkspaceToDb(db, parsed);

  const counts = {
    projects: Array.isArray(parsed.projects) ? parsed.projects.length : 0,
    people: Array.isArray(parsed.people) ? parsed.people.length : 0,
    workItems: Array.isArray(parsed.workItems) ? parsed.workItems.length : 0,
    signals: Array.isArray(parsed.signals) ? parsed.signals.length : 0,
    meetings: Array.isArray(parsed.meetings) ? parsed.meetings.length : 0,
    files: Array.isArray(parsed.files) ? parsed.files.length : 0,
    contracts: Array.isArray(parsed.contracts) ? parsed.contracts.length : 0,
    worklogs: Array.isArray(parsed.worklogs) ? parsed.worklogs.length : 0,
  };

  setMeta(
    db,
    'migration_report',
    JSON.stringify({ at: new Date().toISOString(), source: legacyPath, backupPath, counts, warnings })
  );

  return { migrated: true, backupPath, counts, warnings };
}

export function getBackupDir(dataDir: string): string {
  return path.join(dataDir, 'backups');
}

export function runDailyBackupIfNeeded(dataDir: string, db: DatabaseSync, keepCount = 14): string | null {
  if (getMeta(db, 'initialized') !== '1') return null;
  const now = new Date();
  const dateStr = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
  const backupDir = getBackupDir(dataDir);
  fs.mkdirSync(backupDir, { recursive: true });
  const target = path.join(backupDir, `pmbook-${dateStr}.db`);
  if (fs.existsSync(target)) return null;

  const escaped = target.replace(/'/g, "''");
  db.exec(`VACUUM INTO '${escaped}'`);

  // Prune older daily backups beyond keepCount
  const all = fs
    .readdirSync(backupDir)
    .filter((f) => /^pmbook-\d{4}-\d{2}-\d{2}\.db$/.test(f))
    .sort()
    .reverse();
  for (const oldFile of all.slice(keepCount)) {
    try {
      fs.unlinkSync(path.join(backupDir, oldFile));
    } catch {}
  }
  return target;
}

export function exportDatabaseBackup(db: DatabaseSync, targetFilePath: string): void {
  fs.mkdirSync(path.dirname(targetFilePath), { recursive: true });
  if (fs.existsSync(targetFilePath)) {
    fs.unlinkSync(targetFilePath);
  }
  const escaped = targetFilePath.replace(/'/g, "''");
  db.exec(`VACUUM INTO '${escaped}'`);
}

export function listBackups(dataDir: string): BackupInfo[] {
  const backupDir = getBackupDir(dataDir);
  if (!fs.existsSync(backupDir)) return [];
  return fs
    .readdirSync(backupDir)
    .filter((f) => f.endsWith('.db'))
    .map((name) => {
      const filePath = path.join(backupDir, name);
      const st = fs.statSync(filePath);
      return {
        name,
        filePath,
        sizeBytes: st.size,
        createdAt: st.mtime.toISOString().slice(0, 19).replace('T', ' '),
      };
    })
    .sort((a, b) => b.name.localeCompare(a.name));
}

export function computeFileQuickHash(filePath: string): string {
  try {
    const fd = fs.openSync(filePath, 'r');
    try {
      const stat = fs.fstatSync(fd);
      const sampleLen = Math.min(stat.size, 65536);
      const buf = Buffer.alloc(sampleLen);
      fs.readSync(fd, buf, 0, sampleLen, 0);
      return crypto
        .createHash('sha256')
        .update(String(stat.size))
        .update(':')
        .update(buf)
        .digest('hex')
        .slice(0, 16);
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return '';
  }
}
