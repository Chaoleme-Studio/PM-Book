'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { openDatabase, writeWorkspaceToDb, readWorkspaceFromDb } = require('../build/dist-electron/db.js');
const { isMeetingCandidateUnresolved, meetingBelongsToProject } = require('../packages/core/src/meetingItemLinks.ts');
const { todayLocalStr } = require('../packages/core/src/week.ts');

test('SQLite meeting candidates have identical CLI and desktop unresolved semantics', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pmbook-meeting-cli-'));
  const dbPath = path.join(dir, 'workspace.db');
  const today = todayLocalStr();
  const task = (id, status, recurrence) => ({ id, type: '任务', title: id, status, ...(recurrence ? { recurrence } : {}) });
  const recurrent = (until) => ({ frequency: 'weekly', startDate: '1999-01-01', until });
  const workItems = [
    task('WI-ACTIVE', '进行中'), task('WI-DONE', '已完成'), task('WI-TERMINATED', '已终止'),
    task('WI-EXPIRED', '进行中', recurrent('2000-01-01')),
    task('WI-TODAY', '进行中', recurrent(today)), task('WI-FUTURE', '进行中', recurrent('9999-12-31')),
  ];
  const candidate = (id, targetItemId, confirmed, deletedTargetItemTitle) => ({ id, ownerId: 'U-ME', text: id, targetItemId,
    confirmed, mode: 'new', ...(deletedTargetItemTitle ? { deletedTargetItemTitle } : {}) });
  const cases = [
    ['deleted', candidate('C1', '', false, '已删除事项'), 0],
    ['missing', candidate('C2', 'WI-MISSING', true), 1],
    ['waiting', candidate('C3', '', false), 1],
    ['active', candidate('C4', 'WI-ACTIVE', true), 1],
    ['done', candidate('C5', 'WI-DONE', true), 0],
    ['terminated', candidate('C6', 'WI-TERMINATED', true), 0],
    ['expired', candidate('C7', 'WI-EXPIRED', true), 0],
    ['today', candidate('C8', 'WI-TODAY', true), 1],
    ['future', candidate('C9', 'WI-FUTURE', true), 1],
  ];
  const meetings = cases.map(([name, entry]) => ({ id: `M-${name}`, title: name, date: today,
    projectId: '', relatedProjectIds: [], location: '', attendees: [], mediaFiles: [], transcriptSnippet: '', notesHtml: [], candidates: [entry] }));
  meetings[0].projectId = 'P-PRIMARY';
  meetings[0].relatedProjectIds = ['P-RELATED'];
  let db;
  try {
    db = openDatabase(dbPath);
    writeWorkspaceToDb(db, { workspaceUid: 'meeting-unresolved-cli', projects: [], people: [], signals: [], files: [], contracts: [],
      worklogs: [], reportSnapshots: [], notifications: [], milestones: [], risks: [], notes: [], workItems, meetings });
    const persisted = readWorkspaceFromDb(db);
    const items = new Map(persisted.workItems.map((item) => [item.id, item]));
    const expected = new Map(persisted.meetings.map((meeting) => [meeting.id,
      meeting.candidates.filter((entry) => isMeetingCandidateUnresolved(entry, items.get(entry.targetItemId), today)).length]));
    db.close(); db = null;
    const env = { ...process.env, HOME: dir, USERPROFILE: dir, APPDATA: dir, LOCALAPPDATA: dir, XDG_CONFIG_HOME: dir,
      XDG_CACHE_HOME: dir, TMPDIR: dir, PMBOOK_HOME: '', PMBOOK_DATA: '', PMBOOK_DB: '' };
    const query = (...args) => {
      const cli = spawnSync(process.execPath, [path.resolve('scripts/pmbook-cli.mjs'), 'meetings', 'list', '--data', dbPath, '--json', ...args],
        { env, encoding: 'utf8', timeout: 30000 });
      assert.equal(cli.status, 0, cli.stderr);
      return JSON.parse(cli.stdout);
    };
    const rows = query();
    for (const [name, , expectedCount] of cases) {
      const id = `M-${name}`;
      const actual = rows.find((row) => row.id === id);
      assert.ok(actual, id);
      assert.equal(expected.get(id), expectedCount, `${id}: shared desktop rule`);
      assert.equal(actual.unresolvedCount, expectedCount, `${id}: CLI`);
    }
    const linkedIds = persisted.meetings.filter((meeting) => meetingBelongsToProject(meeting, 'P-RELATED')).map((meeting) => meeting.id);
    assert.deepEqual(linkedIds, ['M-deleted']);
    assert.deepEqual(query('--project', 'P-RELATED').map((meeting) => meeting.id), linkedIds);
    assert.deepEqual(query('--project', 'P-PRIMARY').map((meeting) => meeting.id), linkedIds);
    assert.deepEqual(query('--project', 'P-OTHER'), []);
  } finally {
    db?.close();
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 });
  }
});
