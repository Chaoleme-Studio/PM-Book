'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { mergeWorkspacesThreeWay, openDatabase, readWorkspaceFromDb, saveWorkspaceSafe, writeWorkspaceToDb } = require('../build/dist-electron/db.js');
const activity = (id, text = '发送材料') => ({ id, date: '2026-12-10', actor: '我', kind: 'progress', text });
const wrap = (activities) => ({ workItems: [{ id: 'WI-1', projectId: '', title: '任务', activities }] });
const merge = (base, desktop, cli) => {
  const conflicts = [];
  const data = mergeWorkspacesThreeWay(wrap(base), wrap(desktop), wrap(cli), undefined, conflicts);
  return { activities: data.workItems[0].activities, conflicts };
};

test('independent entries with identical text retain their distinct identities', () => {
  const first = activity('ACT-1'), second = activity('ACT-2');
  const result = merge([first, second], [activity('ACT-desktop', '桌面'), first, second], [activity('ACT-cli', 'CLI'), first, second]);
  assert.deepEqual(new Set(result.activities.map((entry) => entry.id)), new Set(['ACT-1', 'ACT-2', 'ACT-desktop', 'ACT-cli']));
  assert.deepEqual(result.conflicts, []);
  const concurrent = merge([], [activity('ACT-3')], [activity('ACT-4')]);
  assert.deepEqual(new Set(concurrent.activities.map((entry) => entry.id)), new Set(['ACT-3', 'ACT-4']));
});

test('edits and deletes are reconciled using the activity identity', () => {
  const first = activity('ACT-1'), second = activity('ACT-2');
  const edited = { ...second, attachmentFileIds: ['F-1'] };
  const result = merge([first, second], [first], [first, edited]);
  assert.deepEqual(new Set(result.activities.map((entry) => entry.id)), new Set(['ACT-1', 'ACT-2']));
  assert.deepEqual(result.activities.find((entry) => entry.id === 'ACT-2').attachmentFileIds, ['F-1']);
  assert.equal(result.conflicts.length, 1);
  const same = merge([first], [{ ...first, mentions: ['U-1'] }], [{ ...first, attachmentFileIds: ['F-1'] }]);
  assert.deepEqual(same.activities[0].mentions, ['U-1']);
  assert.deepEqual(same.activities[0].attachmentFileIds, ['F-1']);
});

test('anonymous and duplicate identities are rejected rather than guessed', () => {
  const first = activity('ACT-1');
  const invalid = { ...first }; delete invalid.id;
  assert.throws(() => merge([invalid], [{ ...invalid, text: '桌面' }], [{ ...invalid, text: 'CLI' }]), /缺少稳定身份/);
  assert.throws(() => merge([first, { ...first }], [first], [{ ...first, text: 'CLI' }]), /身份重复/);
});

test('concurrent real CLI and desktop writes keep both progress records and existing identical entries', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pmbook-activity-identity-'));
  const file = path.join(dir, 'workspace.db');
  let db;
  try {
    db = openDatabase(file);
    writeWorkspaceToDb(db, { workspaceUid: 'ws-activity', projects: [], people: [{ id: 'U-ME', name: '我', tags: [] }],
      workItems: [{ id: 'WI-1', projectId: '', type: '任务', title: '任务', status: '未开始', ownerId: 'U-ME', activities: [activity('ACT-1'), activity('ACT-2')] }],
      worklogs: [], signals: [], meetings: [], files: [], contracts: [], reportSnapshots: [], notifications: [], notes: [], milestones: [], risks: [] });
    const base = readWorkspaceFromDb(db), desktop = structuredClone(base);
    desktop.workItems[0].activities.unshift(activity('ACT-desktop', '桌面新增'));
    const env = { ...process.env, PMBOOK_HOME: path.join(dir, 'home'), PMBOOK_DATA: '', PMBOOK_DB: '', NODE_NO_WARNINGS: '1' };
    const cli = spawnSync(process.execPath, [path.resolve('scripts/pmbook-cli.mjs'), 'items', 'progress', '--id', 'WI-1', '--text', 'CLI新增', '--data', file, '--json'], { env, encoding: 'utf8' });
    assert.equal(cli.status, 0, cli.stderr);
    const saved = saveWorkspaceSafe(db, desktop, { baseRevision: base.revision, baseSnapshot: base, expectedWorkspaceUid: base.workspaceUid });
    assert.equal(saved.merged, true);
    const activities = readWorkspaceFromDb(db).workItems[0].activities;
    assert.equal(activities.length, 4);
    assert.equal(new Set(activities.map((entry) => entry.id)).size, 4);
    assert.ok(activities.some((entry) => entry.text === '桌面新增'));
    assert.ok(activities.some((entry) => entry.text === 'CLI新增'));
  } finally {
    db?.close();
    assert.equal(path.dirname(dir), path.resolve(os.tmpdir()));
    assert.ok(path.basename(dir).startsWith('pmbook-activity-identity-'));
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
