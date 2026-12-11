'use strict';

const { isDeepStrictEqual } = require('node:util');
const { asc, eq, or, sql } = require('drizzle-orm');
const { integer, real, sqliteTable, text } = require('drizzle-orm/sqlite-core');
const { zeroDefaultInteger } = require('./column-defaults.cjs');
const { drizzleNodeSqlite } = require('./node-sqlite-driver.cjs');

const specifications = {
  signals: {
    label: '速记',
    strings: ['createdAt', 'projectId', 'raw', 'sourceHint', 'aiSuggestion', '__quickCaptureToken'],
    lists: [{ field: 'mentions', table: 'signal_mentions', owner: 'signalId', value: 'personId' }],
    indexes: [['projectId', 'sortOrder']],
  },
  notes: {
    label: '笔记',
    strings: ['title', 'projectId', 'contentHtml', 'createdAt', 'updatedAt', 'createdBy', 'updatedBy', 'source'],
    booleans: ['pinned'],
    lists: [
      { field: 'tags', table: 'note_tags', owner: 'noteId', value: 'tag' },
      { field: 'linkedMeetingIds', table: 'note_meetings', owner: 'noteId', value: 'meetingId' },
      { field: 'linkedItemIds', table: 'note_items', owner: 'noteId', value: 'itemId' },
    ],
    indexes: [['projectId', 'updatedAt'], ['pinned', 'sortOrder']],
  },
  notifications: {
    label: '通知',
    strings: ['message', 'level', 'timestamp'],
    booleans: ['read'],
    indexes: [['read', 'timestamp']],
  },
  risks: {
    label: '风险',
    strings: ['projectId', 'kind', 'title', 'level', 'probability', 'status', 'ownerId', 'linkedItemId', 'mitigation', 'dueDate', 'createdAt', 'updatedAt', 'createdBy', 'updatedBy', 'source'],
    indexes: [['projectId', 'status'], ['linkedItemId']],
  },
  report_snapshots: {
    label: '报告',
    strings: ['kind', 'period', 'createdAt', 'summary', 'markdown', 'reportKind', 'reportTitle', 'reportContentHtml', 'reportUpdatedAt', 'reportCreatedBy', 'reportUpdatedBy', 'reportSource'],
    numbers: ['totalHours', 'totalDays', 'hoursPerDay'],
    booleans: ['referenceRemapWarning', 'reportPinned', 'isFreeReport'],
    snapshots: { entries: 'entries_json', referenceIds: 'reference_ids_json' },
    lists: [{ field: 'reportTags', table: 'report_tags', owner: 'reportId', value: 'tag' }],
    reportProject: true,
    indexes: [['period', 'sortOrder'], ['reportProjectId', 'reportUpdatedAt']],
  },
};

const snake = (name) => name === '__quickCaptureToken' ? 'quick_capture_token' : name.replace(/[A-Z]/g, (letter) => `_${letter.toLowerCase()}`);
const fieldsOf = (spec, group) => spec[group] || [];

function defineTable(name, spec) {
  const columns = { id: text('id').primaryKey(), sortOrder: zeroDefaultInteger('sort_order') };
  for (const field of fieldsOf(spec, 'strings')) columns[field] = text(snake(field));
  for (const field of fieldsOf(spec, 'numbers')) columns[field] = real(snake(field));
  for (const field of fieldsOf(spec, 'booleans')) columns[field] = integer(snake(field));
  for (const [field, column] of Object.entries(spec.snapshots || {})) columns[field] = text(column);
  if (spec.reportProject) columns.reportProjectId = text('report_project_id');
  return sqliteTable(name, columns);
}

function defineList(list) {
  return sqliteTable(list.table, {
    [list.owner]: text(snake(list.owner)).notNull(),
    position: integer('position').notNull(),
    [list.value]: text(snake(list.value)).notNull(),
  });
}

for (const [name, spec] of Object.entries(specifications)) {
  spec.name = name;
  spec.table = defineTable(name, spec);
  for (const list of fieldsOf(spec, 'lists')) list.drizzle = defineList(list);
}

function getSpec(name) {
  const spec = specifications[name];
  if (!spec) throw new Error(`不支持的数据库实体: ${name}`);
  return spec;
}

