const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { openDatabase, readWorkspaceFromDb, saveWorkspaceSafe, writeWorkspaceToDb, exportDatabaseBackup, replaceDatabaseContentsInPlace } = require('../build/dist-electron/db.js');

const cli = path.resolve(__dirname, '../scripts/pmbook-cli.mjs');
const legacy = {
  id: 'SNAP-W-old', kind: 'weekly', period: '旧周报', createdAt: '2025-01-01 10:00',
  totalHours: 2, totalDays: 0.25, summary: '旧摘要', markdown: '# 原始周报\n保留原始内容',
  entries: [{ date: '2025-01-01', personId: 'U-ME', projectId: '', itemId: 'WI-001', meetingId: 'MTG-001', meetingTitle: '历史例会', meetingOccurrenceDate: '2025-01-01', hours: 2, note: '原始来源' }],
  referenceIds: { projectIds: [], personIds: ['U-ME'], itemIds: ['WI-001'] },
};

function fixture() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pmbook-report-'));
  const dbPath = path.join(dir, 'work space.db');
  const env = { ...process.env, HOME: dir, USERPROFILE: dir, PMBOOK_HOME: path.join(dir, '.pmbook'), APPDATA: path.join(dir, 'AppData', 'Roaming'), XDG_CONFIG_HOME: path.join(dir, '.config') };
  delete env.PMBOOK_DATA;
  delete env.PMBOOK_DB;
  const run = (...args) => spawnSync(process.execPath, [cli, ...args, '--data', dbPath, '--json'], { encoding: 'utf8', env });
  const db = openDatabase(dbPath);
  writeWorkspaceToDb(db, { projects: [], people: [{ id: 'U-ME', name: '我自己' }], reportSnapshots: [legacy], workItems: [], worklogs: [], meetings: [], contracts: [], notes: [] });
  return { dir, dbPath, env, run, db };
}

function ok(result) {
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(result.stdout);
}

test('stored source project filtering stays separate from explicit assignments', () => {
  const f = fixture();
  try {
    const base = readWorkspaceFromDb(f.db);
    const make = (id, patch = {}) => ({ id, period: id, kind: 'weekly', createdAt: '2025-01-01', totalHours: 0, totalDays: 0, summary: '', ...patch });
    const refs = (...projectIds) => ({ projectIds, personIds: [], itemIds: [] });
    const entry = (projectId) => ({ projectId, date: '2025-01-01', personId: 'U-ME', itemId: '', hours: 1, note: '' });
    base.reportSnapshots = [
      make('old-one', { reportSourceProjectId: 'P-001', referenceIds: refs('P-001'), entries: [entry('P-001')] }),
      make('old-ref-only', { reportSourceProjectId: 'P-001', referenceIds: refs('P-001') }),
      make('old-multi', { referenceIds: refs('P-001', 'P-002'), entries: [entry('P-001'), entry('P-002')] }),
      make('old-conflict', { referenceIds: refs('P-001'), entries: [entry('P-002')] }),
      make('old-unassigned', { referenceIds: refs('P-001'), entries: [entry('')] }),
      make('old-empty'),
      make('cleared', { reportProjectId: '', referenceIds: refs('P-001') }),
      make('explicit', { reportProjectId: 'P-001', referenceIds: refs('P-001', 'P-002') }),
    ];
    saveWorkspaceSafe(f.db, base, { baseRevision: base.revision, baseSnapshot: readWorkspaceFromDb(f.db) });
    const listIds = () => ok(f.run('reports', 'list', '--project', 'P-001')).map((report) => report.id).sort();
    assert.deepEqual(listIds(), ['explicit', 'old-one', 'old-ref-only']);
    const one = ok(f.run('reports', 'get', '--id', 'old-one'));
    assert.equal(one.projectId, '');
    assert.equal(one.sourceProjectId, 'P-001');
    assert.equal(one.projectAssignment, 'source');
    assert.equal(Object.prototype.hasOwnProperty.call(readWorkspaceFromDb(f.db).reportSnapshots[0], 'reportProjectId'), false, '读取与筛选不可写回归属');
    for (const id of ['old-multi', 'old-conflict', 'old-unassigned', 'old-empty']) {
      const report = ok(f.run('reports', 'get', '--id', id));
      assert.equal(report.sourceProjectId, '', id);
      assert.equal(report.projectAssignment, 'unspecified', id);
    }
    assert.equal(ok(f.run('reports', 'get', '--id', 'cleared')).projectAssignment, 'explicit');
    const cleared = ok(f.run('reports', 'update', '--id', 'old-one', '--if-version', one.version, '--project', 'none')).report;
    assert.equal(cleared.projectId, '');
    assert.equal(cleared.sourceProjectId, '');
    assert.equal(cleared.projectAssignment, 'explicit');
    assert.deepEqual(cleared.originalSnapshot.referenceIds.projectIds, ['P-001']);
    assert.deepEqual(listIds(), ['explicit', 'old-ref-only']);
  } finally { f.db.close(); fs.rmSync(f.dir, { recursive: true, force: true }); }
});

