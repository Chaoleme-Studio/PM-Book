#!/usr/bin/env node
/**
 * PM Book Unified Same-Core Local CLI
 * Directly reads & writes the SQLite workspace (`pmbook.db`) via built-in `node:sqlite`,
 * sharing identical schema, monotonic non-reusable IDs, and business rules with the Electron app.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const DB_FILENAME = 'pmbook.db';
const APP_NAMES = ['PM Book', 'PM Book Dev'];

const VALID_WORK_ITEM_TYPES = ['专项', '需求', '任务', '问题', '风险', '行动项'];
const VALID_LEVELS = ['高', '中', '低'];
const VALID_WORK_ITEM_STATUSES = ['待梳理', '待确认', '未开始', '进行中', '待反馈', '已阻塞', '已搁置', '已完成', '已终止'];
const VALID_MILESTONE_STATUSES = ['未开始', '进行中', '已完成', '已延期'];
const VALID_RISK_KINDS = ['风险', '问题', '决策'];
const VALID_RISK_STATUSES = ['开放', '应对中', '已缓解', '已关闭'];
const VALID_SOURCES = ['cli', 'ai', 'import', 'manual'];

function formatLocalDate(date) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function todayLocalStr(now = new Date()) {
  return formatLocalDate(now);
}

function parseLocalDate(dateStr) {
  const clean = String(dateStr ?? '').trim().slice(0, 10);
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(clean);
  if (!m) return null;
  const dt = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  return Number.isNaN(dt.getTime()) ? null : dt;
}

function isStrictYmd(dateStr) {
  const clean = String(dateStr ?? '').trim();
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(clean);
  if (!m) return false;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  const dt = new Date(y, mo - 1, d);
  return dt.getFullYear() === y && dt.getMonth() === mo - 1 && dt.getDate() === d;
}

function assertStrictYmd(dateStr, label = '日期') {
  const clean = String(dateStr ?? '').trim();
  if (!isStrictYmd(clean)) {
    throw new Error(`无效${label}格式: ${dateStr}（应为 YYYY-MM-DD）`);
  }
  return clean;
}

function getWeekRange(refDateStr = todayLocalStr()) {
  const base = parseLocalDate(refDateStr) ?? new Date();
  const localDay = new Date(base.getFullYear(), base.getMonth(), base.getDate());
  const offsetFromMonday = (localDay.getDay() + 6) % 7;
  const monday = new Date(localDay);
  monday.setDate(localDay.getDate() - offsetFromMonday);
  const sunday = new Date(monday);
  sunday.setDate(monday.getDate() + 6);

  const thursday = new Date(monday);
  thursday.setDate(monday.getDate() + 3);
  const isoYear = thursday.getFullYear();
  const jan4 = new Date(isoYear, 0, 4);
  const jan4Offset = (jan4.getDay() + 6) % 7;
  const week1Monday = new Date(jan4);
  week1Monday.setDate(jan4.getDate() - jan4Offset);
  const isoWeek = Math.floor(Math.round((monday.getTime() - week1Monday.getTime()) / 86400000) / 7) + 1;

  const start = formatLocalDate(monday);
  const end = formatLocalDate(sunday);
  return {
    start,
    end,
    isoYear,
    isoWeek,
    label: `${isoYear}-W${String(isoWeek).padStart(2, '0')} (${start.slice(5, 7)}/${start.slice(8, 10)} - ${end.slice(5, 7)}/${end.slice(8, 10)})`,
  };
}

function isDateInWeek(dateStr, refDateStr = todayLocalStr()) {
  const clean = String(dateStr ?? '').trim().slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(clean)) return false;
  const range = getWeekRange(refDateStr);
  return clean >= range.start && clean <= range.end;
}

function daysBetween(dateStr, refStr = todayLocalStr()) {
  const refDt = parseLocalDate(refStr);
  if (!refDt || !dateStr) return null;
  const exact = parseLocalDate(dateStr);
  if (exact) return Math.max(0, Math.round((refDt.getTime() - exact.getTime()) / 86400000));
  if (/^\d{4}-\d{2}/.test(String(dateStr))) {
    const approx = parseLocalDate(`${String(dateStr).slice(0, 7)}-15`);
    if (approx) return Math.max(0, Math.round((refDt.getTime() - approx.getTime()) / 86400000));
  }
  return null;
}

function getDefaultBaseDirs() {
  const home = os.homedir();
  if (process.platform === 'darwin') {
    return APP_NAMES.map((name) => ({ name, dir: path.join(home, 'Library', 'Application Support', name) }));
  }
  if (process.platform === 'win32') {
    const base = process.env.APPDATA || path.join(home, 'AppData', 'Roaming');
    return APP_NAMES.map((name) => ({ name, dir: path.join(base, name) }));
  }
  const base = process.env.XDG_CONFIG_HOME || path.join(home, '.config');
  return APP_NAMES.map((name) => ({ name, dir: path.join(base, name) }));
}

function resolveFileOrDirDbPath(rawPath) {
  const resolved = path.resolve(rawPath);
  if (fs.existsSync(resolved) && fs.statSync(resolved).isDirectory()) {
    return path.join(resolved, DB_FILENAME);
  }
  return resolved;
}

function getFileMtimeWithWal(filePath) {
  let mtimeMs = fs.statSync(filePath).mtimeMs;
  const walPath = `${filePath}-wal`;
  if (fs.existsSync(walPath)) {
    try {
      mtimeMs = Math.max(mtimeMs, fs.statSync(walPath).mtimeMs);
    } catch {
      // Ignore transient WAL file removal during mtime check
    }
  }
  return mtimeMs;
}

function resolveTargetStore(explicitArg) {
  // 0. Explicit --data argument
  if (explicitArg && String(explicitArg).trim()) {
    const dbPath = resolveFileOrDirDbPath(String(explicitArg).trim());
    return {
      dbPath,
      source: '--data',
      exists: fs.existsSync(dbPath),
      warning: null,
    };
  }

  // 1. Environment variable override (PMBOOK_DATA / PMBOOK_DB)
  const envData = String(process.env.PMBOOK_DATA || '').trim();
  const envDb = String(process.env.PMBOOK_DB || '').trim();
  const envRaw = envData || envDb;
  if (envRaw) {
    const dbPath = resolveFileOrDirDbPath(envRaw);
    return {
      dbPath,
      source: envData ? 'env:PMBOOK_DATA' : 'env:PMBOOK_DB',
      exists: fs.existsSync(dbPath),
      warning: null,
    };
  }

  // 2. Electron settings.json custom dbDir (always prioritized over userData)
  // 2. Collect effective DB candidates across both Prod & Dev app profiles (settings.dbDir prioritized per profile)
  const baseDirs = getDefaultBaseDirs();
  const configuredCandidates = [];
  const existingDefaultCandidates = [];

  for (const { name, dir } of baseDirs) {
    const settingsPath = path.join(dir, 'settings.json');
    let profileHasCustomDir = false;
    if (fs.existsSync(settingsPath)) {
      try {
        const settingsStat = fs.statSync(settingsPath);
        const parsed = JSON.parse(fs.readFileSync(settingsPath, 'utf8'));
        const rawDbDir = typeof parsed?.dbDir === 'string' ? parsed.dbDir.trim() : '';
        if (rawDbDir) {
          profileHasCustomDir = true;
          const configuredDir = path.resolve(rawDbDir);
          const candidateDbPath = path.join(configuredDir, DB_FILENAME);
          const dbExists = fs.existsSync(candidateDbPath);
          let parentDirExists = false;
          try {
            const parentDir = path.dirname(candidateDbPath);
            parentDirExists = fs.existsSync(parentDir) && fs.statSync(parentDir).isDirectory();
          } catch {
            // Unreachable parent directory stays marked dirExists = false
          }
          configuredCandidates.push({
            appName: name,
            settingsMtimeMs: settingsStat.mtimeMs,
            mtimeMs: dbExists ? getFileMtimeWithWal(candidateDbPath) : settingsStat.mtimeMs,
            dbPath: candidateDbPath,
            configuredDir,
            exists: dbExists,
            dirExists: parentDirExists,
            unavailable: !dbExists,
            source: `settings.dbDir (${name})`,
          });
        }
      } catch {
        // Skip unreadable or malformed settings.json in this profile
      }
    }

    if (!profileHasCustomDir) {
      const dbPath = path.join(dir, DB_FILENAME);
      if (fs.existsSync(dbPath)) {
        existingDefaultCandidates.push({
          appName: name,
          mtimeMs: getFileMtimeWithWal(dbPath),
          dbPath,
          exists: true,
          source: `userData (${name})`,
        });
      }
    }
  }

  // Deduplicate active candidates by resolved path across all profiles
  const allActive = [...configuredCandidates, ...existingDefaultCandidates];
  const uniqueMap = new Map();
  for (const c of allActive) {
    const norm = process.platform === 'darwin' || process.platform === 'win32' ? c.dbPath.toLowerCase() : c.dbPath;
    if (!uniqueMap.has(norm)) uniqueMap.set(norm, c);
  }
  const uniqueCandidates = [...uniqueMap.values()];

  if (configuredCandidates.length > 0) {
    configuredCandidates.sort((a, b) => b.settingsMtimeMs - a.settingsMtimeMs);
    const chosen = configuredCandidates[0];
    const ambiguous = uniqueCandidates.length > 1;
    const warning = chosen.unavailable
      ? chosen.dirExists
        ? `[pmbook] 错误：${chosen.appName} 在 settings.json 中配置了自定义目录 ${chosen.configuredDir}，但其中未找到 ${DB_FILENAME}（已阻止自动新建空库或回退旧库；请确认挂载盘或显式传 --data）`
        : `[pmbook] 错误：${chosen.appName} 在 settings.json 中配置了自定义目录 ${chosen.configuredDir}，但该目录当前不存在或不可访问（已阻止静默回退到旧默认库）`
      : ambiguous
        ? `[pmbook] 注意：检测到多个活动数据库（${uniqueCandidates.map((c) => `${c.appName}: ${c.dbPath}`).join(' | ')}）；只读查询暂选 ${chosen.appName}，写入命令需显式传 --data 或设置 PMBOOK_DATA`
        : null;
    return {
      dbPath: chosen.dbPath,
      source: chosen.source,
      exists: chosen.exists,
      dirExists: Boolean(chosen.dirExists),
      unavailable: Boolean(chosen.unavailable),
      configuredDir: chosen.configuredDir,
      ambiguous,
      candidates: uniqueCandidates.map((c) => ({
        appName: c.appName,
        dbPath: c.dbPath,
        source: c.source,
        exists: c.exists,
        unavailable: Boolean(c.unavailable),
      })),
      warning,
    };
  }

  if (existingDefaultCandidates.length > 0) {
    existingDefaultCandidates.sort((a, b) => b.mtimeMs - a.mtimeMs);
    const chosen = existingDefaultCandidates[0];
    const ambiguous = existingDefaultCandidates.length > 1;
    const warning = ambiguous
      ? `[pmbook] 注意：检测到多个候选数据库（${existingDefaultCandidates.map((c) => `${c.appName}: ${c.dbPath}`).join(' | ')}）；只读查询暂选最近修改库，写入命令需显式传 --data 或设置 PMBOOK_DATA`
      : null;
    return {
      dbPath: chosen.dbPath,
      source: chosen.source,
      exists: true,
      ambiguous,
      candidates: existingDefaultCandidates.map((c) => ({ appName: c.appName, dbPath: c.dbPath, source: c.source, exists: true })),
      warning,
    };
  }

  const fallback = baseDirs[0];
  return {
    dbPath: path.join(fallback.dir, DB_FILENAME),
    source: `default (${fallback.name})`,
    exists: false,
    ambiguous: false,
    candidates: [],
    warning: null,
  };
}

const SCHEMA_DDL = `
  CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS projects (id TEXT PRIMARY KEY, code TEXT NOT NULL, name TEXT NOT NULL, archived INTEGER NOT NULL DEFAULT 0, sort_order INTEGER NOT NULL DEFAULT 0, payload TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS people (id TEXT PRIMARY KEY, name TEXT NOT NULL, sort_order INTEGER NOT NULL DEFAULT 0, payload TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS work_items (id TEXT PRIMARY KEY, project_id TEXT NOT NULL DEFAULT '', status TEXT NOT NULL, owner_id TEXT NOT NULL DEFAULT '', last_moved_at TEXT NOT NULL DEFAULT '', sort_order INTEGER NOT NULL DEFAULT 0, payload TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS signals (id TEXT PRIMARY KEY, project_id TEXT NOT NULL DEFAULT '', sort_order INTEGER NOT NULL DEFAULT 0, payload TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS meetings (id TEXT PRIMARY KEY, project_id TEXT NOT NULL DEFAULT '', sort_order INTEGER NOT NULL DEFAULT 0, payload TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS files (id TEXT PRIMARY KEY, project_id TEXT NOT NULL DEFAULT '', folder TEXT NOT NULL DEFAULT '', relative_path TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT 'ok', sort_order INTEGER NOT NULL DEFAULT 0, payload TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS contracts (id TEXT PRIMARY KEY, project_id TEXT NOT NULL DEFAULT '', direction TEXT NOT NULL DEFAULT 'receivable', sort_order INTEGER NOT NULL DEFAULT 0, payload TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS worklogs (id TEXT PRIMARY KEY, date TEXT NOT NULL, person_id TEXT NOT NULL DEFAULT 'U-ME', project_id TEXT NOT NULL DEFAULT '', item_id TEXT NOT NULL DEFAULT '', hours REAL, sort_order INTEGER NOT NULL DEFAULT 0, payload TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS report_snapshots (id TEXT PRIMARY KEY, period TEXT NOT NULL, sort_order INTEGER NOT NULL DEFAULT 0, payload TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS notifications (id TEXT PRIMARY KEY, timestamp TEXT NOT NULL, read INTEGER NOT NULL DEFAULT 0, sort_order INTEGER NOT NULL DEFAULT 0, payload TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS notes (id TEXT PRIMARY KEY, project_id TEXT NOT NULL DEFAULT '', pinned INTEGER NOT NULL DEFAULT 0, updated_at TEXT NOT NULL DEFAULT '', sort_order INTEGER NOT NULL DEFAULT 0, payload TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS milestones (id TEXT PRIMARY KEY, project_id TEXT NOT NULL DEFAULT '', target_date TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT '未开始', sort_order INTEGER NOT NULL DEFAULT 0, payload TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS risks (id TEXT PRIMARY KEY, project_id TEXT NOT NULL DEFAULT '', level TEXT NOT NULL DEFAULT '中', status TEXT NOT NULL DEFAULT '开放', sort_order INTEGER NOT NULL DEFAULT 0, payload TEXT NOT NULL);
`;

function createEmptyData() {
  return {
    projects: [],
    people: [{ id: 'U-ME', name: '我自己', short: '我', title: '项目经理', dept: '项目管理', capacityHours: 40, tags: ['负责人'] }],
    workItems: [],
    signals: [],
    meetings: [],
    files: [],
    contracts: [],
    worklogs: [],
    reportSnapshots: [],
    notifications: [],
    notes: [],
    milestones: [],
    risks: [],
    workspaceConfig: null,
    hoursPerDay: 8,
    idSequences: {},
    theme: 'light',
    tabs: [{ id: 'T-1', route: 'cockpit', projectId: null, label: '指挥中心', color: '#3B5BDB' }],
    activeTabId: 'T-1',
  };
}

function stripHtml(html) {
  return String(html || '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/\s+/g, ' ')
    .trim();
}

function plainTextToHtml(text) {
  const clean = String(text || '').trim();
  if (!clean) return '';
  return clean
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) =>
      `<p>${line.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')}</p>`
    )
    .join('');
}

function openSqliteDb(storePath, { write }) {
  if (!write && !fs.existsSync(storePath)) {
    throw new Error(`未找到 SQLite 数据库: ${storePath}（请先启动 PM Book 或执行写入命令初始化）`);
  }
  if (write) {
    fs.mkdirSync(path.dirname(storePath), { recursive: true });
  }
  const db = new DatabaseSync(storePath);
  db.exec('PRAGMA busy_timeout = 5000;');
  const modeRow = db.prepare('PRAGMA journal_mode').get();
  if (write && String(modeRow?.journal_mode || '').toLowerCase() !== 'wal') {
    const deadline = Date.now() + 5000;
    while (true) {
      try {
        db.exec('PRAGMA journal_mode = WAL;');
        break;
      } catch (err) {
        if (Date.now() >= deadline || !/busy|locked/i.test(String(err?.message || ''))) {
          throw err;
        }
      }
    }
  }
  return db;
}

function assertSqliteTarget(storePath) {
  if (path.extname(storePath).toLowerCase() === '.json') {
    throw new Error(`不支持将 JSON 文件作为工作区数据库：${storePath}；请使用 SQLite 数据库路径。`);
  }
  if (!fs.existsSync(storePath)) return;
  const stat = fs.statSync(storePath);
  if (!stat.isFile()) throw new Error(`数据库路径不是普通文件：${storePath}`);
  if (stat.size === 0) return;
  // Validate before opening SQLite or creating WAL files; an arbitrary existing
  // file (including JSON with another extension) must never be modified.
  const fd = fs.openSync(storePath, 'r');
  try {
    const header = Buffer.alloc(16);
    if (fs.readSync(fd, header, 0, header.length, 0) !== header.length ||
        !header.equals(Buffer.from('SQLite format 3\0', 'utf8'))) {
      throw new Error(`数据库文件不是 SQLite 格式：${storePath}；原文件未更改。`);
    }
  } finally {
    fs.closeSync(fd);
  }
}

function readSqliteContext(db, storePath) {
  const existingTables = new Set(
    db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((r) => r.name)
  );
  if (!existingTables.has('meta')) {
    return { kind: 'sqlite', storePath, data: createEmptyData(), db, initialized: false, inTransaction: false, needsInitSeed: false };
  }

  const initRow = db.prepare("SELECT value FROM meta WHERE key = 'initialized'").get();
  if (initRow?.value !== '1') {
    return { kind: 'sqlite', storePath, data: createEmptyData(), db, initialized: false, inTransaction: false, needsInitSeed: false };
  }

  const readRows = (t) =>
    existingTables.has(t)
      ? db.prepare(`SELECT payload FROM ${t} ORDER BY sort_order ASC`).all().map((r) => JSON.parse(r.payload))
      : [];
  let ui = {};
  try {
    const uiRow = db.prepare("SELECT value FROM meta WHERE key = 'ui_state'").get();
    if (uiRow?.value) ui = JSON.parse(uiRow.value);
  } catch {
    // Fall back to default UI state when stored metadata JSON is malformed
  }
  let workspaceConfig = null;
  try {
    const cfgRow = db.prepare("SELECT value FROM meta WHERE key = 'workspace_config'").get();
    if (cfgRow?.value) workspaceConfig = JSON.parse(cfgRow.value);
  } catch {
    // Fall back to null workspaceConfig when stored metadata JSON is malformed
  }
  const idSequences = {};
  for (const row of db.prepare("SELECT key, value FROM meta WHERE key LIKE 'seq:%'").all()) {
    idSequences[row.key.slice(4)] = Number(row.value) || 0;
  }
  const revRow = db.prepare("SELECT value FROM meta WHERE key = 'revision'").get();
  const revision = Number(revRow?.value || '0') || 0;

  return {
    kind: 'sqlite',
    storePath,
    db,
    initialized: true,
    inTransaction: false,
    needsInitSeed: false,
    data: {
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
      notes: readRows('notes'),
      milestones: readRows('milestones'),
      risks: readRows('risks'),
      workspaceConfig,
      theme: ui.theme === 'dark' ? 'dark' : 'light',
      tabs: Array.isArray(ui.tabs) && ui.tabs.length ? ui.tabs : createEmptyData().tabs,
      activeTabId: ui.activeTabId || 'T-1',
      hoursPerDay: typeof ui.hoursPerDay === 'number' && ui.hoursPerDay > 0 ? ui.hoursPerDay : 8,
      idSequences,
      revision,
    },
  };
}

function loadStoreForCommand(storePath, isWriteCmd) {
  const db = openSqliteDb(storePath, { write: isWriteCmd });
  if (!isWriteCmd) {
    try {
      db.exec('BEGIN');
      try {
        const ctx = readSqliteContext(db, storePath);
        db.exec('COMMIT');
        return ctx;
      } catch (err) {
        try { db.exec('ROLLBACK'); } catch { /* ignore secondary rollback error */ }
        throw err;
      }
    } catch (err) {
      db.close();
      throw err;
    }
  }

  // Write commands: acquire BEGIN IMMEDIATE BEFORE reading rows or seq:* from SQLite
  try {
    db.exec('BEGIN IMMEDIATE');
    db.exec(SCHEMA_DDL);
    const ctx = readSqliteContext(db, storePath);
    ctx.inTransaction = true;
    ctx.needsInitSeed = !ctx.initialized;
    return ctx;
  } catch (err) {
    try { db.exec('ROLLBACK'); } catch { /* ignore secondary rollback error */ }
    db.close();
    throw err;
  }
}

