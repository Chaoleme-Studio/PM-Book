const { test } = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { mergeWorkspacesThreeWay, openDatabase, readWorkspaceFromDb, saveWorkspaceSafe, writeWorkspaceToDb } = require('../build/dist-electron/db.js');

const cli = path.resolve('scripts/pmbook-cli.mjs');
const bareMeeting = (overrides = {}) => ({
  id: 'MTG-001', title: '周期会', projectId: 'P-001', relatedProjectIds: [], date: '2028-01-31 10:30',
  recurrence: { frequency: 'monthly' }, location: '', attendees: ['U-ME'], mediaFiles: [], notesHtml: [], transcriptSnippet: '', candidates: [], ...overrides,
});
const occurrence = (overrides = {}) => ({
  ...bareMeeting({ id: 'MTG-001@2028-02-29', date: '2028-02-29 10:30', seriesId: 'MTG-001', occurrenceDate: '2028-02-29', recurrence: undefined }), ...overrides,
});

test('monthly recurrence clamps the 31st and validates moved and cancelled exceptions', async () => {
  const { meetingOccurrences } = await import('../src/utils/meetingSchedule.ts');
  const series = bareMeeting({ recurrence: { frequency: 'monthly', exceptions: { '2028-02-29': '2028-03-02', '2028-03-31': null, '2028-02-28': '2028-03-05' } } });
  assert.deepEqual(meetingOccurrences(series, '2028-02-01', '2028-02-29'), []);
  assert.deepEqual(meetingOccurrences(series, '2028-03-01', '2028-03-31'), [{ key: '2028-02-29', date: '2028-03-02' }]);
  assert.deepEqual(meetingOccurrences(bareMeeting(), '2028-02-01', '2028-04-30').map((o) => o.date), ['2028-02-29', '2028-03-31', '2028-04-30']);
  assert.deepEqual(meetingOccurrences(bareMeeting({ date: '2027-01-31' }), '2027-02-01', '2027-02-28').map((o) => o.date), ['2027-02-28']);
  assert.deepEqual(meetingOccurrences(bareMeeting({ date: '2028-02-30' }), '2028-02-01', '2028-03-31'), []);
});

test('concurrent occurrences merge notes and remap a colliding series and its references', async () => {
  const base = { meetings: [bareMeeting()], worklogs: [] };
  const left = { meetings: [bareMeeting(), occurrence({ notesHtml: ['甲方纪要'] })], worklogs: [] };
  const right = { meetings: [bareMeeting(), occurrence({ notesHtml: ['乙方纪要'] })], worklogs: [] };
  const merged = mergeWorkspacesThreeWay(base, left, right);
  assert.equal(merged.meetings.filter((m) => m.seriesId === 'MTG-001').length, 1);
  assert.deepEqual(new Set(merged.meetings.find((m) => m.seriesId)?.notesHtml), new Set(['甲方纪要', '乙方纪要']));

  const conflicts = [];
  const editsA = { meetings: [bareMeeting({ recurrence: { frequency: 'monthly', exceptions: { '2028-02-29': '2028-03-02' } } })] };
  const editsB = { meetings: [bareMeeting({ recurrence: { frequency: 'monthly', exceptions: { '2028-03-31': '2028-04-01' } } })] };
  const separate = mergeWorkspacesThreeWay(base, editsA, editsB, undefined, conflicts);
  assert.deepEqual(separate.meetings[0].recurrence.exceptions, { '2028-02-29': '2028-03-02', '2028-03-31': '2028-04-01' });
  assert.deepEqual(conflicts, []);
  const sameDayConflicts = [];
  const sameDay = { meetings: [bareMeeting({ recurrence: { frequency: 'monthly', exceptions: { '2028-02-29': '2028-03-03' } } })] };
  mergeWorkspacesThreeWay(base, editsA, sameDay, undefined, sameDayConflicts);
  assert.ok(sameDayConflicts.some((conflict) => conflict.field === '2028-02-29'));

  const next = { meetings: [bareMeeting({ title: '桌面系列' }), occurrence({ notesHtml: ['桌面场次'] })], worklogs: [{ id: 'WL-001', meetingId: 'MTG-001@2028-02-29', meetingOccurrenceDate: '2028-02-29' }] };
  const current = { meetings: [bareMeeting({ title: '并发系列' })], worklogs: [] };
  const remaps = {};
  const both = mergeWorkspacesThreeWay({ meetings: [], worklogs: [] }, next, current, () => 'MTG-002', [], remaps);
  assert.equal(remaps.meetings['MTG-001'], 'MTG-002');
  assert.equal(remaps.meetings['MTG-001@2028-02-29'], 'MTG-002@2028-02-29');
  assert.equal(both.meetings.find((m) => m.title === '桌面场次')?.seriesId, undefined); // content is in notes, not title
  const child = both.meetings.find((m) => m.id === 'MTG-002@2028-02-29');
  assert.equal(child.seriesId, 'MTG-002');
  assert.equal(both.worklogs[0].meetingId, child.id);

  const { rebaseInFlightAfterMerge } = await import('../src/utils/rebaseInFlight.ts');
  const sent = { meetings: [bareMeeting({ title: '桌面系列' })], worklogs: [], idSequences: {} };
  const live = { ...structuredClone(sent), meetings: [sent.meetings[0], occurrence()], worklogs: [{ id: 'WL-001', meetingId: 'MTG-001@2028-02-29', itemId: '', projectId: 'P-001' }] };
  const rebased = rebaseInFlightAfterMerge(sent, live, { meetings: { 'MTG-001': 'MTG-002' } }, { meetings: [bareMeeting({ id: 'MTG-002' })], worklogs: [], idSequences: {} });
  const liveChild = rebased.rebasedLive.meetings.find((m) => m.seriesId);
  assert.equal(liveChild.id, 'MTG-002@2028-02-29');
  assert.equal(liveChild.seriesId, 'MTG-002');
  assert.equal(rebased.rebasedLive.worklogs[0].meetingId, liveChild.id);
  assert.equal(rebased.uiIdRemaps.meetings['MTG-001@2028-02-29'], liveChild.id);
});

