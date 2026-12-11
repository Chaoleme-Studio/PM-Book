'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');
const { DatabaseSync } = require('node:sqlite');

// The application keeps schemas private to each repository. Capture their
// actual definitions while loading the same schema used by Electron and CLI.
const tables = new Map();
const originalLoad = Module._load;
Module._load = function (request, _parent, _isMain) {
  const loaded = originalLoad.apply(this, arguments);
  if (request !== 'drizzle-orm/sqlite-core') return loaded;
  return { ...loaded, sqliteTable: (...args) => {
    const table = loaded.sqliteTable(...args);
    if (!args[0].endsWith('_new_relational')) tables.set(args[0], table);
    return table;
  } };
};
let WORKSPACE_SCHEMA;
try { ({ WORKSPACE_SCHEMA } = require('../packages/sqlite/src/schema.cjs')); }
finally { Module._load = originalLoad; }
const { getTableConfig } = require('drizzle-orm/sqlite-core');
const { getTableColumns } = require('drizzle-orm');
const { drizzleNodeSqlite } = require('../packages/sqlite/src/node-sqlite-driver.cjs');
const { ensureWorkspaceSchema } = require('../packages/sqlite/src/migrations.cjs');

function newDb(ensure) {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys=ON');
  if (ensure) ensureWorkspaceSchema(db);
  else db.exec(WORKSPACE_SCHEMA);
  return db;
}

function inspectSchema(db) {
  const actualNames = db.prepare("SELECT name FROM sqlite_schema WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all().map(row => row.name);
  assert.deepEqual(
    actualNames.filter(name => !['meta', 'schema_migrations'].includes(name) && !name.startsWith('workspace_fts')).sort(),
    [...tables.keys()].sort()
  );
  let defaultColumns = 0;
  for (const [name, table] of tables) {
    const config = getTableConfig(table);
    const orm = new Map(config.columns.map(column => [column.name, column]));
    const physical = db.prepare(`PRAGMA table_info('${name}')`).all();
    assert.deepEqual([...orm.keys()].sort(), physical.map(column => column.name).sort(), `${name}: column names drifted`);
    for (const column of physical) {
      const declared = orm.get(column.name);
      assert.equal(declared.getSQLType().toUpperCase(), column.type.toUpperCase(), `${name}.${column.name}: type mismatch`);
      assert.equal(declared.hasDefault, column.dflt_value !== null, `${name}.${column.name}: default mismatch`);
      if (column.dflt_value !== null) {
        defaultColumns += 1;
        assert.equal(String(declared.default), String(column.dflt_value), `${name}.${column.name}: default value mismatch`);
        assert.equal(declared.notNull, Boolean(column.notnull), `${name}.${column.name}: default column nullability mismatch`);
      }
    }
  }
  assert.ok(defaultColumns > 0, 'expected the SQLite schema to contain defaulted columns');
}

function insertWithDefaults(db) {
  const orm = drizzleNodeSqlite(db);
  const mainTables = ['projects','people','work_items','signals','meetings','files','contracts','worklogs',
    'report_snapshots','notifications','notes','milestones','risks','mention_todos'];
  for (const [index, name] of mainTables.entries()) {
    const table = tables.get(name);
    const columns = getTableColumns(table);
    const values = { id: `DEFAULT-${index}` };
    if (name === 'people' || name === 'projects') values.name = '默认值测试';
    orm.insert(table).values(values).run();
    const row = db.prepare(`SELECT * FROM ${name} WHERE id=?`).get(values.id);
    for (const [key, column] of Object.entries(columns)) {
      if (column.hasDefault) assert.equal(row[column.name], 0, `${name}.${key}: omitted ORM value should use zero`);
    }
  }
  // Explicit caller values continue to win over the defaults.
  orm.insert(tables.get('people')).values({ id: 'CUSTOM', name: '顺序', sortOrder: 9 }).run();
  assert.equal(db.prepare("SELECT sort_order FROM people WHERE id='CUSTOM'").get().sort_order, 9);
  assert.throws(() => orm.insert(tables.get('people')).values({ id: 'NULL', name: '非法', sortOrder: null }).run(), /NOT NULL/);
}

test('Drizzle columns and defaults match both fresh and ensured SQLite schemas', () => {
  for (const ensure of [false, true]) {
    const db = newDb(ensure);
    try { inspectSchema(db); insertWithDefaults(db); }
    finally { db.close(); }
  }
});
