'use strict';
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { DatabaseSync } = require('node:sqlite');
const { ancillaryCreateDDL, ancillaryTableState, readAncillary, upsertAncillary, deleteAncillary } = require('../packages/sqlite/src/relational-ancillary.cjs');

const names = Object.keys(ancillaryCreateDDL);
function relationalTables(db) { for (const name of names) db.exec(ancillaryCreateDDL[name]); }
function data() {
  return {
    signals: { id: 'SIG-1', createdAt: '2026-12-10 16:22', projectId: 'P-removed', raw: '与 @临时用户 确认', mentions: ['TEMP-1', 'U-deleted', 'TEMP-1'], sourceHint: '速记', aiSuggestion: '处理', __quickCaptureToken: 'retry-token-123' },
    notes: { id: 'NOTE-1', title: '自由笔记', projectId: 'P-old', linkedMeetingIds: [], linkedItemIds: [], tags: ['甲', '乙', '甲'], contentHtml: '<p>内容 <strong>保留</strong></p>', pinned: false, createdAt: '2026-12-01', updatedAt: '2026-12-10', createdBy: 'cli', updatedBy: 'human', source: 'agent' },
    notifications: { id: 'N-1', message: '冲突详情', level: 'warn', timestamp: '2026-12-10 16:23:01', read: false },
    mention_todos: { id: 'MTD-1', personId: 'TEMP-one-time', projectId: 'P-deleted', sourceKind: 'meeting', sourceRefId: 'cand:deleted', targetItemId: 'WI-deleted', activityId: 'ACT-deleted', meetingId: 'MTG-deleted', text: '待核实', dueDate: '', status: 'done', createdAt: '2026-12-01', completedAt: '2026-12-02' },
    risks: { id: 'RSK-1', projectId: 'P-deleted', kind: '风险', title: '外部风险', level: '中', probability: '低', status: '开放', ownerId: 'TEMP-old', linkedItemId: 'WI-gone', mitigation: '@临时用户', dueDate: '', createdAt: '2026-12-01', updatedAt: '2026-12-05', createdBy: 'U-ME', updatedBy: 'cli', source: 'agent' },
    report_snapshots: { id: 'REPORT-1', kind: 'weekly', period: '2026-W50', createdAt: '2026-12-10', totalHours: 5.123456789, totalDays: 0.640432098625, hoursPerDay: 8, summary: '小结', markdown: '# 原文', entries: [{ worklogId: 'WL-gone', meetingId: 'MTG-gone', date: '2026-12-10', personId: 'TEMP-old', projectId: 'P-old', itemId: 'WI-gone', hours: 3, note: '对账', futureSnapshotField: { proof: '原样' } }], referenceIds: { projectIds: ['P-old'], personIds: ['TEMP-old'], itemIds: ['WI-gone'], more: ['任意原样'] }, referenceRemapWarning: false, reportKind: 'weekly', reportTitle: '可编辑的报告', reportProjectId: '', reportTags: ['报告', '日报', '报告'], reportContentHtml: '<p>用户 <strong>编辑</strong></p>', reportPinned: true, reportUpdatedAt: '2026-12-10', isFreeReport: true, reportCreatedBy: 'cli', reportUpdatedBy: 'human', reportSource: 'agent' },
  };
}

test('six relational entities store business columns, preserve ordered references and free report content', () => {
  const db = new DatabaseSync(':memory:');
  try {
    db.exec('PRAGMA foreign_keys=ON');
    relationalTables(db);
    const all = data();
    for (const name of names) upsertAncillary(db, name, all[name], 0);
    for (const name of names) {
      assert.equal(ancillaryTableState(db, name), 'relational');
      assert.deepEqual(readAncillary(db, name), [all[name]], name);
      assert.ok(!db.prepare(`PRAGMA table_info(${name})`).all().some((x) => x.name === 'payload'));
    }
    const reportColumns = db.prepare('PRAGMA table_info(report_snapshots)').all().map((x) => x.name);
    assert.ok(reportColumns.includes('entries_json'));
    assert.ok(reportColumns.includes('reference_ids_json'));
    assert.equal(db.prepare('select quick_capture_token from signals').get().quick_capture_token, 'retry-token-123');
    assert.deepEqual(db.prepare('select person_id from signal_mentions order by position').all().map((x) => x.person_id), all.signals.mentions);
    assert.equal(db.prepare('PRAGMA foreign_key_check').all().length, 0);
  } finally {
    db.close();
  }
});