test('only reports update accepts project none to remove an existing project', () => {
  const f = fixture();
  try {
    const project = ok(f.run('projects', 'create', '--name', '项目')).project;
    const created = ok(f.run('reports', 'create', '--title', '项目报告', '--project', project.id)).report;
    assert.equal(created.projectId, project.id);
    const cleared = ok(f.run('reports', 'update', '--id', created.id, '--if-version', created.version, '--project', 'none')).report;
    assert.equal(cleared.projectId, '');
    assert.equal(ok(f.run('reports', 'get', '--id', created.id)).projectId, '');
    const missing = f.run('reports', 'update', '--id', created.id, '--if-version', cleared.version, '--project', 'P-999');
    assert.notEqual(missing.status, 0);
    assert.match(missing.stderr, /项目不存在: P-999/);
    for (const args of [
      ['reports', 'create', '--title', '错误报告', '--project', 'none'],
      ['notes', 'create', '--title', '错误笔记', '--project', 'none'],
    ]) {
      const result = f.run(...args);
      assert.notEqual(result.status, 0);
      assert.match(result.stderr, /项目不存在: none/);
    }
  } finally { f.db.close(); fs.rmSync(f.dir, { recursive: true, force: true }); }
});

test('reports CLI preserves legacy sources, requires current version, and survives backup/import', () => {
  const f = fixture();
  try {
    let original = ok(f.run('reports', 'get', '--id', legacy.id));
    assert.match(original.contentHtml, /原始周报/);
    assert.deepEqual(original.originalSnapshot.referenceIds, legacy.referenceIds);
    const changed = ok(f.run('reports', 'update', '--id', legacy.id, '--if-version', original.version, '--content', '编辑一\n\n<script>文本</script>'));
    assert.equal(changed.report.contentHtml, '<p>编辑一<br><br>&lt;script&gt;文本&lt;/script&gt;</p>');
    assert.equal(changed.report.originalSnapshot.markdown, legacy.markdown);
    assert.deepEqual(changed.report.originalSnapshot.entries, legacy.entries);
    const stale = f.run('reports', 'update', '--id', legacy.id, '--if-version', original.version, '--content', '不应覆盖');
    assert.notEqual(stale.status, 0);
    assert.match(stale.stderr, /版本已变化/);
    assert.notEqual(f.run('reports', 'update', '--id', legacy.id, '--content', '缺少版本').status, 0);
    assert.equal(ok(f.run('reports', 'get', '--id', legacy.id)).contentHtml, changed.report.contentHtml);

    const contentPath = path.join(f.dir, '报告 内容.txt');
    fs.writeFileSync(contentPath, '正文\n第二行', 'utf8');
    const created = ok(f.run('reports', 'create', '--title', '日报测试', '--kind', 'daily', '--content-file', contentPath));
    assert.match(created.report.contentHtml, /正文<br>第二行/);
    const listed = ok(f.run('reports', 'list', '--kind', 'daily'));
    assert.equal(listed.length, 1);
    assert.equal(listed[0].id, created.report.id);
    assert.equal(ok(f.run('reports', 'get', '--id', created.report.id)).version, created.report.version);

    const backup = path.join(f.dir, 'backup.db');
    exportDatabaseBackup(f.db, backup);
    const restorePath = path.join(f.dir, 'restore.db');
    const restoreDb = openDatabase(restorePath);
    writeWorkspaceToDb(restoreDb, { projects: [], people: [], reportSnapshots: [] });
    restoreDb.close();
    replaceDatabaseContentsInPlace({ targetDbPath: restorePath, validatedSourceDbPath: backup, currentBackupPath: path.join(f.dir, 'before-import.db') });
    const restored = openDatabase(restorePath);
    try {
      const reports = readWorkspaceFromDb(restored).reportSnapshots;
      assert.equal(reports.find((r) => r.id === legacy.id).markdown, legacy.markdown);
      assert.deepEqual(reports.find((r) => r.id === legacy.id).entries, legacy.entries);
      assert.equal(reports.find((r) => r.id === created.report.id).reportKind, 'daily');
    } finally { restored.close(); }
  } finally { f.db.close(); fs.rmSync(f.dir, { recursive: true, force: true }); }
});

