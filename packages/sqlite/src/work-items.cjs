'use strict';

const { isDeepStrictEqual } = require('node:util');
const { asc, eq, getTableColumns, inArray, or, sql } = require('drizzle-orm');
const { integer, real, sqliteTable, text } = require('drizzle-orm/sqlite-core');
const { zeroDefaultInteger } = require('./column-defaults.cjs');
const { drizzleNodeSqlite } = require('./node-sqlite-driver.cjs');

const specialColumns = { __itemsQuickCreateToken: 'quick_create_token', __quickCaptureToken: 'quick_capture_token' };
const snake = (name) => specialColumns[name] ?? name.replace(/[A-Z]/g, (letter) => `_${letter.toLowerCase()}`);

const textFields = [
  'sampleFixtureKey', 'projectId', 'type', 'parentId', 'title', 'titleMentionText',
  'status', 'priority', 'ownerId', 'devStage', 'raisedAt', 'raisedPrecision', 'dueDate', 'plannedAt',
  'startDate', 'endDate', 'lastMovedAt', 'nonWorklogMovedAt', 'nextFollowUpAt', 'statusUpdatedAt',
  'completedAt', 'waitingOn', 'nextAction', 'reviewAt', 'attributionMode', 'contractId',
  'contractModuleId', 'contractScope', 'riskNote', 'boundFolderPath', 'expectedFolderPath',
  'summary', 'terminationReason', 'createdBy', 'updatedBy', 'source', '__itemsQuickCreateToken', '__quickCaptureToken',
];
const booleanFields = ['pinned', 'attributionBoundary', 'riskFlag'];
const numberFields = ['estimatedHours'];
const itemCollections = [
  'relatedProjectIds', 'participantIds', 'assignments', 'linkedItemIds',
  'sources', 'actions', 'activities', 'fileIds', 'recurringCompletions',
];
const allowed = new Set(['id', ...textFields, ...booleanFields, ...numberFields, ...itemCollections, 'contractRef', 'recurrence']);

const extraColumns = {
  contractRefId: text('contract_ref_id'),
  contractRefVersion: text('contract_ref_version'),
  contractRefClause: text('contract_ref_clause'),
  recurrenceFrequency: text('recurrence_frequency'),
  recurrenceStartDate: text('recurrence_start_date'),
  recurrenceUntil: text('recurrence_until'),
  recurrenceShowOnCalendar: integer('recurrence_show_on_calendar'),
  sortOrder: zeroDefaultInteger('sort_order'),
};

const items = sqliteTable('work_items', {
  id: text('id').primaryKey(),
  ...Object.fromEntries(textFields.map((key) => [key, text(snake(key))])),
  ...Object.fromEntries(booleanFields.map((key) => [key, integer(snake(key))])),
  ...Object.fromEntries(numberFields.map((key) => [key, real(snake(key))])),
  ...extraColumns,
});

const relationDefs = {
  relatedProjectIds: { name: 'work_item_related_projects', fields: { value: 'project_id' }, simple: true },
  participantIds: { name: 'work_item_participants', fields: { value: 'person_id' }, simple: true },
  linkedItemIds: { name: 'work_item_links', fields: { value: 'linked_item_id' }, simple: true },
  fileIds: { name: 'work_item_files', fields: { value: 'file_id' }, simple: true },
  assignments: { name: 'work_item_assignments', fields: { id: 'assignment_id', personId: 'person_id', task: 'task', status: 'status', dueDate: 'due_date', updatedAt: 'updated_at' } },
  sources: { name: 'work_item_sources', fields: { id: 'source_id', type: 'type', refId: 'ref_id', label: 'label', quote: 'quote' } },
  actions: { name: 'work_item_actions', fields: { id: 'action_id', title: 'title', ownerId: 'owner_id', done: 'done' }, booleans: ['done'] },
  activities: { name: 'work_item_activities', fields: { id: 'activity_id', date: 'date', actor: 'actor', kind: 'kind', text: 'text', worklogId: 'worklog_id', recurringOccurrenceDate: 'recurring_occurrence_date' }, nested: ['attachmentFileIds', 'mentions'] },
  recurringCompletions: { name: 'work_item_recurring_completions', fields: { id: 'completion_id', occurrenceDate: 'occurrence_date', completedAt: 'completed_at', note: 'note' } },
};