const SQLITE_TABLE_WRITERS = {
  projects: {
    defaultPosition: 'prepend',
    sql: `INSERT INTO projects(id, code, name, archived, sort_order, payload)
          VALUES(?, ?, ?, ?, ?, ?)
          ON CONFLICT(id) DO UPDATE SET
            code = excluded.code,
            name = excluded.name,
            archived = excluded.archived,
            payload = excluded.payload`,
    params: (p, sortOrder) => [p.id, p.code || '', p.name || '', p.archived ? 1 : 0, sortOrder, JSON.stringify(p)],
  },
  people: {
    defaultPosition: 'append',
    sql: `INSERT INTO people(id, name, sort_order, payload)
          VALUES(?, ?, ?, ?)
          ON CONFLICT(id) DO UPDATE SET
            name = excluded.name,
            payload = excluded.payload`,
    params: (p, sortOrder) => [p.id, p.name || '', sortOrder, JSON.stringify(p)],
  },
  work_items: {
    defaultPosition: 'prepend',
    sql: `INSERT INTO work_items(id, project_id, status, owner_id, last_moved_at, sort_order, payload)
          VALUES(?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(id) DO UPDATE SET
            project_id = excluded.project_id,
            status = excluded.status,
            owner_id = excluded.owner_id,
            last_moved_at = excluded.last_moved_at,
            payload = excluded.payload`,
    params: (w, sortOrder) => [w.id, w.projectId || '', w.status || '未开始', w.ownerId || '', w.lastMovedAt || '', sortOrder, JSON.stringify(w)],
  },
  worklogs: {
    defaultPosition: 'prepend',
    sql: `INSERT INTO worklogs(id, date, person_id, project_id, item_id, hours, sort_order, payload)
          VALUES(?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(id) DO UPDATE SET
            date = excluded.date,
            person_id = excluded.person_id,
            project_id = excluded.project_id,
            item_id = excluded.item_id,
            hours = excluded.hours,
            payload = excluded.payload`,
    params: (wl, sortOrder) => {
      const h = wl.hours === null || wl.hours === undefined || wl.hours === '' ? null : Number(wl.hours);
      return [wl.id, wl.date || '', wl.personId || 'U-ME', wl.projectId || '', wl.itemId || '', Number.isFinite(h) ? h : null, sortOrder, JSON.stringify(wl)];
    },
  },
  milestones: {
    defaultPosition: 'append',
    sql: `INSERT INTO milestones(id, project_id, target_date, status, sort_order, payload)
          VALUES(?, ?, ?, ?, ?, ?)
          ON CONFLICT(id) DO UPDATE SET
            project_id = excluded.project_id,
            target_date = excluded.target_date,
            status = excluded.status,
            payload = excluded.payload`,
    params: (ms, sortOrder) => [ms.id, ms.projectId || '', ms.targetDate || '', ms.status || '未开始', sortOrder, JSON.stringify(ms)],
  },
  risks: {
    defaultPosition: 'prepend',
    sql: `INSERT INTO risks(id, project_id, level, status, sort_order, payload)
          VALUES(?, ?, ?, ?, ?, ?)
          ON CONFLICT(id) DO UPDATE SET
            project_id = excluded.project_id,
            level = excluded.level,
            status = excluded.status,
            payload = excluded.payload`,
    params: (r, sortOrder) => [r.id, r.projectId || '', r.level || '中', r.status || '开放', sortOrder, JSON.stringify(r)],
  },
  notes: {
    defaultPosition: 'prepend',
    sql: `INSERT INTO notes(id, project_id, pinned, updated_at, sort_order, payload)
          VALUES(?, ?, ?, ?, ?, ?)
          ON CONFLICT(id) DO UPDATE SET
            project_id = excluded.project_id,
            pinned = excluded.pinned,
            updated_at = excluded.updated_at,
            payload = excluded.payload`,
    params: (nt, sortOrder) => [nt.id, nt.projectId || '', nt.pinned ? 1 : 0, nt.updatedAt || '', sortOrder, JSON.stringify(nt)],
  },
  meetings: {
    defaultPosition: 'prepend',
    sql: `INSERT INTO meetings(id, project_id, sort_order, payload)
          VALUES(?, ?, ?, ?)
          ON CONFLICT(id) DO UPDATE SET
            project_id = excluded.project_id,
            payload = excluded.payload`,
    params: (m, sortOrder) => [m.id, m.projectId || '', sortOrder, JSON.stringify(m)],
  },
};

