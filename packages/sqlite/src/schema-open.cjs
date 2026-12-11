'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');
const { ensureWorkspaceSchema, needsSchemaBackup } = require('./migrations.cjs');

// VACUUM INTO captures WAL pages. Compare data_version after acquiring the
// write lock so the backup represents exactly the database being upgraded.
function beginWriteWithSchemaBackup(db, storePath, assertWritableWorkspace) {
  for (let attempt = 0; attempt < 5; attempt++) {
    assertWritableWorkspace(db, storePath);
    if (!needsSchemaBackup(db)) {
      db.exec('BEGIN IMMEDIATE');
      try {
        assertWritableWorkspace(db, storePath);
        if (needsSchemaBackup(db)) { db.exec('ROLLBACK'); continue; }
        ensureWorkspaceSchema(db);
        return;
      } catch (error) {
        if (db.isTransaction) db.exec('ROLLBACK');
        throw error;
      }
    }

    const backupDir = path.join(path.dirname(storePath), 'backups');
    fs.mkdirSync(backupDir, { recursive: true });
    const token = `${Date.now()}-${process.pid}-${crypto.randomUUID()}`;
    const temporary = path.join(backupDir, `.pmbook-schema-tmp-${token}.db`);
    const target = path.join(backupDir, `before-schema-migration-${token}.db`);
    const versionBefore = Number(db.prepare('PRAGMA data_version').get()?.data_version || 0);
    try {
      fs.closeSync(fs.openSync(temporary, 'wx'));
      db.exec(`VACUUM INTO '${temporary.replaceAll("'", "''")}'`);
      const backup = new DatabaseSync(temporary, { readOnly: true });
      try {
        const checks = backup.prepare('PRAGMA quick_check').all();
        if (checks.length !== 1 || String(checks[0]?.quick_check).toLowerCase() !== 'ok') {
          throw new Error('结构升级前备份完整性校验失败');
        }
      } finally { backup.close(); }
      db.exec('BEGIN IMMEDIATE');
      assertWritableWorkspace(db, storePath);
      const versionLocked = Number(db.prepare('PRAGMA data_version').get()?.data_version || 0);
      if (versionBefore !== versionLocked) {
        db.exec('ROLLBACK');
        continue;
      }
      // Publishing the backup must never overwrite a previous backup.
      try { fs.linkSync(temporary, target); }
      catch (error) {
        if (error?.code === 'EEXIST') throw error;
        fs.copyFileSync(temporary, target, fs.constants.COPYFILE_EXCL);
      }
      ensureWorkspaceSchema(db);
      return;
    } catch (error) {
      if (db.isTransaction) db.exec('ROLLBACK');
      throw error;
    } finally {
      try { fs.unlinkSync(temporary); } catch { /* preserve the primary result */ }
    }
  }
  throw new Error('数据库持续发生并发写入，无法获得升级前一致性备份，已中止本次写入');
}


module.exports = { beginWriteWithSchemaBackup };