for (const definition of Object.values(relationDefs)) {
  definition.table = sqliteTable(definition.name, {
    itemId: text('item_id').notNull(),
    position: integer('position').notNull(),
    ...Object.fromEntries(Object.entries(definition.fields).map(([key, column]) =>
      [key, definition.booleans?.includes(key) ? integer(column) : text(column)])),
  });
}

const activityAttachments = sqliteTable('work_item_activity_attachments', {
  itemId: text('item_id').notNull(),
  activityPosition: integer('activity_position').notNull(),
  position: integer('position').notNull(),
  value: text('file_id').notNull(),
});

const activityMentions = sqliteTable('work_item_activity_mentions', {
  itemId: text('item_id').notNull(),
  activityPosition: integer('activity_position').notNull(),
  position: integer('position').notNull(),
  value: text('person_id').notNull(),
});

const scalarDDL = [
  ...textFields.map((key) => `${snake(key)} TEXT`),
  ...booleanFields.map((key) => `${snake(key)} INTEGER CHECK(${snake(key)} IN (0,1))`),
  ...numberFields.map((key) => `${snake(key)} REAL`),
].join(',\n  ');

const itemDDL = `CREATE TABLE work_items (
  id TEXT NOT NULL PRIMARY KEY,
  ${scalarDDL},
  contract_ref_id TEXT,
  contract_ref_version TEXT,
  contract_ref_clause TEXT,
  recurrence_frequency TEXT,
  recurrence_start_date TEXT,
  recurrence_until TEXT,
  recurrence_show_on_calendar INTEGER CHECK(recurrence_show_on_calendar IN (0,1)),
  sort_order INTEGER NOT NULL DEFAULT 0
)`;

function relationDDL(parentName) {
  const tables = Object.values(relationDefs).map((definition) => {
    const fields = Object.entries(definition.fields).map(([key, column]) => {
      const type = definition.booleans?.includes(key) ? 'INTEGER' : 'TEXT';
      const check = definition.booleans?.includes(key) ? ` CHECK(${column} IN (0,1))` : '';
      return `${column} ${type}${check}`;
    }).join(', ');
    return `CREATE TABLE ${definition.name} (item_id TEXT NOT NULL REFERENCES ${parentName}(id) ON DELETE CASCADE, position INTEGER NOT NULL CHECK(position >= 0), ${fields}, PRIMARY KEY(item_id,position));`;
  }).join('\n');
  return `${tables}
CREATE TABLE work_item_activity_attachments (item_id TEXT NOT NULL, activity_position INTEGER NOT NULL, position INTEGER NOT NULL CHECK(position >= 0), file_id TEXT NOT NULL, PRIMARY KEY(item_id,activity_position,position), FOREIGN KEY(item_id,activity_position) REFERENCES work_item_activities(item_id,position) ON DELETE CASCADE);
CREATE TABLE work_item_activity_mentions (item_id TEXT NOT NULL, activity_position INTEGER NOT NULL, position INTEGER NOT NULL CHECK(position >= 0), person_id TEXT NOT NULL, PRIMARY KEY(item_id,activity_position,position), FOREIGN KEY(item_id,activity_position) REFERENCES work_item_activities(item_id,position) ON DELETE CASCADE);`;
}

const indexesDDL = `
CREATE INDEX idx_work_items_parent ON work_items(parent_id);
CREATE INDEX idx_work_items_project_status ON work_items(project_id,status);
CREATE INDEX idx_work_items_owner_due ON work_items(owner_id,due_date);
CREATE INDEX idx_work_items_contract_module ON work_items(contract_module_id);
CREATE INDEX idx_work_item_related_project ON work_item_related_projects(project_id,item_id);
CREATE INDEX idx_work_item_participant ON work_item_participants(person_id,item_id);
CREATE INDEX idx_work_item_activity_date ON work_item_activities(item_id,date);
CREATE INDEX idx_work_item_activity_worklog ON work_item_activities(worklog_id);
CREATE INDEX idx_work_item_file ON work_item_files(file_id,item_id);`;

