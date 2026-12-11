'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { DatabaseSync } = require('node:sqlite');
const { WORKSPACE_SCHEMA } = require('../packages/sqlite/src/schema.cjs');
const { workItemsCreateDDL, workItemsTableState, readWorkItems, upsertWorkItem, deleteWorkItem } = require('../packages/sqlite/src/work-items.cjs');

const base = {
  id: 'WI-1', projectId: 'P-1', relatedProjectIds: ['P-2', 'P-1', 'P-2'], type: '需求', title: '商品标准化',
  parentId: 'WI-2', status: '进行中', ownerId: 'U-ME', dueDate: null, endDate: '2027-01-01', priority: '高',
  contractId: 'CT-1', contractModuleId: 'MOD-1', contractScope: 'out', riskFlag: false,
  contractRef: { contractId: 'CT-1', version: 'V1', clause: '第 1 条' },
  recurrence: { frequency: 'weekly', startDate: '2026-12-03', showOnCalendar: false },
  recurringCompletions: [{ id: 'RC-1', occurrenceDate: '2026-12-03', completedAt: '2026-12-04', note: '完成' }],
  participantIds: ['U-2', 'U-1', 'U-2'],
  assignments: [{ id: 'ASG-1', personId: 'U-2', task: '对接', status: '进行中', dueDate: '2027-01-01' }],
  linkedItemIds: ['WI-2', 'WI-missing'], sources: [{ type: '会议原文', refId: 'MTG-1', label: '会议', quote: '确定调研' }],
  actions: [{ id: 'A-1', title: '核实', ownerId: 'U-1', done: false }, { id: 'A-1', title: '补充', ownerId: 'U-2', done: true }],
  activities: [
    { date: '2026-12-10', actor: '历史人员姓名（非 ID）', kind: 'progress', text: '无 ID 的历史推进', mentions: ['U-1', 'U-2', 'U-1'], attachmentFileIds: ['F-2', 'F-1'] },
    { id: 'ACT-1', date: '2026-12-11', actor: '会议行动确认', kind: 'meeting', text: '会议决议', worklogId: 'WL-1' },
    { id: 'ACT-1', date: '2026-12-12', actor: '已离职成员', kind: 'progress', text: '重复 ID 历史推进' },
  ],
  fileIds: ['F-2', 'F-missing', 'F-2'], summary: '描述', createdBy: 'U-ME', updatedBy: '外部 AI', source: 'cli',
  __itemsQuickCreateToken: 'quick-create-test-token', __quickCaptureToken: 'quick-capture-test-token',
};

test('relational roundtrip preserves scalar fields and ordered relations while retaining cycles and history', async () => {
  const db = new DatabaseSync(':memory:');
  try {
    db.exec('PRAGMA foreign_keys=ON');
    db.exec(WORKSPACE_SCHEMA);
    assert.equal(workItemsTableState(db), 'relational');
    const second = { id: 'WI-2', title: '循环节点', type: '任务', projectId: '', status: '未开始', parentId: 'WI-1', dueDate: '2027-03-01' };
    const missing = { id: 'WI-3', title: '失联父项', type: '任务', projectId: '', status: '未开始', parentId: 'WI-missing' };
    db.exec('BEGIN IMMEDIATE');
    upsertWorkItem(db, base, 0);
    upsertWorkItem(db, second, 1);
    upsertWorkItem(db, missing, 2);
    db.prepare('INSERT INTO worklogs(id,date,person_id,project_id,item_id,hours,sort_order) VALUES(?,?,?,?,?,?,?)')
      .run('WL-1', '2026-12-10', 'U-1', 'P-1', 'WI-1', 1, 0);
    db.prepare('INSERT INTO files(id,project_id,folder,relative_path,status,sort_order) VALUES(?,?,?,?,?,?)')
      .run('F-1', 'P-1', '', '文件路径.txt', 'ok', 0);
    db.exec('COMMIT');

    const [first, next, other] = readWorkItems(db);
    for (const key of ['id', 'projectId', 'relatedProjectIds', 'type', 'title', 'parentId', 'status', 'ownerId', 'endDate', 'priority', 'contractId', 'contractModuleId', 'contractScope', 'riskFlag', 'contractRef', 'recurrence', 'recurringCompletions', 'participantIds', 'assignments', 'linkedItemIds', 'sources', 'actions', 'fileIds', 'summary', 'createdBy', 'updatedBy', 'source']) {
      assert.deepEqual(first[key], base[key], key);
    }
    assert.equal(first.activities[0].id, undefined);
    assert.equal(first.activities[0].actor, '历史人员姓名（非 ID）');
    assert.deepEqual(first.activities[0].mentions, base.activities[0].mentions);
    assert.deepEqual(first.activities[0].attachmentFileIds, base.activities[0].attachmentFileIds);
    assert.deepEqual(first.activities.slice(1).map((entry) => entry.id), ['ACT-1', 'ACT-1']);
    assert.equal(next.parentId, 'WI-1');
    assert.equal(other.parentId, 'WI-missing');
    const { normalizeWorkItemV2 } = await import('../packages/core/src/v2Migration.ts');
    assert.equal(normalizeWorkItemV2(first).dueDate, '');
    assert.equal(normalizeWorkItemV2(next).dueDate, '2027-03-01');
    const cols = db.prepare("PRAGMA table_info('work_items')").all().map((c) => c.name);
    assert.ok(cols.includes('title') && cols.includes('due_date') && cols.includes('parent_id') && cols.includes('quick_create_token') && cols.includes('quick_capture_token'));
    assert.equal(first.__itemsQuickCreateToken, base.__itemsQuickCreateToken);
    assert.equal(first.__quickCaptureToken, base.__quickCaptureToken);
    assert.ok(!cols.includes('payload') && !cols.includes('present_json') && !cols.includes('extra_json'));
    assert.ok(!cols.includes('mention_participants_migrated'));
    assert.equal(db.prepare("SELECT count(*) AS n FROM sqlite_schema WHERE type='table' AND name='mention_todos'").get().n, 0);
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);

    db.exec('BEGIN IMMEDIATE');
    deleteWorkItem(db, 'WI-1');
    db.exec('COMMIT');
    assert.equal(readWorkItems(db).some((i) => i.id === 'WI-1'), false);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM worklogs WHERE id='WL-1'").get().n, 1);
    assert.equal(db.prepare("SELECT relative_path FROM files WHERE id='F-1'").get().relative_path, '文件路径.txt');
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM work_item_activities WHERE item_id='WI-1'").get().n, 0);
  } finally {
    db.close();
  }
});

