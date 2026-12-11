'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { openDatabase, readWorkspaceFromDb, writeWorkspaceToDb, saveWorkspaceSafe } = require('../build/dist-electron/db.js');

test('note links follow meeting and item ID remaps during an in-flight save', async () => {
  const { rebaseInFlightAfterMerge } = await import('../src/utils/rebaseInFlight.ts');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pmbook-note-id-remap-'));
  const file = path.join(dir, 'workspace.db');
  const desktopDb = openDatabase(file), externalDb = openDatabase(file);
  try {
    writeWorkspaceToDb(desktopDb, { workspaceUid: 'note-id-remap', projects: [], people: [], workItems: [], meetings: [],
      signals: [], files: [], contracts: [], worklogs: [], reportSnapshots: [], notifications: [], milestones: [], risks: [], notes: [
        { id: 'NOTE-1', title: '首个关联', projectId: '', contentHtml: '正文一', pinned: false, createdAt: '2026', updatedAt: '2026', tags: [] },
        { id: 'NOTE-2', title: '后建关联', projectId: '', contentHtml: '正文二', pinned: false, createdAt: '2026', updatedAt: '2026', tags: [] },
        { id: 'NOTE-4', title: '历史失联引用', projectId: '', contentHtml: '原始正文', pinned: false, createdAt: '2026', updatedAt: '2026', tags: [] },
        { id: 'NOTE-5', title: '首轮历史失联引用', projectId: '', contentHtml: '正文五', pinned: false, createdAt: '2026', updatedAt: '2026', tags: [] },
      ] });
    // Simulate historical dangling references already present before current
    // write-time validation; new links still go through the repository.
    const historicItem = desktopDb.prepare('INSERT INTO note_items(note_id, position, item_id) VALUES (?, 0, ?)');
    const historicMeeting = desktopDb.prepare('INSERT INTO note_meetings(note_id, position, meeting_id) VALUES (?, 0, ?)');
    for (const id of ['NOTE-4', 'NOTE-5']) {
      historicItem.run(id, 'WI-001');
      historicMeeting.run(id, 'MTG-001');
    }
    const base = readWorkspaceFromDb(desktopDb);
    const external = structuredClone(base);
    external.workItems.push({ id: 'WI-001', title: '外部任务', type: '任务' });
    external.meetings.push({ id: 'MTG-001', title: '外部会议' });
    saveWorkspaceSafe(externalDb, external, { baseRevision: base.revision, baseSnapshot: base, expectedWorkspaceUid: base.workspaceUid });
    const sent = structuredClone(base);
    sent.workItems.push({ id: 'WI-001', title: '桌面任务 A', type: '任务' });
    sent.meetings.push({ id: 'MTG-001', title: '桌面会议 A' });
    sent.workItems.push({ id: 'WI-extra', title: '普通桌面任务', type: '任务' });
    sent.meetings.push({ id: 'MTG-extra', title: '普通桌面会议' });
    sent.notes.find((note) => note.id === 'NOTE-5').linkedItemIds.push('WI-extra');
    sent.notes.find((note) => note.id === 'NOTE-5').linkedMeetingIds.push('MTG-extra');
    const live = structuredClone(sent);
    live.workItems.push({ id: 'WI-002', title: '桌面任务 B', type: '任务' });
    live.meetings.push({ id: 'MTG-002', title: '桌面会议 B' });
    live.notes[0].linkedItemIds = ['WI-001'];
    live.notes[0].linkedMeetingIds = ['MTG-001'];
    live.notes[1].linkedItemIds = ['WI-002'];
    live.notes[1].linkedMeetingIds = ['MTG-002'];
    const oldLink = live.notes.find((note) => note.id === 'NOTE-4');
    oldLink.contentHtml = '在途更改正文';
    oldLink.linkedItemIds.push('WI-002');
    oldLink.linkedMeetingIds.push('MTG-002');
    live.notes.push({ id: 'NOTE-3', title: '在途新建笔记', projectId: '', contentHtml: '新笔记正文', pinned: false,
      createdAt: '2026', updatedAt: '2026', tags: [], linkedItemIds: ['WI-001', 'WI-002'], linkedMeetingIds: ['MTG-001', 'MTG-002'] });
    const ordinary = rebaseInFlightAfterMerge(sent, live, {}, {}, base);
    assert.equal(ordinary.liveChanged, false);
    assert.deepEqual(ordinary.rebasedLive.notes[1].linkedItemIds, ['WI-002']);
    assert.deepEqual(ordinary.rebasedLive.notes[1].linkedMeetingIds, ['MTG-002']);
    const first = saveWorkspaceSafe(desktopDb, sent, { baseRevision: base.revision, baseSnapshot: base, expectedWorkspaceUid: base.workspaceUid });
    assert.ok(first.merged);
    assert.equal(first.idRemaps.workItems['WI-001'], 'WI-002');
    assert.equal(first.idRemaps.meetings['MTG-001'], 'MTG-002');
    assert.deepEqual(first.data.notes.find((note) => note.id === 'NOTE-5').linkedItemIds, ['WI-001', 'WI-extra']);
    assert.deepEqual(first.data.notes.find((note) => note.id === 'NOTE-5').linkedMeetingIds, ['MTG-001', 'MTG-extra']);
    const rebased = rebaseInFlightAfterMerge(sent, live, first.idRemaps, first.data, base);
    saveWorkspaceSafe(desktopDb, rebased.rebasedLive, { baseRevision: base.revision, baseSnapshot: rebased.rebasedSent, expectedWorkspaceUid: base.workspaceUid });
    const result = readWorkspaceFromDb(externalDb);
    const itemA = result.workItems.find((item) => item.title === '桌面任务 A');
    const itemB = result.workItems.find((item) => item.title === '桌面任务 B');
    const meetingA = result.meetings.find((meeting) => meeting.title === '桌面会议 A');
    const meetingB = result.meetings.find((meeting) => meeting.title === '桌面会议 B');
    assert.ok(itemA && itemB && meetingA && meetingB);
    assert.deepEqual(result.notes.find((note) => note.id === 'NOTE-1').linkedItemIds, [itemA.id]);
    assert.deepEqual(result.notes.find((note) => note.id === 'NOTE-1').linkedMeetingIds, [meetingA.id]);
    assert.deepEqual(result.notes.find((note) => note.id === 'NOTE-2').linkedItemIds, [itemB.id]);
    assert.deepEqual(result.notes.find((note) => note.id === 'NOTE-2').linkedMeetingIds, [meetingB.id]);
    const thirdNote = result.notes.find((note) => note.id === 'NOTE-3');
    assert.equal(thirdNote.contentHtml, '新笔记正文');
    assert.deepEqual(thirdNote.linkedItemIds, [itemA.id, itemB.id]);
    assert.deepEqual(thirdNote.linkedMeetingIds, [meetingA.id, meetingB.id]);
    const historical = result.notes.find((note) => note.id === 'NOTE-4');
    assert.equal(historical.contentHtml, '在途更改正文');
    assert.deepEqual(historical.linkedItemIds, ['WI-001', itemB.id]);
    assert.deepEqual(historical.linkedMeetingIds, ['MTG-001', meetingB.id]);
  } finally { externalDb.close(); desktopDb.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});
