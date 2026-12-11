'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { DatabaseSync } = require('node:sqlite');
const { eq, sql } = require('drizzle-orm');
const { sqliteTable, text, integer, real, blob } = require('drizzle-orm/sqlite-core');
const { drizzleNodeSqlite } = require('../packages/sqlite/src/node-sqlite-driver.cjs');

const groups = sqliteTable('groups', { id: text('id').primaryKey(), label: text('label') });
const records = sqliteTable('records', {
  id: integer('id').primaryKey(), name: text('name').notNull(), amount: real('amount'),
  enabled: integer('enabled', { mode: 'boolean' }), data: blob('data', { mode: 'buffer' }), groupId: text('group_id'),
});

function fixture() {
  const db = new DatabaseSync(':memory:');
  db.exec('CREATE TABLE groups (id TEXT PRIMARY KEY, label TEXT); CREATE TABLE records (id INTEGER PRIMARY KEY, name TEXT NOT NULL, amount REAL, enabled INTEGER, data BLOB, group_id TEXT)');
  return { db, orm: drizzleNodeSqlite(db) };
}

test('native SQLite Drizzle driver preserves RETURNING, typed values, blobs and joined aliases', () => {
  const { db, orm } = fixture();
  try {
    assert.equal(drizzleNodeSqlite(db), orm);
    orm.insert(groups).values({ id: 'g1', label: '团队' }).run();
    const inserted = orm.insert(records).values({ id: 1, name: '测试', amount: 0.01, enabled: true,
      data: Buffer.from([0, 127, 255]), groupId: 'g1' }).returning().get();
    assert.equal(inserted.name, '测试');
    assert.equal(inserted.amount, 0.01);
    assert.equal(inserted.enabled, true);
    assert.deepEqual(Buffer.from(inserted.data), Buffer.from([0, 127, 255]));
    const changed = orm.update(records).set({ name: '更新' }).where(eq(records.id, 1)).returning({ id: records.id, title: records.name }).get();
    assert.deepEqual(changed, { id: 1, title: '更新' });
    orm.insert(records).values({ id: 2, name: '无分组', enabled: false }).run();
    const joined = orm.select({ id: records.id, label: sql`upper(${records.name})`.as('display_name'),
      group: { id: groups.id, title: groups.label } }).from(records).leftJoin(groups, eq(records.groupId, groups.id)).all();
    assert.deepEqual(joined, [
      { id: 1, label: '更新', group: { id: 'g1', title: '团队' } },
      { id: 2, label: '无分组', group: null },
    ]);
    const deleted = orm.delete(records).where(eq(records.id, 2)).returning({ id: records.id }).get();
    assert.deepEqual(deleted, { id: 2 });
  } finally { db.close(); }
});

test('prepared statements reuse placeholders and recover array-return mode after errors', () => {
  const { db, orm } = fixture();
  try {
    orm.insert(records).values([{ id: 1, name: '甲' }, { id: 2, name: '乙' }]).run();
    const query = orm.select({ id: records.id, title: records.name }).from(records)
      .where(eq(records.id, sql.placeholder('wanted'))).prepare();
    assert.deepEqual(query.get({ wanted: 1 }), { id: 1, title: '甲' });
    assert.throws(() => query.get({}), /placeholder/i);
    assert.deepEqual(query.get({ wanted: 2 }), { id: 2, title: '乙' });
    assert.deepEqual(query.all({ wanted: 1 }), [{ id: 1, title: '甲' }]);
    assert.deepEqual(query.values({ wanted: 1 }), [[1, '甲']]);
    assert.equal(query.get({ wanted: 3 }), undefined);
  } finally { db.close(); }
});

test('transactions support nested savepoints, callers with existing transactions and failure rollback', async () => {
  const { db, orm } = fixture();
  try {
    orm.transaction((tx) => {
      tx.insert(records).values({ id: 1, name: '外层' }).run();
      assert.throws(() => tx.transaction((nested) => {
        nested.insert(records).values({ id: 2, name: '回滚内层' }).run();
        throw new Error('inner failure');
      }), /inner failure/);
      tx.insert(records).values({ id: 3, name: '继续外层' }).run();
    }, { behavior: 'immediate' });
    assert.deepEqual(orm.select({ id: records.id }).from(records).all(), [{ id: 1 }, { id: 3 }]);
    db.exec('BEGIN IMMEDIATE');
    orm.transaction((tx) => tx.insert(records).values({ id: 4, name: '调用方事务' }).run());
    assert.equal(db.isTransaction, true);
    db.exec('ROLLBACK');
    assert.equal(orm.select().from(records).where(eq(records.id, 4)).get(), undefined);
    assert.throws(() => orm.transaction((tx) => {
      for (let i = 10; i < 60; i++) tx.insert(records).values({ id: i, name: '批量' }).run();
      tx.insert(records).values({ id: 1, name: '冲突' }).run();
    }), /UNIQUE/);
    assert.equal(orm.select({ id: records.id }).from(records).all().length, 2);
    assert.throws(() => orm.transaction(async (tx) => tx.insert(records).values({ id: 5, name: '异步' }).run()), /同步/);
    assert.equal(orm.select().from(records).where(eq(records.id, 5)).get(), undefined);
    let latePrepared;
    orm.transaction((tx) => { latePrepared = tx.insert(records).values({ id: 6, name: '逾期查询' }).prepare(); });
    assert.throws(() => latePrepared.run(), /事务已经结束/);
    assert.throws(() => orm.transaction((tx) => Promise.resolve().then(() => tx.insert(records).values({ id: 7, name: '延后执行' }).run())), /同步/);
    await Promise.resolve();
    assert.equal(orm.select().from(records).where(eq(records.id, 7)).get(), undefined);
  } finally { db.close(); }
});
