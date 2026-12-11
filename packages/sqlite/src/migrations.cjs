'use strict';

const { WORKSPACE_SCHEMA } = require('./schema.cjs');
const { FTS_SCHEMA_SQL, rebuildWorkspaceFts } = require('./search-fts.cjs');
const { noteLinksState } = require('./relational-ancillary.cjs');

function hasTableOrView(db, name) {
  return Boolean(db.prepare("SELECT 1 FROM sqlite_schema WHERE type IN ('table', 'view') AND name = ?").get(name));
}

function assertNoLegacyPayloadTables(db) {
  const tables = db.prepare(
    "SELECT name FROM sqlite_schema WHERE type = 'table' AND substr(lower(name), 1, 7) <> 'sqlite_'"
  ).all();
  for (const { name } of tables) {
    const quoted = String(name).replaceAll('"', '""');
    const cols = db.prepare(`PRAGMA table_info("${quoted}")`).all();
    if (cols.some((column) => column.name === 'payload')) {
      throw new Error('不支持旧版 payload 格式数据库，请清空或重新初始化数据库。');
    }
  }
}

function assertContractModulesUniqueReady(db) {
  if (!hasTableOrView(db, 'contract_modules')) return false;
  const indexes = db.prepare("PRAGMA index_list('contract_modules')").all();
  if (indexes.some((index) => index.name === 'uidx_contract_modules_id' && index.unique === 1)) {
    return true;
  }
  const collision = db.prepare(
    'SELECT module_id, GROUP_CONCAT(contract_id) AS owners FROM contract_modules GROUP BY module_id HAVING COUNT(*) > 1 LIMIT 1'
  ).get();
  if (collision) {
    throw new Error(`功能模块 ${collision.module_id} 在多个合同中重号（${collision.owners}），无法安全归集工时，已阻止迁移。`);
  }
  if (indexes.some((index) => index.name === 'uidx_contract_modules_id')) {
    throw new Error('合同功能模块唯一索引名称已被占用，已阻止迁移以保护原数据。');
  }
  return false;
}

function hasMigration(db, name) {
  return Boolean(db.prepare('SELECT 1 FROM schema_migrations WHERE name = ?').get(name));
}

function recordMigration(db, name) {
  db.prepare('INSERT OR IGNORE INTO schema_migrations(name, applied_at) VALUES (?, ?)').run(
    name,
    new Date().toISOString()
  );
}

function withTransaction(db, callback) {
  if (db.isTransaction) return callback();
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = callback();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    if (db.isTransaction) {
      try { db.exec('ROLLBACK'); } catch { /* retain original error */ }
    }
    throw error;
  }
}

function ensureWorkspaceSchema(db) {
  assertNoLegacyPayloadTables(db);
  return withTransaction(db, () => {
    const hadFtsTable = hasTableOrView(db, 'workspace_fts');
    assertContractModulesUniqueReady(db);
    noteLinksState(db);

    db.exec(WORKSPACE_SCHEMA);
    if (!hasMigration(db, 'note_links_v1')) recordMigration(db, 'note_links_v1');

    // 1) meeting_candidate_deleted_title_v1
    if (!hasMigration(db, 'meeting_candidate_deleted_title_v1')) {
      const candidateCols = db.prepare("PRAGMA table_info('meeting_candidates')").all();
      if (!candidateCols.length) {
        throw new Error('会议库缺少候选事项表，无法完成结构检查。');
      }
      if (!candidateCols.some((column) => column.name === 'deleted_target_item_title')) {
        db.exec('ALTER TABLE meeting_candidates ADD COLUMN deleted_target_item_title TEXT');
      }
      recordMigration(db, 'meeting_candidate_deleted_title_v1');
    }

    // 2) contract_modules_unique_id_v1
    if (!hasMigration(db, 'contract_modules_unique_id_v1')) {
      const hasUnique = assertContractModulesUniqueReady(db);
      if (!hasUnique) {
        db.exec('CREATE UNIQUE INDEX IF NOT EXISTS uidx_contract_modules_id ON contract_modules(module_id)');
      }
      recordMigration(db, 'contract_modules_unique_id_v1');
    }

    // Rebuild once when searchable fields change, not on every business save.
    if (!hasMigration(db, 'workspace_fts_v1') || !hasMigration(db, 'workspace_fts_v2') || !hadFtsTable) {
      db.exec(FTS_SCHEMA_SQL);
      rebuildWorkspaceFts(db);
      recordMigration(db, 'workspace_fts_v1');
      recordMigration(db, 'workspace_fts_v2');
    }
  });
}

function migrateWorkspaceSchema(db) {
  return ensureWorkspaceSchema(db);
}

function needsSchemaBackup(db) {
  assertNoLegacyPayloadTables(db);
  const hasCoreTable = hasTableOrView(db, 'contracts') || hasTableOrView(db, 'work_items') || hasTableOrView(db, 'meta');
  if (!hasCoreTable) return false;
  if (!hasTableOrView(db, 'schema_migrations')) return true;
  if (
    !hasMigration(db, 'meeting_candidate_deleted_title_v1') ||
    !hasMigration(db, 'contract_modules_unique_id_v1') ||
    !hasMigration(db, 'workspace_fts_v1') ||
    !hasMigration(db, 'workspace_fts_v2') ||
    !hasMigration(db, 'note_links_v1')
  ) {
    return true;
  }
  if (noteLinksState(db) !== 'ready') return true;
  if (!hasTableOrView(db, 'workspace_fts')) return true;
  if (hasTableOrView(db, 'contract_modules')) {
    const indexes = db.prepare("PRAGMA index_list('contract_modules')").all();
    if (!indexes.some((index) => index.name === 'uidx_contract_modules_id' && index.unique === 1)) {
      return true;
    }
  }
  return false;
}

module.exports = {
  ensureWorkspaceSchema,
  migrateWorkspaceSchema,
  needsSchemaBackup,
};
