'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');
const fs = require('node:fs');
const path = require('node:path');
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
const { ensureWorkspaceSchema, assertWorkspaceSchema } = require('../packages/sqlite/src/migrations.cjs');
const { beginWorkspaceWrite } = require('../packages/sqlite/src/schema-open.cjs');

function newDb(ensure) {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys=ON');
  if (ensure) ensureWorkspaceSchema(db);
  else db.exec(WORKSPACE_SCHEMA);
  return db;
}

function oldDb() {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys=ON');
  db.exec(fs.readFileSync(path.join(__dirname, 'fixtures/workspace-schema-v4.sql'), 'utf8'));
  return db;
}

function inspectSchema(db) {
  const actualNames = db.prepare("SELECT name FROM sqlite_schema WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all().map(row => row.name);
  assert.ok(!actualNames.includes('mention_todos'));
  assert.ok(!actualNames.includes('installment_invoice_files'));
  assert.ok(!actualNames.includes('installment_receipts'));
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
        const physicalDefault = String(column.dflt_value);
        const normalized = /^'(?:[^']|'')*'$/.test(physicalDefault)
          ? physicalDefault.slice(1, -1).replaceAll("''", "'") : physicalDefault;
        assert.equal(String(declared.default), normalized, `${name}.${column.name}: default value mismatch`);
        assert.equal(declared.notNull, Boolean(column.notnull), `${name}.${column.name}: default column nullability mismatch`);
      }
    }
  }
  assert.ok(defaultColumns > 0, 'expected the SQLite schema to contain defaulted columns');
}

function insertWithDefaults(db) {
  const orm = drizzleNodeSqlite(db);
  const mainTables = ['projects','people','work_items','signals','meetings','files','contracts','worklogs',
    'report_snapshots','notifications','notes','milestones','risks'];
  for (const [index, name] of mainTables.entries()) {
    const table = tables.get(name);
    const columns = getTableColumns(table);
    const values = { id: `DEFAULT-${index}` };
    if (name === 'people' || name === 'projects') values.name = '默认值测试';
    if (name === 'work_items') values.type = '任务';
    orm.insert(table).values(values).run();
    const row = db.prepare(`SELECT * FROM ${name} WHERE id=?`).get(values.id);
    for (const [key, column] of Object.entries(columns)) {
      if (column.hasDefault) assert.equal(row[column.name], column.default, `${name}.${key}: omitted ORM value should use its declared default`);
    }
  }
  orm.insert(tables.get('note_media')).values({ id: 'DEFAULT-MEDIA', noteId: 'DEFAULT-10',
    relativePath: 'image.png', rootSnapshot: '/temporary', originalName: 'image.png', sha256: 'abc', createdAt: '2026-01-01' }).run();
  assert.equal(db.prepare("SELECT project_id FROM note_media WHERE id='DEFAULT-MEDIA'").get().project_id, '');
  // Explicit caller values continue to win over the defaults.
  orm.insert(tables.get('people')).values({ id: 'CUSTOM', name: '顺序', sortOrder: 9 }).run();
  assert.equal(db.prepare("SELECT sort_order FROM people WHERE id='CUSTOM'").get().sort_order, 9);
  assert.throws(() => orm.insert(tables.get('people')).values({ id: 'NULL', name: '非法', sortOrder: null }).run(), /NOT NULL/);
}

test('Drizzle columns and defaults match both fresh and ensured SQLite schemas', () => {
  for (const ensure of [false, true]) {
    const db = newDb(ensure);
    try { assertWorkspaceSchema(db); inspectSchema(db); insertWithDefaults(db); }
    finally { db.close(); }
  }
});