const workItemTypeGuardsDDL = `
CREATE TRIGGER IF NOT EXISTS work_items_type_insert_guard
BEFORE INSERT ON work_items
WHEN NEW.type IS NULL OR NEW.type NOT IN ('需求','任务')
BEGIN SELECT RAISE(ABORT, '事项类型只支持需求或任务'); END;
CREATE TRIGGER IF NOT EXISTS work_items_type_update_guard
BEFORE UPDATE OF type ON work_items
WHEN NEW.type IS NULL OR NEW.type NOT IN ('需求','任务')
BEGIN SELECT RAISE(ABORT, '事项类型只支持需求或任务'); END;`;

const activityIdentityDDL = `
CREATE UNIQUE INDEX IF NOT EXISTS uidx_work_item_activity_identity ON work_item_activities(item_id,activity_id);
CREATE TRIGGER IF NOT EXISTS work_item_activity_id_insert_guard
BEFORE INSERT ON work_item_activities
WHEN NEW.activity_id IS NULL OR length(trim(NEW.activity_id)) = 0
BEGIN SELECT RAISE(ABORT, '推进记录缺少稳定 ID'); END;
CREATE TRIGGER IF NOT EXISTS work_item_activity_id_update_guard
BEFORE UPDATE OF activity_id ON work_item_activities
WHEN NEW.activity_id IS NULL OR length(trim(NEW.activity_id)) = 0
BEGIN SELECT RAISE(ABORT, '推进记录缺少稳定 ID'); END;`;

const workItemsCreateDDL = `${itemDDL};${relationDDL('work_items')}${indexesDDL}${workItemTypeGuardsDDL}${activityIdentityDDL}`;

function workItemsTableState(db) {
  const columns = db.prepare("PRAGMA table_info('work_items')").all();
  if (!columns.length) return 'missing';
  return 'relational';
}

function assertRelationalWorkItems(db) {
  const state = workItemsTableState(db);
  if (state === 'missing') throw new Error('事项表尚未初始化。');
}

function checkKnown(object, keys, label) {
  if (!object || typeof object !== 'object' || Array.isArray(object)) throw new Error(`${label} 不是对象。`);
  for (const key of Object.keys(object)) {
    if (!keys.has(key) && object[key] !== undefined) throw new Error(`${label} 包含未映射字段 ${key}，已中止以保护原数据。`);
  }
}

function checkOptionalString(object, key, label, allowNull = false) {
  if (object[key] === null && !allowNull) throw new Error(`${label} 的 ${key} 为不支持的 null。`);
  if (object[key] !== undefined && object[key] !== null && typeof object[key] !== 'string') throw new Error(`${label} 的 ${key} 不是字符串。`);
}

function checkOptionalBoolean(object, key, label) {
  if (object[key] !== undefined && typeof object[key] !== 'boolean') throw new Error(`${label} 的 ${key} 不是布尔值。`);
}

function normalizeCollection(value, label) {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) throw new Error(`${label} 不是数组。`);
  return value;
}