test('workspace merge remaps colliding candidate and media IDs, preserving linked todos and in-flight edits', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pmbook-occurrence-merge-'));
  const db = openDatabase(path.join(dir, 'db.sqlite'));
  try {
    writeWorkspaceToDb(db, { meetings: [bareMeeting()], worklogs: [], mentionTodos: [], projects: [], people: [], workItems: [] });
    const base = readWorkspaceFromDb(db);
    const addContent = (snapshot, label, todoId) => {
      const instance = occurrence({ candidates: [{ id: 'C-1', text: label, ownerId: 'U-ME', targetItemId: '', mode: 'new', confirmed: false }],
        mediaFiles: [{ id: 'MED-1', name: `${label}.mp3`, kind: 'audio', path: `/tmp/${label}.mp3` }] });
      snapshot.meetings.push(instance);
      snapshot.mentionTodos.push({ id: todoId, personId: 'U-ME', projectId: 'P-001', sourceKind: 'meeting', sourceRefId: 'cand:C-1', meetingId: instance.id, text: label, status: 'pending', createdAt: '2028-02-29' });
    };
    const current = structuredClone(base); addContent(current, '当前候选', 'MTD-1');
    saveWorkspaceSafe(db, current, { baseRevision: base.revision, baseSnapshot: base });
    const desktop = structuredClone(base); addContent(desktop, '桌面候选', 'MTD-2');
    const result = saveWorkspaceSafe(db, desktop, { baseRevision: base.revision, baseSnapshot: base });
    const merged = readWorkspaceFromDb(db);
    const instance = merged.meetings.find((meeting) => meeting.seriesId);
    assert.equal(instance.candidates.length, 2);
    assert.equal(new Set(instance.candidates.map((candidate) => candidate.id)).size, 2);
    assert.equal(new Set(instance.mediaFiles.map((media) => media.id)).size, 2);
    for (const todo of merged.mentionTodos) {
      const candidate = instance.candidates.find((entry) => todo.sourceRefId === `cand:${entry.id}`);
      assert.equal(candidate.text, todo.text);
    }
    assert.equal(result.idRemaps.meetingCandidates[`${instance.id}|C-1`], 'C-1-D1');
    assert.equal(result.idRemaps.meetingMedia[`${instance.id}|MED-1`], 'MED-1-D1');
    const { rebaseInFlightAfterMerge } = await import('../src/utils/rebaseInFlight.ts');
    const inFlight = structuredClone(desktop);
    inFlight.meetings.find((meeting) => meeting.seriesId).notesHtml.push('保存期间编辑');
    const rebased = rebaseInFlightAfterMerge(desktop, inFlight, result.idRemaps, result.data, base);
    const rebasedMeeting = rebased.rebasedLive.meetings.find((meeting) => meeting.seriesId);
    assert.equal(rebasedMeeting.candidates[0].id, 'C-1-D1');
    assert.equal(rebasedMeeting.mediaFiles[0].id, 'MED-1-D1');
    assert.equal(rebased.rebasedLive.mentionTodos[0].sourceRefId, 'cand:C-1-D1');
    assert.deepEqual(rebasedMeeting.notesHtml, ['保存期间编辑']);
  } finally { db.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});

