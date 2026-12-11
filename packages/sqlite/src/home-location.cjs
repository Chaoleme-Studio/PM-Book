'use strict';

// This tiny bootstrap file remains at the OS user home when the full PM Book
// data directory moves. Database and project-file locations remain independent.
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

const pointerPath = () => path.join(os.homedir(), '.pmbook-location.json');
const leasePath = () => path.join(os.homedir(), '.pmbook-location.lock.sqlite');

function resolvedHome() {
  const override = String(process.env.PMBOOK_HOME || '').trim();
  if (override) return path.resolve(override);
  const pointer = pointerPath();
  if (!fs.existsSync(pointer)) return path.join(os.homedir(), '.pmbook');
  let selected;
  try { selected = JSON.parse(fs.readFileSync(pointer, 'utf8')).homeDir; }
  catch (error) { throw new Error('PM Book 数据目录设置无法读取，已停止访问。', { cause: error }); }
  if (typeof selected !== 'string' || !path.isAbsolute(selected) || !fs.existsSync(selected) || !fs.statSync(selected).isDirectory()) {
    throw new Error('配置的 PM Book 数据目录不存在或不可访问，已阻止回退创建空工作区。');
  }
  return fs.realpathSync(selected);
}

function acquireHomeLease(exclusive = false) {
  const db = new DatabaseSync(leasePath(), {});
  try {
    db.exec(`PRAGMA busy_timeout=1000; BEGIN ${exclusive ? 'EXCLUSIVE' : 'DEFERRED'}; SELECT name FROM sqlite_schema LIMIT 1`);
    return { close() { try { if (db.isTransaction) db.exec('ROLLBACK'); } finally { db.close(); } } };
  } catch (error) {
    db.close();
    throw new Error(exclusive
      ? 'PM Book 或其 CLI 仍在使用数据目录；请保存工作并完全退出后再迁移。'
      : 'PM Book 正在切换数据目录，请稍后重试。', { cause: error });
  }
}

function writePointer(homeDir) {
  const target = pointerPath();
  const temp = `${target}.tmp-${process.pid}-${crypto.randomUUID()}`;
  try {
    fs.writeFileSync(temp, JSON.stringify({ homeDir }, null, 2), { encoding: 'utf8', mode: 0o600, flag: 'wx' });
    fs.renameSync(temp, target);
  } finally {
    if (fs.existsSync(temp)) fs.unlinkSync(temp);
  }
}

function readConfig(homeDir) {
  const file = path.join(homeDir, 'config.json');
  let config = {};
  if (fs.existsSync(file)) {
    config = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!config || typeof config !== 'object' || Array.isArray(config)) throw new Error('数据目录的配置文件无效。');
  }
  return config;
}

function requireSelectableHome() {
  if (String(process.env.PMBOOK_HOME || '').trim()) {
    throw new Error('当前进程由 PMBOOK_HOME 环境变量指定数据目录，请先取消该变量再切换默认数据目录。');
  }
}

function resolveDirectory(raw) {
  const resolved = fs.realpathSync(path.resolve(raw));
  if (!fs.statSync(resolved).isDirectory()) throw new Error('请选择现有文件夹。');
  return resolved;
}

function normalizedKey(value) {
  const resolved = path.resolve(value);
  return process.platform === 'win32' || process.platform === 'darwin' ? resolved.toLowerCase() : resolved;
}

function containsPath(parent, child) {
  const relative = path.relative(normalizedKey(parent), normalizedKey(child));
  return relative === '' || (!relative.startsWith(`..${path.sep}`) && relative !== '..' && !path.isAbsolute(relative));
}

function hashFile(file) {
  const hash = crypto.createHash('sha256');
  const buffer = Buffer.allocUnsafe(1024 * 1024);
  const fd = fs.openSync(file, 'r');
  try {
    let count;
    while ((count = fs.readSync(fd, buffer, 0, buffer.length, null)) > 0) hash.update(buffer.subarray(0, count));
    return hash.digest('hex');
  } finally { fs.closeSync(fd); }
}

function copyTree(source, destination, skipRootNames, skipPaths) {
  let count = 0;
  function visit(from, to, top) {
    if (!top && skipPaths.has(normalizedKey(from))) return;
    const entry = fs.lstatSync(from);
    if (entry.isSymbolicLink()) throw new Error(`数据目录含有符号链接，未自动复制：${from}`);
    if (entry.isDirectory()) {
      if (!top) fs.mkdirSync(to);
      for (const name of fs.readdirSync(from)) {
        if (top && skipRootNames.has(name)) continue;
        visit(path.join(from, name), path.join(to, name), false);
      }
    } else if (entry.isFile()) {
      fs.copyFileSync(from, to, fs.constants.COPYFILE_EXCL);
      if (hashFile(from) !== hashFile(to)) throw new Error(`复制校验失败：${from}`);
      count += 1;
    } else {
      throw new Error(`数据目录含不支持的文件类型：${from}`);
    }
  }
  visit(source, destination, true);
  return count;
}

