'use strict';

const { isDeepStrictEqual } = require('node:util');
const { asc, eq, getTableColumns, or, sql } = require('drizzle-orm');
const { integer, sqliteTable, text } = require('drizzle-orm/sqlite-core');
const { zeroDefaultInteger } = require('./column-defaults.cjs');
const { drizzleNodeSqlite } = require('./node-sqlite-driver.cjs');

const snake = (name) => name.replace(/[A-Z]/g, (letter) => `_${letter.toLowerCase()}`);
const columnName = (name) => ({ __itemsQuickCreateToken: 'quick_create_token', __quickCaptureToken: 'quick_capture_token' })[name] ?? snake(name);
const textFields = [
  'sampleFixtureKey', 'projectId', 'title', 'summary', 'date', 'seriesId', 'occurrenceDate',
  'createdAt', 'location', 'transcriptSnippet', 'createdBy', 'updatedBy', 'source',
  '__itemsQuickCreateToken', '__quickCaptureToken',
];
const boolFields = ['cancelledOccurrence', 'cancelledSeries'];
const collectionNames = ['relatedProjectIds', 'attendees', 'mediaFiles', 'notesHtml', 'chapters', 'candidates'];
const allowed = new Set(['id', ...textFields, ...boolFields, ...collectionNames, 'recurrence']);

const meetings = sqliteTable('meetings', {
  id: text('id').primaryKey(),
  ...Object.fromEntries(textFields.map((key) => [key, text(columnName(key))])),
  ...Object.fromEntries(boolFields.map((key) => [key, integer(snake(key))])),
  recurrenceFrequency: text('recurrence_frequency'),
  recurrenceUntil: text('recurrence_until'),
  recurrenceHolidayPolicy: text('recurrence_holiday_policy'),
  sortOrder: zeroDefaultInteger('sort_order'),
});

const relationDefs = {
  relatedProjectIds: { name: 'meeting_related_projects', fields: { value: 'project_id' }, simple: true },
  attendees: { name: 'meeting_attendees', fields: { value: 'person_id' }, simple: true },
  mediaFiles: { name: 'meeting_media', fields: { id: 'media_id', name: 'name', kind: 'kind', path: 'path', size: 'size' } },
  notesHtml: { name: 'meeting_notes', fields: { value: 'content_html' }, simple: true },
  chapters: { name: 'meeting_chapters', fields: { id: 'chapter_id', title: 'title', timestamp: 'timestamp', summary: 'summary' } },
  candidates: {
    name: 'meeting_candidates',
    fields: {
      id: 'candidate_id',
      projectId: 'project_id',
      ownerId: 'owner_id',
      text: 'text',
      targetItemId: 'target_item_id',
      deletedTargetItemTitle: 'deleted_target_item_title',
      mode: 'mode',
      itemType: 'item_type',
      dueDate: 'due_date',
      parentId: 'parent_id',
      contractModuleId: 'contract_module_id',
      confirmed: 'confirmed',
    },
    booleans: ['confirmed'],
  },
};

for (const definition of Object.values(relationDefs)) {
  definition.table = sqliteTable(definition.name, {
    meetingId: text('meeting_id').notNull(),
    position: integer('position').notNull(),
    ...Object.fromEntries(Object.entries(definition.fields).map(([key, column]) =>
      [key, definition.booleans?.includes(key) ? integer(column) : text(column)])),
  });
}

const exceptions = sqliteTable('meeting_recurrence_exceptions', {
  meetingId: text('meeting_id').notNull(),
  position: integer('position').notNull(),
  originalDate: text('original_date').notNull(),
  displayedDate: text('displayed_date'),
});

const scalarDDL = [
  ...textFields.map((key) => `${columnName(key)} TEXT`),
  ...boolFields.map((key) => `${snake(key)} INTEGER CHECK(${snake(key)} IN (0,1))`),
].join(',\n  ');

const meetingDDL = `CREATE TABLE meetings (
  id TEXT NOT NULL PRIMARY KEY,
  ${scalarDDL},
  recurrence_frequency TEXT,
  recurrence_until TEXT,
  recurrence_holiday_policy TEXT,
  sort_order INTEGER NOT NULL DEFAULT 0
)`;

