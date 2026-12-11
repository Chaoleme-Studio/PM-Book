'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { openDatabase, readWorkspaceFromDb, saveWorkspaceSafe, writeWorkspaceToDb, ProtectedWorkspaceConflictError } = require('../build/dist-electron/db.js');

function initial() {
  return {
    workspaceUid: 'uid-a', projects: [], people: [], workItems: [], worklogs: [], signals: [], files: [],
    reportSnapshots: [], notifications: [], notes: [], milestones: [], risks: [], contracts: [{ id: 'CT-1', projectId: '', direction: 'receivable', code: 'C', version: 'v1', name: '原合同', vendor: '原供应商', totalAmount: 10, paidAmount: 0, signDate: '2026-01-01', modules: [], clauses: [{ id: 'CLAUSE-A', no: 'A', title: '原条款', linkedItemIds: [] }], teams: [], installments: [], attachments: [] }],
    meetings: [{ id: 'MTG-1', title: '会议', projectId: '', date: '2026-01-01 09:00', location: '', attendees: [], mediaFiles: [], notesHtml: ['原纪要'], transcriptSnippet: '原转写', chapters: [{ id: 'C1', title: '原章节', timestamp: '', summary: '' }], candidates: [] }],
  };
}
function openFixture() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pmbook-guard-'));
  const db = openDatabase(path.join(dir, 'workspace.db'));
  writeWorkspaceToDb(db, initial());
  const clean = () => { db.close(); fs.rmSync(dir, { recursive: true, force: true }); };
  return { db, clean };
}
function save(db, base, next) {
  return saveWorkspaceSafe(db, next, { baseRevision: base.revision, baseSnapshot: base, expectedWorkspaceUid: base.workspaceUid });
}

test('same-field changes reject the whole transaction and continue rejecting a retry', () => {
  for (const [collection, field, baseValue, externalValue, desktopValue] of [
    ['contracts', 'name', '原合同', '外部合同', '桌面合同'],
    ['contracts', 'clauses', [{ id: 'CLAUSE-A', no: 'A', title: '原条款', linkedItemIds: [] }], [{ id: 'CLAUSE-A', no: 'A', title: '外部条款', linkedItemIds: [] }], [{ id: 'CLAUSE-A', no: 'A', title: '桌面条款', linkedItemIds: [] }]],
    ['meetings', 'notesHtml', ['原纪要'], ['外部纪要'], ['桌面纪要']],
    ['meetings', 'transcriptSnippet', '原转写', '外部转写', '桌面转写'],
    ['meetings', 'chapters', [{ id: 'C1', title: '原章节', timestamp: '', summary: '' }], [{ id: 'C1', title: '外部章节', timestamp: '', summary: '' }], [{ id: 'C1', title: '桌面章节', timestamp: '', summary: '' }]],
  ]) {
    const { db, clean } = openFixture();
    try {
      const base = readWorkspaceFromDb(db); const next = structuredClone(base); const other = structuredClone(base);
      assert.deepEqual(base[collection][0][field], baseValue);
      next[collection][0][field] = desktopValue; next.contracts[0].vendor = '桌面其他修改';
      other[collection][0][field] = externalValue; save(db, base, other);
      const before = readWorkspaceFromDb(db);
      for (let i = 0; i < 2; i++) {
        assert.throws(() => save(db, base, next), (error) => {
          assert.ok(error instanceof ProtectedWorkspaceConflictError);
          assert.deepEqual(error.protectedConflicts[0].currentValue, externalValue);
          return true;
        });
        assert.deepEqual(readWorkspaceFromDb(db), before, '冲突时整笔事务不可写入或递增 revision');
      }
    } finally { clean(); }
  }
});

test('different fields merge and equal results are idempotent', () => {
  const { db, clean } = openFixture();
  try {
    const base = readWorkspaceFromDb(db); const next = structuredClone(base); const other = structuredClone(base);
    next.contracts[0].name = '桌面名称'; other.contracts[0].vendor = '外部供应商'; save(db, base, other);
    save(db, base, next);
    let current = readWorkspaceFromDb(db);
    assert.equal(current.contracts[0].name, '桌面名称'); assert.equal(current.contracts[0].vendor, '外部供应商');
    const same = structuredClone(current); const third = structuredClone(current);
    same.meetings[0].notesHtml = ['相同结果']; third.meetings[0].notesHtml = ['相同结果']; save(db, current, third);
    save(db, current, same);
    current = readWorkspaceFromDb(db); assert.deepEqual(current.meetings[0].notesHtml, ['相同结果']);
  } finally { clean(); }
});

