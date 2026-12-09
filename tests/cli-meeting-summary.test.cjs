const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { openDatabase, readWorkspaceFromDb } = require('../build/dist-electron/db.js');

test('CLI persists meeting summaries and materializes the recorded recurrence occurrence', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pmbook-cli-meeting-summary-'));
  const dbPath = path.join(dir, 'workspace.db');
  const run = (...args) => {
    const result = spawnSync(process.execPath, [path.resolve('scripts/pmbook-cli.mjs'), ...args, '--data', dbPath, '--json'],
      { encoding: 'utf8', env: { ...process.env, PMBOOK_DATA: '', PMBOOK_DB: '' } });
    assert.equal(result.status, 0, result.stderr);
    return JSON.parse(result.stdout);
  };
  try {
    const meeting = run('meetings', 'create', '--title', '每周项目会', '--date', '2028-02-18', '--time', '10:00',
      '--frequency', 'weekly', '--summary', '请 @临时人员 确认资料').meeting;
    assert.match(meeting.summary, /请 @临时人员/);
    const updated = run('meetings', 'update', '--id', meeting.id, '--summary', '会前核对清单').meeting;
    assert.equal(updated.summary, '会前核对清单');
    const worklog = run('worklogs', 'add', '--meeting', meeting.id, '--occurrence', '2028-02-25', '--date', '2028-02-25', '--hours', '2', '--note', '参加例会').worklog;
    const db = openDatabase(dbPath);
    try {
      let data = readWorkspaceFromDb(db);
      let occurrence = data.meetings.find((entry) => entry.seriesId === meeting.id && entry.occurrenceDate === '2028-02-25');
      assert.ok(occurrence, '登记工时应生成对应会议场次');
      assert.equal(occurrence.summary, '会前核对清单');
      assert.equal(data.worklogs.find((entry) => entry.id === worklog.id).meetingOccurrenceDate, '2028-02-25');
      run('meetings', 'update', '--id', meeting.id, '--occurrence', '2028-02-25', '--date', '2028-02-26', '--summary', '变更后的单次摘要');
      data = readWorkspaceFromDb(db);
      occurrence = data.meetings.find((entry) => entry.seriesId === meeting.id && entry.occurrenceDate === '2028-02-25');
      assert.equal(occurrence.summary, '变更后的单次摘要');
      assert.equal(data.meetings.find((entry) => entry.id === meeting.id).summary, '会前核对清单');
      assert.equal(data.worklogs.find((entry) => entry.id === worklog.id).meetingActualDate, '2028-02-26');
    } finally { db.close(); }
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