function entityDDL(spec, overrideName = spec.name) {
  const columns = ['id TEXT NOT NULL PRIMARY KEY', 'sort_order INTEGER NOT NULL DEFAULT 0'];
  for (const field of fieldsOf(spec, 'strings')) columns.push(`${snake(field)} TEXT`);
  for (const field of fieldsOf(spec, 'numbers')) columns.push(`${snake(field)} REAL`);
  for (const field of fieldsOf(spec, 'booleans')) columns.push(`${snake(field)} INTEGER CHECK(${snake(field)} IN (0,1))`);
  for (const column of Object.values(spec.snapshots || {})) columns.push(`${column} TEXT`);
  if (spec.reportProject) columns.push('report_project_id TEXT');
  return `CREATE TABLE ${overrideName} (${columns.join(', ')})`;
}

function listDDL(spec, list) {
  const owner = snake(list.owner);
  const value = snake(list.value);
  return `CREATE TABLE ${list.table} (${owner} TEXT NOT NULL REFERENCES ${spec.name}(id) ON DELETE CASCADE, position INTEGER NOT NULL CHECK(position >= 0), ${value} TEXT NOT NULL, PRIMARY KEY(${owner},position))`;
}

function indexDDL(spec) {
  const mainIndexes = (spec.indexes || []).map((fields) => `CREATE INDEX IF NOT EXISTS idx_${spec.name}_${fields.map(snake).join('_')} ON ${spec.name}(${fields.map(snake).join(',')})`);
  const listIndexes = fieldsOf(spec, 'lists').map((list) => `CREATE INDEX IF NOT EXISTS idx_${list.table}_${snake(list.value)} ON ${list.table}(${snake(list.value)})`);
  return [...mainIndexes, ...listIndexes].join(';');
}

const ancillaryCreateDDL = Object.fromEntries(Object.entries(specifications).map(([name, spec]) => [
  name,
  [entityDDL(spec), ...fieldsOf(spec, 'lists').map((list) => listDDL(spec, list)), indexDDL(spec)].filter(Boolean).join(';'),
]));

function ancillaryTableState(db, name) {
  getSpec(name);
  const columns = db.prepare(`PRAGMA table_info('${name}')`).all();
  if (!columns.length) return 'missing';
  return columns.some((column) => column.name === 'payload') ? 'legacy' : 'relational';
}

function assertRelationalAncillary(db, name) {
  const spec = getSpec(name);
  const state = ancillaryTableState(db, name);
  if (state === 'legacy') throw new Error('检测到历史 payload 格式表，当前版本仅支持纯关系型数据库，请重建数据库。');
  if (state === 'missing') throw new Error(`${spec.label}表尚未初始化。`);
  return spec;
}

function validateAncillary(name, record, id) {
  const spec = getSpec(name);
  if (!record || typeof record !== 'object' || Array.isArray(record)) throw new Error(`${spec.label}不是对象，不能安全保存。`);
  if (typeof id !== 'string' || !id || record.id !== id) throw new Error(`${spec.label} ID 缺失或与原主键不一致。`);
  const allowed = new Set([
    'id', ...fieldsOf(spec, 'strings'), ...fieldsOf(spec, 'numbers'), ...fieldsOf(spec, 'booleans'),
    ...Object.keys(spec.snapshots || {}), ...fieldsOf(spec, 'lists').map((list) => list.field),
    ...(spec.reportProject ? ['reportProjectId'] : []),
  ]);
  for (const field of Object.keys(record)) {
    if (!allowed.has(field) && record[field] !== undefined) {
      throw new Error(`${spec.label} ${id} 包含尚未映射的字段 ${field}，已保留原数据库。`);
    }
  }
  for (const field of fieldsOf(spec, 'strings')) {
    if (record[field] !== undefined && typeof record[field] !== 'string') throw new Error(`${spec.label} ${id} 的 ${field} 不是字符串。`);
  }
  for (const field of fieldsOf(spec, 'numbers')) {
    if (record[field] !== undefined && (typeof record[field] !== 'number' || !Number.isFinite(record[field]))) {
      throw new Error(`${spec.label} ${id} 的 ${field} 不是有效数字。`);
    }
  }
  for (const field of fieldsOf(spec, 'booleans')) {
    if (record[field] !== undefined && typeof record[field] !== 'boolean') throw new Error(`${spec.label} ${id} 的 ${field} 不是布尔值。`);
  }
  for (const list of fieldsOf(spec, 'lists')) {
    const values = record[list.field];
    if (values !== undefined && (!Array.isArray(values) || values.some((value) => typeof value !== 'string'))) {
      throw new Error(`${spec.label} ${id} 的 ${list.field} 不是字符串数组。`);
    }
  }
  if (spec.reportProject && record.reportProjectId !== undefined && record.reportProjectId !== null && typeof record.reportProjectId !== 'string') {
    throw new Error(`报告 ${id} 的项目归属无效。`);
  }
  for (const field of Object.keys(spec.snapshots || {})) {
    if (record[field] !== undefined) {
      try {
        const encoded = JSON.stringify(record[field]);
        if (encoded === undefined) throw new Error('undefined');
        JSON.parse(encoded);
      } catch { throw new Error(`报告 ${id} 的 ${field} 无法作为 JSON 快照安全保存。`); }
    }
  }
  return record;
}