function relationDDL(parentName) {
  const tables = Object.values(relationDefs).map((definition) => {
    const fields = Object.entries(definition.fields).map(([key, column]) => {
      const type = definition.booleans?.includes(key) ? 'INTEGER' : 'TEXT';
      const check = definition.booleans?.includes(key) ? ` CHECK(${column} IN (0,1))` : '';
      return `${column} ${type}${check}`;
    }).join(', ');
    return `CREATE TABLE ${definition.name} (meeting_id TEXT NOT NULL REFERENCES ${parentName}(id) ON DELETE CASCADE, position INTEGER NOT NULL CHECK(position >= 0), ${fields}, PRIMARY KEY(meeting_id,position));`;
  }).join('\n');
  return `${tables}
CREATE TABLE meeting_recurrence_exceptions (meeting_id TEXT NOT NULL REFERENCES ${parentName}(id) ON DELETE CASCADE, position INTEGER NOT NULL CHECK(position >= 0), original_date TEXT NOT NULL, displayed_date TEXT, PRIMARY KEY(meeting_id,position), UNIQUE(meeting_id,original_date));`;
}

const indexesDDL = `
CREATE INDEX idx_meetings_project_date ON meetings(project_id,date);
CREATE INDEX idx_meetings_series_occurrence ON meetings(series_id,occurrence_date);
CREATE INDEX idx_meeting_attendee ON meeting_attendees(person_id,meeting_id);
CREATE INDEX idx_meeting_related_project ON meeting_related_projects(project_id,meeting_id);
CREATE INDEX idx_meeting_candidate_item ON meeting_candidates(target_item_id,meeting_id);
CREATE INDEX idx_meeting_exception_displayed ON meeting_recurrence_exceptions(displayed_date,meeting_id);`;

const meetingsCreateDDL = `${meetingDDL};${relationDDL('meetings')}${indexesDDL}`;

function meetingsTableState(db) {
  const columns = db.prepare("PRAGMA table_info('meetings')").all();
  if (!columns.length) return 'missing';
  return 'relational';
}

function assertRelationalMeetings(db) {
  const state = meetingsTableState(db);
  if (state === 'missing') throw new Error('会议表尚未初始化。');
}

function checkKnown(value, keys, label) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(`${label} 不是对象。`);
  for (const key of Object.keys(value)) {
    if (!keys.has(key) && value[key] !== undefined) throw new Error(`${label} 包含未映射字段 ${key}，已中止以保护原数据。`);
  }
}

function checkString(object, key, label, allowNull = false) {
  if (object[key] === null && !allowNull) throw new Error(`${label} 的 ${key} 为不支持的 null。`);
  if (object[key] !== undefined && object[key] !== null && typeof object[key] !== 'string') throw new Error(`${label} 的 ${key} 不是字符串。`);
}

function checkBoolean(object, key, label) {
  if (object[key] !== undefined && typeof object[key] !== 'boolean') throw new Error(`${label} 的 ${key} 不是布尔值。`);
}

function array(value, label) {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) throw new Error(`${label} 不是数组。`);
  return value;
}

function validateMeeting(meeting, id) {
  const label = `会议 ${String(id)}`;
  checkKnown(meeting, allowed, label);
  if (typeof id !== 'string' || !id || meeting.id !== id) throw new Error('会议 ID 缺失或与数据库主键不一致。');
  for (const key of textFields) checkString(meeting, key, label);
  for (const key of boolFields) checkBoolean(meeting, key, label);
  if (meeting.recurrence !== undefined && meeting.recurrence !== null) {
    checkKnown(meeting.recurrence, new Set(['frequency', 'until', 'holidayPolicy', 'exceptions']), `${label} 的周期规则`);
    for (const key of ['frequency', 'until', 'holidayPolicy']) checkString(meeting.recurrence, key, `${label} 的周期规则`);
    if (meeting.recurrence.holidayPolicy !== undefined && meeting.recurrence.holidayPolicy !== null &&
        !['none', 'next_workday', 'prev_workday', 'skip'].includes(meeting.recurrence.holidayPolicy)) {
      throw new Error(`${label} 的节假日调整策略无效。`);
    }
    const changes = meeting.recurrence.exceptions;
    if (changes !== undefined && changes !== null) {
      if (!changes || typeof changes !== 'object' || Array.isArray(changes)) throw new Error(`${label} 的周期例外不是对象。`);
      for (const [originalDate, displayedDate] of Object.entries(changes)) {
        if (typeof originalDate !== 'string' || (displayedDate !== null && typeof displayedDate !== 'string')) {
          throw new Error(`${label} 的周期例外无效。`);
        }
      }
    }
  }
  for (const [key, definition] of Object.entries(relationDefs)) {
    const identities = new Set();
    for (const [position, entry] of array(meeting[key], `${label} 的 ${key}`).entries()) {
      const childLabel = `${label} 的 ${key}[${position}]`;
      if (definition.simple) {
        if (typeof entry !== 'string') throw new Error(`${childLabel} 不是字符串。`);
      } else {
        checkKnown(entry, new Set(Object.keys(definition.fields)), childLabel);
        if (typeof entry.id !== 'string' || !entry.id.trim()) throw new Error(`${childLabel} 缺少稳定 ID。`);
        if (identities.has(entry.id)) throw new Error(`${childLabel} 的 ID 重复。`);
        identities.add(entry.id);
        for (const childKey of Object.keys(definition.fields)) {
          if (definition.booleans?.includes(childKey)) checkBoolean(entry, childKey, childLabel);
          else checkString(entry, childKey, childLabel, key === 'candidates' && childKey === 'parentId');
        }
      }
    }
  }
  return meeting;
}

