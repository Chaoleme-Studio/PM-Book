'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');
const { DatabaseSync } = require('node:sqlite');
const { openDatabase, readWorkspaceFromDb, saveWorkspaceSafe, writeWorkspaceToDb, replaceDatabaseContentsInPlace, resetDatabaseContentsInPlace } = require('../build/dist-electron/db.js');
const root = path.resolve(__dirname, '..');

function fixture() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pmbook-relational-integration-'));
  return { dir, file: path.join(dir, 'pmbook.db'), close() { fs.rmSync(dir, { recursive: true, force: true }); } };
}
function run(f, ...args) {
  const env = { ...process.env, HOME: f.dir, USERPROFILE: f.dir, APPDATA: path.join(f.dir, 'appdata'), LOCALAPPDATA: path.join(f.dir, 'local'), XDG_CONFIG_HOME: path.join(f.dir, 'config'), XDG_DATA_HOME: path.join(f.dir, 'data'), XDG_CACHE_HOME: path.join(f.dir, 'cache'), TMPDIR: f.dir, PMBOOK_HOME: '', PMBOOK_DATA: '', PMBOOK_DB: '' };
  const r = spawnSync(process.execPath, [path.join(root, 'scripts/pmbook-cli.mjs'), ...args, '--data', f.file, '--json'], { cwd: root, env, encoding: 'utf8', timeout: 30000 });
  assert.equal(r.status, 0, r.stderr);
  return JSON.parse(r.stdout);
}
function columns(db, table) { return db.prepare(`PRAGMA table_info(${table})`).all().map((r) => r.name); }

test('initialized workspace with missing or blank identity rejects desktop and CLI reads and writes', () => {
  for (const uid of [null, '   ']) {
    const f = fixture();
    let db;
    try {
      db = openDatabase(f.file);
      assert.equal(readWorkspaceFromDb(db), null, 'new workspace can remain uninitialized');
      writeWorkspaceToDb(db, { projects: [{ id: 'P-1', name: '已有项目' }], people: [], workItems: [] });
      const snapshot = readWorkspaceFromDb(db);
      assert.ok(snapshot.workspaceUid, 'first write generates the workspace identity');
      if (uid === null) db.prepare("DELETE FROM meta WHERE key='workspace_uid'").run();
      else db.prepare("UPDATE meta SET value=? WHERE key='workspace_uid'").run(uid);
      assert.throws(() => readWorkspaceFromDb(db), /缺少身份标识/);
      assert.throws(() => saveWorkspaceSafe(db, snapshot, { baseRevision: snapshot.revision, baseSnapshot: snapshot, expectedWorkspaceUid: snapshot.workspaceUid }), /缺少身份标识/);
      assert.throws(() => writeWorkspaceToDb(db, snapshot), /缺少身份标识/);
      assert.equal(db.isTransaction, false);
      assert.equal(db.prepare("SELECT name FROM projects WHERE id='P-1'").get().name, '已有项目');
      db.close(); db = null;

      const hash = () => crypto.createHash('sha256').update(fs.readFileSync(f.file)).digest('hex');
      const before = hash();
      assert.throws(() => openDatabase(f.file), /缺少身份标识/);
      const env = { ...process.env, HOME: f.dir, USERPROFILE: f.dir, APPDATA: f.dir, LOCALAPPDATA: f.dir, XDG_CONFIG_HOME: f.dir, XDG_DATA_HOME: f.dir, XDG_CACHE_HOME: f.dir, TMPDIR: f.dir, PMBOOK_HOME: '', PMBOOK_DATA: '', PMBOOK_DB: '' };
      for (const args of [['items', 'list'], ['projects', 'create', '--name', '不得创建']]) {
        const result = spawnSync(process.execPath, [path.join(root, 'scripts/pmbook-cli.mjs'), ...args, '--data', f.file, '--json'], { cwd: root, env, encoding: 'utf8', timeout: 30000 });
        assert.notEqual(result.status, 0);
        assert.match(result.stderr, /缺少身份标识/);
      }
      assert.equal(hash(), before, 'rejected operations must not modify the database');
      const verify = new DatabaseSync(f.file, { readOnly: true });
      try {
        assert.equal(verify.prepare("SELECT name FROM projects WHERE id='P-1'").get().name, '已有项目');
        assert.equal(verify.prepare("SELECT value FROM meta WHERE key='revision'").get().value, String(snapshot.revision));
        assert.equal(verify.prepare("SELECT value FROM meta WHERE key='workspace_uid'").get()?.value ?? null, uid);
      } finally { verify.close(); }
    } finally { db?.close(); f.close(); }
  }
});

