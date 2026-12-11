'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { DatabaseSync } = require('node:sqlite');
const { openDatabase, readWorkspaceFromDb, writeWorkspaceToDb, replaceDatabaseContentsInPlace, resetDatabaseContentsInPlace } = require('../build/dist-electron/db.js');
const { readPeople, upsertPerson, deletePerson, peopleTableState } = require('../packages/sqlite/src/people.cjs');
const root = path.resolve(__dirname, '..');

function fixture() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pmbook-relational-people-'));
  return { dir, file: path.join(dir, 'pmbook.db'), cleanup: () => fs.rmSync(dir, { recursive: true, force: true }) };
}
function env(dir) {
  return { ...process.env, HOME: dir, USERPROFILE: dir, APPDATA: path.join(dir, 'appdata'), LOCALAPPDATA: path.join(dir, 'local'),
    XDG_CONFIG_HOME: path.join(dir, 'config'), XDG_DATA_HOME: path.join(dir, 'data'), XDG_CACHE_HOME: path.join(dir, 'cache'), TMPDIR: dir,
    PMBOOK_HOME: '', PMBOOK_DATA: '', PMBOOK_DB: '' };
}
function runCli(dir, ...args) {
  return spawnSync(process.execPath, [path.join(root, 'scripts/pmbook-cli.mjs'), ...args], { cwd: root, env: env(dir), encoding: 'utf8', timeout: 30000 });
}
function fields(db) { return db.prepare('PRAGMA table_info(people)').all().map((row) => row.name); }

const cliPerson = { id: 'U-CLI', name: 'CLI 用户', short: 'C', title: '成员', dept: '项目组', capacityHours: 40, tags: ['协作成员'], createdBy: 'CLI', source: 'cli', external: false, phone: '010-12345', email: 'test@example.invalid', notes: '备注' };

test('relational people roundtrip seed workspace and reject legacy payload tables', async () => {
  const { createServer } = await import('vite');
  const server = await createServer({ server: { middlewareMode: true, hmr: false }, appType: 'custom', logLevel: 'error' });
  const f = fixture();
  let db;
  try {
    const seed = await server.ssrLoadModule('/src/data/seed.ts');
    const sample = seed.createSeedWorkspace();
    const list = [...sample.people, cliPerson];
    db = openDatabase(f.file);
    writeWorkspaceToDb(db, { ...sample, people: list });
    assert.ok(!fields(db).includes('payload'));
    assert.equal(peopleTableState(db), 'relational');
    assert.deepEqual(readWorkspaceFromDb(db).people, list);
    const tagRows = db.prepare('SELECT person_id,tag_order,value FROM person_tags WHERE person_id=? ORDER BY tag_order').all(cliPerson.id);
    assert.deepEqual(tagRows.map((row) => row.value), cliPerson.tags);

    const legacyFile = path.join(f.dir, 'legacy.db');
    const legacy = new DatabaseSync(legacyFile);
    legacy.exec('CREATE TABLE people(id TEXT PRIMARY KEY,name TEXT NOT NULL,sort_order INTEGER NOT NULL,payload TEXT NOT NULL)');
    assert.equal(peopleTableState(legacy), 'legacy');
    assert.throws(() => readPeople(legacy), /payload|不支持/);
    legacy.close();
    assert.throws(() => openDatabase(legacyFile), /payload|不支持/);
  } finally {
    db?.close();
    await server.close();
    f.cleanup();
  }
});

test('unknown, null and mismatched person data abort without changing the database', () => {
  const f = fixture();
  let db;
  try {
    db = openDatabase(f.file);
    upsertPerson(db, cliPerson, 0);
    for (const mutate of [(p) => { p.unknown = 'unexpected'; }, (p) => { p.phone = null; }, (p) => { p.id = 'different-id'; }]) {
      const value = { ...cliPerson, tags: [...cliPerson.tags] };
      mutate(value);
      assert.throws(() => upsertPerson(db, value, 0, { rowId: cliPerson.id }), /尚未映射|不是字符串|不一致/);
    }
    assert.deepEqual(readPeople(db), [cliPerson]);
  } finally {
    db?.close();
    f.cleanup();
  }
});

test('CLI reads and writes relational people directly and initializes empty DB as relational', () => {
  const f = fixture();
  let db;
  try {
    let run = runCli(f.dir, 'people', 'create', '--name', '新同事', '--data', f.file, '--json');
    assert.equal(run.status, 0, run.stderr);
    db = new DatabaseSync(f.file, { readOnly: true });
    assert.ok(!fields(db).includes('payload'));
    assert.equal(readPeople(db).find((p) => p.name === '新同事').createdBy, 'CLI');
    db.close();
    db = null;
    run = runCli(f.dir, 'people', 'list', '--all', '--data', f.file, '--json');
    assert.equal(run.status, 0, run.stderr);
    assert.ok(JSON.parse(run.stdout).some((p) => p.name === '新同事'));
  } finally {
    db?.close();
    f.cleanup();
  }
});

test('relational backup import and reset preserve valid backups', () => {
  const f = fixture();
  let db;
  try {
    const src = path.join(f.dir, 'source.db');
    const target = path.join(f.dir, 'target.db');
    const source = openDatabase(src);
    writeWorkspaceToDb(source, { projects: [], people: [cliPerson], workItems: [], signals: [], meetings: [], files: [], contracts: [], worklogs: [], reportSnapshots: [], notifications: [], notes: [], milestones: [], risks: [], mentionTodos: [] });
    source.close();
    db = openDatabase(target);
    db.close();
    db = null;
    replaceDatabaseContentsInPlace({ targetDbPath: target, validatedSourceDbPath: src, currentBackupPath: path.join(f.dir, 'before-import.db') });
    db = openDatabase(target);
    assert.deepEqual(readWorkspaceFromDb(db).people, [cliPerson]);
    db.close();
    db = null;
    resetDatabaseContentsInPlace({ targetDbPath: target, currentBackupPath: path.join(f.dir, 'before-reset.db') });
    db = openDatabase(target);
    assert.ok(!fields(db).includes('payload'));
    assert.deepEqual(readWorkspaceFromDb(db).people.map((p) => p.id), ['U-ME']);
  } finally {
    db?.close();
    f.cleanup();
  }
});

test('standalone person and tag changes roll back together on a tag failure', () => {
  const f = fixture();
  let db;
  try {
    db = openDatabase(f.file);
    upsertPerson(db, cliPerson, 0);
    db.exec("CREATE TRIGGER fail_tag BEFORE INSERT ON person_tags WHEN NEW.value='失败标签' BEGIN SELECT RAISE(ABORT, 'tag failure'); END");
    assert.throws(() => upsertPerson(db, { ...cliPerson, name: '不能提交的新姓名', tags: ['失败标签'] }, 0), /tag failure/);
    assert.deepEqual(readPeople(db), [cliPerson]);
    assert.equal(db.isTransaction, false);
    deletePerson(db, cliPerson.id);
    assert.equal(readPeople(db).some((p) => p.id === cliPerson.id), false);
  } finally {
    db?.close();
    f.cleanup();
  }
});