function toMainRow(meeting, sortOrder) {
  validateMeeting(meeting, meeting.id);
  if (!Number.isSafeInteger(sortOrder)) throw new Error('会议排序值无效。');
  const row = {
    id: meeting.id,
    sortOrder,
    recurrenceFrequency: meeting.recurrence?.frequency ?? null,
    recurrenceUntil: meeting.recurrence?.until ?? null,
    recurrenceHolidayPolicy: meeting.recurrence?.holidayPolicy ?? null,
  };
  for (const key of textFields) row[key] = meeting[key] ?? null;
  for (const key of boolFields) row[key] = meeting[key] === undefined ? null : Number(meeting[key]);
  return row;
}

function fromMainRow(row) {
  const meeting = { id: row.id };
  for (const key of textFields) if (row[key] !== null) meeting[key] = row[key];
  for (const key of boolFields) if (row[key] !== null) meeting[key] = Boolean(row[key]);
  if (row.recurrenceFrequency !== null) {
    meeting.recurrence = { exceptions: {}, frequency: row.recurrenceFrequency };
    if (row.recurrenceUntil !== null) meeting.recurrence.until = row.recurrenceUntil;
    if (row.recurrenceHolidayPolicy !== null) meeting.recurrence.holidayPolicy = row.recurrenceHolidayPolicy;
  }
  for (const key of collectionNames) meeting[key] = [];
  return meeting;
}

function toChildRow(meetingId, position, entry, definition) {
  const row = { meetingId, position };
  if (definition.simple) row.value = entry;
  else {
    for (const key of Object.keys(definition.fields)) {
      row[key] = entry[key] == null ? null : definition.booleans?.includes(key) ? Number(entry[key]) : entry[key];
    }
  }
  return row;
}

function fromChildRow(row, definition) {
  if (definition.simple) return row.value;
  const value = {};
  for (const key of Object.keys(definition.fields)) {
    if (row[key] !== null) value[key] = definition.booleans?.includes(key) ? Boolean(row[key]) : row[key];
  }
  return value;
}

function setOwn(object, key, value) {
  Object.defineProperty(object, key, { value, writable: true, enumerable: true, configurable: true });
}

function canonicalize(meeting, sortOrder) {
  const result = fromMainRow(toMainRow(meeting, sortOrder));
  for (const [key, definition] of Object.entries(relationDefs)) {
    result[key] = array(meeting[key], `${meeting.id}.${key}`).map((entry, position) =>
      fromChildRow(toChildRow(meeting.id, position, entry, definition), definition));
  }
  const exceptionEntries = Object.entries(meeting.recurrence?.exceptions ?? {});
  if (!result.recurrence && exceptionEntries.length > 0) {
    result.recurrence = { exceptions: {} };
  }
  if (result.recurrence) {
    for (const [key, value] of exceptionEntries) setOwn(result.recurrence.exceptions, key, value);
  }
  return result;
}

