'use strict';

const { and, asc, eq, gte, lte, or, sql } = require('drizzle-orm');
const { integer, real, sqliteTable, text } = require('drizzle-orm/sqlite-core');
const { zeroDefaultInteger } = require('./column-defaults.cjs');
const { drizzleNodeSqlite } = require('./node-sqlite-driver.cjs');

const optionalStrings = [
  'sampleFixtureKey', 'recorderId', 'itemTitle', 'recurringOccurrenceDate',
  'meetingId', 'meetingOccurrenceDate', 'meetingActualDate', 'meetingTitle',
  'contractId', 'contractModuleId', 'contractScope', 'workCategory', 'entryType',
  'createdBy', 'updatedBy', 'source',
];
const coreStrings = ['date', 'personId', 'projectId', 'itemId', 'note'];
const allowedFields = new Set([
  'id', ...coreStrings, ...optionalStrings, 'hours', 'attributionMode', 'syncToItemProgress',
]);

const worklogs = sqliteTable('worklogs', {
  id: text('id').primaryKey(),
  date: text('date'),
  personId: text('person_id'),
  projectId: text('project_id'),
  itemId: text('item_id'),
  hours: real('hours'),
  note: text('note'),
  sampleFixtureKey: text('sample_fixture_key'),
  recorderId: text('recorder_id'),
  itemTitle: text('item_title'),
  recurringOccurrenceDate: text('recurring_occurrence_date'),
  meetingId: text('meeting_id'),
  meetingOccurrenceDate: text('meeting_occurrence_date'),
  meetingActualDate: text('meeting_actual_date'),
  meetingTitle: text('meeting_title'),
  attributionMode: text('attribution_mode'),
  contractId: text('contract_id'),
  contractModuleId: text('contract_module_id'),
  contractScope: text('contract_scope'),
  workCategory: text('work_category'),
  entryType: text('entry_type'),
  syncToItemProgress: integer('sync_to_item_progress'),
  createdBy: text('created_by'),
  updatedBy: text('updated_by'),
  source: text('source'),
  sortOrder: zeroDefaultInteger('sort_order'),
});

const worklogsDDL = `CREATE TABLE worklogs (
  id TEXT NOT NULL PRIMARY KEY,
  date TEXT,
  person_id TEXT,
  project_id TEXT,
  item_id TEXT,
  hours REAL,
  note TEXT,
  sample_fixture_key TEXT,
  recorder_id TEXT,
  item_title TEXT,
  recurring_occurrence_date TEXT,
  meeting_id TEXT,
  meeting_occurrence_date TEXT,
  meeting_actual_date TEXT,
  meeting_title TEXT,
  attribution_mode TEXT,
  contract_id TEXT,
  contract_module_id TEXT,
  contract_scope TEXT,
  work_category TEXT,
  entry_type TEXT,
  sync_to_item_progress INTEGER CHECK(sync_to_item_progress IN (0, 1)),
  created_by TEXT,
  updated_by TEXT,
  source TEXT,
  sort_order INTEGER NOT NULL DEFAULT 0
)`;

const worklogsIndexesDDL = `
  CREATE INDEX idx_worklogs_person_date ON worklogs(person_id, date);
  CREATE INDEX idx_worklogs_project_date ON worklogs(project_id, date);
  CREATE INDEX idx_worklogs_item_date ON worklogs(item_id, date);
  CREATE INDEX idx_worklogs_meeting_date ON worklogs(meeting_id, date);
  CREATE INDEX idx_worklogs_module_date ON worklogs(contract_module_id, date)`;

const worklogsCreateDDL = `${worklogsDDL};${worklogsIndexesDDL}`;

function worklogsTableState(db) {
  const cols = db.prepare("PRAGMA table_info('worklogs')").all();
  if (!cols.length) return 'missing';
  return cols.some((column) => column.name === 'payload') ? 'legacy' : 'relational';
}

function assertRelationalWorklogs(db) {
  const state = worklogsTableState(db);
  if (state === 'legacy') throw new Error('检测到历史 payload 格式表，当前版本仅支持纯关系型数据库，请重建数据库。');
  if (state === 'missing') throw new Error('工作记录表尚未初始化。');
}

