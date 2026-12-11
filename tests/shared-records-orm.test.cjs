'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { DatabaseSync } = require('node:sqlite');
const { WORKSPACE_SCHEMA } = require('../packages/sqlite/src/schema.cjs');
const { readAncillary, upsertAncillary } = require('../packages/sqlite/src/relational-ancillary.cjs');
const { upsertWorklog } = require('../packages/sqlite/src/worklogs.cjs');

test('shared ORM repository preserves each remaining table and caller transaction', () => {
  const db = new DatabaseSync(':memory:');
  try {
    db.exec(WORKSPACE_SCHEMA);
    const samples = {
      signals: { id:'S-1', projectId:'P-1', raw:'内容', mentions:['U-1'] },
      report_snapshots: { id:'R-1', period:'本周', entries:[{text:'快照'}] },
      notifications: { id:'N-1', timestamp:'2026-12-10', read:false },
      notes: { id:'NOTE-1', projectId:'P-1', pinned:true, updatedAt:'2026-12-10', tags:['标签'], linkedMeetingIds:[], linkedItemIds:[] },
      risks: { id:'RISK-1', projectId:'P-1', level:'中', status:'开放' },
      mention_todos: { id:'MT-1', personId:'U-1', projectId:'P-1', status:'pending' },
    };
    db.exec('BEGIN');
    for (const [name, record] of Object.entries(samples)) {
      upsertAncillary(db, name, record, 10);
      assert.deepEqual(readAncillary(db, name), record.id === 'R-1' ? [{...record,reportTags:[]}] : [record], name);
    }
    db.exec('ROLLBACK');
    for (const name of Object.keys(samples)) assert.deepEqual(readAncillary(db, name), [], name);
  } finally {
    db.close();
  }
});

test('worklog null hour transitions and sorting are preserved without redundant updates', () => {
  const db = new DatabaseSync(':memory:');
  try {
    db.exec(WORKSPACE_SCHEMA);
    db.exec('CREATE TABLE updates (id TEXT); CREATE TRIGGER audit_log AFTER UPDATE ON worklogs BEGIN INSERT INTO updates VALUES (new.id); END');
    const row = { id:'WL-1', date:'2026-12-10', personId:'U-1', projectId:'P-1', itemId:'WI-1', hours:null, note:'记录' };
    upsertWorklog(db, row, 3);
    upsertWorklog(db, row, 3);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM updates').get().n, 0);
    upsertWorklog(db, { ...row, hours:2.5 }, 1);
    assert.deepEqual({ ...db.prepare('SELECT hours, sort_order FROM worklogs').get() }, { hours: 2.5, sort_order: 3 });
    upsertWorklog(db, row, 3, { updateSortOrder: true });
    assert.deepEqual({ ...db.prepare('SELECT hours, sort_order FROM worklogs').get() }, { hours: null, sort_order: 3 });
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM updates').get().n, 2);
    assert.throws(() => readAncillary(db, 'sqlite_master'), /不支持/);
  } finally {
    db.close();
  }
});