function checkedDatabase(file) {
  if (!fs.existsSync(file) || !fs.statSync(file).isFile()) throw new Error(`工作区数据库不存在：${file}`);
  const db = new DatabaseSync(file);
  try {
    db.exec('PRAGMA busy_timeout=1000');
    if (db.prepare('PRAGMA quick_check').get().quick_check !== 'ok') throw new Error('数据库完整性检查未通过。');
    const pending = db.prepare("SELECT value FROM meta WHERE key IN ('migration_pending','migrated_to_db_path') AND value <> '' LIMIT 1").get();
    if (pending) throw new Error('数据库存在未完成迁移或已迁移标记。');
    return db;
  } catch (error) { db.close(); throw error; }
}

function validateHomeMove(rawTarget) {
  requireSelectableHome();
  const source = resolveDirectory(resolvedHome());
  const target = resolveDirectory(rawTarget);
  if (containsPath(source, target) || containsPath(target, source)) throw new Error('新旧数据目录不能相同或互相包含。');
  if (fs.readdirSync(target).length) throw new Error('目标目录不是空文件夹，已取消迁移。');
  if (fs.existsSync(path.join(source, 'dir-migration-journal.json'))) throw new Error('数据库目录迁移尚未完成，请先恢复。');
  return { source, target };
}

/** Called while holding the exclusive home lease. Leaves the original intact. */
function moveHome(rawTarget) {
  const { source, target } = validateHomeMove(rawTarget);
  const config = readConfig(source);
  const databaseDir = typeof config.dbDir === 'string' && config.dbDir.trim() ? resolveDirectory(config.dbDir.trim()) : source;
  const sourceDbs = ['pmbook.db', 'pmbook-sample.db'].map((name) => ({ name, file: path.join(databaseDir, name) }))
    .filter((entry) => entry.name === 'pmbook.db' || fs.existsSync(entry.file));
  const opened = [];
  try {
    for (const entry of sourceDbs) {
      const db = checkedDatabase(entry.file);
      opened.push(db);
      const before = db.prepare('PRAGMA data_version').get().data_version;
      const revision = db.prepare("SELECT value FROM meta WHERE key='revision'").get()?.value || '';
      const destination = path.join(target, entry.name);
      db.exec(`VACUUM INTO '${destination.replaceAll("'", "''")}'`);
      db.exec('BEGIN IMMEDIATE');
      if (before !== db.prepare('PRAGMA data_version').get().data_version || revision !== (db.prepare("SELECT value FROM meta WHERE key='revision'").get()?.value || '')) {
        throw new Error('复制期间数据库发生变化，已停止迁移。');
      }
    }
    const skip = new Set(['pmbook.db', 'pmbook.db-wal', 'pmbook.db-shm', 'pmbook-sample.db', 'pmbook-sample.db-wal',
      'pmbook-sample.db-shm', 'pmbook.db.migrate.lock.sqlite', 'dir-migration-journal.json']);
    const skipPaths = new Set(sourceDbs.flatMap((entry) => ['', '-wal', '-shm', '-journal']
      .map((suffix) => normalizedKey(`${entry.file}${suffix}`))));
    const copiedFiles = copyTree(source, target, skip, skipPaths);
    const newConfig = { ...config, dbDir: '' };
    const configPath = path.join(target, 'config.json');
    fs.writeFileSync(configPath, JSON.stringify(newConfig, null, 2), { encoding: 'utf8', mode: 0o600 });
    for (const entry of sourceDbs) {
      const db = checkedDatabase(path.join(target, entry.name));
      try {
        db.exec('BEGIN IMMEDIATE');
        const assets = db.prepare("SELECT relative_path, sha256 FROM note_media WHERE project_id=''").all();
        for (const asset of assets) {
          const file = path.resolve(target, asset.relative_path);
          if (!containsPath(target, file) || !fs.existsSync(file) || !fs.statSync(file).isFile() || hashFile(file) !== asset.sha256) {
            throw new Error(`全局媒体未能完整校验：${asset.relative_path}`);
          }
        }
        db.prepare("UPDATE note_media SET root_snapshot=? WHERE project_id=''").run(target);
        db.exec('COMMIT');
        if (db.prepare('PRAGMA quick_check').get().quick_check !== 'ok' || db.prepare('PRAGMA foreign_key_check').all().length) {
          throw new Error('目标数据库校验失败。');
        }
      } finally { db.close(); }
    }
    writePointer(target);
    return { source, homeDir: target, copiedFiles, databases: sourceDbs.map((entry) => entry.name) };
  } finally {
    for (const db of opened) { try { if (db.isTransaction) db.exec('ROLLBACK'); } finally { db.close(); } }
  }
}

function validateHomeUse(rawTarget) {
  requireSelectableHome();
  const source = resolveDirectory(resolvedHome());
  const target = resolveDirectory(rawTarget);
  const config = readConfig(target);
  const databaseDir = typeof config.dbDir === 'string' && config.dbDir.trim() ? resolveDirectory(config.dbDir.trim()) : target;
  const db = checkedDatabase(path.join(databaseDir, 'pmbook.db'));
  try {
    require('./migrations.cjs').assertWorkspaceSchema(db);
    if (db.prepare('PRAGMA foreign_key_check').all().length) throw new Error('目标工作区的关联检查未通过。');
  } finally { db.close(); }
  return { source, target };
}

/** Select an existing complete data directory without merging either workspace. */
function useHome(rawTarget) {
  const { source, target } = validateHomeUse(rawTarget);
  writePointer(target);
  return { source, homeDir: target };
}

module.exports = { resolvedHome, acquireHomeLease, validateHomeMove, validateHomeUse, moveHome, useHome, pointerPath };