test('CLI and desktop use normalized person/worklog rows through repeated writes and external reloads', () => {
  const f = fixture();
  let db;
  try {
    const p = run(f, 'projects', 'create', '--name', '数据项目').project;
    const i = run(f, 'items', 'create', '--project', p.id, '--title', '联调任务').item;
    const wl = run(f, 'worklogs', 'add', '--item', i.id, '--date', '2026-12-10', '--note', '初次工时', '--hours', '2.5').worklog;
    db = openDatabase(f.file);
    for (const table of ['people', 'worklogs', 'projects', 'work_items', 'meetings', 'contracts', 'files', 'milestones', 'signals', 'report_snapshots', 'notifications', 'notes', 'risks']) {
      assert.ok(!columns(db, table).includes('payload'), table);
    }
    const base = readWorkspaceFromDb(db);
    const edit = structuredClone(base);
    const local = edit.worklogs.find((x) => x.id === wl.id);
    local.hours = null;
    local.note = '桌面更新';
    saveWorkspaceSafe(db, edit, { baseRevision: base.revision, baseSnapshot: base, expectedWorkspaceUid: base.workspaceUid });
    const listed = run(f, 'worklogs', 'list');
    assert.equal(listed.find((x) => x.id === wl.id).note, '桌面更新');
    assert.equal(listed.find((x) => x.id === wl.id).hours, null);
    run(f, 'worklogs', 'update', '--id', wl.id, '--note', 'CLI 更新', '--hours', '3.75');
    const after = readWorkspaceFromDb(db).worklogs.find((x) => x.id === wl.id);
    assert.equal(after.note, 'CLI 更新');
    assert.equal(after.hours, 3.75);
  } finally {
    db?.close();
    f.close();
  }
});

test('relational write and read roundtrip preserves full real sample workspace across all 14 tables', async () => {
  const f = fixture();
  const { createServer } = await import('vite');
  const server = await createServer({ cacheDir: path.join(f.dir, 'vite'), server: { middlewareMode: true, hmr: false, ws: false }, appType: 'custom', logLevel: 'error' });
  let db;
  try {
    const seed = await server.ssrLoadModule('/src/data/seed.ts');
    const sample = JSON.parse(JSON.stringify(seed.createSeedWorkspace()));
    db = openDatabase(f.file);
    writeWorkspaceToDb(db, sample);
    const after = readWorkspaceFromDb(db);
    assert.deepEqual(after.people, sample.people);
    assert.deepEqual(after.worklogs, sample.worklogs);
    assert.deepEqual(after.projects, sample.projects);
    assert.deepEqual(after.workItems.map((i) => i.id), sample.workItems.map((i) => i.id));
    for (const key of ['signals', 'reportSnapshots', 'notifications', 'notes', 'risks']) {
      assert.deepEqual(after[key].map((v) => v.id), sample[key].map((v) => v.id), key);
    }
    assert.deepEqual(after.files.map((x) => x.id), sample.files.map((x) => x.id));
    assert.deepEqual(after.milestones.map((m) => m.id), sample.milestones.map((m) => m.id));
    assert.deepEqual(after.contracts.map((c) => c.id), sample.contracts.map((c) => c.id));
    assert.deepEqual(after.meetings.map((m) => m.id), sample.meetings.map((m) => m.id));
  } finally {
    db?.close();
    await server.close();
    f.close();
  }
});