test('a previous relational schema is rejected without migration or mutation', () => {
  const db = newDb(false);
  try {
    db.exec("DELETE FROM schema_migrations; INSERT INTO schema_migrations VALUES ('workspace_schema_v1', '2026-01-01'); CREATE TABLE mention_todos(id TEXT PRIMARY KEY); ALTER TABLE work_items ADD COLUMN mention_participants_migrated INTEGER");
    assert.throws(() => assertWorkspaceSchema(db), /版本标记不匹配.*重建数据库/);
    assert.throws(() => ensureWorkspaceSchema(db), /版本标记不匹配.*重建数据库/);
    assert.deepEqual(db.prepare('SELECT name FROM schema_migrations').all().map(row => row.name), ['workspace_schema_v1']);
    assert.ok(db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='mention_todos'").get());
    assert.ok(db.prepare("PRAGMA table_info('work_items')").all().some(column => column.name === 'mention_participants_migrated'));
    assert.equal(db.isTransaction, false);
  } finally { db.close(); }
});

test('the current schema retains audit markers without enabling older formats', () => {
  const db = newDb(false);
  try {
    db.exec(`INSERT INTO schema_migrations(name,applied_at) VALUES
      ('workspace_schema_v2','2026-01-01'),('workspace_schema_v3','2026-01-01'),('workspace_schema_v4','2026-01-01');
      INSERT INTO work_items(id,type,title) VALUES('WI-1','任务','原有任务');`);
    const markers = db.prepare('SELECT name,applied_at FROM schema_migrations ORDER BY name').all();
    const changes = db.prepare('SELECT total_changes() AS n').get().n;
    assertWorkspaceSchema(db);
    ensureWorkspaceSchema(db);
    assert.deepEqual(db.prepare('SELECT name,applied_at FROM schema_migrations ORDER BY name').all(), markers);
    assert.equal(db.prepare('SELECT total_changes() AS n').get().n, changes);
    assert.equal(db.prepare("SELECT title FROM work_items WHERE id='WI-1'").get().title, '原有任务');
    assert.throws(() => db.prepare('INSERT INTO work_items(id) VALUES(?)').run('WI-invalid'), /事项类型/);
    assert.throws(() => db.prepare("UPDATE work_items SET type='专项' WHERE id='WI-1'").run(), /事项类型/);
  } finally { db.close(); }
});

test('previous relational schema is rejected without conversion or loss of duplicate records', () => {
  const db = oldDb();
  try {
    db.exec(`INSERT INTO work_items(id,type,title,contract_ref_id) VALUES('WI-1','任务','原有事项','CT-1');
      INSERT INTO work_item_sources(item_id,position,type,label) VALUES('WI-1',0,'手工记录','相同'),('WI-1',1,'手工记录','相同');`);
    const markers = db.prepare('SELECT name,applied_at FROM schema_migrations ORDER BY name').all();
    const before = db.prepare('SELECT * FROM work_item_sources ORDER BY position').all();
    const changes = db.prepare('SELECT total_changes() AS n').get().n;
    assert.throws(() => assertWorkspaceSchema(db), /版本标记不匹配/);
    assert.throws(() => ensureWorkspaceSchema(db), /版本标记不匹配/);
    assert.equal(db.isTransaction, false);
    assert.deepEqual(db.prepare('SELECT * FROM work_item_sources ORDER BY position').all(), before);
    assert.deepEqual(db.prepare('SELECT name,applied_at FROM schema_migrations ORDER BY name').all(), markers);
    assert.equal(db.prepare('SELECT total_changes() AS n').get().n, changes);
    assert.equal(db.prepare("SELECT contract_id FROM work_items WHERE id='WI-1'").get().contract_id, null);
    assert.equal(db.prepare("PRAGMA table_info('work_item_sources')").all().some((column) => column.name === 'source_id'), false);
  } finally { db.close(); }
});

test('a forged current marker cannot bypass physical schema checks', () => {
  const db = oldDb();
  try {
    db.exec("INSERT INTO schema_migrations VALUES ('workspace_schema_v5','2026-01-01'); INSERT INTO work_items(id,type,title) VALUES('WI-1','任务','保留')");
    assert.throws(() => assertWorkspaceSchema(db), /身份约束不完整/);
    assert.throws(() => ensureWorkspaceSchema(db), /身份约束不完整/);
    assert.equal(db.prepare("SELECT title FROM work_items WHERE id='WI-1'").get().title, '保留');
  } finally { db.close(); }
});

test('current schema rejects missing or substituted guards without silently repairing them', () => {
  const db = newDb(false);
  try {
    db.exec("INSERT INTO work_items(id,type,title) VALUES('WI-1','任务','保留'); DROP TRIGGER work_items_type_insert_guard; CREATE TRIGGER work_items_type_insert_guard BEFORE INSERT ON work_items BEGIN SELECT 1; END");
    assert.throws(() => ensureWorkspaceSchema(db), /事项类型约束不完整/);
    assert.equal(db.prepare("SELECT title FROM work_items WHERE id='WI-1'").get().title, '保留');
    assert.match(db.prepare("SELECT sql FROM sqlite_schema WHERE name='work_items_type_insert_guard'").get().sql, /SELECT 1/);
    assert.equal(db.isTransaction, false);
  } finally { db.close(); }
});

test('an unknown newer schema marker is rejected without modifying the database', () => {
  const db = newDb(false);
  try {
    db.exec("INSERT INTO schema_migrations VALUES('workspace_schema_future','2026-01-01')");
    assert.throws(() => assertWorkspaceSchema(db), /版本标记不匹配/);
    assert.throws(() => ensureWorkspaceSchema(db), /版本标记不匹配/);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM schema_migrations WHERE name='workspace_schema_future'").get().n, 1);
  } finally { db.close(); }
});

test('read-only schema validation refuses an uninitialized database', () => {
  const db = new DatabaseSync(':memory:');
  try { assert.throws(() => assertWorkspaceSchema(db), /数据库尚未初始化.*重建数据库/); }
  finally { db.close(); }
});

test('workspace write initialization holds one transaction and rolls back a rejected guard', () => {
  const rejected = new DatabaseSync(':memory:');
  try {
    assert.throws(() => beginWorkspaceWrite(rejected, 'test-db', (db) => {
      assert.equal(db.isTransaction, true);
      throw new Error('write denied');
    }), /write denied/);
    assert.equal(rejected.isTransaction, false);
    assert.equal(rejected.prepare("SELECT count(*) AS n FROM sqlite_schema WHERE name='schema_migrations'").get().n, 0);
  } finally { rejected.close(); }

  const accepted = new DatabaseSync(':memory:');
  try {
    beginWorkspaceWrite(accepted, 'test-db', (db) => assert.equal(db.isTransaction, true));
    assert.equal(accepted.isTransaction, true);
    assertWorkspaceSchema(accepted);
    accepted.exec('COMMIT');
    assert.equal(accepted.isTransaction, false);
  } finally { accepted.close(); }
});
