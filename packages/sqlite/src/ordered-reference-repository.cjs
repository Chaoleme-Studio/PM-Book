'use strict';

// A small shared repository for records with scalar columns and one ordered
// list of external IDs. It never opens a filesystem path or deletes targets.
const { and, asc, eq, getTableColumns, gte, or, sql } = require('drizzle-orm');
const { integer, real, sqliteTable, text } = require('drizzle-orm/sqlite-core');
const { zeroDefaultInteger } = require('./column-defaults.cjs');
const { drizzleNodeSqlite } = require('./node-sqlite-driver.cjs');

const snake = (name) => name.replace(/[A-Z]/g, (letter) => `_${letter.toLowerCase()}`);

function orderedReferenceRepository({ tableName, label, textFields, numberFields = [], boolFields = [], relation, indexes }) {
  const allowed = new Set(['id', ...textFields, ...numberFields, ...boolFields, relation.property]);
  const main = sqliteTable(tableName, {
    id: text('id').primaryKey(),
    ...Object.fromEntries(textFields.map((key) => [key, text(snake(key))])),
    ...Object.fromEntries(numberFields.map((key) => [key, real(snake(key))])),
    ...Object.fromEntries(boolFields.map((key) => [key, integer(snake(key))])),
    sortOrder: zeroDefaultInteger('sort_order'),
  });
  const refs = sqliteTable(relation.table, {
    recordId: text(relation.ownerColumn).notNull(),
    position: integer('position').notNull(),
    targetId: text(relation.targetColumn).notNull(),
  });

  function mainDDL(name) {
    const columns = [
      ...textFields.map((key) => `${snake(key)} TEXT`),
      ...numberFields.map((key) => `${snake(key)} REAL`),
      ...boolFields.map((key) => `${snake(key)} INTEGER CHECK(${snake(key)} IN (0,1))`),
    ];
    return `CREATE TABLE ${name} (id TEXT NOT NULL PRIMARY KEY, ${columns.join(', ')}, sort_order INTEGER NOT NULL DEFAULT 0)`;
  }

  const relationDDL = (parent) =>
    `CREATE TABLE ${relation.table} (${relation.ownerColumn} TEXT NOT NULL REFERENCES ${parent}(id) ON DELETE CASCADE, position INTEGER NOT NULL CHECK(position>=0), ${relation.targetColumn} TEXT NOT NULL, PRIMARY KEY(${relation.ownerColumn},position))`;
  const createDDL = `${mainDDL(tableName)};${relationDDL(tableName)};${indexes}`;

  function tableState(db) {
    const columns = db.prepare(`PRAGMA table_info('${tableName}')`).all();
    return !columns.length ? 'missing' : columns.some((column) => column.name === 'payload') ? 'legacy' : 'relational';
  }

  function assertRelational(db) {
    const state = tableState(db);
    if (state === 'legacy') throw new Error('检测到历史 payload 格式表，当前版本仅支持纯关系型数据库，请重建数据库。');
    if (state === 'missing') throw new Error(`${label}表尚未初始化。`);
  }

  function validate(value, id) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(`${label}数据不是对象。`);
    if (typeof id !== 'string' || !id || value.id !== id) throw new Error(`${label} ID 缺失或与主键不一致。`);
    for (const key of Object.keys(value)) {
      if (!allowed.has(key) && value[key] !== undefined) throw new Error(`${label} ${id} 存在未映射字段 ${key}，已中止以保护原数据。`);
    }
    for (const key of textFields) if (value[key] !== undefined && typeof value[key] !== 'string') throw new Error(`${label} ${id} 的 ${key} 不是字符串。`);
    for (const key of numberFields) if (value[key] !== undefined && (typeof value[key] !== 'number' || !Number.isFinite(value[key]))) throw new Error(`${label} ${id} 的 ${key} 不是有限数字。`);
    for (const key of boolFields) if (value[key] !== undefined && typeof value[key] !== 'boolean') throw new Error(`${label} ${id} 的 ${key} 不是布尔值。`);
    const targetIds = value[relation.property] ?? [];
    if (!Array.isArray(targetIds) || targetIds.some((entry) => typeof entry !== 'string')) throw new Error(`${label} ${id} 的 ${relation.property} 不是字符串数组。`);
  }

  function toRow(value, sortOrder) {
    validate(value, value.id);
    if (!Number.isSafeInteger(sortOrder)) throw new Error(`${label}排序值无效。`);
    const row = { id: value.id, sortOrder };
    for (const key of [...textFields, ...numberFields]) row[key] = Object.is(value[key], -0) ? 0 : value[key] ?? null;
    for (const key of boolFields) row[key] = value[key] === undefined ? null : Number(value[key]);
    return row;
  }

  function fromRow(row) {
    const value = { id: row.id };
    for (const key of [...textFields, ...numberFields]) if (row[key] !== null) value[key] = row[key];
    for (const key of boolFields) if (row[key] !== null) value[key] = Boolean(row[key]);
    value[relation.property] = [];
    return value;
  }

  function canonicalize(value, sortOrder) {
    const result = fromRow(toRow(value, sortOrder));
    result[relation.property] = value[relation.property] ?? [];
    return result;
  }

  function readTables(db, table, onlyId) {
    const orm = drizzleNodeSqlite(db);
    const query = orm.select().from(table);
    const rows = (onlyId === undefined ? query : query.where(eq(table.id, onlyId))).orderBy(asc(table.sortOrder)).all();
    const all = rows.map(fromRow);
    const byId = new Map(all.map((value) => [value.id, value]));
    const rQuery = orm.select().from(refs);
    const linked = (onlyId === undefined ? rQuery : rQuery.where(eq(refs.recordId, onlyId))).orderBy(asc(refs.recordId), asc(refs.position)).all();
    for (const row of linked) {
      const parent = byId.get(row.recordId);
      if (!parent || row.position !== parent[relation.property].length) throw new Error(`${label} ${row.recordId} 的关联顺序损坏。`);
      parent[relation.property].push(row.targetId);
    }
    return all;
  }

  function read(db) {
    const state = tableState(db);
    if (state === 'missing') return [];
    if (state === 'legacy') throw new Error('检测到历史 payload 格式表，当前版本仅支持纯关系型数据库，请重建数据库。');
    return readTables(db, main);
  }

  function insertReferences(orm, id, targets) {
    const batchSize = Math.max(1, Math.floor(900 / Object.keys(getTableColumns(refs)).length));
    for (let start = 0; start < targets.length; start += batchSize) {
      orm.insert(refs).values(targets.slice(start, start + batchSize).map((targetId, index) => ({ recordId: id, position: start + index, targetId }))).run();
    }
  }

  function updateReferences(orm, id, oldValues, nextValues) {
    const update = orm.update(refs).set({ targetId: sql.placeholder('targetId') })
      .where(and(eq(refs.recordId, sql.placeholder('recordId')), eq(refs.position, sql.placeholder('position')))).prepare();
    for (let index = 0; index < Math.min(oldValues.length, nextValues.length); index++) {
      if (oldValues[index] !== nextValues[index]) update.run({ recordId: id, position: index, targetId: nextValues[index] });
    }
    if (oldValues.length > nextValues.length) orm.delete(refs).where(and(eq(refs.recordId, id), gte(refs.position, nextValues.length))).run();
    if (nextValues.length > oldValues.length) {
      const batchSize = Math.max(1, Math.floor(900 / Object.keys(getTableColumns(refs)).length));
      for (let start = oldValues.length; start < nextValues.length; start += batchSize) {
        orm.insert(refs).values(nextValues.slice(start, start + batchSize).map((targetId, index) => ({ recordId: id, position: start + index, targetId }))).run();
      }
    }
  }

  function upsert(db, value, sortOrder, options = {}) {
    assertRelational(db);
    if (!db.isTransaction) throw new Error(`${label}及其关系必须在调用方事务内保存。`);
    const input = value;
    const id = options.rowId === undefined ? input?.id : options.rowId;
    validate(input, id);
    const row = toRow(input, sortOrder);
    const normalized = canonicalize(input, sortOrder);
    const orm = drizzleNodeSqlite(db);
    const old = readTables(db, main, id)[0];
    const updates = { ...row };
    delete updates.id;
    if (!options.updateSortOrder) delete updates.sortOrder;
    const predicates = Object.keys(updates).map((key) => sql`${main[key]} IS NOT ${updates[key]}`);
    orm.insert(main).values(row).onConflictDoUpdate({ target: main.id, set: updates, setWhere: or(...predicates) }).run();
    if (old) updateReferences(orm, id, old[relation.property], normalized[relation.property]);
    else insertReferences(orm, id, normalized[relation.property]);
  }

  function remove(db, id) {
    assertRelational(db);
    if (!db.isTransaction) throw new Error(`删除${label}需要调用方事务。`);
    const orm = drizzleNodeSqlite(db);
    orm.delete(refs).where(eq(refs.recordId, id)).run();
    orm.delete(main).where(eq(main.id, id)).run();
  }

  return { table: main, createDDL, tableState, read, upsert, remove, canonicalize };
}

module.exports = { orderedReferenceRepository };