function commitSqliteMutation(ctx, tableWrites = {}) {
  const { db, data } = ctx;
  const setMeta = db.prepare('INSERT INTO meta(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value');
  const startedHere = !ctx.inTransaction;
  if (startedHere) db.exec('BEGIN IMMEDIATE');
  try {
    if (ctx.needsInitSeed) {
      const defaults = createEmptyData();
      const peopleWriter = SQLITE_TABLE_WRITERS.people;
      const peopleStmt = db.prepare(peopleWriter.sql);
      defaults.people.forEach((p, idx) => {
        peopleStmt.run(...peopleWriter.params(p, idx));
      });
      if (data.workspaceConfig && typeof data.workspaceConfig === 'object') {
        setMeta.run('workspace_config', JSON.stringify(data.workspaceConfig));
      }
      setMeta.run(
        'ui_state',
        JSON.stringify({ theme: data.theme, tabs: data.tabs, activeTabId: data.activeTabId, hoursPerDay: data.hoursPerDay || 8 })
      );
      setMeta.run('initialized', '1');
    }

    for (const [table, rows] of Object.entries(tableWrites)) {
      if (table === 'sequences' || table === 'deletes') continue;
      if (!Array.isArray(rows) || rows.length === 0) continue;
      const writer = SQLITE_TABLE_WRITERS[table];
      if (!writer) throw new Error(`不支持的局部表写入: ${table}`);

      const bounds = db.prepare(`SELECT MIN(sort_order) AS minOrder, MAX(sort_order) AS maxOrder FROM ${table}`).get();
      let nextMin = typeof bounds?.minOrder === 'number' ? bounds.minOrder - 1 : 0;
      let nextMax = typeof bounds?.maxOrder === 'number' ? bounds.maxOrder + 1 : 0;
      const stmt = db.prepare(writer.sql);
      for (const row of rows) {
        const sortOrder = writer.defaultPosition === 'append' ? nextMax++ : nextMin--;
        stmt.run(...writer.params(row, sortOrder));
      }
    }

    if (tableWrites.deletes && typeof tableWrites.deletes === 'object') {
      for (const [table, ids] of Object.entries(tableWrites.deletes)) {
        if (!SQLITE_TABLE_WRITERS[table] || !Array.isArray(ids) || ids.length === 0) continue;
        const delStmt = db.prepare(`DELETE FROM ${table} WHERE id = ?`);
        for (const id of ids) {
          if (typeof id === 'string' && id) delStmt.run(id);
        }
      }
    }

    if (Array.isArray(tableWrites.sequences)) {
      const getMetaStmt = db.prepare('SELECT value FROM meta WHERE key = ?');
      for (const prefix of tableWrites.sequences) {
        const key = `seq:${prefix}`;
        const localVal = Number(data.idSequences?.[prefix] || 0);
        const currRow = getMetaStmt.get(key);
        const finalVal = Math.max(Number(currRow?.value || 0), localVal);
        setMeta.run(key, String(finalVal));
      }
    }

    setMeta.run('updated_at', new Date().toISOString());
    const revRow = db.prepare("SELECT value FROM meta WHERE key = 'revision'").get();
    const nextRevision = (Number(revRow?.value || '0') || 0) + 1;
    setMeta.run('revision', String(nextRevision));
    db.exec('COMMIT');
    ctx.inTransaction = false;
    ctx.initialized = true;
    ctx.needsInitSeed = false;
    data.revision = nextRevision;
  } catch (err) {
    try { db.exec('ROLLBACK'); } catch { /* ignore secondary rollback error */ }
    ctx.inTransaction = false;
    throw err;
  }
}

function createActivityId() {
  return `ACT-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6).padEnd(4, '0')}`;
}

function allocateId(data, prefix, list, pad = 3) {
  if (!data.idSequences) data.idSequences = {};
  let maxNum = Number(data.idSequences[prefix] || 0);
  const re = new RegExp(`^${prefix}-(\\d+)$`);
  for (const item of list) {
    const m = re.exec(String(item?.id || ''));
    if (m) maxNum = Math.max(maxNum, Number(m[1]));
  }
  const next = maxNum + 1;
  data.idSequences[prefix] = next;
  return `${prefix}-${String(next).padStart(pad, '0')}`;
}

function parseArgs(argv) {
  const positional = [];
  const provided = new Set();
  const flags = {
    json: false,
    all: false,
    help: false,
    days: 14,
    data: null,
    project: null,
    id: null,
    title: null,
    name: null,
    client: null,
    root: null,
    type: '任务',
    priority: null,
    summary: null,
    status: null,
    owner: 'U-ME',
    person: 'U-ME',
    date: todayLocalStr(),
    hours: null,
    note: null,
    text: null,
    from: null,
    to: null,
    item: '',
    reason: '',
    dept: '项目组',
    role: '项目经理',
    phase: null,
    deliverables: null,
    kind: null,
    level: null,
    probability: null,
    mitigation: null,
    due: null,
    start: null,
    end: null,
    content: null,
    tags: null,
    range: 'week',
    budget: null,
    category: null,
    'entry-type': null,
    actor: 'CLI',
    source: 'cli',
  };

  const valueFlags = new Set([
    '--days',
    '--data',
    '--project',
    '--id',
    '--title',
    '--name',
    '--client',
    '--root',
    '--type',
    '--priority',
    '--summary',
    '--status',
    '--owner',
    '--person',
    '--date',
    '--hours',
    '--note',
    '--text',
    '--from',
    '--to',
    '--item',
    '--reason',
    '--dept',
    '--role',
    '--phase',
    '--deliverables',
    '--kind',
    '--level',
    '--probability',
    '--mitigation',
    '--due',
    '--start',
    '--end',
    '--content',
    '--tags',
    '--range',
    '--budget',
    '--category',
    '--entry-type',
    '--actor',
    '--source',
  ]);

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--') continue;
    if (arg === '--json') flags.json = true;
    else if (arg === '--all') flags.all = true;
    else if (arg === '--help' || arg === '-h') flags.help = true;
    else if (arg.startsWith('--')) {
      const eq = arg.indexOf('=');
      const key = eq >= 0 ? arg.slice(0, eq) : arg;
      if (!valueFlags.has(key)) throw new Error(`未知参数: ${key}`);
      const val = eq >= 0 ? arg.slice(eq + 1) : argv[++i];
      if (val === undefined) throw new Error(`参数 ${key} 缺少值`);
      const prop = key.slice(2);
      provided.add(prop);
      if (prop === 'days') flags.days = Number(val);
      else if (prop === 'hours') {
        const trimmed = String(val).trim();
        flags.hours = trimmed === '' || trimmed === 'null' ? null : Number(trimmed);
      } else flags[prop] = val;
    } else {
      positional.push(arg);
    }
  }
  return { positional, flags, provided };
}

function assertOneOf(val, allowed, flagName) {
  if (!allowed.includes(val)) {
    throw new Error(`无效参数 ${flagName}: ${val}（须为 ${allowed.join('|')}）`);
  }
  return val;
}

function assertWorkItemDateSpan(startDate, endDate) {
  if (startDate && endDate && startDate > endDate) {
    throw new Error(`开始日期 (${startDate}) 不能晚于结束日期 (${endDate})`);
  }
}

function normalizeHoursInput(hoursVal) {
  if (hoursVal === null) return null;
  if (!Number.isFinite(hoursVal) || hoursVal < 0 || hoursVal > 24) {
    throw new Error('--hours 须为 0 ~ 24 之间的数字或 null');
  }
  return hoursVal > 0 ? hoursVal : null;
}

function recalcProjectUsedDays(data, projectId, hpd) {
  if (!projectId) return null;
  const proj = data.projects.find((p) => p.id === projectId);
  if (!proj) return null;
  const sumH = data.worklogs
    .filter((x) => x.projectId === projectId && typeof x.hours === 'number' && Number.isFinite(x.hours))
    .reduce((s, x) => s + x.hours, 0);
  proj.usedDays = Number((sumH / hpd).toFixed(2));
  return proj;
}

function validateWriteContext(data, flags, provided) {
  if (provided.has('actor') && !String(flags.actor || '').trim()) {
    throw new Error('--actor 不能为空');
  }
  const actor = String(flags.actor || 'CLI').trim();
  const source = assertOneOf(flags.source, VALID_SOURCES, '--source');

  if (provided.has('project') && flags.project !== '') {
    if (!data.projects.some((p) => p.id === flags.project)) {
      throw new Error(`项目不存在: ${flags.project}`);
    }
  }
  if (provided.has('owner') && flags.owner !== '') {
    if (!data.people.some((p) => p.id === flags.owner)) {
      throw new Error(`人员不存在: ${flags.owner}`);
    }
  }
  if (provided.has('person') && flags.person !== '') {
    if (!data.people.some((p) => p.id === flags.person)) {
      throw new Error(`人员不存在: ${flags.person}`);
    }
  }
  if (provided.has('item') && flags.item !== '') {
    if (!data.workItems.some((w) => w.id === flags.item)) {
      throw new Error(`事项不存在: ${flags.item}`);
    }
  }

  return { actor, source };
}

function printHelp() {
  console.log(`PM Book Local Core CLI (SQLite 同源业务核心)

用法:
  pmbook <domain> <action> [options]

查询与分析命令:
  db path [--json]                             查看当前解析到的目标数据库路径、来源与存在状态
  projects list [--all] [--json]               列出活跃(或含已归档)项目
  people list [--json]                         列出共享人员池
  people load [--all] [--json]                 汇总本周(或全部)已登记工时负荷
  items list [--project P-001] [--json]        查询事项台账
  items stale [--days 14] [--json]             查询长期未推进活跃事项
  milestones list [--project P-001] [--json]   查询里程碑与阶段节点
  risks list [--project P-001] [--json]        查询风险、问题与决策台账 (RAID)
  notes list [--project P-001] [--json]        查询自由笔记列表
  meetings list [--project P-001] [--json]     查询会议及未关闭遗留数
  worklogs list [--from DATE] [--to DATE] [--json] 查询工作记录
  resources inventory [--project P-001] [--json]   盘点本地资料与失联引用
  reports preview [--json]                     生成本周带来源引用的周报草稿
  search <keyword> [--json]                    跨 9 大业务域全局全文检索
  analytics summary [--range day|week|month|year|all] [--person U-ME] [--json]
                                               汇总工时、人天、加班(>8h)及各项目分布

写入与改写命令 (桌面端关闭或打开时均可直接写入同一 SQLite 数据库，行级事务 + revision 递增):
  projects create --name <名称> [--client <甲方>] [--root <本地目录>] [--json]
  people create --name <姓名> [--dept <部门>] [--json]
  items create --title <标题> [--project P-001] [--type 专项|需求|任务|问题|风险|行动项] [--priority 高|中|低] [--owner U-ME] [--start YYYY-MM-DD] [--end YYYY-MM-DD] [--json]
  items update --id <WI-001> [--title <新标题>] [--summary <新需求描述>] [--type <类型>] [--priority 高|中|低] [--status <状态>] [--owner U-XX] [--project P-XXX] [--start YYYY-MM-DD] [--end YYYY-MM-DD] [--json]
  items progress --id <WI-001> --text <进展说明> [--json]
  items status --id <WI-001> --status <状态> [--reason <终止原因>] [--json]
  milestones create --project <P-001> --title <标题> [--phase <阶段>] [--date YYYY-MM-DD] [--owner U-ME] [--deliverables <交付物>] [--note <备注>] [--json]
  milestones update --id <MS-001> [--title ...] [--status 未开始|进行中|已完成|已延期] [--date YYYY-MM-DD] [--phase ...] [--deliverables ...] [--note ...] [--json]
  risks create --project <P-001> --title <标题> [--kind 风险|问题|决策] [--level 高|中|低] [--probability 高|中|低] [--mitigation <应对措施>] [--owner U-ME] [--item WI-001] [--due YYYY-MM-DD] [--json]
  risks update --id <RSK-001> [--title ...] [--status 开放|应对中|已缓解|已关闭] [--level 高|中|低] [--probability 高|中|低] [--mitigation ...] [--json]
  notes create --title <标题> [--project P-001] [--content <文本>] [--tags <标签1,标签2>] [--json]
  worklogs add --note <内容> [--project P-001] [--item WI-001] [--date YYYY-MM-DD] [--hours 2] [--person U-ME] [--json]
  worklogs update --id <WL-001> [--hours 3] [--date YYYY-MM-DD] [--note <内容>] [--project P-001] [--person U-ME] [--item WI-001] [--json]
  worklogs delete --id <WL-001> [--json]
  meetings create --title <标题> [--project P-001] [--note <纪要>] [--json]

写入审计选项:
  --actor <操作者>                             记录 createdBy / 推进操作者（默认 CLI）
  --source <cli|ai|import|manual>              记录写入来源（默认 cli）

全局选项:
  --data <path>                                指定 SQLite 数据库路径（优先级最高）
  --json                                       以结构化 JSON 输出

环境变量与默认库解析顺序:
  PMBOOK_DATA / PMBOOK_DB                      未传 --data 时优先读取环境变量指定的数据库路径；
                                               其次读取 Electron settings.json 中的 dbDir；
                                               最后回退至标准 userData 目录的 pmbook.db`);
}

