const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { DatabaseSync } = require('node:sqlite');

test('CLI recurring tasks retain period identity, pinning, worklogs and ordinary task behavior', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pmbook-recurring-cli-'));
  const home = path.join(dir, 'home');
  fs.mkdirSync(home, { recursive: true });
  const database = path.join(dir, 'data', 'pmbook.db');
  const env = { ...process.env, HOME: home, USERPROFILE: home, APPDATA: path.join(home, 'AppData'),
    XDG_CONFIG_HOME: path.join(home, 'config'), XDG_DATA_HOME: path.join(home, 'data'), TMPDIR: dir,
    PMBOOK_HOME: path.join(home, '.pmbook'), PMBOOK_DATA: '', PMBOOK_DB: '', NODE_NO_WARNINGS: '1' };
  const run = (...args) => spawnSync(process.execPath, ['scripts/pmbook-cli.mjs', ...args, '--data', database, '--json'],
    { cwd: process.cwd(), env, encoding: 'utf8' });
  const ok = (...args) => {
    const result = run(...args);
    assert.equal(result.status, 0, result.stderr);
    return JSON.parse(result.stdout);
  };
  const fail = (...args) => {
    const result = run(...args);
    assert.notEqual(result.status, 0, result.stdout);
    return result.stderr;
  };
  const read = (table, id) => {
    const db = new DatabaseSync(database, { readOnly: true });
    try {
      if (table === 'worklogs') return require('../packages/sqlite/src/worklogs.cjs').readWorklogs(db).find((row) => row.id === id);
      if (table === 'work_items') return require('../packages/sqlite/src/work-items.cjs').readWorkItems(db).find((row) => row.id === id);
      throw new Error(`Unsupported table: ${table}`);
    }
    finally { db.close(); }
  };
  try {
    const parent = ok('items', 'create', '--title', '专项需求', '--type', '需求').item;
    const ordinary = ok('items', 'create', '--title', '一次性工作', '--parent', parent.id).item;
    const task = ok('items', 'create', '--title', '每月底分析', '--frequency', 'monthly', '--start', '2028-01-31',
      '--until', '2028-12-31', '--calendar', 'true', '--parent', parent.id).item;
    assert.notEqual(task.pinned, true, '周期任务集中在折叠组，不再默认置顶');
    assert.equal(task.parentId, parent.id);
    assert.deepEqual(task.recurrence, { frequency: 'monthly', startDate: '2028-01-31', until: '2028-12-31', showOnCalendar: true });
    assert.equal(task.startDate, undefined);
    assert.equal(ordinary.recurrence, undefined);
    assert.equal(ok('search', '每月底分析').results.workItems[0].status, '周期任务');
    assert.match(fail('items', 'update', '--id', ordinary.id, '--frequency', 'weekly'), /不能.*转换/);
    assert.match(fail('items', 'create', '--title', '错误频率', '--frequency', 'daily', '--start', '2028-01-31'), /weekly/);
    assert.match(fail('items', 'status', '--id', task.id, '--status', '已完成'), /周期任务/);
    assert.match(fail('items', 'convert', '--id', task.id, '--to', '需求'), /周期任务/);
    assert.match(fail('worklogs', 'add', '--item', 'WI-MISSING', '--note', '不存在事项'), /不存在|已有/);
    assert.match(fail('worklogs', 'add', '--item', task.id, '--note', '缺期次'), /occurrence/);
    assert.match(fail('worklogs', 'add', '--item', task.id, '--note', '错误日期', '--occurrence', '2028-02-28'), /期次无效/);
    const log = ok('worklogs', 'add', '--item', task.id, '--note', '本期分析', '--occurrence', '2028-02-29', '--date', '2028-03-01', '--hours', '2').worklog;
    assert.equal(log.recurringOccurrenceDate, '2028-02-29');
    assert.equal(read('work_items', task.id).activities.find((entry) => entry.worklogId === log.id).recurringOccurrenceDate, '2028-02-29');
    ok('items', 'complete', '--id', task.id, '--occurrence', '2028-02-29', '--completed-at', '2028-03-01', '--note', '首次');
    ok('items', 'complete', '--id', task.id, '--occurrence', '2028-02-29', '--completed-at', '2028-03-02T10:45:00+08:00', '--note', '修订');
    assert.deepEqual(read('work_items', task.id).recurringCompletions, [{ id: 'RC-2028-02-29', occurrenceDate: '2028-02-29', completedAt: '2028-03-02T10:45:00+08:00', note: '修订' }]);
    ok('items', 'update', '--id', task.id, '--frequency', 'weekly', '--start', '2028-03-03', '--until', '2028-12-31', '--pinned', 'false');
    assert.equal(read('work_items', task.id).pinned, false);
    assert.equal(read('work_items', task.id).recurringCompletions.length, 1);
    const oldLog = ok('worklogs', 'add', '--item', task.id, '--note', '旧期补录', '--occurrence', '2028-02-29', '--date', '2028-04-01', '--hours', '1').worklog;
    assert.equal(oldLog.recurringOccurrenceDate, '2028-02-29');
    ok('worklogs', 'update', '--id', log.id, '--item', ordinary.id);
    assert.equal(read('worklogs', log.id).recurringOccurrenceDate, undefined);
    const meeting = ok('meetings', 'create', '--title', '月度例会', '--date', '2028-03-01', '--frequency', 'monthly').meeting;
    ok('worklogs', 'update', '--id', log.id, '--meeting', meeting.id, '--occurrence', '2028-03-01');
    assert.equal(read('worklogs', log.id).meetingOccurrenceDate, '2028-03-01');
    assert.equal(read('worklogs', log.id).recurringOccurrenceDate, undefined);
    ok('worklogs', 'update', '--id', log.id, '--item', task.id, '--occurrence', '2028-03-10');
    assert.equal(read('worklogs', log.id).recurringOccurrenceDate, '2028-03-10');
    assert.equal(read('worklogs', log.id).meetingOccurrenceDate, undefined);
    assert.equal(read('work_items', task.id).activities.find((entry) => entry.worklogId === log.id).recurringOccurrenceDate, '2028-03-10');
    assert.equal(ok('worklogs', 'list').reduce((sum, entry) => sum + (entry.hours || 0), 0), 3);
    assert.ok(!ok('items', 'stale', '--days', '0').some((item) => item.id === task.id));
    const editableDb = new DatabaseSync(database);
    const oldOrdinary = read('work_items', ordinary.id);
    oldOrdinary.lastMovedAt = '2020-01-01';
    oldOrdinary.nonWorklogMovedAt = '2020-01-01';
    const activityCount = oldOrdinary.activities.length;
    editableDb.exec('BEGIN IMMEDIATE');
    require('../packages/sqlite/src/work-items.cjs').upsertWorkItem(editableDb, oldOrdinary, 0);
    editableDb.exec('COMMIT');
    editableDb.close();
    ok('items', 'update', '--id', ordinary.id, '--pinned', 'true');
    assert.equal(read('work_items', ordinary.id).pinned, true);
    assert.equal(read('work_items', ordinary.id).lastMovedAt, '2020-01-01', '置顶不算工作推进');
    assert.equal(read('work_items', ordinary.id).activities.length, activityCount);
    ok('items', 'update', '--id', task.id, '--until', '2028-01-01');
    assert.equal(read('work_items', task.id).recurringCompletions.length, 1);
    assert.equal(ok('worklogs', 'list').length, 2);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