test('relational import and reset preserve project, person and worklog in backups', () => {
  const f = fixture();
  let target;
  let source;
  try {
    const sourcePath = path.join(f.dir, 'source.db');
    const targetPath = path.join(f.dir, 'target.db');
    const project = { id: 'P-1', name: '导入项目', budgetDays: null, members: [{ personId: 'U-1', role: 'PM', since: '2026-12-10' }] };
    const person = { id: 'U-1', name: '导入人员', tags: ['成员'] };
    const worklog = { id: 'WL-1', date: '2026-12-10', personId: 'U-1', projectId: 'P-1', itemId: '', hours: 2.5, note: '导入工时' };
    source = openDatabase(sourcePath);
    writeWorkspaceToDb(source, { projects: [project], people: [person], worklogs: [], workItems: [], signals: [], meetings: [], files: [], contracts: [], reportSnapshots: [], notifications: [], notes: [], milestones: [], risks: [] });
    // A previously saved historical row can outlive its original task.
    source.exec('BEGIN IMMEDIATE');
    require('../packages/sqlite/src/worklogs.cjs').upsertWorklog(source, worklog, 0);
    source.exec('COMMIT');
    source.close();
    source = null;
    target = openDatabase(targetPath);
    target.close();
    target = null;
    replaceDatabaseContentsInPlace({ targetDbPath: targetPath, validatedSourceDbPath: sourcePath, currentBackupPath: path.join(f.dir, 'before-import.db') });
    target = openDatabase(targetPath);
    let ws = readWorkspaceFromDb(target);
    assert.deepEqual(ws.projects, [project]);
    assert.deepEqual(ws.people, [person]);
    assert.deepEqual(ws.worklogs, [worklog]);
    target.close();
    target = null;
    resetDatabaseContentsInPlace({ targetDbPath: targetPath, currentBackupPath: path.join(f.dir, 'before-reset.db') });
    const backup = new DatabaseSync(path.join(f.dir, 'before-reset.db'), { readOnly: true });
    try {
      ws = readWorkspaceFromDb(backup);
      assert.deepEqual(ws.projects, [project]);
      assert.deepEqual(ws.people, [person]);
      assert.deepEqual(ws.worklogs, [worklog]);
    } finally {
      backup.close();
    }
    target = openDatabase(targetPath);
    ws = readWorkspaceFromDb(target);
    assert.deepEqual(ws.projects, []);
    assert.deepEqual(ws.worklogs, []);
  } finally {
    source?.close();
    target?.close();
    f.close();
  }
});

