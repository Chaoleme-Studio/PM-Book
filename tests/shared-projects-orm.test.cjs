'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { test } = require('node:test');
const { DatabaseSync } = require('node:sqlite');
const { readProjects, upsertProject, projectsDDL, projectMembersDDL, projectIndexesDDL } = require('../packages/sqlite/src/projects.cjs');

const schema = `${projectsDDL};${projectMembersDDL};${projectIndexesDDL}`;
const root = path.resolve(__dirname, '..');

function isolatedEnv(home) {
  const env = { ...process.env, HOME: home, USERPROFILE: home, APPDATA: path.join(home, 'appdata'),
    XDG_CONFIG_HOME: path.join(home, 'config'), XDG_DATA_HOME: path.join(home, 'data'),
    XDG_CACHE_HOME: path.join(home, 'cache') };
  delete env.PMBOOK_HOME;
  delete env.PMBOOK_DATA;
  delete env.PMBOOK_DB;
  return env;
}

test('shared project repository preserves relational rows, supports reorder and participates in the caller transaction', () => {
  const db = new DatabaseSync(':memory:');
  try {
    db.exec(schema);
    db.exec('BEGIN');
    const first = { id: 'P-01', code: 'A', name: '项目甲', archived: false, client: '客户', budgetDays: null, members: [] };
    const second = { id: 'P-2', code: 'OLD', name: '旧名称', archived: true, budgetDays: null, members: [] };
    upsertProject(db, first, 2);
    upsertProject(db, second, 3, { updateSortOrder: true });
    assert.deepEqual(readProjects(db), [first, second]);
    db.exec('ROLLBACK');
    assert.deepEqual(readProjects(db), []);
    assert.throws(() => upsertProject(db, { id:'P-3', name:'不明扩展', extra:'不可丢' }, 0), /尚未映射/);

    upsertProject(db, { id: 'P-01', code: 'A', name: '旧名称' }, 9);
    db.exec('CREATE TABLE project_audit (id TEXT); CREATE TRIGGER audit_project AFTER UPDATE ON projects BEGIN INSERT INTO project_audit VALUES (new.id); END');
    upsertProject(db, { id: 'P-01', code: 'A', name: '旧名称' }, 3);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM project_audit').get().n, 0);
    upsertProject(db, { id: 'P-01', code: 'A', name: '新名称', archived: true }, 3);
    let row = db.prepare("SELECT * FROM projects WHERE id='P-01'").get();
    assert.equal(row.sort_order, 9, 'CLI-style updates preserve existing order');
    assert.equal(row.archived, 1);
    upsertProject(db, { id: 'P-01', code: 'A', name: '新名称', archived: true }, 3, { updateSortOrder: true });
    row = db.prepare("SELECT * FROM projects WHERE id='P-01'").get();
    assert.equal(row.sort_order, 3);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM project_audit').get().n, 2);
  } finally { db.close(); }
});

test('shared project repository reads the caller WAL snapshot rather than a separate connection', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pmbook-project-repository-'));
  const dbPath = path.join(dir, 'work.db');
  const first = new DatabaseSync(dbPath);
  const second = new DatabaseSync(dbPath);
  try {
    first.exec('PRAGMA journal_mode=WAL');
    first.exec(schema);
    upsertProject(first, { id: 'P-1', name: '之前' }, 0);
    first.exec('BEGIN');
    assert.equal(readProjects(first)[0].name, '之前');
    upsertProject(second, { id: 'P-1', name: '之后' }, 0);
    assert.equal(readProjects(first)[0].name, '之前');
    first.exec('COMMIT');
    assert.equal(readProjects(first)[0].name, '之后');
  } finally {
    if (first.isTransaction) first.exec('ROLLBACK');
    second.close(); first.close(); fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('standalone CLI and desktop reconcile project changes through the same persisted rows', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pmbook-project-cli-'));
  const dbPath = path.join(dir, 'workspace.db');
  const cli = path.join(root, 'scripts', 'pmbook-cli.mjs');
  const run = (...args) => {
    const result = spawnSync(process.execPath, [cli, ...args, '--data', dbPath, '--json'], {
      cwd: root, env: isolatedEnv(dir), encoding: 'utf8', timeout: 30_000,
    });
    assert.equal(result.status, 0, result.stderr);
    return JSON.parse(result.stdout);
  };
  const { openDatabase, readWorkspaceFromDb, saveWorkspaceSafe } =
    require(process.env.PMBOOK_TEST_DB_MODULE || '../build/dist-electron/db.js');
  let db;
  try {
    const created = run('projects', 'create', '--name', '桌面与 CLI 项目').project;
    db = openDatabase(dbPath);
    const base = readWorkspaceFromDb(db);
    assert.equal(base.projects.find((project) => project.id === created.id).name, '桌面与 CLI 项目');
    const external = run('projects', 'create', '--name', '另一进程新项目').project;
    const edited = structuredClone(base);
    edited.projects.find((project) => project.id === created.id).name = '桌面重命名';
    const saved = saveWorkspaceSafe(db, edited, { baseRevision: base.revision, baseSnapshot: base, expectedWorkspaceUid: base.workspaceUid });
    assert.equal(saved.merged, true);
    const listed = run('projects', 'list', '--all');
    assert.equal(listed.find((project) => project.id === created.id).name, '桌面重命名');
    assert.equal(listed.find((project) => project.id === external.id).name, '另一进程新项目');
    assert.equal(saved.data.projects.find((project) => project.id === external.id).name, '另一进程新项目');

    const item = run('items', 'create', '--project', created.id, '--title', '统计投入的任务').item;
    run('worklogs', 'add', '--item', item.id, '--note', '项目工时', '--hours', '2', '--date', '2026-12-10');
    const afterLog = run('projects', 'list', '--all');
    assert.deepEqual(afterLog.map((project) => project.id), listed.map((project) => project.id), 'CLI project update preserves ordering');
    assert.equal(afterLog.find((project) => project.id === created.id).usedDays, 0.25);
    assert.equal(readWorkspaceFromDb(db).projects.find((project) => project.id === created.id).usedDays, 0.25);
  } finally {
    db?.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
