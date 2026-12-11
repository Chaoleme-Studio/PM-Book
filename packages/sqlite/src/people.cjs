'use strict';

const { asc, eq, or, sql } = require('drizzle-orm');
const { integer, real, sqliteTable, text } = require('drizzle-orm/sqlite-core');
const { zeroDefaultInteger } = require('./column-defaults.cjs');
const { drizzleNodeSqlite } = require('./node-sqlite-driver.cjs');

const people = sqliteTable('people', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  short: text('short'),
  title: text('title'),
  dept: text('dept'),
  capacityHours: real('capacity_hours'),
  temporary: integer('temporary'),
  phone: text('phone'),
  email: text('email'),
  company: text('company'),
  notes: text('notes'),
  external: integer('external'),
  archived: integer('archived'),
  archivedAt: text('archived_at'),
  createdBy: text('created_by'),
  source: text('source'),
  sortOrder: zeroDefaultInteger('sort_order'),
});

const personTags = sqliteTable('person_tags', {
  personId: text('person_id').notNull(),
  tagOrder: integer('tag_order').notNull(),
  value: text('value').notNull(),
});

const optionalStrings = ['short', 'title', 'dept', 'phone', 'email', 'company', 'notes', 'archivedAt', 'createdBy', 'source'];
const optionalBooleans = ['temporary', 'external', 'archived'];
const allowedFields = new Set(['id', 'name', 'capacityHours', 'tags', ...optionalStrings, ...optionalBooleans]);

const peopleDDL = `CREATE TABLE people (
  id TEXT NOT NULL PRIMARY KEY,
  name TEXT NOT NULL,
  short TEXT,
  title TEXT,
  dept TEXT,
  capacity_hours REAL,
  temporary INTEGER CHECK(temporary IN (0,1)),
  phone TEXT,
  email TEXT,
  company TEXT,
  notes TEXT,
  external INTEGER CHECK(external IN (0,1)),
  archived INTEGER CHECK(archived IN (0,1)),
  archived_at TEXT,
  created_by TEXT,
  source TEXT,
  sort_order INTEGER NOT NULL DEFAULT 0
)`;

const tagsDDL = `CREATE TABLE person_tags (
  person_id TEXT NOT NULL REFERENCES people(id) ON DELETE CASCADE,
  tag_order INTEGER NOT NULL CHECK(tag_order >= 0),
  value TEXT NOT NULL,
  PRIMARY KEY(person_id, tag_order)
)`;

const peopleIndexesDDL = `CREATE INDEX IF NOT EXISTS idx_people_archived_sort ON people(archived, sort_order);
CREATE INDEX IF NOT EXISTS idx_person_tags_value ON person_tags(value)`;

function peopleTableState(db) {
  const cols = db.prepare("PRAGMA table_info('people')").all();
  if (!cols.length) return 'missing';
  return cols.some((column) => column.name === 'payload') ? 'legacy' : 'relational';
}

function assertRelationalPeople(db) {
  const state = peopleTableState(db);
  if (state === 'legacy') throw new Error('不支持旧版 payload 格式数据库，请清空或新建数据库。');
  if (state === 'missing') throw new Error('人员表尚未初始化。');
}

function validatePerson(person, id) {
  if (!person || typeof person !== 'object' || Array.isArray(person)) throw new Error('人员记录不是对象，无法安全保存。');
  if (typeof id !== 'string' || !id || person.id !== id) throw new Error('人员 ID 缺失或与数据库主键不一致，无法安全保存。');
  if (typeof person.name !== 'string') throw new Error(`人员 ${id} 的姓名无效。`);
  for (const key of Object.keys(person)) {
    if (!allowedFields.has(key) && person[key] !== undefined) {
      throw new Error(`人员 ${id} 包含尚未映射的字段 ${key}，已保留原始数据库。`);
    }
  }
  for (const key of optionalStrings) {
    if (person[key] !== undefined && typeof person[key] !== 'string') throw new Error(`人员 ${id} 的 ${key} 不是字符串。`);
  }
  for (const key of optionalBooleans) {
    if (person[key] !== undefined && typeof person[key] !== 'boolean') throw new Error(`人员 ${id} 的 ${key} 不是布尔值。`);
  }
  if (person.capacityHours !== undefined && (typeof person.capacityHours !== 'number' || !Number.isFinite(person.capacityHours))) {
    throw new Error(`人员 ${id} 的 capacityHours 无效。`);
  }
  if (person.tags !== undefined && (!Array.isArray(person.tags) || person.tags.some((tag) => typeof tag !== 'string'))) {
    throw new Error(`人员 ${id} 的标签无效。`);
  }
  return person;
}