function validateItem(item, id) {
  const label = `事项 ${String(id)}`;
  checkKnown(item, allowed, label);
  if (typeof id !== 'string' || !id || item.id !== id) throw new Error('事项 ID 缺失或与数据库主键不一致。');
  for (const key of textFields) checkOptionalString(item, key, label, ['parentId', 'dueDate', 'attributionMode', 'contractScope'].includes(key));
  if (item.type !== '需求' && item.type !== '任务') throw new Error(`${label} 的类型只支持需求或任务。`);
  for (const key of booleanFields) checkOptionalBoolean(item, key, label);
  for (const key of numberFields) {
    if (item[key] !== undefined && item[key] !== null && (typeof item[key] !== 'number' || !Number.isFinite(item[key]))) {
      throw new Error(`${label} 的 ${key} 不是有效数字。`);
    }
  }
  if (item.contractRef !== undefined && item.contractRef !== null) {
    const keys = new Set(['contractId', 'version', 'clause']);
    checkKnown(item.contractRef, keys, `${label} 的合同引用`);
    for (const key of keys) checkOptionalString(item.contractRef, key, `${label} 的合同引用`);
  }
  if (item.recurrence !== undefined && item.recurrence !== null) {
    const keys = new Set(['frequency', 'startDate', 'until', 'showOnCalendar']);
    checkKnown(item.recurrence, keys, `${label} 的周期规则`);
    for (const key of ['frequency', 'startDate', 'until']) checkOptionalString(item.recurrence, key, `${label} 的周期规则`);
    checkOptionalBoolean(item.recurrence, 'showOnCalendar', `${label} 的周期规则`);
  }
  for (const [key, definition] of Object.entries(relationDefs)) {
    const entries = normalizeCollection(item[key], `${label} 的 ${key}`);
    const childIds = new Set();
    for (const [index, entry] of entries.entries()) {
      const childLabel = `${label} 的 ${key}[${index}]`;
      if (definition.simple) {
        if (typeof entry !== 'string') throw new Error(`${childLabel} 不是字符串。`);
      } else {
        const keys = new Set([...Object.keys(definition.fields), ...(definition.nested || [])]);
        checkKnown(entry, keys, childLabel);
        if (['sources', 'actions', 'assignments', 'activities', 'recurringCompletions'].includes(key)) {
          if (typeof entry.id !== 'string' || !entry.id.trim()) throw new Error(`${childLabel} 缺少稳定 ID。`);
          const identity = key === 'recurringCompletions' ? entry.occurrenceDate : entry.id;
          if (typeof identity !== 'string' || !identity.trim()) throw new Error(`${childLabel} 缺少有效身份。`);
          if (childIds.has(identity)) throw new Error(`${childLabel} 的身份重复。`);
          childIds.add(identity);
        }
        for (const childKey of Object.keys(definition.fields)) {
          if (definition.booleans?.includes(childKey)) checkOptionalBoolean(entry, childKey, childLabel);
          else checkOptionalString(entry, childKey, childLabel);
        }
        for (const childKey of definition.nested || []) {
          const vals = normalizeCollection(entry[childKey], `${childLabel} 的 ${childKey}`);
          if (vals.some((value) => typeof value !== 'string')) throw new Error(`${childLabel} 的 ${childKey} 包含非字符串。`);
        }
      }
    }
  }
  return item;
}

function toMainRow(item, sortOrder) {
  validateItem(item, item.id);
  if (!Number.isSafeInteger(sortOrder)) throw new Error('事项排序值无效。');
  const row = {
    id: item.id,
    sortOrder,
    contractRefId: item.contractRef?.contractId ?? null,
    contractRefVersion: item.contractRef?.version ?? null,
    contractRefClause: item.contractRef?.clause ?? null,
    recurrenceFrequency: item.recurrence?.frequency ?? null,
    recurrenceStartDate: item.recurrence?.startDate ?? null,
    recurrenceUntil: item.recurrence?.until ?? null,
    recurrenceShowOnCalendar: item.recurrence?.showOnCalendar == null ? null : Number(item.recurrence.showOnCalendar),
  };
  for (const key of textFields) row[key] = item[key] ?? null;
  for (const key of booleanFields) row[key] = item[key] == null ? null : Number(item[key]);
  for (const key of numberFields) row[key] = item[key] == null ? null : item[key] === 0 ? 0 : item[key];
  return row;
}

function fromMainRow(row) {
  const item = { id: row.id };
  for (const key of textFields) if (row[key] !== null) item[key] = row[key];
  for (const key of booleanFields) if (row[key] !== null) item[key] = Boolean(row[key]);
  for (const key of numberFields) if (row[key] !== null) item[key] = row[key];
  item.parentId = row.parentId ?? null;
  if (row.contractRefId !== null || row.contractRefVersion !== null || row.contractRefClause !== null) {
    item.contractRef = {};
    for (const [key, field] of [['contractId', 'contractRefId'], ['version', 'contractRefVersion'], ['clause', 'contractRefClause']]) {
      if (row[field] !== null) item.contractRef[key] = row[field];
    }
  } else {
    item.contractRef = null;
  }
  if (row.recurrenceFrequency !== null) {
    item.recurrence = {};
    for (const [key, field] of [['frequency', 'recurrenceFrequency'], ['startDate', 'recurrenceStartDate'], ['until', 'recurrenceUntil']]) {
      if (row[field] !== null) item.recurrence[key] = row[field];
    }
    if (row.recurrenceShowOnCalendar !== null) item.recurrence.showOnCalendar = Boolean(row.recurrenceShowOnCalendar);
  }
  for (const key of itemCollections) item[key] = [];
  return item;
}

