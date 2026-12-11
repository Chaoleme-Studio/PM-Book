'use strict';
const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { DatabaseSync } = require('node:sqlite');
const { WORKSPACE_SCHEMA } = require('../packages/sqlite/src/schema.cjs');
const { readAncillary, upsertAncillary, ancillaryTableState } = require('../packages/sqlite/src/relational-ancillary.cjs');
const cli = path.resolve(__dirname, '../scripts/pmbook-cli.mjs');

test('real CLI rejects a stale report version, then updates a freshly read version without losing source data', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pmbook-six-cli-'));
  const file = path.join(dir, 'pm book.sqlite');
  const env = { ...process.env, HOME: dir, USERPROFILE: dir, PMBOOK_HOME: path.join(dir, '.pmbook'), APPDATA: path.join(dir, 'appdata'), LOCALAPPDATA: path.join(dir, 'local'), XDG_CONFIG_HOME: path.join(dir, 'config'), XDG_DATA_HOME: path.join(dir, 'data'), XDG_CACHE_HOME: path.join(dir, 'cache'), TMPDIR: dir, NODE_NO_WARNINGS: '1' };
  delete env.PMBOOK_DATA;
  delete env.PMBOOK_DB;
  const run = (...args) => spawnSync(process.execPath, [cli, ...args, '--data', file, '--json'], { encoding: 'utf8', env });
  const ok = (r) => { assert.equal(r.status, 0, `stdout: ${r.stdout}\nstderr: ${r.stderr}`); return JSON.parse(r.stdout); };
  const db = new DatabaseSync(file);
  db.exec('PRAGMA journal_mode=WAL;');
  db.exec(WORKSPACE_SCHEMA);
  db.exec("INSERT INTO meta VALUES('initialized','1'),('workspace_uid','ws-test'),('revision','1')");
  const names = ['signals', 'notes', 'notifications', 'mention_todos', 'risks', 'report_snapshots'];
  const report = { id: 'REPORT-1', period: '历史周报', createdAt: '2026-12-10', totalHours: 3, totalDays: 0.375, summary: '摘要', markdown: '# 原文', entries: [{ date: '2026-12-10', personId: 'U-old', projectId: 'P-old', itemId: 'WI-old', hours: 3, note: '内容' }], referenceIds: { projectIds: ['P-old'], personIds: ['U-old'], itemIds: ['WI-old'] }, reportTitle: '人工撰写', reportContentHtml: '<p>不能丢失</p>', isFreeReport: true };
  upsertAncillary(db, 'report_snapshots', report, 0);
  upsertAncillary(db, 'signals', { id: 'SIG-1', createdAt: '2026-12-10', projectId: 'P-old', raw: '速记', mentions: ['TMP-old'], sourceHint: '速记', aiSuggestion: '', __quickCaptureToken: 'same-token' }, 0);
  upsertAncillary(db, 'notes', { id: 'NOTE-1', title: '笔记', projectId: '', tags: ['业务'], contentHtml: '<p>原始</p>', pinned: false, createdAt: '2026', updatedAt: '2026' }, 0);
  upsertAncillary(db, 'risks', { id: 'RSK-1', projectId: '', kind: '风险', title: '风险', level: '中', probability: '低', status: '开放', ownerId: 'TMP-old', mitigation: '', createdAt: '2026', updatedAt: '2026' }, 0);
  upsertAncillary(db, 'mention_todos', { id: 'MTD-1', personId: 'TMP-old', projectId: '', sourceKind: 'signal', sourceRefId: 'SIG-1', text: '历史', status: 'pending', createdAt: '2026' }, 0);
  for (let i = 0; i < 201; i++) upsertAncillary(db, 'notifications', { id: `N-${i}`, message: `保留${i}`, level: 'info', timestamp: '2026', read: false }, i);
  db.close();
  try {
    const old = ok(run('reports', 'get', '--id', 'REPORT-1'));
    assert.equal(old.contentHtml, '<p>不能丢失</p>');
    assert.equal(old.sourceProjectId, 'P-old');
    const cleared = ok(run('reports', 'update', '--id', 'REPORT-1', '--if-version', old.version, '--project', 'none', '--content', '人工更新')).report;
    const stale = run('reports', 'update', '--id', 'REPORT-1', '--if-version', old.version, '--content', '不应写入');
    assert.notEqual(stale.status, 0);
    assert.match(stale.stderr, /版本已变化/);
    assert.equal(cleared.projectAssignment, 'explicit');
    assert.equal(cleared.projectId, '');
    assert.deepEqual(cleared.originalSnapshot.referenceIds, report.referenceIds);
    assert.deepEqual(cleared.originalSnapshot.entries, report.entries);
    assert.equal(ok(run('notes', 'list'))[0].tags[0], '业务');
    assert.equal(ok(run('risks', 'update', '--id', 'RSK-1', '--mitigation', '已跟进')).risk.mitigation, '已跟进');
    assert.equal(ok(run('todos', 'done', '--id', 'MTD-1')).todo.status, 'done');
    const read = new DatabaseSync(file, { readOnly: true });
    try {
      for (const name of names) assert.equal(ancillaryTableState(read, name), 'relational');
      assert.equal(readAncillary(read, 'signals')[0].__quickCaptureToken, 'same-token');
      assert.equal(readAncillary(read, 'notifications').length, 201);
      const saved = readAncillary(read, 'report_snapshots')[0];
      assert.equal(saved.reportProjectId, '');
      assert.equal(saved.reportContentHtml, '<p>人工更新</p>');
    } finally {
      read.close();
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('report create and update return the exact committed version for the next update', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pmbook-report-version-'));
  const file = path.join(dir, 'workspace.db');
  const env = { ...process.env, HOME: dir, USERPROFILE: dir, APPDATA: path.join(dir, 'appdata'), LOCALAPPDATA: path.join(dir, 'local'), XDG_CONFIG_HOME: path.join(dir, 'config'), XDG_DATA_HOME: path.join(dir, 'data'), XDG_CACHE_HOME: path.join(dir, 'cache'), TMPDIR: dir, PMBOOK_HOME: '', PMBOOK_DATA: '', PMBOOK_DB: '', NODE_NO_WARNINGS: '1' };
  const run = (...args) => spawnSync(process.execPath, [cli, ...args, '--data', file, '--json'], { encoding: 'utf8', env });
  const ok = (result) => { assert.equal(result.status, 0, result.stderr); return JSON.parse(result.stdout); };
  try {
    const created = ok(run('reports', 'create', '--title', '可连续更新', '--content', '第一版')).report;
    const first = ok(run('reports', 'update', '--id', created.id, '--if-version', created.version, '--content', '第二版')).report;
    const second = ok(run('reports', 'update', '--id', created.id, '--if-version', first.version, '--content', '第三版')).report;
    const read = ok(run('reports', 'get', '--id', created.id));
    assert.equal(read.version, second.version);
    assert.equal(read.contentHtml, '<p>第三版</p>');
    const stale = run('reports', 'update', '--id', created.id, '--if-version', first.version, '--content', '过期写入');
    assert.notEqual(stale.status, 0);
    assert.match(stale.stderr, /版本已变化/);
    assert.equal(ok(run('reports', 'get', '--id', created.id)).contentHtml, '<p>第三版</p>');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