function toRow(spec, record, sortOrder) {
  if (!Number.isSafeInteger(sortOrder)) throw new Error(`${spec.label}排序值无效。`);
  const row = { id: record.id, sortOrder };
  for (const field of fieldsOf(spec, 'strings')) row[field] = record[field] === undefined ? null : record[field];
  for (const field of fieldsOf(spec, 'numbers')) row[field] = record[field] === undefined ? null : record[field];
  for (const field of fieldsOf(spec, 'booleans')) row[field] = record[field] === undefined ? null : Number(record[field]);
  for (const field of Object.keys(spec.snapshots || {})) row[field] = record[field] === undefined ? null : JSON.stringify(record[field]);
  if (spec.reportProject) row.reportProjectId = record.reportProjectId ?? null;
  return row;
}

function fromRow(spec, row, lists) {
  const record = { id: row.id };
  for (const field of fieldsOf(spec, 'strings')) if (row[field] !== null) record[field] = row[field];
  for (const field of fieldsOf(spec, 'numbers')) if (row[field] !== null) record[field] = row[field];
  for (const field of fieldsOf(spec, 'booleans')) if (row[field] !== null) record[field] = Boolean(row[field]);
  for (const field of Object.keys(spec.snapshots || {})) if (row[field] !== null) record[field] = JSON.parse(row[field]);
  if (spec.reportProject && row.reportProjectId !== null) record.reportProjectId = row.reportProjectId;
  for (const list of fieldsOf(spec, 'lists')) record[list.field] = lists[list.field] || [];
  return record;
}

function expectedRecord(spec, record) {
  const row = toRow(spec, record, 0);
  return fromRow(spec, row, Object.fromEntries(fieldsOf(spec, 'lists').map((list) => [list.field, record[list.field] || []])));
}

function assertNoteLinkTables(connection) {
  const names = connection.prepare("SELECT name FROM sqlite_schema WHERE type='table' AND name IN ('note_meetings', 'note_items')").all().map((row) => row.name);
  if (!names.includes('note_meetings') || !names.includes('note_items')) {
    throw new Error('笔记关联表不完整，已停止读取以保护数据。');
  }
}

function readAncillary(connection, name) {
  const spec = getSpec(name);
  const state = ancillaryTableState(connection, name);
  if (state === 'missing') return [];
  if (state === 'legacy') throw new Error('检测到历史 payload 格式表，当前版本仅支持纯关系型数据库，请重建数据库。');
  const db = drizzleNodeSqlite(connection);
  const rows = db.select().from(spec.table).orderBy(asc(spec.table.sortOrder)).all();
  const grouped = {};
  if (name === 'notes') assertNoteLinkTables(connection);
  for (const list of fieldsOf(spec, 'lists')) {
    const byOwner = new Map();
    const entries = db.select().from(list.drizzle).orderBy(asc(list.drizzle[list.owner]), asc(list.drizzle.position)).all();
    for (const entry of entries) {
      const owner = entry[list.owner];
      if (!byOwner.has(owner)) byOwner.set(owner, []);
      byOwner.get(owner).push(entry[list.value]);
    }
    grouped[list.field] = byOwner;
  }
  return rows.map((row) => fromRow(spec, row, Object.fromEntries(fieldsOf(spec, 'lists').map((list) => [list.field, grouped[list.field].get(row.id) || []]))));
}

