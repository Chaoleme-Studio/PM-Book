'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { DatabaseSync } = require('node:sqlite');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');
const { readAncillary, upsertAncillary } = require('../packages/sqlite/src/relational-ancillary.cjs');
const { openDatabase, readWorkspaceFromDb, writeWorkspaceToDb, mergeWorkspacesThreeWay } = require('../build/dist-electron/db.js');

const basicNote = (id = 'N-1') => ({ id, title: '同一份笔记', projectId: 'P-1', tags: ['资料'], contentHtml: '<p>正文图片引用</p>', pinned: false, createdAt: '2026-01-01', updatedAt: '2026-01-01' });
const hash = (file) => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
function cli(file, ...args) {
  const dir = path.dirname(file);
  return spawnSync(process.execPath, [path.resolve('scripts/pmbook-cli.mjs'), ...args, '--data', file, '--json'], {
    cwd: process.cwd(), encoding: 'utf8', timeout: 30000,
    env: { ...process.env, HOME: dir, USERPROFILE: dir, APPDATA: dir, LOCALAPPDATA: dir, XDG_CONFIG_HOME: dir, XDG_DATA_HOME: dir, XDG_CACHE_HOME: dir, TMPDIR: dir, PMBOOK_HOME: '', PMBOOK_DATA: '', PMBOOK_DB: '' },
  });
}
function ok(file, ...args) { const result = cli(file, ...args); assert.equal(result.status, 0, result.stderr); return JSON.parse(result.stdout); }

test('current schema preserves links and rejects missing link tables without changing the database', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'note-links-schema-'));
  const file = path.join(dir, 'workspace.db');
  let db;
  try {
    db = openDatabase(file);
    db.prepare('insert into meta(key,value) values(?,?)').run('initialized', '1');
    db.prepare('insert into meta(key,value) values(?,?)').run('workspace_uid', 'ws-existing');
    upsertAncillary(db, 'notes', basicNote(), 0);
    const { upsertMeeting } = require('../packages/sqlite/src/meetings.cjs');
    const { upsertWorkItem } = require('../packages/sqlite/src/work-items.cjs');
    db.exec('BEGIN IMMEDIATE');
    for (const [index, id] of ['M-1', 'M-2'].entries()) upsertMeeting(db, { id, title: id }, index);
    for (const [index, id] of ['WI-1', 'WI-2'].entries()) upsertWorkItem(db, { id, type: '任务', title: id }, index);
    db.exec('COMMIT');
    upsertAncillary(db, 'notes', { ...basicNote(), linkedMeetingIds: ['M-2', 'M-1'], linkedItemIds: ['WI-2', 'WI-1'] }, 0);
    assert.deepEqual(readAncillary(db, 'notes')[0].linkedMeetingIds, ['M-2', 'M-1']);
    assert.deepEqual(readAncillary(db, 'notes')[0].linkedItemIds, ['WI-2', 'WI-1']);
    assert.deepEqual(db.prepare('pragma foreign_key_check').all(), []);
    db.close(); db = null;
    db = new DatabaseSync(file);
    db.exec('DROP TABLE note_items');
    db.close(); db = null;
    const before = hash(file);
    db = new DatabaseSync(file, { readOnly: true });
    assert.throws(() => readAncillary(db, 'notes'), /笔记关联表不完整/);
    db.close(); db = null;
    assert.throws(() => openDatabase(file), /缺少 note_items/);
    assert.equal(hash(file), before, '缺表时不能自动重建或改写已有数据');
  } finally { db?.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});

