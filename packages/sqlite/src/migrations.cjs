'use strict';

const { WORKSPACE_SCHEMA, CURRENT_SCHEMA } = require('./schema.cjs');

const REQUIRED_TABLES = [...WORKSPACE_SCHEMA.matchAll(/CREATE\s+(?:VIRTUAL\s+)?TABLE\s+IF\s+NOT\s+EXISTS\s+([\w]+)/gi)]
  .map((match) => match[1]);

function incompatible(reason) {
  throw new Error(`数据库结构不完整或不受支持（${reason}），请重建数据库。`);
}

function assertWorkspaceIdentity(db) {
  const rows = db.prepare("SELECT key, value FROM meta WHERE key IN ('initialized', 'workspace_uid')").all();
  const values = new Map(rows.map((row) => [row.key, row.value]));
  const uid = values.get('workspace_uid');
  if (values.get('initialized') === '1' && (typeof uid !== 'string' || !uid.trim())) {
    incompatible('已初始化的工作区缺少身份标识');
  }
}

/** Reject incompatible databases without changing or migrating their data. */
function inspectSchema(db) {
  const tables = db.prepare(
    "SELECT name FROM sqlite_schema WHERE type = 'table' AND substr(lower(name), 1, 7) <> 'sqlite_'"
  ).all().map((row) => row.name);
  if (!tables.length) return 'empty';
  const present = new Set(tables);
  for (const name of tables) {
    const quoted = String(name).replaceAll('"', '""');
    if (db.prepare(`PRAGMA table_info("${quoted}")`).all().some((column) => column.name === 'payload')) {
      throw new Error('不支持旧版 payload 格式数据库，请清空或重新初始化数据库。');
    }
  }
  for (const name of REQUIRED_TABLES) {
    if (!present.has(name)) incompatible(`缺少 ${name} 表`);
  }
  if (!db.prepare('SELECT 1 FROM schema_migrations WHERE name = ?').get(CURRENT_SCHEMA)) {
    incompatible('版本标记不匹配');
  }
  const candidateColumns = db.prepare("PRAGMA table_info('meeting_candidates')").all();
  if (!candidateColumns.some((column) => column.name === 'deleted_target_item_title')) {
    incompatible('会议候选事项字段不完整');
  }
  const moduleIndexes = db.prepare("PRAGMA index_list('contract_modules')").all();
  if (!moduleIndexes.some((index) => index.name === 'uidx_contract_modules_id' && index.unique === 1)) {
    incompatible('合同功能模块唯一索引不完整');
  }
  assertWorkspaceIdentity(db);
  return 'current';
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
  return withTransaction(db, () => {
    if (inspectSchema(db) === 'empty') db.exec(WORKSPACE_SCHEMA);
  });
}

function assertWorkspaceSchema(db) {
  if (inspectSchema(db) !== 'current') incompatible('数据库尚未初始化');
}

module.exports = { ensureWorkspaceSchema, assertWorkspaceSchema, assertWorkspaceIdentity };