test('CLI validates targets and series occurrences while preserving historical unbound worklogs', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pmbook-calendar-cli-'));
  const env = { ...process.env, HOME: dir, USERPROFILE: dir, PMBOOK_HOME: path.join(dir, 'pmbook-home'), APPDATA: path.join(dir, 'appdata'), XDG_CONFIG_HOME: path.join(dir, 'xdg') };
  delete env.PMBOOK_DATA; delete env.PMBOOK_DB;
  const dbPath = path.join(dir, 'db.sqlite');
  const run = (...args) => JSON.parse(execFileSync(process.execPath, [cli, ...args, '--data', dbPath, '--json'], { env, encoding: 'utf8' }));
  const fail = (...args) => spawnSync(process.execPath, [cli, ...args, '--data', dbPath, '--json'], { env, encoding: 'utf8' });
  try {
    const project = run('projects', 'create', '--name', '隔离项目').project;
    const other = run('projects', 'create', '--name', '其他项目').project;
    const item = run('items', 'create', '--project', project.id, '--title', '需求事项').item;
    const meeting = run('meetings', 'create', '--project', project.id, '--title', '月会', '--date', '2028-01-31', '--frequency', 'monthly').meeting;
    assert.equal(meeting.date, '2028-01-31', '未指定时间不得填入当前时分');
    const timed = run('meetings', 'create', '--title', '指定时间会议', '--date', '2028-01-31', '--time', '09:45').meeting;
    assert.equal(timed.date, '2028-01-31 09:45');
    assert.equal(run('meetings', 'update', '--id', timed.id, '--date', '2028-02-01').meeting.date, '2028-02-01 09:45');
    assert.equal(run('meetings', 'update', '--id', timed.id, '--time', '23:59').meeting.date, '2028-02-01 23:59');
    assert.equal(run('meetings', 'update', '--id', timed.id, '--time', 'none').meeting.date, '2028-02-01');
    for (const value of ['24:00', '9:45', '12:60', 'abc']) {
      assert.notEqual(fail('meetings', 'create', '--title', '无效会议时间', '--time', value).status, 0);
      assert.notEqual(fail('meetings', 'update', '--id', timed.id, '--time', value).status, 0);
    }
    assert.deepEqual(meeting.notesHtml, []);
    assert.notEqual(fail('worklogs', 'add', '--note', '无对象').status, 0);
    assert.notEqual(fail('worklogs', 'add', '--meeting', meeting.id, '--note', '缺场次').status, 0);
    assert.notEqual(fail('worklogs', 'add', '--meeting', meeting.id, '--occurrence', '2028-02-28', '--note', '无效场次').status, 0);
    assert.notEqual(fail('worklogs', 'add', '--meeting', meeting.id, '--occurrence', '2028-02-29', '--project', other.id, '--note', '错误项目').status, 0);
    assert.notEqual(fail('worklogs', 'add', '--item', item.id, '--hours', '0', '--note', '无效工时').status, 0);
    const actual = run('worklogs', 'add', '--meeting', meeting.id, '--occurrence', '2028-02-29', '--date', '2099-01-01', '--hours', '2', '--entry-type', 'actual', '--note', '未来实际会议').worklog;
    assert.equal(actual.meetingActualDate, '2028-02-29');
    run('worklogs', 'add', '--item', item.id, '--hours', '3', '--entry-type', 'planned', '--note', '计划任务');
    const summary = run('analytics', 'summary', '--range', 'all');
    assert.equal(summary.totalHours, 2);
    assert.equal(summary.plannedHours, 3);
    const child = run('meetings', 'update', '--id', meeting.id, '--occurrence', '2028-02-29', '--date', '2028-03-02', '--time', '10:20', '--note', '本次纪要').meeting;
    assert.equal(child.id, `${meeting.id}@2028-02-29`);
    assert.equal(child.date, '2028-03-02 10:20');
    assert.equal(run('worklogs', 'list').find((log) => log.id === actual.id).meetingActualDate, '2028-03-02');
    assert.equal(run('meetings', 'update', '--id', child.id, '--date', '2028-03-03').meeting.date, '2028-03-03 10:20');
    assert.equal(run('meetings', 'update', '--id', child.id, '--time', 'none').meeting.date, '2028-03-03');
    assert.equal(run('worklogs', 'list').find((log) => log.id === actual.id).meetingActualDate, '2028-03-03');
    const changed = run('worklogs', 'update', '--id', actual.id, '--item', item.id).worklog;
    assert.equal(changed.itemId, item.id);
    assert.equal(changed.meetingId, undefined);
    assert.equal(changed.meetingOccurrenceDate, undefined);
    assert.equal(changed.meetingActualDate, undefined);
    const readChild = run('meetings', 'list').find((m) => m.id === child.id);
    assert.equal(readChild.date, '2028-03-03');
    const db = openDatabase(dbPath);
    try {
      const ws = readWorkspaceFromDb(db);
      const historical = { id: 'WL-900', itemId: '', projectId: project.id, personId: 'U-ME', date: '2028-01-01', hours: 1, note: '历史未关联' };
      db.exec('BEGIN IMMEDIATE');
      try { require('../packages/sqlite/src/worklogs.cjs').upsertWorklog(db, historical, ws.worklogs.length); db.exec('COMMIT'); }
      catch (error) { db.exec('ROLLBACK'); throw error; }
    } finally { db.close(); }
    assert.equal(run('worklogs', 'update', '--id', 'WL-900', '--note', '历史记录可编辑').worklog.note, '历史记录可编辑');
    assert.equal(run('analytics', 'summary', '--range', 'all').totalHours, 3);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
