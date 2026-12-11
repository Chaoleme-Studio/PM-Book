'use strict';

const { ensureWorkspaceSchema } = require('./migrations.cjs');

/** Open a write transaction on the current schema; callers commit on success. */
function beginWorkspaceWrite(db, storePath, assertWritableWorkspace) {
  db.exec('BEGIN IMMEDIATE');
  try {
    assertWritableWorkspace(db, storePath);
    ensureWorkspaceSchema(db);
  } catch (error) {
    if (db.isTransaction) {
      try { db.exec('ROLLBACK'); } catch { /* retain original error */ }
    }
    throw error;
  }
}

module.exports = { beginWorkspaceWrite };