test('CLI creates, filters and changes links; deleting a task unlinks but retains the same note', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'note-links-cli-'));
  const file = path.join(dir, 'db.sqlite'); let db = openDatabase(file);
  try {
    const base = { workspaceUid: 'ws-note-links', projects: [], people: [], workItems: [
      { id: 'WI-1', type: '任务', title: '任务一', projectId: '', status: '未开始', relatedProjectIds: [], actions: [], activities: [], sources: [], fileIds: [] },
      { id: 'WI-2', type: '任务', title: '任务二', projectId: '', status: '未开始', relatedProjectIds: [], actions: [], activities: [], sources: [], fileIds: [] },
    ], meetings: [
      { id: 'M-1', title: '会议一', projectId: '', date: '2028-01-01', attendees: [], mediaFiles: [], notesHtml: ['原纪要'], candidates: [] },
      { id: 'M-2', title: '会议二', projectId: '', date: '2028-01-02', attendees: [], mediaFiles: [], notesHtml: [], candidates: [] },
    ], worklogs: [], signals: [], files: [], contracts: [], reportSnapshots: [], notifications: [], notes: [], milestones: [], risks: [] };
    writeWorkspaceToDb(db, base); db.close(); db = null;
    const created = ok(file, 'notes', 'create', '--title', '笔记', '--content', '文字', '--meetings', 'M-1,M-2', '--items', 'WI-1,WI-2').note;
    assert.deepEqual(created.linkedMeetingIds, ['M-1', 'M-2']);
    assert.deepEqual(ok(file, 'notes', 'list', '--meeting', 'M-1').map((n) => n.id), [created.id]);
    assert.deepEqual(ok(file, 'notes', 'list', '--item', 'WI-1').map((n) => n.id), [created.id]);
    const bad = cli(file, 'notes', 'update', '--id', created.id, '--meetings', 'M-1,M-NO');
    assert.notEqual(bad.status, 0);
    assert.match(bad.stderr, /不存在/);
    assert.deepEqual(ok(file, 'notes', 'list')[0].linkedMeetingIds, ['M-1', 'M-2']);
    db = openDatabase(file); const snapshot = readWorkspaceFromDb(db); db.close(); db = null;
    ok(file, 'items', 'delete', '--id', 'WI-1', '--workspace-uid', snapshot.workspaceUid, '--if-revision', String(snapshot.revision), '--children', 'keep', '--worklogs', 'keep', '--confirm', 'true');
    let note = ok(file, 'notes', 'list')[0];
    assert.deepEqual(note.linkedItemIds, ['WI-2']);
    assert.deepEqual(note.linkedMeetingIds, ['M-1', 'M-2']);
    assert.match(note.contentHtml, /文字/);
    ok(file, 'notes', 'update', '--id', created.id, '--meetings', 'none');
    note = ok(file, 'notes', 'list')[0];
    assert.deepEqual(note.linkedMeetingIds, []);
    assert.deepEqual(note.linkedItemIds, ['WI-2']);
  } finally { db?.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});

test('three-way merging preserves independent link edits, ID remaps and deletions', () => {
  const base = { workItems: [{ id: 'WI-1', type: '任务' }], meetings: [{ id: 'M-1', title: '原会议' }, { id: 'M-2', title: '另一个会议' }], notes: [basicNote()] };
  const desktop = structuredClone(base), external = structuredClone(base);
  desktop.notes[0].linkedMeetingIds = ['M-1'];
  external.notes[0].linkedMeetingIds = ['M-2'];
  let merged = mergeWorkspacesThreeWay(base, desktop, external);
  assert.deepEqual(new Set(merged.notes[0].linkedMeetingIds), new Set(['M-1', 'M-2']));
  desktop.meetings = desktop.meetings.filter((m) => m.id !== 'M-1');
  desktop.notes[0].linkedMeetingIds = [];
  external.notes[0].linkedMeetingIds = ['M-1', 'M-2'];
  merged = mergeWorkspacesThreeWay(base, desktop, external);
  assert.deepEqual(merged.notes[0].linkedMeetingIds, ['M-2']);
  assert.equal(merged.notes[0].contentHtml, basicNote().contentHtml);

  const empty = { workItems: [], meetings: [], notes: [basicNote()] };
  const left = structuredClone(empty), right = structuredClone(empty);
  left.workItems.push({ id: 'WI-9', type: '任务', title: '本地任务' });
  right.workItems.push({ id: 'WI-9', type: '任务', title: '外部任务' });
  left.meetings.push({ id: 'M-9', title: '本地会议' });
  right.meetings.push({ id: 'M-9', title: '外部会议' });
  left.notes[0].linkedItemIds = ['WI-9']; left.notes[0].linkedMeetingIds = ['M-9'];
  const remaps = {};
  merged = mergeWorkspacesThreeWay(empty, left, right, (prefix) => prefix === 'WI' ? 'WI-NEW' : 'M-NEW', [], remaps);
  assert.deepEqual(merged.notes[0].linkedItemIds, [remaps.workItems['WI-9']]);
  assert.deepEqual(merged.notes[0].linkedMeetingIds, [remaps.meetings['M-9']]);
});

test('work items accept only requirement and task types without alias conversion', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'note-links-types-'));
  const file = path.join(dir, 'db.sqlite');
  try {
    assert.equal(ok(file, 'items', 'create', '--title', '需求', '--type', '需求').item.type, '需求');
    assert.equal(ok(file, 'items', 'create', '--title', '任务', '--type', '任务').item.type, '任务');
    for (const obsolete of ['专项', '问题', '风险', '行动项']) {
      const result = cli(file, 'items', 'create', '--title', obsolete, '--type', obsolete);
      assert.notEqual(result.status, 0);
      assert.match(result.stderr, /无效参数|不支持/);
    }
    const result = ok(file, 'items', 'list');
    assert.deepEqual(new Set(result.map((item) => item.type)), new Set(['需求', '任务']));
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