function fromChildRow(row, definition) {
  if (definition.simple) return row.value;
  const value = {};
  for (const key of Object.keys(definition.fields)) {
    if (row[key] !== null) value[key] = definition.booleans?.includes(key) ? Boolean(row[key]) : row[key];
  }
  if (definition.nested) for (const key of definition.nested) value[key] = [];
  return value;
}

function toChildRow(itemId, position, entry, definition) {
  const row = { itemId, position };
  if (definition.simple) row.value = entry;
  else {
    for (const key of Object.keys(definition.fields)) {
      row[key] = entry[key] == null ? null : definition.booleans?.includes(key) ? Number(entry[key]) : entry[key];
    }
  }
  return row;
}

function canonicalize(item, sortOrder) {
  const main = toMainRow(item, sortOrder);
  const value = fromMainRow(main);
  for (const [key, definition] of Object.entries(relationDefs)) {
    const entries = normalizeCollection(item[key], `${item.id}.${key}`);
    value[key] = entries.map((entry, position) => {
      const converted = fromChildRow(toChildRow(item.id, position, entry, definition), definition);
      if (definition.nested) {
        for (const nested of definition.nested) {
          converted[nested] = [...normalizeCollection(entry[nested], `${item.id}.${key}.${nested}`)];
        }
      }
      return converted;
    });
  }
  return value;
}

function readFromTables(db, mainTable, onlyItemId, projectId) {
  const orm = drizzleNodeSqlite(db);
  const projectItems = projectId ? () => {
    const related = relationDefs.relatedProjectIds.table;
    const relatedIds = orm.select({ id: related.itemId }).from(related).where(eq(related.value, projectId));
    return orm.select({ id: mainTable.id }).from(mainTable)
      .where(or(eq(mainTable.projectId, projectId), inArray(mainTable.id, relatedIds)));
  } : null;
  const childFilter = (table) => onlyItemId !== undefined ? eq(table.itemId, onlyItemId)
    : projectItems ? inArray(table.itemId, projectItems()) : undefined;
  const mainQuery = orm.select().from(mainTable);
  const mainFilter = onlyItemId !== undefined ? eq(mainTable.id, onlyItemId)
    : projectItems ? inArray(mainTable.id, projectItems()) : undefined;
  const rows = (mainFilter ? mainQuery.where(mainFilter) : mainQuery)
    .orderBy(...(projectItems ? [asc(mainTable.sortOrder), sql`rowid`] : [asc(mainTable.sortOrder)])).all();
  const all = rows.map(fromMainRow);
  const byId = new Map(all.map((item) => [item.id, item]));
  for (const [key, definition] of Object.entries(relationDefs)) {
    const query = orm.select().from(definition.table);
    const filter = childFilter(definition.table);
    const children = (filter ? query.where(filter) : query)
      .orderBy(asc(definition.table.itemId), asc(definition.table.position)).all();
    for (const row of children) {
      const parent = byId.get(row.itemId);
      if (!parent || row.position !== parent[key].length) throw new Error(`事项 ${row.itemId} 的 ${key} 关系无父记录或顺序损坏。`);
      parent[key].push(fromChildRow(row, definition));
    }
  }
  for (const [table, key] of [[activityAttachments, 'attachmentFileIds'], [activityMentions, 'mentions']]) {
    const query = orm.select().from(table);
    const filter = childFilter(table);
    const children = (filter ? query.where(filter) : query)
      .orderBy(asc(table.itemId), asc(table.activityPosition), asc(table.position)).all();
    for (const row of children) {
      const activity = byId.get(row.itemId)?.activities[row.activityPosition];
      if (!activity || row.position !== activity[key].length) throw new Error(`事项 ${row.itemId} 的推进附件或提及无记录或顺序损坏。`);
      activity[key].push(row.value);
    }
  }
  return all;
}

