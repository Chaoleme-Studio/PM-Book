'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { DatabaseSync } = require('node:sqlite');
const { WORKSPACE_SCHEMA } = require('../packages/sqlite/src/schema.cjs');

const realForward = require('../packages/sqlite/src/forward-migrations.cjs');
const nextVersionNumber = 6 + Object.keys(realForward).length;
const nextVersion = `workspace_schema_v${nextVersionNumber}`;
const skippedVersion = `workspace_schema_v${nextVersionNumber + 1}`;

function withFutureMigration(migrations, callback) {
  const paths = ['../packages/sqlite/src/forward-migrations.cjs', '../packages/sqlite/src/schema.cjs', '../packages/sqlite/src/migrations.cjs']
    .map((name) => require.resolve(name));
  const saved = paths.map((name) => require.cache[name]);
  const savedForwardMigrations = saved[0]?.exports;
  try {
    require(paths[0]);
    require.cache[paths[0]].exports = { ...realForward, ...migrations };
    delete require.cache[paths[1]];
    delete require.cache[paths[2]];
    return callback(() => require(paths[2]));
  } finally {
    if (saved[0]) saved[0].exports = savedForwardMigrations;
    for (const [index, name] of paths.entries()) {
      if (saved[index]) require.cache[name] = saved[index];
      else delete require.cache[name];
    }
  }
}

function baselineDb() {
  const db = new DatabaseSync(':memory:');
  db.exec(WORKSPACE_SCHEMA);
  db.exec("INSERT INTO notes(id,title) VALUES('NOTE-1','保留的笔记')");
  return db;
}

test('a future version upgrades the current baseline in one transaction', () => {
  const db = baselineDb();
  try {
    withFutureMigration({ [nextVersion](connection) {
      connection.exec('ALTER TABLE notes ADD COLUMN future_field TEXT');
    } }, (load) => {
      const manager = load();
      assert.throws(() => manager.assertWorkspaceSchema(db), /需要先由桌面版完成结构升级/);
      manager.ensureWorkspaceSchema(db);
      manager.assertWorkspaceSchema(db);
      assert.ok(db.prepare("PRAGMA table_info('notes')").all().some((column) => column.name === 'future_field'));
      assert.equal(db.prepare("SELECT title FROM notes WHERE id='NOTE-1'").get().title, '保留的笔记');
      assert.equal(db.prepare('SELECT COUNT(*) AS n FROM schema_migrations WHERE name = ?').get(nextVersion).n, 1);
    });
  } finally { db.close(); }
});

test('a failed future upgrade rolls back schema and version without changing data', () => {
  const db = baselineDb();
  try {
    withFutureMigration({ [nextVersion](connection) {
      connection.exec('ALTER TABLE notes ADD COLUMN future_field TEXT');
      throw new Error('模拟升级失败');
    } }, (load) => {
      const manager = load();
      assert.throws(() => manager.ensureWorkspaceSchema(db), /模拟升级失败/);
      assert.equal(db.isTransaction, false);
      assert.equal(db.prepare("PRAGMA table_info('notes')").all().some((column) => column.name === 'future_field'), false);
      assert.equal(db.prepare('SELECT COUNT(*) AS n FROM schema_migrations WHERE name = ?').get(nextVersion).n, 0);
      assert.equal(db.prepare("SELECT title FROM notes WHERE id='NOTE-1'").get().title, '保留的笔记');
    });
  } finally { db.close(); }
});

test('future migration versions must be consecutive', () => {
  withFutureMigration({ [skippedVersion]() {} }, (load) => {
    assert.throws(load, /向前升级版本顺序无效/);
  });
});
