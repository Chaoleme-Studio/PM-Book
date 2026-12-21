'use strict';

const { WORKSPACE_SCHEMA, BASELINE_SCHEMA, FORWARD_SCHEMA_VERSIONS, CURRENT_SCHEMA } = require('./schema.cjs');
const { allIdentities } = require('./child-identities.cjs');

const forwardMigrations = require('./forward-migrations.cjs');
const schemaChain = [BASELINE_SCHEMA, ...FORWARD_SCHEMA_VERSIONS];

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

/** Identify empty, current, or explicitly supported forward-upgrade schemas. */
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
  const markers = new Set(db.prepare('SELECT name FROM schema_migrations').all().map((row) => row.name));
  const baselineNumber = Number(BASELINE_SCHEMA.match(/^workspace_schema_v([1-9]\d*)$/)?.[1]);
  const isPriorAuditMarker = (marker) => {
    const match = /^workspace_schema_v([1-9]\d*)$/.exec(marker);
    return Boolean(match && Number(match[1]) < baselineNumber);
  };
  // Earlier marker rows are audit entries on an already-current database.
  // They never allow an older database to be opened or converted.
  if (!markers.has(BASELINE_SCHEMA) || [...markers].some((marker) => !schemaChain.includes(marker) && !isPriorAuditMarker(marker))) {
    incompatible('版本标记不匹配');
  }
  let gap = false;
  for (const name of schemaChain) {
    if (!markers.has(name)) gap = true;
    else if (gap) incompatible('版本标记顺序不完整');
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
  const typeGuards = new Map(db.prepare("SELECT name, sql FROM sqlite_schema WHERE type = 'trigger' AND name IN ('work_items_type_insert_guard', 'work_items_type_update_guard')").all().map((row) => [row.name, row.sql || '']));
  const hasTypeGuard = (name, event) => {
    const sql = typeGuards.get(name) || '';
    return new RegExp(`BEFORE\\s+${event}\\s+ON\\s+work_items`, 'i').test(sql) &&
      /NEW\.type\s+IS\s+NULL/i.test(sql) && /NEW\.type\s+NOT\s+IN\s*\(\s*'需求'\s*,\s*'任务'\s*\)/i.test(sql) &&
      /RAISE\s*\(\s*ABORT/i.test(sql);
  };
  if (!hasTypeGuard('work_items_type_insert_guard', 'INSERT') || !hasTypeGuard('work_items_type_update_guard', 'UPDATE\\s+OF\\s+type')) {
    incompatible('事项类型约束不完整');
  }
  const index = db.prepare("PRAGMA index_list('work_item_activities')").all()
    .find((entry) => entry.name === 'uidx_work_item_activity_identity' && entry.unique === 1);
  const columns = index ? db.prepare("PRAGMA index_info('uidx_work_item_activity_identity')").all().map((entry) => entry.name) : [];
  const activityGuards = new Map(db.prepare("SELECT name, sql FROM sqlite_schema WHERE type='trigger' AND name IN ('work_item_activity_id_insert_guard','work_item_activity_id_update_guard')")
    .all().map((entry) => [entry.name, entry.sql || '']));
  const hasActivityGuard = (name, event) => {
    const sql = activityGuards.get(name) || '';
    return new RegExp(`BEFORE\\s+${event}\\s+ON\\s+work_item_activities`, 'i').test(sql) &&
      /NEW\.activity_id\s+IS\s+NULL/i.test(sql) && /trim\s*\(\s*NEW\.activity_id\s*\)/i.test(sql) && /RAISE\s*\(\s*ABORT/i.test(sql);
  };
  if (columns.join(',') !== 'item_id,activity_id' ||
      !hasActivityGuard('work_item_activity_id_insert_guard', 'INSERT') ||
      !hasActivityGuard('work_item_activity_id_update_guard', 'UPDATE\\s+OF\\s+activity_id')) {
    incompatible('推进记录身份约束不完整');
  }
  const definitions = new Map(db.prepare("SELECT name,sql FROM sqlite_schema WHERE type IN ('index','trigger')").all()
    .map((entry) => [entry.name, (entry.sql || '').replace(/\s+/g, '').toLowerCase()]));
  for (const { table, owner, id } of allIdentities) {
    const indexName = `uidx_${table}_${id}`;
    const index = definitions.get(indexName) || '';
    const insertGuard = definitions.get(`${table}_${id}_insert_guard`) || '';
    const updateGuard = definitions.get(`${table}_${id}_update_guard`) || '';
    const predicate = `new.${id}isnullorlength(trim(new.${id}))=0`;
    if (!index.startsWith('createuniqueindex') || !index.includes(`on${table}(${[...owner, id].join(',')})`) ||
        !insertGuard.includes(`beforeinserton${table}`) || !insertGuard.includes(predicate) || !insertGuard.includes('raise(abort,') ||
        !updateGuard.includes(`beforeupdateof${id}on${table}`) || !updateGuard.includes(predicate) || !updateGuard.includes('raise(abort,')) {
      incompatible(`${table} 身份约束不完整`);
    }
  }
  if (!db.prepare("PRAGMA table_info('report_snapshots')").all().some((column) => column.name === 'report_source_project_id')) {
    incompatible('报告来源项目字段不完整');
  }
  if (markers.has('workspace_schema_v6') &&
      !db.prepare("PRAGMA table_info('meetings')").all().some((column) => column.name === 'recurrence_holiday_policy')) {
    incompatible('会议节假日策略字段不完整');
  }
  if (markers.has('workspace_schema_v7') &&
      !db.prepare("PRAGMA table_info('notes')").all().some((column) => column.name === 'note_scope')) {
    incompatible('笔记归属范围字段不完整');
  }
  const worklogInsert = definitions.get('worklog_attribution_insert_guard') || '';
  const worklogUpdate = definitions.get('worklog_attribution_update_guard') || '';
  const invalidMode = "new.attribution_modeisnotnullandnew.attribution_modenotin('inherit','custom','unassigned')";
  const missingMode = "new.attribution_modeisnullandcoalesce(new.contract_module_id,'')<>''";
  const validWorklogGuard = (guard, event) => guard.includes(`${event}onworklogs`) &&
    guard.includes(invalidMode) && guard.includes(missingMode) && guard.includes('raise(abort,');
  if (!validWorklogGuard(worklogInsert, 'beforeinsert') ||
      !validWorklogGuard(worklogUpdate, 'beforeupdateofattribution_mode,contract_module_id')) {
    incompatible('工作记录归属方式约束不完整');
  }
  return markers.has(CURRENT_SCHEMA) ? 'current' : 'upgrade';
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
    const state = inspectSchema(db);
    if (state === 'empty') {
      db.exec(WORKSPACE_SCHEMA);
    } else if (state === 'upgrade') {
      const hasMarker = db.prepare('SELECT 1 FROM schema_migrations WHERE name = ?');
      const mark = db.prepare("INSERT INTO schema_migrations(name, applied_at) VALUES (?, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))");
      for (const name of FORWARD_SCHEMA_VERSIONS) {
        if (hasMarker.get(name)) continue;
        if (!forwardMigrations[name]) throw new Error(`数据库升级脚本 ${name} 缺失，已停止升级。`);
        forwardMigrations[name](db);
        mark.run(name);
      }
      if (inspectSchema(db) !== 'current') throw new Error('数据库升级校验失败。');
    }
  });
}

function assertWorkspaceSchema(db) {
  const state = inspectSchema(db);
  if (state === 'upgrade') throw new Error('数据库需要先由桌面版完成结构升级，当前只读操作未修改数据。');
  if (state !== 'current') incompatible('数据库尚未初始化');
}

module.exports = { ensureWorkspaceSchema, assertWorkspaceSchema, assertWorkspaceIdentity };
