'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { DatabaseSync } = require('node:sqlite');
const { ensureWorkspaceSchema } = require('../packages/sqlite/src/migrations.cjs');
const { upsertPerson } = require('../packages/sqlite/src/people.cjs');
const { upsertProject } = require('../packages/sqlite/src/projects.cjs');
const { upsertWorkItem } = require('../packages/sqlite/src/work-items.cjs');
const { upsertWorklog } = require('../packages/sqlite/src/worklogs.cjs');
const { upsertMeeting } = require('../packages/sqlite/src/meetings.cjs');
const { upsertContract } = require('../packages/sqlite/src/relational-contracts.cjs');
const { upsertFile } = require('../packages/sqlite/src/files.cjs');
const { upsertMilestone } = require('../packages/sqlite/src/milestones.cjs');
const { upsertAncillary } = require('../packages/sqlite/src/relational-ancillary.cjs');

test('all relational repositories reject invalid explicit row IDs before writing', () => {
  const db = new DatabaseSync(':memory:');
  try {
    db.exec('PRAGMA foreign_keys=ON');
    ensureWorkspaceSchema(db);
    db.exec('BEGIN IMMEDIATE');
    const cases = [
      ['people', upsertPerson, { id: 'U-1', name: '人员' }],
      ['projects', upsertProject, { id: 'P-1', name: '项目' }],
      ['work_items', upsertWorkItem, { id: 'WI-1', type: '任务', title: '任务' }],
      ['worklogs', upsertWorklog, { id: 'WL-1', date: '2028-01-01', hours: 1 }],
      ['meetings', upsertMeeting, { id: 'M-1', title: '会议' }],
      ['contracts', upsertContract, { id: 'C-1', name: '合同' }],
      ['files', upsertFile, { id: 'F-1', name: '文件' }],
      ['milestones', upsertMilestone, { id: 'MS-1', title: '里程碑' }],
      ['notes', (connection, record, order, options) => upsertAncillary(connection, 'notes', record, order, options), { id: 'N-1', title: '笔记' }],
    ];
    for (const [table, upsert, record] of cases) {
      upsert(db, record, 0, { rowId: record.id });
      for (const rowId of ['other-id', '', null]) {
        assert.throws(() => upsert(db, record, 0, { rowId }), /ID/, `${table}: invalid rowId`);
      }
      assert.deepEqual(db.prepare(`SELECT id FROM ${table}`).all().map((row) => row.id), [record.id]);
    }
    db.exec('COMMIT');
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
  } finally { db.close(); }
});
