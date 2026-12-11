'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { openDatabase, readWorkspaceFromDb, writeWorkspaceToDb, upsertNoteAtomic, saveWorkspaceSafe } = require('../build/dist-electron/db.js');

test('concurrent target deletion and stale note link merge cannot leave dangling note links', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pmbook-note-link-concurrency-'));
  const file = path.join(dir, 'workspace.db');
  const left = openDatabase(file); const right = openDatabase(file);
  try {
    writeWorkspaceToDb(left, {
      workspaceUid: 'note-link-concurrency', projects: [], people: [], signals: [], files: [], contracts: [], worklogs: [],
      reportSnapshots: [], notifications: [], milestones: [], risks: [], workItems: [{ id: 'WI-1', type: '任务', title: '被删除任务' }, { id: 'WI-2', type: '任务', title: '保留任务' }],
      meetings: [{ id: 'MTG-1', title: '被删除会议' }, { id: 'MTG-2', title: '保留会议' }],
      notes: [{ id: 'NOTE-1', title: '笔记', projectId: '', pinned: false, createdAt: '2026-12-10', updatedAt: '2026-12-10', contentHtml: '<p>正文不丢</p>', tags: [], linkedMeetingIds: ['MTG-2'], linkedItemIds: ['WI-2'] }],
    });
    const base = readWorkspaceFromDb(left);
    const desktop = structuredClone(base);
    desktop.notes[0].contentHtml = '<p>本地新正文</p>';
    desktop.notes[0].linkedMeetingIds.push('MTG-1');
    desktop.notes[0].linkedItemIds.push('WI-1');
    const remoteBase = readWorkspaceFromDb(right);
    const deleted = structuredClone(remoteBase);
    deleted.workItems = deleted.workItems.filter((item) => item.id !== 'WI-1');
    deleted.meetings = deleted.meetings.filter((meeting) => meeting.id !== 'MTG-1');
    saveWorkspaceSafe(right, deleted, { baseRevision: remoteBase.revision, baseSnapshot: remoteBase, expectedWorkspaceUid: remoteBase.workspaceUid });
    assert.throws(() => upsertNoteAtomic(left, { expectedWorkspaceUid: base.workspaceUid, expectedRevision: base.revision, note: desktop.notes[0] }), /版本/);
    saveWorkspaceSafe(left, desktop, { baseRevision: base.revision, baseSnapshot: base, expectedWorkspaceUid: base.workspaceUid });
    const after = readWorkspaceFromDb(right);
    assert.equal(after.notes[0].contentHtml, '<p>本地新正文</p>');
    assert.deepEqual(after.notes[0].linkedMeetingIds, ['MTG-2']);
    assert.deepEqual(after.notes[0].linkedItemIds, ['WI-2']);
    assert.equal(right.prepare("SELECT COUNT(*) AS n FROM note_meetings WHERE meeting_id='MTG-1'").get().n, 0);
    assert.equal(right.prepare("SELECT COUNT(*) AS n FROM note_items WHERE item_id='WI-1'").get().n, 0);

    // Even a caller with the latest revision must not persist invented targets.
    // Both record-level and workspace saves share the same transactional rule.
    for (const [field, missing] of [['linkedMeetingIds', 'MTG-MISSING'], ['linkedItemIds', 'WI-MISSING']]) {
      const latest = readWorkspaceFromDb(left);
      const invalidNote = { ...latest.notes[0], [field]: [missing], contentHtml: '<p>不得提交</p>' };
      assert.throws(() => upsertNoteAtomic(left, {
        expectedWorkspaceUid: latest.workspaceUid, expectedRevision: latest.revision, note: invalidNote,
      }), /关联的.*不存在/);
      const invalidWorkspace = structuredClone(latest);
      invalidWorkspace.notes[0] = invalidNote;
      assert.throws(() => saveWorkspaceSafe(left, invalidWorkspace, {
        baseRevision: latest.revision, baseSnapshot: latest, expectedWorkspaceUid: latest.workspaceUid,
      }), /关联的.*不存在/);
      const unchanged = readWorkspaceFromDb(left);
      assert.equal(unchanged.revision, latest.revision, 'invalid references must roll back the entire save');
      assert.equal(unchanged.notes[0].contentHtml, '<p>本地新正文</p>');
    }
  } finally { right.close(); left.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});

test('deleting a linked meeting or item keeps the note and removes its links in the same transaction', () => {
  const db = openDatabase(':memory:');
  try {
    writeWorkspaceToDb(db, {
      workspaceUid: 'note-link-delete', projects: [], people: [], signals: [], files: [], contracts: [], worklogs: [],
      reportSnapshots: [], notifications: [], milestones: [], risks: [], workItems: [{ id: 'WI-1', type: '任务', title: '任务' }],
      meetings: [{ id: 'MTG-1', title: '会议' }],
      notes: [{ id: 'NOTE-1', title: '笔记', projectId: '', pinned: false, createdAt: '2026-12-10', updatedAt: '2026-12-10',
        contentHtml: '<p>保留正文</p>', tags: [], linkedMeetingIds: ['MTG-1'], linkedItemIds: ['WI-1'] }],
    });
    const { deleteMeeting } = require('../packages/sqlite/src/meetings.cjs');
    const { deleteWorkItem } = require('../packages/sqlite/src/work-items.cjs');
    db.exec('BEGIN IMMEDIATE');
    deleteMeeting(db, 'MTG-1');
    deleteWorkItem(db, 'WI-1');
    db.exec('COMMIT');
    const [note] = readWorkspaceFromDb(db).notes;
    assert.equal(note.contentHtml, '<p>保留正文</p>');
    assert.deepEqual(note.linkedMeetingIds, []);
    assert.deepEqual(note.linkedItemIds, []);
  } finally { db.close(); }
});
