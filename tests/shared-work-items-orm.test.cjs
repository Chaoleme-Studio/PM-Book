'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { DatabaseSync } = require('node:sqlite');
const { workItemsCreateDDL, readWorkItems, upsertWorkItem } = require('../packages/sqlite/src/work-items.cjs');

test('shared structured work-item repository retains field values, order, and caller transaction', () => {
  const db = new DatabaseSync(':memory:');
  try {
    db.exec('PRAGMA foreign_keys=ON');
    db.exec(workItemsCreateDDL);
    db.exec('CREATE TABLE updates (id TEXT); CREATE TRIGGER audit_item AFTER UPDATE ON work_items BEGIN INSERT INTO updates VALUES (new.id); END');
    const item = { id: 'WI-1', projectId: 'P-1', type: '需求', status: '进行中', title: '需求', riskNote: '风险背景', __quickCaptureToken:'capture-1' };
    const other = { id: 'WI-2', type: '任务', title: '工作事项', status: '未开始' };
    db.exec('BEGIN');upsertWorkItem(db, item, 3);upsertWorkItem(db, other, 4);db.exec('COMMIT');
    let items=readWorkItems(db);assert.deepEqual(items.map(x=>x.id),['WI-1','WI-2']);
    assert.equal(items[0].riskNote,item.riskNote);assert.equal(items[0].__quickCaptureToken,item.__quickCaptureToken);

    db.exec('BEGIN');upsertWorkItem(db, item, 1);db.exec('COMMIT');
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM updates').get().n, 0);
    db.exec('BEGIN');upsertWorkItem(db, { ...item, title: '任务' }, 1);db.exec('COMMIT');
    assert.equal(db.prepare('SELECT sort_order FROM work_items WHERE id = ?').get('WI-1').sort_order, 3);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM updates').get().n, 1);
    db.exec('BEGIN');upsertWorkItem(db, { ...item, title: '任务' }, 0, { updateSortOrder: true });db.exec('COMMIT');
    assert.equal(db.prepare('SELECT sort_order FROM work_items WHERE id = ?').get('WI-1').sort_order, 0);

    db.exec('BEGIN');
    upsertWorkItem(db, { ...item, title: '未提交' }, 0, { updateSortOrder: true });
    assert.equal(readWorkItems(db)[0].title, '未提交');
    db.exec('ROLLBACK');
    assert.equal(readWorkItems(db)[0].title, '任务');
    db.exec('BEGIN');
    assert.throws(()=>upsertWorkItem(db,{...item,customExtension:{keep:true}},0),/未映射字段/);
    db.exec('ROLLBACK');
    assert.equal(readWorkItems(db)[0].title, '任务');
  } finally {
    db.close();
  }
});
