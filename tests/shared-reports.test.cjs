const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { spawnSync } = require('node:child_process');
const { openDatabase, readWorkspaceFromDb, writeWorkspaceToDb } = require('../build/dist-electron/db.js');

function isolatedEnv(dir) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('PMBOOK_')));
  for (const [key, name] of Object.entries({
    HOME: 'home', USERPROFILE: 'home', APPDATA: 'appdata', XDG_CONFIG_HOME: 'config',
    XDG_DATA_HOME: 'data', XDG_CACHE_HOME: 'cache', TMPDIR: 'tmp',
  })) {
    env[key] = path.join(dir, name);
    fs.mkdirSync(env[key], { recursive: true });
  }
  return env;
}

test('desktop report projections and CLI views agree for SQLite history and explicit clearing', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pmbook-shared-reports-'));
  const dbPath = path.join(dir, 'reports.db');
  const env = isolatedEnv(dir);
  const db = openDatabase(dbPath);
  let server;
  try {
    const refs = (...projectIds) => ({ projectIds, personIds: [], itemIds: [] });
    const entry = (projectId) => ({ projectId, date: '2026-01-01', personId: 'U-ME', itemId: '', hours: 1, note: '' });
    const make = (id, patch = {}) => ({ id, period: id, kind: 'weekly', createdAt: '2026-01-01', totalHours: 0, totalDays: 0, summary: '', ...patch });
    const reports = [
      make('source', { reportSourceProjectId: 'P-001', referenceIds: refs(' P-001 ', 'P-001'), entries: [entry('P-001')], markdown: '原文 <script>"&\'\r\n第二行' }),
      make('multi', { referenceIds: refs('P-001', 'P-002') }),
      make('conflict', { referenceIds: refs('P-001'), entries: [entry('P-002')] }),
      make('unassigned-entry', { referenceIds: refs('P-001'), entries: [entry('')] }),
      make('invalid-refs', { referenceIds: refs('P-001', '') }),
      make('empty'),
      make('cleared', { reportProjectId: '', referenceIds: refs('P-001') }),
      make('null-explicit', { reportProjectId: null, reportSourceProjectId: 'P-001', referenceIds: refs('P-001') }),
      make('explicit', { reportProjectId: 'P-002', referenceIds: refs('P-001') }),
      make('html', { reportProjectId: 'P-001', reportContentHtml: '<p>保留 <strong>富文本</strong></p>', markdown: '<script>原始</script>' }),
    ];
    writeWorkspaceToDb(db, { projects: [], people: [], workItems: [], worklogs: [], meetings: [], contracts: [], notes: [], reportSnapshots: reports });
    const { createServer } = await import('vite');
    server = await createServer({ configFile: path.resolve('vite.config.ts'), cacheDir: path.join(dir, 'vite'), server: { middlewareMode: true, hmr: false, ws: false }, appType: 'custom', logLevel: 'silent' });
    const desktop = await server.ssrLoadModule('/packages/core/src/reports.ts');
    const core = await import(pathToFileURL(path.resolve('packages/core/src/reports.ts')).href);
    const snapshot = readWorkspaceFromDb(db);
    for (const report of snapshot.reportSnapshots) {
      const result = spawnSync(process.execPath, ['scripts/pmbook-cli.mjs', 'reports', 'get', '--id', report.id, '--data', dbPath, '--json'], { cwd: process.cwd(), env, encoding: 'utf8' });
      assert.equal(result.status, 0, result.stderr);
      const cli = JSON.parse(result.stdout);
      const assignment = desktop.reportProjectAssignment(report);
      const note = desktop.reportAsNote(report);
      assert.equal(cli.projectId, assignment.projectId, report.id);
      assert.equal(cli.sourceProjectId, assignment.sourceProjectId, report.id);
      assert.equal(note.projectId, assignment.projectId || assignment.sourceProjectId, report.id);
      assert.equal(cli.contentHtml, note.contentHtml, report.id);
      assert.equal(cli.projectAssignment, Object.hasOwn(report, 'reportProjectId') ? 'explicit' : assignment.sourceProjectId ? 'source' : 'unspecified');
    }
    assert.equal(desktop.reportAsNote(snapshot.reportSnapshots.find((report) => report.id === 'source')).contentHtml,
      '<p>原文 &lt;script&gt;&quot;&amp;&#39;<br>第二行</p>');
    assert.equal(core.reportTextToHtml('42'), '<p>42</p>');
    assert.throws(() => desktop.reportTextToHtml(null), TypeError, 'desktop retains its existing string-only behavior');
    const source = require('../packages/sqlite/src/relational-ancillary.cjs').readAncillary(db, 'report_snapshots').find((report) => report.id === 'source');
    assert.equal(Object.hasOwn(source, 'reportProjectId'), false, 'source project is stored separately from explicit assignment');
    assert.deepEqual(source.referenceIds.projectIds, [' P-001 ', 'P-001']);
  } finally {
    if (server) await server.close();
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