function output(payload, flags, textPrinter) {
  if (flags.json) {
    console.log(JSON.stringify(payload, null, 2));
  } else if (textPrinter) {
    textPrinter(payload);
  } else {
    console.log(JSON.stringify(payload, null, 2));
  }
}

function main() {
  const { positional, flags, provided } = parseArgs(process.argv.slice(2));
  const rawCmd = positional.join(' ').trim();
  const cmd = positional[0] === 'search' ? 'search' : positional.slice(0, 2).join(' ').trim();
  if (flags.help || !rawCmd || cmd === 'help') {
    printHelp();
    return;
  }

  const writeCommands = new Set([
    'projects create',
    'people create',
    'items create',
    'items update',
    'items progress',
    'items status',
    'milestones create',
    'milestones update',
    'risks create',
    'risks update',
    'notes create',
    'worklogs add',
    'worklogs update',
    'worklogs delete',
    'meetings create',
  ]);
  const target = resolveTargetStore(flags.data);
  assertSqliteTarget(target.dbPath);
  if (target.warning) {
    console.error(target.warning);
  }

  if (cmd === 'db path') {
    const payload = {
      dbPath: target.dbPath,
      source: target.source,
      exists: target.exists,
      unavailable: Boolean(target.unavailable),
      ambiguous: Boolean(target.ambiguous),
      candidates: target.candidates || [],
    };
    output(payload, flags, (info) => {
      console.log(`当前目标数据库: ${info.dbPath}`);
      console.log(`- 解析来源: ${info.source}`);
      console.log(`- 文件存在: ${info.exists ? '是' : '否'}`);
      if (info.unavailable) {
        console.log(`- 状态异常: 自定义目录当前不可访问（已阻止静默回退到旧默认库）`);
      }
      if (info.ambiguous && info.candidates.length > 1) {
        console.log(`- 存在多库歧义（写命令需显式 --data 或 PMBOOK_DATA）:`);
        info.candidates.forEach((c) => console.log(`  * ${c.appName}: ${c.dbPath}${c.unavailable ? ' [目录不可用]' : ''}`));
      }
    });
    return;
  }

  const isWriteCmd = writeCommands.has(cmd);
  if (target.unavailable) {
    const reason = target.dirExists
      ? `配置目录 ${target.configuredDir || path.dirname(target.dbPath)} 存在，但其中缺少 ${DB_FILENAME} 文件`
      : `配置的自定义数据库目录当前不可访问：${target.configuredDir || path.dirname(target.dbPath)}`;
    throw new Error(
      `检测到 ${target.source} ${reason}。为防止误新建空库或回退旧默认库已中止，请检查外部磁盘挂载状态、恢复数据库文件，或通过 --data 明确指定数据库路径。`
    );
  }
  if (isWriteCmd && target.ambiguous) {
    const list = (target.candidates || []).map((c) => `  - ${c.appName}: ${c.dbPath}`).join('\n');
    throw new Error(
      `检测到多个活动数据库（如正式版与开发版分别配置了不同目录），为防止写错库已拒绝自动猜测：\n${list}\n请使用 --data <数据库路径> 或设置环境变量 PMBOOK_DATA 明确指定目标库。`
    );
  }
  const ctx = loadStoreForCommand(target.dbPath, isWriteCmd);
  const { data } = ctx;
  const today = todayLocalStr();
  const week = getWeekRange(today);
  const hpd = Number(data.hoursPerDay) > 0 ? Number(data.hoursPerDay) : 8;

  try {
    const audit = isWriteCmd ? validateWriteContext(data, flags, provided) : { actor: 'CLI', source: 'cli' };
    const { actor, source } = audit;

    if (cmd === 'projects list') {
      const list = flags.all ? data.projects : data.projects.filter((p) => !p.archived);
      output(list, flags, (rows) => {
        console.log(`项目列表（共 ${rows.length} 个）`);
        rows.forEach((p) => console.log(`- ${p.id} [${p.archived ? '已归档' : p.health}] ${p.name} (${p.myRole}) ${p.rootPath || ''}`));
      });
    } else if (cmd === 'projects create') {
      if (!String(flags.name || '').trim()) throw new Error('请提供 --name <项目名称>');
      const id = allocateId(data, 'P', data.projects);
      let budgetDays = null;
      if (provided.has('budget') && String(flags.budget ?? '').trim() !== '') {
        const bNum = Number(flags.budget);
        if (!Number.isFinite(bNum) || bNum <= 0) throw new Error('--budget 须为大于 0 的数字');
        budgetDays = bNum;
      }
      const proj = {
        id,
        code: `PRJ-${id.slice(2)}`,
        name: flags.name.trim(),
        client: flags.client || '内部项目',
        myRole: flags.role || '项目经理',
        phase: '启动筹备',
        progress: 0,
        health: '正常',
        pinned: false,
        color: '#3B5BDB',
        rootPath: flags.root || '',
        budgetDays,
        usedDays: 0,
        nextMilestone: '待设定阶段里程碑',
        members: [{ personId: 'U-ME', role: flags.role || '项目经理', since: today }],
        archived: false,
        createdBy: actor,
        source,
      };
      data.projects.unshift(proj);
      commitSqliteMutation(ctx, { projects: [proj], sequences: ['P'] });
      output({ ok: true, project: proj }, flags, () => console.log(`已创建项目 ${proj.id} · ${proj.name}`));
    } else if (cmd === 'people list') {
      output(data.people, flags, (rows) => {
        console.log(`共享人员池（共 ${rows.length} 人）`);
        rows.forEach((p) => console.log(`- ${p.id} ${p.name} (${p.dept || '未分组'} · ${p.title || ''})`));
      });
    } else if (cmd === 'people create') {
      if (!String(flags.name || '').trim()) throw new Error('请提供 --name <成员姓名>');
      const id = allocateId(data, 'U', data.people, 2);
      const cleanName = flags.name.trim();
      const person = {
        id,
        name: cleanName,
        short: cleanName.slice(0, 1),
        title: '项目成员',
        dept: flags.dept || '项目组',
        capacityHours: 40,
        tags: ['协作成员'],
        createdBy: actor,
        source,
      };
      data.people.push(person);
      commitSqliteMutation(ctx, { people: [person], sequences: ['U'] });
      output({ ok: true, person }, flags, () => console.log(`已添加成员 ${person.id} · ${person.name}`));
    } else if (cmd === 'people load') {
      const targetLogs = flags.all ? data.worklogs : data.worklogs.filter((l) => isDateInWeek(l.date, today));
      const map = new Map();
      for (const p of data.people) {
        map.set(p.id, { id: p.id, name: p.name, dept: p.dept || '', external: Boolean(p.external), capacityHours: Number(p.capacityHours || 0), loggedHours: 0, loggedDays: 0 });
      }
      for (const l of targetLogs) {
        if (typeof l.hours !== 'number' || !Number.isFinite(l.hours)) continue;
        if (!map.has(l.personId)) map.set(l.personId, { id: l.personId, name: l.personId, dept: '', external: false, capacityHours: 40, loggedHours: 0, loggedDays: 0 });
        map.get(l.personId).loggedHours += l.hours;
      }
      const rows = [...map.values()]
        .filter((r) => !r.external || r.loggedHours > 0)
        .map((r) => ({ ...r, loggedHours: Number(r.loggedHours.toFixed(1)), loggedDays: Number((r.loggedHours / hpd).toFixed(2)) }))
        .sort((a, b) => b.loggedHours - a.loggedHours || a.id.localeCompare(b.id));
      output(rows, flags, (list) => {
        console.log(`人员已登记工时负荷 [${flags.all ? '全部历史' : `本周 ${week.label}`}]（共 ${list.length} 人）`);
        list.forEach((r) => console.log(`- ${r.name}: ${r.loggedHours.toFixed(1)}h (${r.loggedDays.toFixed(2)} 人天)`));
      });
    } else if (cmd === 'items list') {
      const rows = flags.project
        ? data.workItems.filter((w) => w.projectId === flags.project || (w.relatedProjectIds || []).includes(flags.project))
        : data.workItems;
      output(rows, flags, (list) => {
        console.log(`事项台账（共 ${list.length} 项）`);
        list.forEach((w) => console.log(`- ${w.id} [${w.status}] ${w.title} (主责: ${w.ownerId})`));
      });
    } else if (cmd === 'items stale') {
      const wlById = new Map((data.worklogs || []).map((wl) => [wl.id, wl]));
      const ymdRe = /^\d{4}-\d{2}-\d{2}$/;
      const isPlanned = (wl) => wl?.entryType === 'planned' || wl?.entryType === 'prefill';
      const effectiveLastMoved = (w) => {
        const stored = typeof w.lastMovedAt === 'string' && ymdRe.test(w.lastMovedAt.trim()) ? w.lastMovedAt.trim() : '';
        const matureWlDates = [];
        for (const a of w.activities || []) {
          if (!a?.worklogId || isPlanned(wlById.get(a.worklogId))) continue;
          if (typeof a.date === 'string' && ymdRe.test(a.date.trim()) && a.date.trim() <= today) {
            matureWlDates.push(a.date.trim());
          }
        }
        if (!stored) {
          if (matureWlDates.length === 0) return '';
          matureWlDates.sort();
          return matureWlDates[matureWlDates.length - 1];
        }
        if (stored <= today) {
          const onlyPlanned =
            (w.activities || []).some(
              (a) => a?.worklogId && typeof a.date === 'string' && a.date.trim() === stored && isPlanned(wlById.get(a.worklogId))
            ) &&
            !matureWlDates.some((d) => d >= stored) &&
            !(typeof w.nonWorklogMovedAt === 'string' && w.nonWorklogMovedAt >= stored) &&
            !(typeof w.statusUpdatedAt === 'string' && w.statusUpdatedAt >= stored) &&
            !(typeof w.completedAt === 'string' && w.completedAt >= stored);
          if (!onlyPlanned) {
            const c = [stored, ...matureWlDates];
            c.sort();
            return c[c.length - 1];
          }
        }
        const cands = [];
        const push = (val) => {
          if (typeof val !== 'string') return;
          const d = val.trim();
          if (ymdRe.test(d) && d <= today) cands.push(d);
        };
        for (const a of w.activities || []) {
          if (a?.worklogId && isPlanned(wlById.get(a.worklogId))) continue;
          push(a?.date);
        }
        for (const asg of w.assignments || []) push(asg?.updatedAt);
        push(w.statusUpdatedAt);
        push(w.completedAt);
        push(w.nonWorklogMovedAt);
        if (cands.length === 0) return '';
        cands.sort();
        return cands[cands.length - 1];
      };
      const list = data.workItems
        .filter((w) => w.status !== '已完成' && w.status !== '已终止')
        .map((w) => ({
          id: w.id,
          projectId: w.projectId,
          status: w.status,
          ownerId: w.ownerId,
          staleDays: daysBetween(effectiveLastMoved(w), today),
          title: w.title,
        }))
        .filter((w) => w.staleDays !== null && w.staleDays >= flags.days)
        .sort((a, b) => b.staleDays - a.staleDays);
      output(list, flags, (rows) => {
        console.log(`停滞超过 ${flags.days} 天的活跃事项（共 ${rows.length} 项）`);
        rows.forEach((w) => console.log(`- ${w.id} [${w.status}] ${w.staleDays}天未动 · ${w.title}`));
      });
    } else if (cmd === 'items create') {
      if (!String(flags.title || '').trim()) throw new Error('请提供 --title <事项标题>');
      const cleanTitle = flags.title.trim();
      const itemType = assertOneOf(provided.has('type') ? flags.type : '任务', VALID_WORK_ITEM_TYPES, '--type');
      const priority = assertOneOf(provided.has('priority') ? flags.priority : '中', VALID_LEVELS, '--priority');
      const status = assertOneOf(provided.has('status') ? flags.status : '未开始', VALID_WORK_ITEM_STATUSES, '--status');
      if (status === '已终止' && !String(flags.reason || '').trim()) {
        throw new Error('终止事项必须提供 --reason <终止原因>');
      }
      const startDate = provided.has('start') && flags.start !== '' ? assertStrictYmd(flags.start, '开始日期') : '';
      const endDate = provided.has('end') && flags.end !== '' ? assertStrictYmd(flags.end, '结束日期') : '';
      assertWorkItemDateSpan(startDate, endDate);

      const id = allocateId(data, 'WI', data.workItems);
      const item = {
        id,
        projectId: provided.has('project') ? flags.project : (data.projects[0]?.id || ''),
        relatedProjectIds: [],
        type: itemType,
        title: cleanTitle,
        status,
        priority,
        ownerId: provided.has('owner') ? flags.owner : 'U-ME',
        participantIds: [],
        assignments: [],
        raisedAt: today,
        raisedPrecision: 'day',
        plannedAt: '',
        ...(startDate ? { startDate } : {}),
        ...(endDate ? { endDate } : {}),
        lastMovedAt: today,
        nextFollowUpAt: '',
        ...(status !== '未开始' ? { statusUpdatedAt: today } : {}),
        ...(status === '已完成' ? { completedAt: today } : {}),
        contractRef: null,
        ...(status === '已终止' ? { terminationReason: String(flags.reason).trim(), nextFollowUpAt: '' } : {}),
        summary: provided.has('summary') ? String(flags.summary ?? '') : '通过本地 CLI 创建。',
        sources: [{ type: '手工记录', refId: actor, label: `${actor} 创建 · ${today}`, quote: cleanTitle }],
        actions: [],
        activities: [{ id: createActivityId(), date: today, actor, kind: 'created', text: '通过 pmbook CLI 创建事项。' }],
        fileIds: [],
        createdBy: actor,
        source,
      };
      data.workItems.unshift(item);
      commitSqliteMutation(ctx, { work_items: [item], sequences: ['WI'] });
      output({ ok: true, item }, flags, () => console.log(`已创建事项 ${item.id} · ${item.title}`));
    } else if (cmd === 'items progress') {
      if (!flags.id || !String(flags.text || '').trim()) throw new Error('请提供 --id <WI-xxx> --text <进展内容>');
      const item = data.workItems.find((w) => w.id === flags.id);
      if (!item) throw new Error(`未找到事项: ${flags.id}`);
      if (!Array.isArray(item.activities)) item.activities = [];
      item.activities.unshift({ id: createActivityId(), date: today, actor, kind: 'progress', text: flags.text.trim() });
      if (!item.lastMovedAt || today > item.lastMovedAt) item.lastMovedAt = today;
      if (!item.nonWorklogMovedAt || today > item.nonWorklogMovedAt) item.nonWorklogMovedAt = today;
      if (!item.createdBy) item.createdBy = actor;
      item.updatedBy = actor;
      if (provided.has('source') || !item.source) item.source = source;
      commitSqliteMutation(ctx, { work_items: [item] });
      output({ ok: true, id: item.id, lastMovedAt: item.lastMovedAt }, flags, () => console.log(`已向 ${item.id} 追加推进记录`));
    } else if (cmd === 'items status') {
      if (!flags.id || !flags.status) throw new Error('请提供 --id <WI-xxx> --status <目标状态>');
      assertOneOf(flags.status, VALID_WORK_ITEM_STATUSES, '--status');
      const item = data.workItems.find((w) => w.id === flags.id);
      if (!item) throw new Error(`未找到事项: ${flags.id}`);
      if (flags.status === '已终止' && !String(flags.reason || '').trim()) throw new Error('终止事项必须提供 --reason <终止原因>');
      const prev = item.status;
      item.status = flags.status;
      if (!item.lastMovedAt || today > item.lastMovedAt) item.lastMovedAt = today;
      if (!item.nonWorklogMovedAt || today > item.nonWorklogMovedAt) item.nonWorklogMovedAt = today;
      if (prev !== flags.status) {
        item.statusUpdatedAt = today;
      }
      if (flags.status === '已完成') {
        if (prev !== '已完成') {
          item.completedAt = today;
        }
      } else if (prev === '已完成') {
        delete item.completedAt;
      }
      if (flags.status === '已终止') {
        item.terminationReason = flags.reason.trim();
        item.nextFollowUpAt = '';
      }
      if (!Array.isArray(item.activities)) item.activities = [];
      item.activities.unshift({
        id: createActivityId(),
        date: today,
        actor,
        kind: flags.status === '已终止' ? 'terminated' : 'status',
        text: flags.status === '已终止' ? `标记「已终止」：${item.terminationReason}` : `状态由「${prev}」变更为「${flags.status}」。`,
      });
      if (!item.createdBy) item.createdBy = actor;
      item.updatedBy = actor;
      if (provided.has('source') || !item.source) item.source = source;
      commitSqliteMutation(ctx, { work_items: [item] });
      output({ ok: true, id: item.id, status: item.status }, flags, () => console.log(`${item.id} 状态已更新为「${item.status}」`));
    } else if (cmd === 'items update') {
      if (!flags.id) throw new Error('请提供 --id <WI-xxx>');
      const item = data.workItems.find((w) => w.id === flags.id);
      if (!item) throw new Error(`未找到事项: ${flags.id}`);

      if (provided.has('title') && !String(flags.title || '').trim()) throw new Error('--title 不能为空');
      if (provided.has('type')) assertOneOf(flags.type, VALID_WORK_ITEM_TYPES, '--type');
      if (provided.has('priority')) assertOneOf(flags.priority, VALID_LEVELS, '--priority');
      if (provided.has('status')) {
        assertOneOf(flags.status, VALID_WORK_ITEM_STATUSES, '--status');
        if (flags.status === '已终止' && !String(flags.reason || item.terminationReason || '').trim()) {
          throw new Error('终止事项必须提供 --reason <终止原因>');
        }
      }
      const nextStart = provided.has('start')
        ? (flags.start === '' ? '' : assertStrictYmd(flags.start, '开始日期'))
        : (item.startDate || '');
      const nextEnd = provided.has('end')
        ? (flags.end === '' ? '' : assertStrictYmd(flags.end, '结束日期'))
        : (item.endDate || '');
      assertWorkItemDateSpan(nextStart, nextEnd);

      const changed = [];
      if (provided.has('title')) {
        item.title = flags.title.trim();
        changed.push('标题');
      }
      if (provided.has('summary')) {
        item.summary = String(flags.summary ?? '');
        changed.push('需求描述');
      }
      if (provided.has('type')) {
        item.type = flags.type;
        changed.push('类型');
      }
      if (provided.has('priority')) {
        item.priority = flags.priority;
        changed.push('优先级');
      }
      if (provided.has('status')) {
        const prevSt = item.status;
        item.status = flags.status;
        if (prevSt !== flags.status) {
          item.statusUpdatedAt = today;
        }
        if (flags.status === '已完成') {
          if (prevSt !== '已完成') {
            item.completedAt = today;
          }
        } else if (prevSt === '已完成') {
          delete item.completedAt;
        }
        if (flags.status === '已终止') {
          item.terminationReason = String(flags.reason || item.terminationReason).trim();
          item.nextFollowUpAt = '';
        }
        changed.push('状态');
      }
      if (provided.has('owner')) {
        item.ownerId = flags.owner;
        changed.push('主责人');
      }
      if (provided.has('project')) {
        item.projectId = flags.project;
        if (flags.project && Array.isArray(item.relatedProjectIds)) {
          item.relatedProjectIds = item.relatedProjectIds.filter((id) => id !== flags.project);
        }
        changed.push('归属项目');
      }
      if (provided.has('start')) {
        item.startDate = nextStart;
        changed.push('开始日期');
      }
      if (provided.has('end')) {
        item.endDate = nextEnd;
        changed.push('结束日期');
      }
      if (changed.length === 0) {
        throw new Error('请至少提供一项待修改字段（--title / --summary / --type / --priority / --status / --owner / --project / --start / --end）');
      }
      if (!item.lastMovedAt || today > item.lastMovedAt) item.lastMovedAt = today;
      if (!item.nonWorklogMovedAt || today > item.nonWorklogMovedAt) item.nonWorklogMovedAt = today;
      if (!Array.isArray(item.activities)) item.activities = [];
      item.activities.unshift({
        id: createActivityId(),
        date: today,
        actor,
        kind: provided.has('status') && item.status === '已终止' ? 'terminated' : 'progress',
        text:
          provided.has('status') && item.status === '已终止'
            ? `标记「已终止」：${item.terminationReason}`
            : `通过 pmbook CLI 更新字段：${changed.join('、')}`,
      });
      if (!item.createdBy) item.createdBy = actor;
      item.updatedBy = actor;
      if (provided.has('source') || !item.source) item.source = source;
      commitSqliteMutation(ctx, { work_items: [item] });
      output({ ok: true, item, updatedFields: changed }, flags, () => console.log(`已更新事项 ${item.id}（${changed.join('、')}）`));
    } else if (cmd === 'milestones list') {
      const list = (data.milestones || [])
        .filter((m) => !flags.project || m.projectId === flags.project)
        .sort((a, b) => String(a.targetDate || '').localeCompare(String(b.targetDate || '')));
      output(list, flags, (rows) => {
        console.log(`里程碑列表（共 ${rows.length} 个）`);
        rows.forEach((m) => console.log(`- ${m.id} [${m.status}] ${m.targetDate} (${m.phase}) ${m.title} · 项目: ${m.projectId || '全局'}`));
      });
    } else if (cmd === 'milestones create') {
      if (!String(flags.title || '').trim()) throw new Error('请提供 --title <里程碑标题>');
      if (!Array.isArray(data.milestones)) data.milestones = [];
      const targetDate = provided.has('date') ? assertStrictYmd(flags.date, '目标日期') : today;
      const status = assertOneOf(provided.has('status') ? flags.status : '未开始', VALID_MILESTONE_STATUSES, '--status');
      const id = allocateId(data, 'MS', data.milestones);
      const ms = {
        id,
        projectId: provided.has('project') ? flags.project : (data.projects[0]?.id || ''),
        phase: (flags.phase || '阶段交付').trim(),
        title: flags.title.trim(),
        targetDate,
        status,
        ownerId: provided.has('owner') ? flags.owner : 'U-ME',
        deliverables: (flags.deliverables || '').trim(),
        note: (flags.note || '').trim(),
        createdBy: actor,
        source,
      };
      data.milestones.push(ms);
      data.milestones.sort((a, b) => String(a.targetDate || '').localeCompare(String(b.targetDate || '')));
      commitSqliteMutation(ctx, { milestones: [ms], sequences: ['MS'] });
      output({ ok: true, milestone: ms }, flags, () => console.log(`已创建里程碑 ${ms.id} [${ms.targetDate}] ${ms.title}`));
    } else if (cmd === 'milestones update') {
      if (!flags.id) throw new Error('请提供 --id <MS-xxx>');
      if (!Array.isArray(data.milestones)) data.milestones = [];
      const ms = data.milestones.find((m) => m.id === flags.id);
      if (!ms) throw new Error(`未找到里程碑: ${flags.id}`);
      if (provided.has('title') && !String(flags.title || '').trim()) throw new Error('--title 不能为空');
      if (provided.has('status')) assertOneOf(flags.status, VALID_MILESTONE_STATUSES, '--status');
      const nextDate = provided.has('date') ? assertStrictYmd(flags.date, '目标日期') : ms.targetDate;

      if (provided.has('title')) ms.title = flags.title.trim();
      if (provided.has('status')) {
        const prevMsStatus = ms.status;
        ms.status = flags.status;
        if (ms.status === '已完成' && !ms.completedDate) ms.completedDate = today;
        else if (prevMsStatus === '已完成' && ms.status !== '已完成') delete ms.completedDate;
      }
      if (provided.has('date')) ms.targetDate = nextDate;
      if (provided.has('phase')) ms.phase = String(flags.phase || '').trim();
      if (provided.has('deliverables')) ms.deliverables = String(flags.deliverables ?? '').trim();
      if (provided.has('note')) ms.note = String(flags.note ?? '').trim();
      if (provided.has('owner')) ms.ownerId = flags.owner;
      if (provided.has('project')) ms.projectId = flags.project;
      if (!ms.createdBy) ms.createdBy = actor;
      ms.updatedBy = actor;
      if (provided.has('source') || !ms.source) ms.source = source;
      data.milestones.sort((a, b) => String(a.targetDate || '').localeCompare(String(b.targetDate || '')));
      commitSqliteMutation(ctx, { milestones: [ms] });
      output({ ok: true, milestone: ms }, flags, () => console.log(`已更新里程碑 ${ms.id} [${ms.status}] ${ms.title}`));
    } else if (cmd === 'risks list') {
      const list = (data.risks || []).filter((r) => !flags.project || r.projectId === flags.project);
      output(list, flags, (rows) => {
        console.log(`风险、问题与决策台账（共 ${rows.length} 条）`);
        rows.forEach((r) => console.log(`- ${r.id} [${r.kind}/${r.level}/${r.status}] ${r.title} · 项目: ${r.projectId || '全局'}`));
      });
    } else if (cmd === 'risks create') {
      if (!String(flags.title || '').trim()) throw new Error('请提供 --title <风险/问题/决策标题>');
      if (!Array.isArray(data.risks)) data.risks = [];
      const kind = assertOneOf(provided.has('kind') ? flags.kind : '风险', VALID_RISK_KINDS, '--kind');
      const level = assertOneOf(provided.has('level') ? flags.level : '中', VALID_LEVELS, '--level');
      const probability = assertOneOf(provided.has('probability') ? flags.probability : '中', VALID_LEVELS, '--probability');
      const status = assertOneOf(provided.has('status') ? flags.status : '开放', VALID_RISK_STATUSES, '--status');
      const dueDate = provided.has('due') && flags.due !== '' ? assertStrictYmd(flags.due, '截止日期') : '';

      const id = allocateId(data, 'RSK', data.risks);
      const risk = {
        id,
        projectId: provided.has('project') ? flags.project : (data.projects[0]?.id || ''),
        kind,
        title: flags.title.trim(),
        level,
        probability,
        status,
        ownerId: provided.has('owner') ? flags.owner : 'U-ME',
        linkedItemId: flags.item || '',
        mitigation: (flags.mitigation || '').trim(),
        dueDate,
        createdAt: today,
        updatedAt: today,
        createdBy: actor,
        source,
      };
      data.risks.unshift(risk);
      commitSqliteMutation(ctx, { risks: [risk], sequences: ['RSK'] });
      output({ ok: true, risk }, flags, () => console.log(`已登记${risk.kind} ${risk.id} [${risk.level}] ${risk.title}`));
    } else if (cmd === 'risks update') {
      if (!flags.id) throw new Error('请提供 --id <RSK-xxx>');
      if (!Array.isArray(data.risks)) data.risks = [];
      const r = data.risks.find((x) => x.id === flags.id);
      if (!r) throw new Error(`未找到风险/问题记录: ${flags.id}`);

      if (provided.has('title') && !String(flags.title || '').trim()) throw new Error('--title 不能为空');
      if (provided.has('status')) assertOneOf(flags.status, VALID_RISK_STATUSES, '--status');
      if (provided.has('level')) assertOneOf(flags.level, VALID_LEVELS, '--level');
      if (provided.has('probability')) assertOneOf(flags.probability, VALID_LEVELS, '--probability');
      if (provided.has('kind')) assertOneOf(flags.kind, VALID_RISK_KINDS, '--kind');
      const nextDue = provided.has('due')
        ? (flags.due === '' ? '' : assertStrictYmd(flags.due, '截止日期'))
        : r.dueDate;

      if (provided.has('title')) r.title = flags.title.trim();
      if (provided.has('status')) r.status = flags.status;
      if (provided.has('level')) r.level = flags.level;
      if (provided.has('probability')) r.probability = flags.probability;
      if (provided.has('kind')) r.kind = flags.kind;
      if (provided.has('mitigation')) r.mitigation = String(flags.mitigation ?? '').trim();
      if (provided.has('owner')) r.ownerId = flags.owner;
      if (provided.has('item')) r.linkedItemId = flags.item;
      if (provided.has('due')) r.dueDate = nextDue;
      if (provided.has('project')) r.projectId = flags.project;
      r.updatedAt = today;
      if (!r.createdBy) r.createdBy = actor;
      r.updatedBy = actor;
      if (provided.has('source') || !r.source) r.source = source;
      commitSqliteMutation(ctx, { risks: [r] });
      output({ ok: true, risk: r }, flags, () => console.log(`已更新 ${r.id} [${r.status}] ${r.title}`));
    } else if (cmd === 'notes list') {
      const list = (data.notes || []).filter((n) => !flags.project || n.projectId === flags.project);
      output(list, flags, (rows) => {
        console.log(`自由笔记列表（共 ${rows.length} 篇）`);
        rows.forEach((n) => {
          const preview = stripHtml(n.contentHtml).slice(0, 60);
          console.log(`- ${n.id} [${n.updatedAt || n.createdAt}] ${n.title}${preview ? ` · ${preview}` : ''}`);
        });
      });
    } else if (cmd === 'notes create') {
      if (!String(flags.title || '').trim()) throw new Error('请提供 --title <笔记标题>');
      if (!Array.isArray(data.notes)) data.notes = [];
      const id = allocateId(data, 'NOTE', data.notes);
      const stamp = `${today} ${new Date().toTimeString().slice(0, 5)}`;
      const tags = flags.tags
        ? String(flags.tags)
          .split(/[,，\s]+/)
          .map((t) => t.trim())
          .filter(Boolean)
        : [];
      const note = {
        id,
        title: flags.title.trim(),
        projectId: flags.project || '',
        tags,
        contentHtml: plainTextToHtml(flags.content || ''),
        pinned: false,
        createdAt: stamp,
        updatedAt: stamp,
        createdBy: actor,
        source,
      };
      data.notes.unshift(note);
      commitSqliteMutation(ctx, { notes: [note], sequences: ['NOTE'] });
      output({ ok: true, note }, flags, () => console.log(`已创建自由笔记 ${note.id} · ${note.title}`));
    } else if (cmd === 'search') {
      const keyword = (positional.slice(1).join(' ').trim() || flags.text || '').trim();
      if (!keyword) throw new Error('请提供检索关键词，例如：pmbook search 验收');
      const q = keyword.toLowerCase();
      const has = (...parts) => parts.some((v) => String(v ?? '').toLowerCase().includes(q));

      const results = {
        projects: (data.projects || [])
          .filter((p) => has(p.id, p.code, p.name, p.client, p.phase, p.myRole, p.rootPath))
          .map((p) => ({ id: p.id, code: p.code, name: p.name, phase: p.phase, health: p.health })),
        workItems: (data.workItems || [])
          .filter((w) =>
            has(
              w.id,
              w.title,
              w.summary,
              w.status,
              w.type,
              ...(w.activities || []).map((a) => `${a.actor} ${a.text}`),
              ...(w.sources || []).map((s) => `${s.label} ${s.quote}`)
            )
          )
          .map((w) => ({ id: w.id, projectId: w.projectId, status: w.status, title: w.title })),
        notes: (data.notes || [])
          .filter((n) => has(n.id, n.title, ...(n.tags || []), stripHtml(n.contentHtml)))
          .map((n) => ({
            id: n.id,
            projectId: n.projectId,
            title: n.title,
            updatedAt: n.updatedAt,
            snippet: stripHtml(n.contentHtml).slice(0, 100),
          })),
        meetings: (data.meetings || [])
          .filter((m) =>
            has(
              m.id,
              m.title,
              m.location,
              m.transcriptSnippet,
              ...(m.notesHtml || []),
              ...(m.candidates || []).map((c) => c.text)
            )
          )
          .map((m) => ({ id: m.id, projectId: m.projectId, date: m.date, title: m.title })),
        milestones: (data.milestones || [])
          .filter((ms) => has(ms.id, ms.title, ms.phase, ms.deliverables, ms.note, ms.targetDate))
          .map((ms) => ({ id: ms.id, projectId: ms.projectId, targetDate: ms.targetDate, status: ms.status, title: ms.title })),
        risks: (data.risks || [])
          .filter((r) => has(r.id, r.title, r.mitigation, r.kind, r.level, r.status))
          .map((r) => ({ id: r.id, projectId: r.projectId, kind: r.kind, level: r.level, status: r.status, title: r.title })),
        contracts: (data.contracts || [])
          .filter((c) =>
            has(
              c.id,
              c.name,
              c.code,
              c.vendor,
              ...(c.clauses || []).map((cl) => `${cl.no} ${cl.title}`),
              ...(c.installments || []).map((ins) => `${ins.name} ${ins.teamName || ''}`)
            )
          )
          .map((c) => ({ id: c.id, projectId: c.projectId, code: c.code, name: c.name })),
        files: (data.files || [])
          .filter((f) => has(f.id, f.name, f.relativePath, f.folder, f.preview))
          .map((f) => ({ id: f.id, projectId: f.projectId, folder: f.folder, name: f.name, status: f.status })),
        worklogs: (data.worklogs || [])
          .filter((wl) => has(wl.id, wl.note, wl.date))
          .map((wl) => ({ id: wl.id, date: wl.date, projectId: wl.projectId, personId: wl.personId, hours: wl.hours, note: wl.note })),
      };

      const totalHits = Object.values(results).reduce((s, arr) => s + arr.length, 0);
      output({ keyword, totalHits, results }, flags, (out) => {
        console.log(`全局全文检索「${out.keyword}」（共命中 ${out.totalHits} 条）`);
        const labels = [
          ['projects', '项目'],
          ['workItems', '事项'],
          ['notes', '自由笔记'],
          ['meetings', '会议纪要'],
          ['milestones', '里程碑'],
          ['risks', '风险与问题'],
          ['contracts', '合同与付款'],
          ['files', '本地资料'],
          ['worklogs', '工作与工时'],
        ];
        for (const [k, label] of labels) {
          const arr = out.results[k];
          if (!arr.length) continue;
          console.log(`\n[${label} · ${arr.length}]`);
          arr.forEach((row) => console.log(`  - ${row.id} ${row.title || row.name || row.note}`));
        }
      });
    } else if (cmd === 'analytics summary') {
      const range = flags.range || 'week';
      if (!['day', 'week', 'month', 'year', 'all'].includes(range)) {
        throw new Error('--range 须为 day|week|month|year|all');
      }
      const personFilter = provided.has('person') && flags.person && flags.person !== 'all' ? flags.person : null;
      const dateInRange = (d) => {
        const clean = String(d || '').slice(0, 10);
        if (range === 'day') return clean === today;
        if (range === 'week') return isDateInWeek(clean, today);
        if (range === 'month') return clean.slice(0, 7) === today.slice(0, 7);
        if (range === 'year') return clean.slice(0, 4) === today.slice(0, 4);
        return true;
      };
      const periodLabel =
        range === 'day'
          ? today
          : range === 'week'
            ? week.label
            : range === 'month'
              ? today.slice(0, 7)
              : range === 'year'
                ? `${today.slice(0, 4)} 全年`
                : '全部历史';

      const scopedLogs = (data.worklogs || []).filter(
        (wl) => dateInRange(wl.date) && (!personFilter || wl.personId === personFilter)
      );
      const pendingHoursLogs = scopedLogs.filter((wl) => typeof wl.hours !== 'number' || !Number.isFinite(wl.hours)).length;
      const numericLogs = scopedLogs.filter((wl) => typeof wl.hours === 'number' && Number.isFinite(wl.hours));
      const totalHoursRaw = numericLogs.reduce((s, wl) => s + wl.hours, 0);
      const totalHours = Number(totalHoursRaw.toFixed(1));
      const totalDays = Number((totalHoursRaw / hpd).toFixed(2));

      // Per-person-per-day sum for accurate extra hours (> hpd, default 8h)
      const dayPersonHours = new Map();
      const projMap = new Map();
      const personMap = new Map();

      for (const wl of numericLogs) {
        const pid = wl.projectId || 'COMMON';
        const uid = wl.personId || 'U-ME';
        const dpKey = `${uid}::${wl.date}`;
        dayPersonHours.set(dpKey, (dayPersonHours.get(dpKey) || 0) + wl.hours);

        if (!projMap.has(pid)) {
          const proj = pid === 'COMMON' ? null : (data.projects || []).find((p) => p.id === pid);
          projMap.set(pid, {
            projectId: pid === 'COMMON' ? '' : pid,
            projectName: proj ? proj.name : '日常跨项目协同',
            hours: 0,
            manDays: 0,
            logCount: 0,
          });
        }
        const pBucket = projMap.get(pid);
        pBucket.hours += wl.hours;
        pBucket.logCount += 1;

        if (!personMap.has(uid)) {
          const person = (data.people || []).find((u) => u.id === uid);
          personMap.set(uid, {
            personId: uid,
            personName: person ? person.name : uid,
            hours: 0,
            manDays: 0,
            extraHours: 0,
            logCount: 0,
          });
        }
        const uBucket = personMap.get(uid);
        uBucket.hours += wl.hours;
        uBucket.logCount += 1;
      }

      let extraHoursRaw = 0;
      for (const [dpKey, daySum] of dayPersonHours.entries()) {
        if (daySum > hpd) {
          const extra = daySum - hpd;
          extraHoursRaw += extra;
          const uid = dpKey.split('::')[0];
          if (personMap.has(uid)) personMap.get(uid).extraHours += extra;
        }
      }

      const byProject = [...projMap.values()]
        .map((row) => ({
          ...row,
          hours: Number(row.hours.toFixed(1)),
          manDays: Number((row.hours / hpd).toFixed(2)),
          sharePercent: totalHoursRaw > 0 ? Number(((row.hours / totalHoursRaw) * 100).toFixed(1)) : 0,
        }))
        .sort((a, b) => b.hours - a.hours);

      const byPerson = [...personMap.values()]
        .map((row) => ({
          ...row,
          hours: Number(row.hours.toFixed(1)),
          manDays: Number((row.hours / hpd).toFixed(2)),
          extraHours: Number(row.extraHours.toFixed(1)),
        }))
        .sort((a, b) => b.hours - a.hours);

      const summary = {
        range,
        periodLabel,
        personFilter: personFilter || 'ALL',
        hoursPerDay: hpd,
        totalLogs: scopedLogs.length,
        pendingHoursLogs,
        totalHours,
        totalDays,
        extraHours: Number(extraHoursRaw.toFixed(1)),
        extraDays: Number((extraHoursRaw / hpd).toFixed(2)),
        byProject,
        byPerson,
      };
      output(summary, flags, (s) => {
        console.log(`工时与投入汇总 [${s.periodLabel} · 人员: ${s.personFilter}]`);
        console.log(
          `- 总工时: ${s.totalHours.toFixed(1)}h (${s.totalDays.toFixed(2)} 人天) · 超出每日 ${s.hoursPerDay}h 加班: ${s.extraHours.toFixed(1)}h · 记录: ${s.totalLogs} 条`
        );
        if (s.byProject.length) {
          console.log('\n按项目分布:');
          s.byProject.forEach((p) =>
            console.log(`  - ${p.projectName}: ${p.hours.toFixed(1)}h (${p.manDays.toFixed(2)} 人天 · ${p.sharePercent}%)`)
          );
        }
      });
    } else if (cmd === 'meetings list') {
      const list = flags.project ? data.meetings.filter((m) => m.projectId === flags.project) : data.meetings;
      const summary = list.map((m) => {
        const unresolved = (m.candidates || []).filter((c) => {
          if (!c.confirmed) return true;
          const wi = data.workItems.find((w) => w.id === c.targetItemId);
          return wi ? wi.status !== '已完成' && wi.status !== '已终止' : false;
        }).length;
        return { id: m.id, projectId: m.projectId, date: m.date, title: m.title, unresolvedCount: unresolved };
      });
      output(summary, flags, (rows) => {
        console.log(`会议记录（共 ${rows.length} 场）`);
        rows.forEach((m) => console.log(`- ${m.id} [${m.date}] ${m.title} · 未关闭遗留 ${m.unresolvedCount} 项`));
      });
    } else if (cmd === 'meetings create') {
      if (!String(flags.title || '').trim()) throw new Error('请提供 --title <会议主题>');
      const mtgDatePrefix = provided.has('date') ? assertStrictYmd(flags.date, '会议日期') : today;
      const nowTime = new Date().toTimeString().slice(0, 5);
      const id = allocateId(data, 'MTG', data.meetings);
      const mtg = {
        id,
        projectId: provided.has('project') ? flags.project : (data.projects[0]?.id || ''),
        relatedProjectIds: [],
        title: flags.title.trim(),
        date: `${mtgDatePrefix} ${nowTime}`,
        createdAt: `${today} ${nowTime}`,
        location: 'CLI 导入',
        attendees: ['U-ME'],
        mediaFiles: [],
        transcriptSnippet: '',
        notesHtml: flags.note ? flags.note.split('\n').filter(Boolean) : ['待补充会议要点'],
        candidates: [],
        createdBy: actor,
        source,
      };
      data.meetings.unshift(mtg);
      commitSqliteMutation(ctx, { meetings: [mtg], sequences: ['MTG'] });
      output({ ok: true, meeting: mtg }, flags, () => console.log(`已创建会议 ${mtg.id} · ${mtg.title}`));
    } else if (cmd === 'worklogs list') {
      let rows = data.worklogs;
      if (flags.project) rows = rows.filter((l) => l.projectId === flags.project);
      if (flags.from) rows = rows.filter((l) => l.date >= flags.from);
      if (flags.to) rows = rows.filter((l) => l.date <= flags.to);
      output(rows, flags, (list) => {
        const sumH = list.reduce((s, l) => s + (typeof l.hours === 'number' ? l.hours : 0), 0);
        console.log(`工作记录（${list.length} 条 · 已登记 ${sumH.toFixed(1)}h / ${(sumH / hpd).toFixed(2)} 人天）`);
        list.forEach((l) => console.log(`- ${l.id} [${l.date}] ${l.personId} ${l.hours === null ? '待补工时' : `${l.hours}h`} · ${l.note}`));
      });
    } else if (cmd === 'worklogs add') {
      if (!String(flags.note || '').trim()) throw new Error('请提供 --note <工作内容>');
      const wlDate = provided.has('date') ? assertStrictYmd(flags.date, '日期') : today;
      const hours = provided.has('hours') ? normalizeHoursInput(flags.hours) : null;
      const workCategory = provided.has('category') ? String(flags.category ?? '').trim() : '';
      const rawEntryType = provided.has('entry-type') ? String(flags['entry-type'] ?? '').trim() : '';
      if (rawEntryType && !['actual', 'planned', 'prefill'].includes(rawEntryType)) {
        throw new Error(`无效参数 --entry-type: ${rawEntryType}（须为 actual|planned|prefill）`);
      }
      const id = allocateId(data, 'WL', data.worklogs);
      const linkedItemForAdd = flags.item ? data.workItems.find((w) => w.id === flags.item) : null;
      const effectiveProjId = flags.project || linkedItemForAdd?.projectId || '';
      const wl = {
        id,
        date: wlDate,
        personId: provided.has('person') ? (flags.person || 'U-ME') : 'U-ME',
        recorderId: 'U-ME',
        projectId: effectiveProjId,
        itemId: flags.item || '',
        hours,
        ...(workCategory ? { workCategory } : {}),
        ...(rawEntryType ? { entryType: rawEntryType } : {}),
        note: flags.note.trim(),
        createdBy: actor,
        source,
      };
      data.worklogs.unshift(wl);

      const tableWrites = { worklogs: [wl], sequences: ['WL'] };
      const updatedProj = recalcProjectUsedDays(data, wl.projectId, hpd);
      if (updatedProj) tableWrites.projects = [updatedProj];

      if (wl.itemId) {
        const linkedItem = data.workItems.find((w) => w.id === wl.itemId);
        if (linkedItem) {
          if (!Array.isArray(linkedItem.activities)) linkedItem.activities = [];
          const ymdRe = /^\d{4}-\d{2}-\d{2}$/;
          const isActualEffective = wl.date <= today && wl.entryType !== 'planned' && wl.entryType !== 'prefill';
          if (isActualEffective) {
            if (typeof linkedItem.lastMovedAt === 'string' && ymdRe.test(linkedItem.lastMovedAt)) {
              const explainedByWl = linkedItem.activities.some(
                (a) => Boolean(a?.worklogId) && typeof a.date === 'string' && ymdRe.test(a.date) && a.date >= linkedItem.lastMovedAt
              );
              if (!explainedByWl && (!linkedItem.nonWorklogMovedAt || linkedItem.lastMovedAt > linkedItem.nonWorklogMovedAt)) {
                linkedItem.nonWorklogMovedAt = linkedItem.lastMovedAt;
              }
            }
            if (!linkedItem.lastMovedAt || wl.date >= linkedItem.lastMovedAt) {
              linkedItem.lastMovedAt = wl.date;
            }
          }
          const hrsTag = wl.hours !== null ? `[工时 ${wl.hours}h] ` : '[工作记录] ';
          linkedItem.activities.unshift({
            id: createActivityId(),
            date: wl.date,
            actor,
            kind: 'progress',
            text: `${hrsTag}${wl.note}`,
            worklogId: wl.id,
          });
          tableWrites.work_items = [linkedItem];
        }
      }

      commitSqliteMutation(ctx, tableWrites);
      output({ ok: true, worklog: wl }, flags, () => console.log(`已记录工时 ${wl.id} [${wl.date}] ${wl.hours ?? '待补'}h`));
    } else if (cmd === 'worklogs update') {
      if (!flags.id) throw new Error('请提供 --id <WL-xxx>');
      const wl = data.worklogs.find((x) => x.id === flags.id);
      if (!wl) throw new Error(`未找到工作记录: ${flags.id}`);
      const hasUpdates =
        provided.has('date') ||
        provided.has('note') ||
        provided.has('hours') ||
        provided.has('person') ||
        provided.has('project') ||
        provided.has('item') ||
        provided.has('category') ||
        provided.has('entry-type');
      if (!hasUpdates) {
        throw new Error('请至少提供一项待修改字段（--date / --note / --hours / --person / --project / --item / --category / --entry-type）');
      }

      const nextDate = provided.has('date') ? assertStrictYmd(flags.date, '日期') : wl.date;
      if (provided.has('note') && !String(flags.note || '').trim()) {
        throw new Error('--note 不能为空');
      }
      if (provided.has('entry-type')) {
        const et = String(flags['entry-type'] ?? '').trim();
        if (et && !['actual', 'planned', 'prefill'].includes(et)) {
          throw new Error(`无效参数 --entry-type: ${et}（须为 actual|planned|prefill 或空串）`);
        }
      }
      const nextNote = provided.has('note') ? flags.note.trim() : wl.note;
      const nextHours = provided.has('hours') ? normalizeHoursInput(flags.hours) : wl.hours;
      const nextPersonId = provided.has('person') ? (flags.person || 'U-ME') : wl.personId;
      const nextProjectId = provided.has('project') ? flags.project : wl.projectId;
      const nextItemId = provided.has('item') ? flags.item : wl.itemId;

      const oldProjId = wl.projectId;
      const oldItemId = wl.itemId;
      const oldDate = wl.date;
      const oldEntryType = wl.entryType;

      const wlById = new Map((data.worklogs || []).map((entry) => [entry.id, entry]));
      const isPlannedEntry = (entry) => entry?.entryType === 'planned' || entry?.entryType === 'prefill';
      const recomputeItemLastMoved = (item, removedOrOld) => {
        if (removedOrOld && item.lastMovedAt && item.lastMovedAt > removedOrOld && item.lastMovedAt <= today) return;
        const cands = [];
        const ymdRe = /^\d{4}-\d{2}-\d{2}$/;
        for (const a of item.activities || []) {
          if (a?.worklogId && isPlannedEntry(wlById.get(a.worklogId))) continue;
          if (typeof a?.date === 'string' && ymdRe.test(a.date) && a.date <= today) cands.push(a.date);
        }
        for (const asg of item.assignments || []) if (typeof asg?.updatedAt === 'string' && ymdRe.test(asg.updatedAt) && asg.updatedAt <= today) cands.push(asg.updatedAt);
        if (typeof item.statusUpdatedAt === 'string' && ymdRe.test(item.statusUpdatedAt) && item.statusUpdatedAt <= today) cands.push(item.statusUpdatedAt);
        if (typeof item.completedAt === 'string' && ymdRe.test(item.completedAt) && item.completedAt <= today) cands.push(item.completedAt);
        if (typeof item.nonWorklogMovedAt === 'string' && ymdRe.test(item.nonWorklogMovedAt) && item.nonWorklogMovedAt <= today) cands.push(item.nonWorklogMovedAt);
        if (cands.length > 0) {
          cands.sort();
          item.lastMovedAt = cands[cands.length - 1];
        } else {
          item.lastMovedAt = '';
        }
      };

      wl.date = nextDate;
      wl.note = nextNote;
      wl.hours = nextHours;
      wl.personId = nextPersonId;
      wl.projectId = nextProjectId;
      wl.itemId = nextItemId;
      if (!wl.projectId && wl.itemId) {
        wl.projectId = data.workItems.find((w) => w.id === wl.itemId)?.projectId || '';
      }
      if (provided.has('category')) {
        const cat = String(flags.category ?? '').trim();
        if (cat) wl.workCategory = cat;
        else delete wl.workCategory;
      }
      if (provided.has('entry-type')) {
        const et = String(flags['entry-type'] ?? '').trim();
        if (et) wl.entryType = et;
        else delete wl.entryType;
      }
      if (!wl.createdBy) wl.createdBy = actor;
      wl.updatedBy = actor;
      if (provided.has('source') || !wl.source) wl.source = source;

      const affectedProjectsMap = new Map();
      const oldProj = recalcProjectUsedDays(data, oldProjId, hpd);
      if (oldProj) affectedProjectsMap.set(oldProj.id, oldProj);
      const newProj = recalcProjectUsedDays(data, wl.projectId, hpd);
      if (newProj) affectedProjectsMap.set(newProj.id, newProj);

      const hrsTag = wl.hours !== null ? `[工时 ${wl.hours}h] ` : '[工作记录] ';
      const syncedText = `${hrsTag}${wl.note}`;
      const affectedItemsMap = new Map();
      let hadLinkedActivityOnOld = false;

      const wasActualEffective = oldDate <= today && !isPlannedEntry({ entryType: oldEntryType });
      const isActualEffective = wl.date <= today && !isPlannedEntry(wl);
      for (const item of data.workItems) {
        if (!Array.isArray(item.activities)) continue;
        const hasLinked = item.activities.some((a) => a.worklogId === wl.id);
        if (!hasLinked) continue;
        if (wl.itemId === item.id) {
          const ymdRe = /^\d{4}-\d{2}-\d{2}$/;
          if (isActualEffective && (!wasActualEffective || wl.date > oldDate) && typeof item.lastMovedAt === 'string' && ymdRe.test(item.lastMovedAt)) {
            const explainedByWl = item.activities.some(
              (a) => Boolean(a?.worklogId) && typeof a.date === 'string' && ymdRe.test(a.date) && a.date >= item.lastMovedAt
            );
            if (!explainedByWl && (!item.nonWorklogMovedAt || item.lastMovedAt > item.nonWorklogMovedAt)) {
              item.nonWorklogMovedAt = item.lastMovedAt;
            }
          }
          for (const act of item.activities) {
            if (act.worklogId === wl.id) {
              act.date = wl.date;
              act.text = syncedText;
              if (provided.has('actor') || !act.actor) act.actor = actor;
            }
          }
          if (!isActualEffective || wl.date < oldDate) {
            recomputeItemLastMoved(item, oldDate);
          } else if (!item.lastMovedAt || wl.date >= item.lastMovedAt) {
            item.lastMovedAt = wl.date;
          }
          affectedItemsMap.set(item.id, item);
        } else {
          if (item.id === oldItemId) hadLinkedActivityOnOld = true;
          item.activities = item.activities.filter((a) => a.worklogId !== wl.id);
          recomputeItemLastMoved(item, oldDate);
          affectedItemsMap.set(item.id, item);
        }
      }

      if (wl.itemId && provided.has('item') && oldItemId !== wl.itemId && wl.syncToItemProgress !== false && (hadLinkedActivityOnOld || !oldItemId)) {
          const targetItem = data.workItems.find((w) => w.id === wl.itemId);
          if (targetItem) {
            if (!Array.isArray(targetItem.activities)) targetItem.activities = [];
            const ymdRe = /^\d{4}-\d{2}-\d{2}$/;
            if (isActualEffective && typeof targetItem.lastMovedAt === 'string' && ymdRe.test(targetItem.lastMovedAt)) {
              const explainedByWl = targetItem.activities.some(
                (a) => Boolean(a?.worklogId) && typeof a.date === 'string' && ymdRe.test(a.date) && a.date >= targetItem.lastMovedAt
              );
              if (!explainedByWl && (!targetItem.nonWorklogMovedAt || targetItem.lastMovedAt > targetItem.nonWorklogMovedAt)) {
                targetItem.nonWorklogMovedAt = targetItem.lastMovedAt;
              }
            }
            if (!targetItem.activities.some((a) => a.worklogId === wl.id)) {
              targetItem.activities.unshift({
                id: createActivityId(),
                date: wl.date,
                actor,
                kind: 'progress',
                text: syncedText,
                worklogId: wl.id,
              });
              if (isActualEffective && (!targetItem.lastMovedAt || wl.date >= targetItem.lastMovedAt)) {
                targetItem.lastMovedAt = wl.date;
              }
              affectedItemsMap.set(targetItem.id, targetItem);
            }
          }
        }

        const tableWrites = { worklogs: [wl], sequences: [] };
        if (affectedProjectsMap.size > 0) tableWrites.projects = [...affectedProjectsMap.values()];
        if (affectedItemsMap.size > 0) tableWrites.work_items = [...affectedItemsMap.values()];
        commitSqliteMutation(ctx, tableWrites);
        output({ ok: true, worklog: wl }, flags, () => console.log(`已更新工作记录 ${wl.id}`));
      } else if (cmd === 'worklogs delete') {
        if (!flags.id) throw new Error('请提供 --id <WL-001>');
        const wlIdx = data.worklogs.findIndex((x) => x.id === flags.id);
        if (wlIdx < 0) throw new Error(`未找到工作记录: ${flags.id}`);
        const wl = data.worklogs[wlIdx];
        const oldDate = wl.date;
        data.worklogs.splice(wlIdx, 1);

        const wlByIdDel = new Map((data.worklogs || []).map((entry) => [entry.id, entry]));
        const isPlannedDel = (entry) => entry?.entryType === 'planned' || entry?.entryType === 'prefill';
        const recomputeItemLastMoved = (item, removedOrOld) => {
          if (removedOrOld && item.lastMovedAt && item.lastMovedAt > removedOrOld && item.lastMovedAt <= today) return;
          const cands = [];
          const ymdRe = /^\d{4}-\d{2}-\d{2}$/;
          for (const a of item.activities || []) {
            if (a?.worklogId && isPlannedDel(wlByIdDel.get(a.worklogId))) continue;
            if (typeof a?.date === 'string' && ymdRe.test(a.date) && a.date <= today) cands.push(a.date);
          }
          for (const asg of item.assignments || []) if (typeof asg?.updatedAt === 'string' && ymdRe.test(asg.updatedAt) && asg.updatedAt <= today) cands.push(asg.updatedAt);
          if (typeof item.statusUpdatedAt === 'string' && ymdRe.test(item.statusUpdatedAt) && item.statusUpdatedAt <= today) cands.push(item.statusUpdatedAt);
          if (typeof item.completedAt === 'string' && ymdRe.test(item.completedAt) && item.completedAt <= today) cands.push(item.completedAt);
          if (typeof item.nonWorklogMovedAt === 'string' && ymdRe.test(item.nonWorklogMovedAt) && item.nonWorklogMovedAt <= today) cands.push(item.nonWorklogMovedAt);
          if (cands.length > 0) {
            cands.sort();
            item.lastMovedAt = cands[cands.length - 1];
          } else {
            item.lastMovedAt = '';
          }
        };

        const affectedItems = [];
        for (const item of data.workItems) {
          if (!Array.isArray(item.activities)) continue;
          if (!item.activities.some((a) => a.worklogId === wl.id)) continue;
          item.activities = item.activities.filter((a) => a.worklogId !== wl.id);
          recomputeItemLastMoved(item, oldDate);
          affectedItems.push(item);
        }

        const affectedProj = recalcProjectUsedDays(data, wl.projectId, hpd);
        const tableWrites = { deletes: { worklogs: [wl.id] }, sequences: [] };
        if (affectedProj) tableWrites.projects = [affectedProj];
        if (affectedItems.length > 0) tableWrites.work_items = affectedItems;
        commitSqliteMutation(ctx, tableWrites);
        output({ ok: true, deletedId: wl.id }, flags, () => console.log(`已删除工作记录 ${wl.id}`));
      } else if (cmd === 'resources inventory') {
        const scoped = flags.project ? data.files.filter((f) => f.projectId === flags.project) : data.files;
        const summary = {
          project: flags.project || 'ALL',
          totalFiles: scoped.length,
          okFiles: scoped.filter((f) => f.status !== 'missing').length,
          missingFiles: scoped.filter((f) => f.status === 'missing').length,
          unsorted99: scoped.filter((f) => f.folder === '99-未归档').length,
          brokenLinks: scoped.filter((f) => f.status === 'missing').map((f) => ({ id: f.id, folder: f.folder, relativePath: f.relativePath, name: f.name })),
        };
        output(summary, flags, (s) => {
          console.log(`本地资料盘点 [${s.project}]：总计 ${s.totalFiles} · 正常 ${s.okFiles} · 失联 ${s.missingFiles} · 99-未归档 ${s.unsorted99}`);
        });
      } else if (cmd === 'reports preview') {
        const weekLogs = data.worklogs.filter((l) => isDateInWeek(l.date, today));
        const totalHours = Number(weekLogs.reduce((s, l) => s + (typeof l.hours === 'number' ? l.hours : 0), 0).toFixed(1));
        const payload = {
          period: week.label,
          weekStart: week.start,
          weekEnd: week.end,
          hoursPerDay: hpd,
          totalLogs: weekLogs.length,
          historicalLogsExcluded: data.worklogs.length - weekLogs.length,
          totalHours,
          totalDays: Number((totalHours / hpd).toFixed(2)),
          projectCount: data.projects.filter((p) => !p.archived).length,
        };
        output(payload, flags, (p) => {
          console.log(`# PM Book 本周报草稿 (${p.period})`);
          console.log(`- 统计周期：${p.weekStart} ~ ${p.weekEnd}（已排除 ${p.historicalLogsExcluded} 条历史记录）`);
          console.log(`- 已登记工时：${p.totalHours.toFixed(1)}h（${p.totalDays.toFixed(2)} 人天，按 ${p.hoursPerDay}h/天）`);
        });
      } else {
        throw new Error(`未知命令: ${cmd}（运行 pmbook help 查看可用命令）`);
      }
    } catch (err) {
      if (ctx.inTransaction && ctx.db) {
        try { ctx.db.exec('ROLLBACK'); } catch { /* ignore secondary rollback error */ }
        ctx.inTransaction = false;
      }
      throw err;
    } finally {
      if (ctx.db) ctx.db.close();
    }
  }

try {
    main();
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(1);
  }