test('unchanged and scalar-only updates do not rewrite relations; changed activities keep other relations', () => {
  const db = new DatabaseSync(':memory:');
  try {
    db.exec('PRAGMA foreign_keys=ON');
    db.exec(workItemsCreateDDL);
    db.exec('BEGIN IMMEDIATE');
    upsertWorkItem(db, base, 0);
    db.exec('COMMIT');
    db.exec("CREATE TABLE audits(tbl TEXT); CREATE TRIGGER count_actions AFTER DELETE ON work_item_actions BEGIN INSERT INTO audits VALUES('actions'); END; CREATE TRIGGER count_activities AFTER DELETE ON work_item_activities BEGIN INSERT INTO audits VALUES('activities'); END");
    assert.throws(() => upsertWorkItem(db, base, 0), /同一事务/);
    db.exec('BEGIN IMMEDIATE');
    upsertWorkItem(db, base, 0);
    upsertWorkItem(db, { ...base, title: '已更新' }, 0);
    db.exec('COMMIT');
    assert.deepEqual(db.prepare('SELECT * FROM audits').all(), []);
    const changed = structuredClone(base);
    changed.activities.unshift({ date: '2026-12-13', actor: '我', kind: 'progress', text: '新推进' });
    db.exec('BEGIN IMMEDIATE');
    upsertWorkItem(db, changed, 0);
    db.exec('COMMIT');
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM audits WHERE tbl='actions'").get().n, 0);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM audits WHERE tbl='activities'").get().n, base.activities.length);
    assert.equal(readWorkItems(db)[0].activities[0].text, '新推进');
    assert.deepEqual(readWorkItems(db)[0].actions, base.actions);
  } finally {
    db.close();
  }
});

test('large relations are chunked and write errors rollback atomically', () => {
  const db = new DatabaseSync(':memory:');
  try {
    db.exec('PRAGMA foreign_keys=ON');
    db.exec(workItemsCreateDDL);
    const many = {
      ...base,
      id: 'WI-large',
      parentId: null,
      fileIds: Array.from({ length: 1500 }, (_, i) => `F-${i}`),
      activities: [{ date: '2026-12-10', actor: '我', kind: 'progress', text: '大量附件', attachmentFileIds: Array.from({ length: 1500 }, (_, i) => `F-${i}`) }],
    };
    db.exec('BEGIN IMMEDIATE');
    upsertWorkItem(db, many, 0);
    db.exec('COMMIT');
    const row = readWorkItems(db)[0];
    assert.deepEqual(row.fileIds, many.fileIds);
    assert.deepEqual(row.activities[0].attachmentFileIds, many.activities[0].attachmentFileIds);
    db.exec("CREATE TRIGGER reject_actions BEFORE INSERT ON work_item_actions BEGIN SELECT RAISE(ABORT,'reject action'); END");
    const changed = { ...many, title: '不能提交', actions: [...many.actions, { id: 'A-new', title: 'new', ownerId: 'U-ME', done: false }] };
    db.exec('BEGIN IMMEDIATE');
    assert.throws(() => upsertWorkItem(db, changed, 0), /reject action/);
    db.exec('ROLLBACK');
    assert.equal(readWorkItems(db)[0].title, many.title);
    assert.deepEqual(readWorkItems(db)[0].actions, many.actions);
  } finally {
    db.close();
  }
});

test('unknown or invalid values and legacy payload tables are rejected cleanly', () => {
  const bad = [
    { ...base, custom: { x: 1 } },
    { ...base, activities: [{ ...base.activities[0], futureField: 'x' }] },
    { ...base, actions: [{ ...base.actions[0], done: 'false' }] },
    { ...base, participantIds: ['U-1', 42] },
    { ...base, priority: null },
  ];
  const db = new DatabaseSync(':memory:');
  try {
    db.exec(workItemsCreateDDL);
    for (const item of bad) {
      db.exec('BEGIN IMMEDIATE');
      assert.throws(() => upsertWorkItem(db, item, 0));
      db.exec('ROLLBACK');
    }
    assert.deepEqual(readWorkItems(db), []);
  } finally {
    db.close();
  }

  const legacy = new DatabaseSync(':memory:');
  try {
    legacy.exec('CREATE TABLE work_items(id TEXT PRIMARY KEY,sort_order INTEGER,payload TEXT NOT NULL)');
    assert.equal(workItemsTableState(legacy), 'legacy');
    assert.throws(() => readWorkItems(legacy), /payload/);
  } finally {
    legacy.close();
  }
});