function validateWorklog(worklog, id) {
  if (!worklog || typeof worklog !== 'object' || Array.isArray(worklog)) {
    throw new Error('工作记录不是对象，无法安全保存。');
  }
  if (typeof id !== 'string' || !id || worklog.id !== id) {
    throw new Error('工作记录 ID 缺失或与数据库主键不一致，无法安全保存。');
  }
  for (const key of Object.keys(worklog)) {
    if (!allowedFields.has(key) && worklog[key] !== undefined) {
      throw new Error(`工作记录 ${id} 包含尚未映射的字段 ${key}，已保留原始数据库。`);
    }
  }
  for (const key of coreStrings) {
    if (worklog[key] !== undefined && typeof worklog[key] !== 'string') throw new Error(`工作记录 ${id} 的 ${key} 不是字符串。`);
  }
  for (const key of optionalStrings) {
    if (worklog[key] !== undefined && typeof worklog[key] !== 'string') {
      throw new Error(`工作记录 ${id} 的 ${key} 不是字符串。`);
    }
  }
  if (worklog.hours !== undefined && worklog.hours !== null && (typeof worklog.hours !== 'number' || !Number.isFinite(worklog.hours))) {
    throw new Error(`工作记录 ${id} 的工时无效。`);
  }
  if (worklog.attributionMode !== undefined && worklog.attributionMode !== null && typeof worklog.attributionMode !== 'string') {
    throw new Error(`工作记录 ${id} 的归属方式无效。`);
  }
  if (worklog.syncToItemProgress !== undefined && typeof worklog.syncToItemProgress !== 'boolean') {
    throw new Error(`工作记录 ${id} 的同步选项不是布尔值。`);
  }
  return worklog;
}

function toRow(worklog, sortOrder) {
  validateWorklog(worklog, worklog.id);
  if (!Number.isSafeInteger(sortOrder)) throw new Error('工作记录排序值无效。');
  const row = {
    id: worklog.id,
    hours: worklog.hours === undefined ? null : worklog.hours === 0 ? 0 : worklog.hours,
    sortOrder,
    attributionMode: worklog.attributionMode ?? null,
    syncToItemProgress: worklog.syncToItemProgress === undefined ? null : Number(worklog.syncToItemProgress),
  };
  for (const key of coreStrings) row[key] = worklog[key] === undefined ? null : worklog[key];
  for (const key of optionalStrings) row[key] = worklog[key] === undefined ? null : worklog[key];
  return row;
}

function fromRow(row) {
  const result = { id: row.id };
  for (const key of coreStrings) if (row[key] !== null) result[key] = row[key];
  result.hours = row.hours;
  for (const key of optionalStrings) if (row[key] !== null) result[key] = row[key];
  if (row.attributionMode !== null) result.attributionMode = row.attributionMode;
  if (row.syncToItemProgress !== null) result.syncToItemProgress = Boolean(row.syncToItemProgress);
  return result;
}

function readWorklogs(db) {
  const state = worklogsTableState(db);
  if (state === 'missing') return [];
  if (state === 'legacy') throw new Error('检测到历史 payload 格式表，当前版本仅支持纯关系型数据库，请重建数据库。');
  return drizzleNodeSqlite(db).select().from(worklogs).orderBy(asc(worklogs.sortOrder)).all().map(fromRow);
}

function queryWorklogs(db, filters = {}) {
  const state = worklogsTableState(db);
  if (state === 'missing') return [];
  if (state === 'legacy') throw new Error('检测到历史 payload 格式表，当前版本仅支持纯关系型数据库，请重建数据库。');

  const applyFilters = (rows) => rows.filter((row) =>
    (!filters.project || row.projectId === filters.project) &&
    (!filters.from || row.date >= filters.from) &&
    (!filters.to || row.date <= filters.to));

  const where = [];
  if (filters.project) where.push(eq(worklogs.projectId, filters.project));
  const ascii = (value) => Array.from(value).every((char) => char.codePointAt(0) < 0x80);
  if (filters.from && ascii(filters.from)) where.push(gte(worklogs.date, filters.from));
  if (filters.to && ascii(filters.to)) where.push(lte(worklogs.date, filters.to));
  const rows = drizzleNodeSqlite(db).select().from(worklogs).where(and(...where))
    .orderBy(asc(worklogs.sortOrder), sql`rowid`).all().map(fromRow);
  return applyFilters(rows);
}

function upsertWorklog(db, worklog, sortOrder, options = {}) {
  assertRelationalWorklogs(db);
  const input = worklog;
  const id = options.rowId === undefined ? input?.id : options.rowId;
  validateWorklog(input, id);
  const row = toRow(input, sortOrder);
  const updates = { ...row };
  delete updates.id;
  if (!options.updateSortOrder) delete updates.sortOrder;
  const changes = Object.keys(updates).map((key) => sql`${worklogs[key]} IS NOT ${updates[key]}`);
  drizzleNodeSqlite(db).insert(worklogs).values(row)
    .onConflictDoUpdate({ target: worklogs.id, set: updates, setWhere: or(...changes) }).run();
}

function deleteWorklog(db, id) {
  assertRelationalWorklogs(db);
  drizzleNodeSqlite(db).delete(worklogs).where(eq(worklogs.id, id)).run();
}

module.exports = {
  worklogsDDL,
  worklogsCreateDDL,
  worklogsIndexesDDL,
  worklogsTableState,
  readWorklogs,
  queryWorklogs,
  upsertWorklog,
  deleteWorklog,
};