function withTransaction(connection, operation) {
  if (connection.isTransaction) return operation();
  connection.exec('BEGIN IMMEDIATE');
  try {
    const result = operation();
    connection.exec('COMMIT');
    return result;
  } catch (error) {
    if (connection.isTransaction) {
      try { connection.exec('ROLLBACK'); } catch { /* preserve original */ }
    }
    throw error;
  }
}

/** New note links must point to live records at the same revision as the write. */
function assertNoteLinksExist(db, note) {
  const { meetings } = require('./meetings.cjs');
  const { workItemsTable } = require('./work-items.cjs');
  const targets = [
    { ids: note.linkedMeetingIds || [], table: meetings, label: '会议' },
    { ids: note.linkedItemIds || [], table: workItemsTable, label: '需求或任务' },
  ];
  for (const { ids, table, label } of targets) {
    for (const id of new Set(ids)) {
      if (!id || !db.select({ id: table.id }).from(table).where(eq(table.id, id)).get()) {
        throw new Error(`关联的${label}不存在，请重新选择。`);
      }
    }
  }
}

/** Removing a meeting or item unlinks notes in the same caller transaction. */
function unlinkNoteTarget(connection, field, targetId) {
  if (!connection.isTransaction) throw new Error('解除笔记关联需要调用方事务。');
  const list = specifications.notes.lists.find((entry) => entry.field === field);
  if (!list || !['linkedMeetingIds', 'linkedItemIds'].includes(field)) throw new Error('不支持的笔记关联类型。');
  if (!connection.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = ?").get(list.table)) return;
  const db = drizzleNodeSqlite(connection);
  db.delete(list.drizzle).where(eq(list.drizzle[list.value], targetId)).run();
}

function upsertAncillary(connection, name, record, sortOrder, options = {}) {
  const spec = assertRelationalAncillary(connection, name);
  const input = record;
  validateAncillary(name, input, options.rowId === undefined ? input?.id : options.rowId);
  const row = toRow(spec, input, sortOrder);
  return withTransaction(connection, () => {
    const db = drizzleNodeSqlite(connection);
    if (name === 'notes') assertNoteLinksExist(db, input);
    const updates = { ...row };
    delete updates.id;
    if (!options.updateSortOrder) delete updates.sortOrder;
    db.insert(spec.table).values(row).onConflictDoUpdate({
      target: spec.table.id,
      set: updates,
      setWhere: or(...Object.keys(updates).map((key) => sql`${spec.table[key]} IS NOT ${updates[key]}`)),
    }).run();
    for (const list of fieldsOf(spec, 'lists')) {
      const current = db.select({ value: list.drizzle[list.value] }).from(list.drizzle)
        .where(eq(list.drizzle[list.owner], input.id)).orderBy(asc(list.drizzle.position)).all().map((r) => r.value);
      const desired = input[list.field] || [];
      if (!isDeepStrictEqual(current, desired)) {
        db.delete(list.drizzle).where(eq(list.drizzle[list.owner], input.id)).run();
        for (const [position, value] of desired.entries()) {
          db.insert(list.drizzle).values({ [list.owner]: input.id, position, [list.value]: value }).run();
        }
      }
    }
  });
}

function deleteAncillary(connection, name, id) {
  const spec = assertRelationalAncillary(connection, name);
  return withTransaction(connection, () => {
    const db = drizzleNodeSqlite(connection);
    for (const list of fieldsOf(spec, 'lists')) db.delete(list.drizzle).where(eq(list.drizzle[list.owner], id)).run();
    db.delete(spec.table).where(eq(spec.table.id, id)).run();
  });
}

function canonicalizeAncillary(name, record) {
  validateAncillary(name, record, record.id);
  return expectedRecord(getSpec(name), record);
}

function getAncillaryTable(name) {
  return getSpec(name).table;
}

module.exports = {
  ancillaryCreateDDL,
  ancillaryTableState,
  readAncillary,
  upsertAncillary,
  deleteAncillary,
  unlinkNoteTarget,
  validateAncillary,
  canonicalizeAncillary,
  getAncillaryTable,
};