test('unchanged snapshots skip SQL writes while member and tag changes are persisted', () => {
  const f = fixture();
  let db;
  try {
    db = openDatabase(f.file);
    writeWorkspaceToDb(db, {
      workspaceUid: 'ws-relational-diff',
      projects: [{ id: 'P-1', name: '项目', budgetDays: null, members: [{ personId: 'U-1', role: 'PM', since: '' }] }],
      people: [{ id: 'U-1', name: '甲', tags: ['原标签'] }, { id: 'U-2', name: '乙', tags: [] }],
      worklogs: [{ id: 'WL-1', date: '2026-12-10', personId: 'U-1', projectId: 'P-1', itemId: 'WI-1', hours: 2, note: '记录' }],
      workItems: [{ id: 'WI-1', title: '任务', type: '任务', status: '进行中', projectId: 'P-1', ownerId: 'U-1' }],
      signals: [], meetings: [], files: [], contracts: [], reportSnapshots: [], notifications: [], notes: [], milestones: [], risks: [],
    });
    db.exec('CREATE TEMP TABLE audit(table_name TEXT, operation TEXT)');
    for (const table of ['projects', 'project_members', 'people', 'person_tags', 'worklogs']) {
      for (const action of ['INSERT', 'UPDATE', 'DELETE']) {
        db.exec(`CREATE TEMP TRIGGER audit_${table}_${action} AFTER ${action} ON ${table} BEGIN INSERT INTO audit VALUES('${table}','${action}'); END`);
      }
    }
    let base = readWorkspaceFromDb(db);
    saveWorkspaceSafe(db, base, { baseRevision: base.revision, baseSnapshot: base, expectedWorkspaceUid: base.workspaceUid });
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM audit').get().n, 0);
    base = readWorkspaceFromDb(db);
    const next = structuredClone(base);
    next.people[0].tags.push('新增标签');
    next.projects[0].members.push({ personId: 'U-2', role: '设计', since: '' });
    saveWorkspaceSafe(db, next, { baseRevision: base.revision, baseSnapshot: base, expectedWorkspaceUid: base.workspaceUid });
    const result = readWorkspaceFromDb(db);
    assert.deepEqual(result.people[0].tags, ['原标签', '新增标签']);
    assert.deepEqual(result.projects[0].members, next.projects[0].members);
    const changed = db.prepare('SELECT DISTINCT table_name FROM audit ORDER BY table_name').all().map((r) => r.table_name);
    assert.deepEqual(changed, ['person_tags', 'project_members']);
    db.exec('DELETE FROM audit');
    base = readWorkspaceFromDb(db);
    const logEdit = structuredClone(base);
    logEdit.worklogs[0].note = '仅一条变化';
    saveWorkspaceSafe(db, logEdit, { baseRevision: base.revision, baseSnapshot: base, expectedWorkspaceUid: base.workspaceUid });
    assert.deepEqual(db.prepare('SELECT table_name,operation FROM audit').all().map((r) => ({ ...r })), [{ table_name: 'worklogs', operation: 'UPDATE' }]);
  } finally {
    db?.close();
    f.close();
  }
});

test('concurrent desktop title edit merges with CLI progress, worklog and status without losing relations', () => {
  const f = fixture();
  let db;
  try {
    const person = { id: 'U-ME', name: '我', tags: [] };
    const item = { id: 'WI-001', projectId: '', type: '任务', title: '原事项', status: '未开始', ownerId: 'U-ME', participantIds: ['U-ME'], fileIds: ['F-1'], activities: [{ id: 'ACT-before', date: '2026-12-01', actor: 'A', kind: 'progress', text: '已有推进' }] };
    db = openDatabase(f.file);
    writeWorkspaceToDb(db, { workspaceUid: 'ws-merge', projects: [], people: [person], workItems: [item], worklogs: [], signals: [], meetings: [], files: [], contracts: [], reportSnapshots: [], notifications: [], notes: [], milestones: [], risks: [] });
    const base = readWorkspaceFromDb(db);
    const desktop = structuredClone(base);
    desktop.workItems[0].title = '桌面未保存标题';
    run(f, 'items', 'progress', '--id', item.id, '--text', 'CLI 新推进');
    const logged = run(f, 'worklogs', 'add', '--item', item.id, '--date', '2026-12-10', '--note', 'CLI 工时', '--hours', '2').worklog;
    run(f, 'items', 'status', '--id', item.id, '--status', '进行中');
    const merged = saveWorkspaceSafe(db, desktop, { baseRevision: base.revision, baseSnapshot: base, expectedWorkspaceUid: base.workspaceUid });
    assert.equal(merged.merged, true);
    const saved = readWorkspaceFromDb(db);
    const current = saved.workItems.find((i) => i.id === item.id);
    assert.equal(current.title, '桌面未保存标题');
    assert.equal(current.status, '进行中');
    assert.deepEqual(current.fileIds, ['F-1']);
    assert.deepEqual(current.participantIds, ['U-ME']);
    assert.equal(current.activities.filter((a) => a.text === '已有推进').length, 1);
    assert.ok(current.activities.some((a) => a.text === 'CLI 新推进'));
    assert.ok(saved.worklogs.some((w) => w.id === logged.id));
  } finally {
    db?.close();
    f.close();
  }
});