test('all supplied workspace identities must agree, while first save can omit them', () => {
  const { db, clean } = openFixture();
  try {
    const base = readWorkspaceFromDb(db); const changed = structuredClone(base); changed.contracts[0].name = '不可写';
    for (const [payloadUid, baseUid] of [['uid-b', base.workspaceUid], [base.workspaceUid, 'uid-b']]) {
      const payload = { ...changed, workspaceUid: payloadUid }; const wrongBase = { ...base, workspaceUid: baseUid };
      assert.throws(() => saveWorkspaceSafe(db, payload, { baseRevision: base.revision, baseSnapshot: wrongBase, expectedWorkspaceUid: base.workspaceUid }), /身份不一致/);
      assert.equal(readWorkspaceFromDb(db).contracts[0].name, '原合同');
    }
  } finally { clean(); }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pmbook-guard-init-')); const fresh = openDatabase(path.join(dir, 'fresh.db'));
  try { const data = initial(); delete data.workspaceUid; assert.doesNotThrow(() => saveWorkspaceSafe(fresh, data)); }
  finally { fresh.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});

test('explicit confirmation uses the observed database field as baseline and preserves unrelated external changes', () => {
  const { db, clean } = openFixture();
  try {
    const base = readWorkspaceFromDb(db); const local = structuredClone(base); const external = structuredClone(base);
    local.contracts[0].name = '我的合同';
    external.contracts[0].name = '外部合同'; external.contracts[0].vendor = '外部供应商';
    save(db, base, external);
    let captured;
    try { save(db, base, local); } catch (error) { captured = error.protectedConflicts; }
    assert.equal(captured[0].currentValue, '外部合同');
    const confirmedBase = structuredClone(base);
    confirmedBase.contracts[0].name = captured[0].currentValue;
    save(db, confirmedBase, local);
    const result = readWorkspaceFromDb(db).contracts[0];
    assert.equal(result.name, '我的合同'); assert.equal(result.vendor, '外部供应商');
  } finally { clean(); }
});

test('a new concurrent write after confirmation is rejected again', () => {
  const { db, clean } = openFixture();
  try {
    const base = readWorkspaceFromDb(db); const local = structuredClone(base); const external = structuredClone(base);
    local.meetings[0].notesHtml = ['我的纪要']; external.meetings[0].notesHtml = ['第一次']; save(db, base, external);
    const confirmedBase = structuredClone(base); confirmedBase.meetings[0].notesHtml = ['第一次'];
    const second = readWorkspaceFromDb(db); const next = structuredClone(second); next.meetings[0].notesHtml = ['第二次']; save(db, second, next);
    assert.throws(() => save(db, confirmedBase, local), ProtectedWorkspaceConflictError);
    assert.deepEqual(readWorkspaceFromDb(db).meetings[0].notesHtml, ['第二次']);
  } finally { clean(); }
});

test('delete conflicts preserve the latest note and report in SQLite', () => {
  for (const collection of ['notes', 'reportSnapshots']) {
    const { db, clean } = openFixture();
    try {
      const first = readWorkspaceFromDb(db); const add = structuredClone(first);
      if (collection === 'notes') add.notes = [{ id: 'N-1', title: '笔记', contentHtml: '<p>原文</p>', projectId: '', tags: [], pinned: false, createdAt: '2026-01-01', updatedAt: '2026-01-01' }];
      else add.reportSnapshots = [{ id: 'R-1', period: '报告', kind: 'weekly', createdAt: '2026-01-01', summary: '', totalHours: 0, totalDays: 0, isFreeReport: true, reportContentHtml: '<p>原文</p>' }];
      save(db, first, add);
      const base = readWorkspaceFromDb(db); const removed = structuredClone(base); const external = structuredClone(base);
      removed[collection] = [];
      const field = collection === 'notes' ? 'contentHtml' : 'reportContentHtml';
      external[collection][0][field] = '<p>外部修改正文</p>';
      save(db, base, external);
      assert.throws(() => save(db, base, removed), ProtectedWorkspaceConflictError);
      assert.equal(readWorkspaceFromDb(db)[collection][0][field], '<p>外部修改正文</p>');
      const confirmed = structuredClone(base); confirmed[collection][0] = readWorkspaceFromDb(db)[collection][0];
      save(db, confirmed, removed);
      assert.equal(readWorkspaceFromDb(db)[collection].length, 0);
    } finally { clean(); }
  }
});

test('an externally deleted report is not silently recreated by a pending content edit', () => {
  const { db, clean } = openFixture();
  try {
    const initial = readWorkspaceFromDb(db); const add = structuredClone(initial);
    add.reportSnapshots = [{ id: 'R-1', period: '报告', kind: 'weekly', createdAt: '2026-01-01', totalHours: 0, totalDays: 0, summary: '', isFreeReport: true, reportContentHtml: '<p>原文</p>' }];
    save(db, initial, add);
    const base = readWorkspaceFromDb(db); const local = structuredClone(base); const deleted = structuredClone(base);
    local.reportSnapshots[0].reportContentHtml = '<p>本地编辑</p>';
    deleted.reportSnapshots = []; save(db, base, deleted);
    assert.throws(() => save(db, base, local), (error) => {
      assert.ok(error instanceof ProtectedWorkspaceConflictError);
      assert.ok(error.protectedConflicts.some((entry) => entry.id === 'R-1' && entry.currentRecordMissing));
      return true;
    });
    assert.equal(readWorkspaceFromDb(db).reportSnapshots.length, 0);
  } finally { clean(); }
});


test('a failed conflict-copy insertion rolls back the entire report merge', () => {
  const { db, clean } = openFixture();
  try {
    const first = readWorkspaceFromDb(db); const add = structuredClone(first);
    add.reportSnapshots = [{ id: 'R-1', period: '报告', kind: 'weekly', createdAt: '2026-01-01', totalHours: 0, totalDays: 0, summary: '', isFreeReport: true, reportContentHtml: '<p>原文</p>' }];
    save(db, first, add);
    const base = readWorkspaceFromDb(db); const local = structuredClone(base); const external = structuredClone(base);
    local.reportSnapshots[0].reportContentHtml = '<p>本地编辑</p>';
    external.reportSnapshots[0].reportContentHtml = '<p>外部编辑</p>';
    save(db, base, external);
    const before = readWorkspaceFromDb(db);
    db.exec("CREATE TRIGGER test_reject_copy BEFORE INSERT ON report_snapshots WHEN NEW.id LIKE 'REPORT-CONFLICT-%' BEGIN SELECT RAISE(ABORT, 'injected failure'); END");
    assert.throws(() => save(db, base, local), /injected failure/);
    assert.deepEqual(readWorkspaceFromDb(db), before, '插入副本失败时不得修改外部报告或 revision');
  } finally { clean(); }
});
