'use strict';

const { and, asc, eq, gte, lt, lte, or, sql } = require('drizzle-orm');
const { integer, real, sqliteTable, text } = require('drizzle-orm/sqlite-core');
const { zeroDefaultInteger } = require('./column-defaults.cjs');
const { drizzleNodeSqlite } = require('./node-sqlite-driver.cjs');
const { worklogCoreStrings: coreStrings, worklogOptionalStrings: optionalStrings,
  validateWorklogShape } = require('../../core/src/worklogShape.ts');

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

const worklogAttributionGuardsDDL = `
CREATE TRIGGER IF NOT EXISTS worklog_attribution_insert_guard BEFORE INSERT ON worklogs
WHEN (NEW.attribution_mode IS NOT NULL AND NEW.attribution_mode NOT IN ('inherit','custom','unassigned'))
  OR (NEW.attribution_mode IS NULL AND COALESCE(NEW.contract_module_id,'') <> '')
BEGIN SELECT RAISE(ABORT, '工作记录的合同归属方式无效'); END;
CREATE TRIGGER IF NOT EXISTS worklog_attribution_update_guard BEFORE UPDATE OF attribution_mode,contract_module_id ON worklogs
WHEN (NEW.attribution_mode IS NOT NULL AND NEW.attribution_mode NOT IN ('inherit','custom','unassigned'))
  OR (NEW.attribution_mode IS NULL AND COALESCE(NEW.contract_module_id,'') <> '')
BEGIN SELECT RAISE(ABORT, '工作记录的合同归属方式无效'); END;`;

const worklogsCreateDDL = `${worklogsDDL};${worklogsIndexesDDL};${worklogAttributionGuardsDDL}`;

function worklogsTableState(db) {
  const cols = db.prepare("PRAGMA table_info('worklogs')").all();
  if (!cols.length) return 'missing';
  return 'relational';
}

function assertRelationalWorklogs(db) {
  const state = worklogsTableState(db);
  if (state === 'missing') throw new Error('工作记录表尚未初始化。');
}

function toRow(worklog, sortOrder) {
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
  return drizzleNodeSqlite(db).select().from(worklogs).orderBy(asc(worklogs.sortOrder)).all().map(fromRow);
}

function queryWorklogs(db, filters = {}) {
  const state = worklogsTableState(db);
  if (state === 'missing') return [];

  const applyFilters = (rows) => rows.filter((row) =>
    (!filters.project || row.projectId === filters.project) &&
    (!filters.person || row.personId === filters.person) &&
    (!filters.from || row.date >= filters.from) &&
    (!filters.before || row.date < filters.before) &&
    (!filters.to || row.date <= filters.to));

  const where = [];
  if (filters.project) where.push(eq(worklogs.projectId, filters.project));
  if (filters.person) where.push(eq(worklogs.personId, filters.person));
  const ascii = (value) => Array.from(value).every((char) => char.codePointAt(0) < 0x80);
  if (filters.from && ascii(filters.from)) where.push(gte(worklogs.date, filters.from));
  if (filters.before && ascii(filters.before)) where.push(lt(worklogs.date, filters.before));
  if (filters.to && ascii(filters.to)) where.push(lte(worklogs.date, filters.to));
  const rows = drizzleNodeSqlite(db).select().from(worklogs).where(and(...where))
    .orderBy(asc(worklogs.sortOrder), sql`rowid`).all().map(fromRow);
  return applyFilters(rows);
}

/** Aggregate only the fields that influence worklog attribution. */
function queryWorklogAttributionGroups(db, filters = {}) {
  const state = worklogsTableState(db);
  if (state === 'missing') return [];
  const where = [];
  if (filters.project) where.push(eq(worklogs.projectId, filters.project));
  if (filters.person) where.push(eq(worklogs.personId, filters.person));
  if (filters.from) where.push(gte(worklogs.date, filters.from));
  if (filters.before) where.push(lt(worklogs.date, filters.before));
  if (filters.to) where.push(lte(worklogs.date, filters.to));
  const dimensions = [worklogs.itemId, worklogs.projectId, worklogs.contractId,
    worklogs.contractModuleId, worklogs.contractScope, worklogs.attributionMode];
  return drizzleNodeSqlite(db).select({
    itemId: worklogs.itemId,
    projectId: worklogs.projectId,
    contractId: worklogs.contractId,
    contractModuleId: worklogs.contractModuleId,
    contractScope: worklogs.contractScope,
    attributionMode: worklogs.attributionMode,
    actualHours: sql`coalesce(sum(case when coalesce(${worklogs.entryType}, '') not in ('planned', 'prefill') and ${worklogs.hours} > 0 then ${worklogs.hours} else 0 end), 0)`.mapWith(Number),
    worklogCount: sql`count(*)`.mapWith(Number),
  }).from(worklogs).where(and(...where)).groupBy(...dimensions).all();
}

/** Query only fields needed for analytics and hierarchy rollups. */
function queryAnalyticsWorklogs(db, filters = {}) {
  const state = worklogsTableState(db);
  if (state === 'missing') return [];
  const where = [];
  if (filters.project) where.push(eq(worklogs.projectId, filters.project));
  if (filters.person) where.push(eq(worklogs.personId, filters.person));
  if (filters.from) where.push(gte(worklogs.date, filters.from));
  if (filters.before) where.push(lt(worklogs.date, filters.before));
  const rows = drizzleNodeSqlite(db).select({
    id: worklogs.id, date: worklogs.date, personId: worklogs.personId,
    projectId: worklogs.projectId, itemId: worklogs.itemId, hours: worklogs.hours,
    entryType: worklogs.entryType, contractId: worklogs.contractId,
    contractModuleId: worklogs.contractModuleId, contractScope: worklogs.contractScope,
    attributionMode: worklogs.attributionMode,
  }).from(worklogs).where(and(...where)).orderBy(asc(worklogs.sortOrder), sql`rowid`).all();
  return rows.map((row) => ({
    ...Object.fromEntries(Object.entries(row).filter(([key, value]) => key !== 'hours' && value !== null)),
    hours: row.hours,
  }));
}

function upsertWorklog(db, worklog, sortOrder, options = {}) {
  assertRelationalWorklogs(db);
  const input = worklog;
  const id = options.rowId === undefined ? input?.id : options.rowId;
  validateWorklogShape(input, id);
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
  worklogsTable: worklogs,
  worklogsDDL,
  worklogsCreateDDL,
  worklogsIndexesDDL,
  worklogAttributionGuardsDDL,
  worklogsTableState,
  readWorklogs,
  queryWorklogs,
  queryWorklogAttributionGroups,
  queryAnalyticsWorklogs,
  upsertWorklog,
  deleteWorklog,
};