test('project assignment preserves missing vs explicit empty vs explicit null; reports retain snapshots and source details', async () => {
  const { resolveReportProjectAssignment } = await import('../packages/core/src/reports.ts');
  const db = new DatabaseSync(':memory:');
  try {
    db.exec(ancillaryCreateDDL.report_snapshots);
    const base = data().report_snapshots;
    const missing = { ...base, id: 'R-missing' };
    delete missing.reportProjectId;
    const cleared = { ...base, id: 'R-cleared', reportProjectId: '' };
    const nullExplicit = { ...base, id: 'R-null', reportProjectId: null };
    const inputs = [missing, cleared, nullExplicit];
    inputs.forEach((r, i) => upsertAncillary(db, 'report_snapshots', r, i));
    const result = readAncillary(db, 'report_snapshots');
    assert.equal(Object.hasOwn(result[0], 'reportProjectId'), false);
    assert.equal(resolveReportProjectAssignment(result[0]).sourceProjectId, 'P-old');
    assert.equal(result[1].reportProjectId, '');
    assert.equal(resolveReportProjectAssignment(result[1]).projectAssignment, 'explicit');
    assert.equal(Object.hasOwn(result[2], 'reportProjectId'), false);
    assert.equal(resolveReportProjectAssignment(result[2]).sourceProjectId, 'P-old');
    result.forEach((r, i) => {
      assert.deepEqual(r.entries, inputs[i].entries);
      assert.deepEqual(r.referenceIds, inputs[i].referenceIds);
      assert.equal(r.reportContentHtml, base.reportContentHtml);
    });
  } finally {
    db.close();
  }
});

test('unknown fields, mismatched IDs and legacy payload tables are rejected cleanly', () => {
  const db = new DatabaseSync(':memory:');
  try {
    relationalTables(db);
    const all = data();
    assert.throws(() => upsertAncillary(db, 'notes', { ...all.notes, external: 'do-not-drop' }, 0));
    assert.throws(() => upsertAncillary(db, 'risks', all.risks, 0, { rowId: 'OTHER' }));
    assert.equal(readAncillary(db, 'notes').length, 0);
  } finally {
    db.close();
  }

  const legacy = new DatabaseSync(':memory:');
  try {
    for (const name of names) legacy.exec(`CREATE TABLE ${name}(id TEXT PRIMARY KEY,sort_order INTEGER NOT NULL,payload TEXT NOT NULL)`);
    for (const name of names) {
      assert.equal(ancillaryTableState(legacy, name), 'legacy');
      assert.throws(() => readAncillary(legacy, name), /payload/);
    }
  } finally {
    legacy.close();
  }
});

test('row update and delete affect only owning relation; failed tag insert rolls all changes back', () => {
  const db = new DatabaseSync(':memory:');
  try {
    db.exec('PRAGMA foreign_keys=ON');
    relationalTables(db);
    const all = data();
    upsertAncillary(db, 'notes', all.notes, 2);
    upsertAncillary(db, 'signals', all.signals, 3);
    db.exec("CREATE TABLE audit(name TEXT);CREATE TRIGGER note_tags_update AFTER UPDATE ON note_tags BEGIN INSERT INTO audit VALUES('update'); END;CREATE TRIGGER note_tags_delete AFTER DELETE ON note_tags BEGIN INSERT INTO audit VALUES('delete'); END");
    upsertAncillary(db, 'notes', { ...all.notes, title: '标题更新' }, 4);
    assert.equal(db.prepare('select count(*) n from audit').get().n, 0);
    assert.equal(db.prepare('select sort_order from notes').get().sort_order, 2);
    db.exec("CREATE TRIGGER reject_tag BEFORE INSERT ON note_tags WHEN NEW.tag='forbidden' BEGIN SELECT RAISE(ABORT,'forbidden'); END");
    assert.throws(() => upsertAncillary(db, 'notes', { ...all.notes, title: '不得保留', tags: ['forbidden'] }, 2), /forbidden/);
    assert.equal(db.isTransaction, false);
    assert.equal(readAncillary(db, 'notes')[0].title, '标题更新');
    assert.deepEqual(readAncillary(db, 'notes')[0].tags, all.notes.tags);
    deleteAncillary(db, 'notes', 'NOTE-1');
    assert.equal(readAncillary(db, 'notes').length, 0);
    assert.deepEqual(readAncillary(db, 'signals'), [all.signals]);
    assert.equal(db.prepare('pragma foreign_key_check').all().length, 0);
  } finally {
    db.close();
  }
});