function readFromTables(db, mainTable, onlyMeetingId) {
  const orm = drizzleNodeSqlite(db);
  const query = orm.select().from(mainTable);
  const mainRows = (onlyMeetingId === undefined ? query : query.where(eq(mainTable.id, onlyMeetingId))).orderBy(asc(mainTable.sortOrder)).all();
  const all = mainRows.map(fromMainRow);
  const byId = new Map(all.map((meeting) => [meeting.id, meeting]));
  for (const [key, definition] of Object.entries(relationDefs)) {
    const childQuery = orm.select().from(definition.table);
    const rows = (onlyMeetingId === undefined ? childQuery : childQuery.where(eq(definition.table.meetingId, onlyMeetingId)))
      .orderBy(asc(definition.table.meetingId), asc(definition.table.position)).all();
    for (const row of rows) {
      const meeting = byId.get(row.meetingId);
      if (!meeting || row.position !== meeting[key].length) throw new Error(`会议 ${row.meetingId} 的 ${key} 关系无会议或顺序损坏。`);
      meeting[key].push(fromChildRow(row, definition));
    }
  }
  const exceptionQuery = orm.select().from(exceptions);
  const rows = (onlyMeetingId === undefined ? exceptionQuery : exceptionQuery.where(eq(exceptions.meetingId, onlyMeetingId)))
    .orderBy(asc(exceptions.meetingId), asc(exceptions.position)).all();
  const positions = new Map();
  for (const row of rows) {
    const meeting = byId.get(row.meetingId);
    const expected = positions.get(row.meetingId) ?? 0;
    if (!meeting || row.position !== expected) throw new Error(`会议 ${row.meetingId} 的周期例外无父记录或顺序损坏。`);
    if (!meeting.recurrence) meeting.recurrence = { exceptions: {} };
    setOwn(meeting.recurrence.exceptions, row.originalDate, row.displayedDate);
    positions.set(row.meetingId, expected + 1);
  }
  return all;
}

function readMeetings(db) {
  const state = meetingsTableState(db);
  if (state === 'missing') return [];
  return readFromTables(db, meetings);
}

function insertChunked(orm, table, rows) {
  const size = Math.max(1, Math.floor(900 / Object.keys(getTableColumns(table)).length));
  for (let start = 0; start < rows.length; start += size) {
    orm.insert(table).values(rows.slice(start, start + size)).run();
  }
}

function insertRelations(orm, meeting, keys = [...collectionNames, 'recurrenceExceptions']) {
  for (const key of keys) {
    if (key === 'recurrenceExceptions') {
      const rows = Object.entries(meeting.recurrence?.exceptions ?? {}).map(([originalDate, displayedDate], position) =>
        ({ meetingId: meeting.id, position, originalDate, displayedDate }));
      insertChunked(orm, exceptions, rows);
      continue;
    }
    const definition = relationDefs[key];
    const rows = meeting[key].map((entry, position) => toChildRow(meeting.id, position, entry, definition));
    insertChunked(orm, definition.table, rows);
  }
}

function deleteRelations(db, meetingId, keys = [...collectionNames, 'recurrenceExceptions']) {
  const orm = drizzleNodeSqlite(db);
  for (const key of keys) {
    const table = key === 'recurrenceExceptions' ? exceptions : relationDefs[key].table;
    orm.delete(table).where(eq(table.meetingId, meetingId)).run();
  }
}

function upsertMeeting(db, meeting, sortOrder, options = {}) {
  assertRelationalMeetings(db);
  if (!db.isTransaction) throw new Error('会议及其关系必须在调用方事务内保存。');
  const input = meeting;
  const id = options.rowId === undefined ? input?.id : options.rowId;
  validateMeeting(input, id);
  const main = toMainRow(input, sortOrder);
  const normalized = canonicalize(input, sortOrder);
  const orm = drizzleNodeSqlite(db);
  const old = readFromTables(db, meetings, id)[0];
  const updates = { ...main };
  delete updates.id;
  if (!options.updateSortOrder) delete updates.sortOrder;
  const predicates = Object.keys(updates).map((key) => sql`${meetings[key]} IS NOT ${updates[key]}`);
  orm.insert(meetings).values(main).onConflictDoUpdate({ target: meetings.id, set: updates, setWhere: or(...predicates) }).run();
  const changed = old ? collectionNames.filter((key) => !isDeepStrictEqual(old[key], normalized[key])) : [...collectionNames];
  if (!old || !isDeepStrictEqual(old.recurrence?.exceptions ?? {}, normalized.recurrence?.exceptions ?? {})) {
    changed.push('recurrenceExceptions');
  }
  if (changed.length) {
    if (old) deleteRelations(db, id, changed);
    insertRelations(orm, normalized, changed);
  }
}

function deleteMeeting(db, id) {
  assertRelationalMeetings(db);
  if (!db.isTransaction) throw new Error('删除会议需要调用方事务。');
  require('./relational-ancillary.cjs').unlinkNoteTarget(db, 'linkedMeetingIds', id);
  deleteRelations(db, id);
  drizzleNodeSqlite(db).delete(meetings).where(eq(meetings.id, id)).run();
}

module.exports = {
  meetingsTable: meetings,
  meetings,
  meetingsCreateDDL,
  meetingsTableState,
  readMeetings,
  upsertMeeting,
  deleteMeeting,
  canonicalizeMeeting: canonicalize,
};
