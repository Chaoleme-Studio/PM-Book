'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { openDatabase, readWorkspaceFromDb, writeWorkspaceToDb, saveWorkspaceSafe } = require('../build/dist-electron/db.js');
const { readWorkItems } = require('../packages/sqlite/src/work-items.cjs');

test('relational records are compared accurately: no-op writes nothing, real due dates and attribution changes persist', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pmbook-first-save-'));
  const file = path.join(dir, 'workspace.db');
  let db;
  try {
    db = openDatabase(file);
    const values = [
      { id: 'WI-missing', title: '无日期', type: '任务', status: '未开始' },
      { id: 'WI-empty', title: '空值日期', type: '任务', status: '未开始', dueDate: '' },
      { id: 'WI-dated', title: '有日期', type: '需求', status: '进行中', dueDate: '2026-12-25' },
      { id: 'WI-contract', title: '合同归属', type: '任务', status: '进行中', attributionMode: 'custom', contractId: 'CT-A', contractModuleId: 'MOD-A', contractScope: 'in' },
    ];
    writeWorkspaceToDb(db, { workspaceUid: 'ws-relational', projects: [], people: [], workItems: values, worklogs: [], signals: [], meetings: [], files: [], contracts: [], reportSnapshots: [], notifications: [], notes: [], milestones: [], risks: [], mentionTodos: [] });
    db.exec("CREATE TEMP TABLE audit(op TEXT,id TEXT);CREATE TEMP TRIGGER audit_insert AFTER INSERT ON work_items BEGIN INSERT INTO audit VALUES('insert',NEW.id); END;CREATE TEMP TRIGGER audit_update AFTER UPDATE ON work_items BEGIN INSERT INTO audit VALUES('update',NEW.id); END;CREATE TEMP TRIGGER audit_delete AFTER DELETE ON work_items BEGIN INSERT INTO audit VALUES('delete',OLD.id); END");
    const save = (base, next) => saveWorkspaceSafe(db, next, { baseRevision: base.revision, baseSnapshot: base, expectedWorkspaceUid: base.workspaceUid });
    let base = readWorkspaceFromDb(db);
    assert.equal(Object.hasOwn(base.workItems[0], 'dueDate'), false);
    assert.equal(base.workItems[1].dueDate, '');
    assert.equal(base.workItems[2].type, '需求');
    save(base, base);
    assert.deepEqual(db.prepare('SELECT * FROM audit').all(), []);
    let raw = readWorkItems(db);
    assert.equal(Object.hasOwn(raw[0], 'dueDate'), false);
    assert.equal(raw[1].dueDate, '');
    assert.equal(raw[2].type, '需求');
    base = readWorkspaceFromDb(db);
    let next = structuredClone(base);
    next.workItems[2].title = '仅改这一项';
    save(base, next);
    assert.deepEqual(db.prepare('SELECT op,id FROM audit').all().map((x) => ({ ...x })), [{ op: 'update', id: 'WI-dated' }]);
    db.exec('DELETE FROM audit');
    raw = readWorkItems(db);
    assert.equal(Object.hasOwn(raw[0], 'dueDate'), false);
    assert.equal(raw[1].dueDate, '');
    assert.equal(raw[2].title, '仅改这一项');
    base = readWorkspaceFromDb(db);
    next = structuredClone(base);
    next.workItems[1].dueDate = '2026-12-24';
    next.workItems[2].dueDate = '2026-12-26';
    next.workItems[3].contractModuleId = 'MOD-B';
    next.workItems[3].contractScope = 'out';
    save(base, next);
    assert.deepEqual(db.prepare('SELECT id FROM audit ORDER BY id').all().map((x) => x.id), ['WI-contract', 'WI-dated', 'WI-empty']);
    raw = readWorkItems(db);
    assert.equal(raw[1].dueDate, '2026-12-24');
    assert.equal(raw[2].dueDate, '2026-12-26');
    assert.equal(raw[3].contractId, 'CT-A');
    assert.equal(raw[3].contractModuleId, 'MOD-B');
    assert.equal(raw[3].contractScope, 'out');
    db.exec('DELETE FROM audit');
    base = readWorkspaceFromDb(db);
    next = structuredClone(base);
    delete next.workItems[1].dueDate;
    save(base, next);
    raw = readWorkItems(db);
    assert.equal(Object.hasOwn(raw[1], 'dueDate'), false);
    assert.deepEqual(db.prepare('SELECT id FROM audit').all().map((x) => x.id), ['WI-empty']);
  } finally {
    db?.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