function toRow(person, sortOrder) {
  validatePerson(person, person.id);
  if (!Number.isSafeInteger(sortOrder)) throw new Error('人员排序值无效。');
  const row = {
    id: person.id,
    name: person.name,
    sortOrder,
    capacityHours: person.capacityHours === undefined ? null : person.capacityHours,
  };
  for (const key of optionalStrings) row[key] = person[key] === undefined ? null : person[key];
  for (const key of optionalBooleans) row[key] = person[key] === undefined ? null : Number(person[key]);
  return row;
}

function readPeople(connection) {
  const state = peopleTableState(connection);
  if (state === 'missing') return [];
  if (state === 'legacy') throw new Error('不支持旧版 payload 格式数据库，请清空或新建数据库。');
  const db = drizzleNodeSqlite(connection);
  const rows = db.select().from(people).orderBy(asc(people.sortOrder)).all();
  const tags = db.select().from(personTags).orderBy(asc(personTags.personId), asc(personTags.tagOrder)).all();
  const tagsByPerson = new Map();
  for (const tag of tags) {
    if (!tagsByPerson.has(tag.personId)) tagsByPerson.set(tag.personId, []);
    tagsByPerson.get(tag.personId).push(tag.value);
  }
  return rows.map((row) => {
    const person = { id: row.id, name: row.name };
    for (const key of optionalStrings) if (row[key] !== null) person[key] = row[key];
    for (const key of optionalBooleans) if (row[key] !== null) person[key] = Boolean(row[key]);
    if (row.capacityHours !== null) person.capacityHours = row.capacityHours;
    person.tags = tagsByPerson.get(row.id) || [];
    return person;
  });
}

function withPeopleTransaction(connection, callback) {
  if (connection.isTransaction) return callback();
  connection.exec('BEGIN IMMEDIATE');
  try {
    const result = callback();
    connection.exec('COMMIT');
    return result;
  } catch (error) {
    if (connection.isTransaction) {
      try { connection.exec('ROLLBACK'); } catch { /* retain original failure */ }
    }
    throw error;
  }
}

function upsertPerson(connection, person, sortOrder, options = {}) {
  assertRelationalPeople(connection);
  const input = person;
  const id = options.rowId === undefined ? input?.id : options.rowId;
  validatePerson(input, id);
  const row = toRow(input, sortOrder);
  return withPeopleTransaction(connection, () => {
    const db = drizzleNodeSqlite(connection);
    const updates = { ...row };
    delete updates.id;
    if (!options.updateSortOrder) delete updates.sortOrder;
    const columns = Object.keys(updates);
    const predicates = columns.map((key) => sql`${people[key]} IS NOT ${updates[key]}`);
    db.insert(people).values(row).onConflictDoUpdate({ target: people.id, set: updates, setWhere: or(...predicates) }).run();
    const currentTags = db.select({ value: personTags.value }).from(personTags)
      .where(eq(personTags.personId, id)).orderBy(asc(personTags.tagOrder)).all().map((r) => r.value);
    const nextTags = input.tags || [];
    if (currentTags.length !== nextTags.length || currentTags.some((tag, index) => tag !== nextTags[index])) {
      db.delete(personTags).where(eq(personTags.personId, id)).run();
      if (nextTags.length) {
        db.insert(personTags).values(nextTags.map((value, tagOrder) => ({ personId: id, tagOrder, value }))).run();
      }
    }
  });
}

function deletePerson(connection, id) {
  assertRelationalPeople(connection);
  return withPeopleTransaction(connection, () => {
    const db = drizzleNodeSqlite(connection);
    db.delete(personTags).where(eq(personTags.personId, id)).run();
    db.delete(people).where(eq(people.id, id)).run();
  });
}

module.exports = {
  peopleTable: people,
  peopleDDL,
  tagsDDL,
  peopleIndexesDDL,
  peopleTableState,
  readPeople,
  upsertPerson,
  deletePerson,
  validatePerson,
};