test('concurrent CLI and desktop changes keep both complete report versions and old snapshot', () => {
  const f = fixture();
  try {
    const base = readWorkspaceFromDb(f.db);
    const desktop = structuredClone(base);
    desktop.reportSnapshots[0].reportContentHtml = '<p>桌面未保存正文</p>';
    const current = ok(f.run('reports', 'get', '--id', legacy.id));
    ok(f.run('reports', 'update', '--id', legacy.id, '--if-version', current.version, '--content', 'CLI 正文'));
    const result = saveWorkspaceSafe(f.db, desktop, { baseRevision: base.revision, baseSnapshot: base });
    assert.ok(result.conflicts.some((c) => c.id === legacy.id && c.field === 'reportContentHtml'));
    const stored = readWorkspaceFromDb(f.db);
    const original = stored.reportSnapshots.find((r) => r.id === legacy.id);
    const copy = stored.reportSnapshots.find((r) => r.reportTitle?.includes('外部修改冲突副本'));
    assert.equal(original.reportContentHtml, '<p>桌面未保存正文</p>');
    assert.equal(copy.reportContentHtml, '<p>CLI 正文</p>');
    assert.equal(original.markdown, legacy.markdown);
    assert.deepEqual(original.referenceIds, legacy.referenceIds);
    assert.ok(stored.notifications.some((n) => n.message.includes('并发冲突')));
  } finally { f.db.close(); fs.rmSync(f.dir, { recursive: true, force: true }); }
});

test('concurrently created report project references follow remapped project IDs', () => {
  const f = fixture();
  try {
    const base = readWorkspaceFromDb(f.db);
    const desktop = structuredClone(base);
    desktop.projects.push({ id: 'P-001', name: '桌面项目', code: 'DESK', members: [] });
    desktop.reportSnapshots.push({ id: 'REPORT-desktop', period: '报告', createdAt: '2025-01-01', totalHours: 0, totalDays: 0, summary: '', isFreeReport: true, reportTitle: '报告', reportProjectId: 'P-001', reportContentHtml: '<p>正文</p>' });
    const cliProject = ok(f.run('projects', 'create', '--name', 'CLI 项目'));
    assert.equal(cliProject.project.id, 'P-001');
    const result = saveWorkspaceSafe(f.db, desktop, { baseRevision: base.revision, baseSnapshot: base });
    const newId = result.idRemaps.projects['P-001'];
    assert.notEqual(newId, 'P-001');
    const stored = readWorkspaceFromDb(f.db);
    assert.equal(stored.reportSnapshots.find((r) => r.id === 'REPORT-desktop').reportProjectId, newId);
    assert.equal(ok(f.run('reports', 'get', '--id', 'REPORT-desktop')).projectId, newId);
  } finally { f.db.close(); fs.rmSync(f.dir, { recursive: true, force: true }); }
});