function readWorkItems(db) {
  const state = workItemsTableState(db);
  if (state === 'missing') return [];
  return readFromTables(db, items);
}

/** Read only items relevant to the requested project and their ordered children. */
function queryWorkItems(db, filters = {}) {
  const state = workItemsTableState(db);
  if (state === 'missing') return [];
  if (filters.project) {
    const orphan = db.prepare(`SELECT r.item_id FROM work_item_related_projects r
      WHERE r.project_id = ? AND NOT EXISTS (SELECT 1 FROM work_items w WHERE w.id = r.item_id) LIMIT 1`).get(filters.project);
    if (orphan) throw new Error(`事项 ${orphan.item_id} 的 relatedProjectIds 关系无父记录或顺序损坏。`);
  }
  return readFromTables(db, items, undefined, filters.project || undefined);
}

function insertChunked(orm, table, rows) {
  const size = Math.max(1, Math.floor(900 / Object.keys(getTableColumns(table)).length));
  for (let start = 0; start < rows.length; start += size) {
    orm.insert(table).values(rows.slice(start, start + size)).run();
  }
}

function insertChildren(orm, item, keys = itemCollections) {
  for (const key of keys) {
    const definition = relationDefs[key];
    const rows = item[key].map((entry, position) => toChildRow(item.id, position, entry, definition));
    insertChunked(orm, definition.table, rows);
  }
  if (!keys.includes('activities')) return;
  for (const [table, key] of [[activityAttachments, 'attachmentFileIds'], [activityMentions, 'mentions']]) {
    const rows = item.activities.flatMap((activity, activityPosition) =>
      activity[key].map((value, position) => ({ itemId: item.id, activityPosition, position, value })));
    insertChunked(orm, table, rows);
  }
}

function deleteChildren(db, itemId, keys = itemCollections) {
  const orm = drizzleNodeSqlite(db);
  const tables = keys.map((key) => relationDefs[key].table);
  if (keys.includes('activities')) tables.unshift(activityAttachments, activityMentions);
  for (const table of tables) orm.delete(table).where(eq(table.itemId, itemId)).run();
}

function upsertWorkItem(db, item, sortOrder, options = {}) {
  assertRelationalWorkItems(db);
  if (!db.isTransaction) throw new Error('事项及其关系必须在同一事务内保存。');
  const input = item;
  const id = options.rowId === undefined ? input?.id : options.rowId;
  validateItem(input, id);
  const main = toMainRow(input, sortOrder);
  const normalized = canonicalize(input, sortOrder);
  const orm = drizzleNodeSqlite(db);
  const old = readFromTables(db, items, id)[0];
  const updates = { ...main };
  delete updates.id;
  if (!options.updateSortOrder) delete updates.sortOrder;
  const predicates = Object.keys(updates).map((key) => sql`${items[key]} IS NOT ${updates[key]}`);
  orm.insert(items).values(main).onConflictDoUpdate({ target: items.id, set: updates, setWhere: or(...predicates) }).run();
  const changedCollections = old ? itemCollections.filter((key) => !isDeepStrictEqual(old[key], normalized[key])) : itemCollections;
  if (changedCollections.length) {
    if (old) deleteChildren(db, id, changedCollections);
    insertChildren(orm, normalized, changedCollections);
  }
}

function deleteWorkItem(db, id) {
  assertRelationalWorkItems(db);
  if (!db.isTransaction) throw new Error('事项删除需要调用方事务。');
  require('./relational-ancillary.cjs').unlinkNoteTarget(db, 'linkedItemIds', id);
  deleteChildren(db, id);
  drizzleNodeSqlite(db).delete(items).where(eq(items.id, id)).run();
}

module.exports = {
  workItemsTable: items,
  workItemsCreateDDL,
  workItemTypeGuardsDDL,
  activityIdentityDDL,
  workItemsTableState,
  readWorkItems,
  queryWorkItems,
  upsertWorkItem,
  deleteWorkItem,
  canonicalizeWorkItem: canonicalize,
};
