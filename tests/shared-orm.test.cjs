'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { test } = require('node:test');
const { DatabaseSync } = require('node:sqlite');
const { readPeople, upsertPerson, peopleDDL, tagsDDL } = require('../packages/sqlite/src/people.cjs');

const schema = `${peopleDDL};${tagsDDL}`;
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

for (const [driver, open] of [
  ['node:sqlite', (p) => new DatabaseSync(p)],
]) {
  test(`shared Drizzle people repository preserves relational rows and transaction semantics with ${driver}`, () => {
    const db = open(':memory:');
    try {
      db.exec(schema);
      db.exec('BEGIN');
      upsertPerson(db, { id: 'U-01', name: '林嘉', notes: '保留备注', tags: ['团队'] }, 5);
      upsertPerson(db, { id: 'U-2', name: '历史数据', tags: [] }, 6);
      assert.deepEqual(readPeople(db), [
        { id: 'U-01', name: '林嘉', notes: '保留备注', tags: ['团队'] },
        { id: 'U-2', name: '历史数据', tags: [] },
      ]);
      db.exec('ROLLBACK');
      assert.deepEqual(readPeople(db), []);
      assert.throws(() => upsertPerson(db, { id:'U-3', name:'不明扩展', extra:'不可丢' }, 0), /尚未映射/);

      upsertPerson(db, { id: 'U-01', name: '旧名' }, 9);
      db.exec('CREATE TABLE update_audit (id TEXT); CREATE TRIGGER audit_people_update AFTER UPDATE ON people BEGIN INSERT INTO update_audit VALUES (new.id); END');
      upsertPerson(db, { id: 'U-01', name: '旧名' }, 9);
      assert.equal(db.prepare('SELECT COUNT(*) AS n FROM update_audit').get().n, 0);
      upsertPerson(db, { id: 'U-01', name: '新名' }, 2);
      assert.equal(db.prepare('SELECT COUNT(*) AS n FROM update_audit').get().n, 1);
      assert.equal(db.prepare("SELECT sort_order FROM people WHERE id = 'U-01'").get().sort_order, 9);
      upsertPerson(db, { id: 'U-01', name: '新名' }, 2, { updateSortOrder: true });
      assert.equal(db.prepare("SELECT sort_order FROM people WHERE id = 'U-01'").get().sort_order, 2);
      assert.deepEqual(readPeople(db), [{ id: 'U-01', name: '新名', tags: [] }]);
    } finally {
      db.close();
    }
  });

  test(`shared Drizzle people repository reads the caller's snapshot with ${driver}`, () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pmbook-orm-snapshot-'));
    const dbPath = path.join(dir, 'synthetic.sqlite');
    const first = open(dbPath);
    const second = open(dbPath);
    try {
      first.exec('PRAGMA journal_mode=WAL');
      first.exec(schema);
      upsertPerson(first, { id: 'U-1', name: '之前' }, 0);
      first.exec('BEGIN');
      assert.equal(readPeople(first)[0].name, '之前');
      upsertPerson(second, { id: 'U-1', name: '之后' }, 0);
      assert.equal(readPeople(first)[0].name, '之前');
      first.exec('COMMIT');
      assert.equal(readPeople(first)[0].name, '之后');
    } finally {
      second.close();
      first.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
}

test('source CLI and desktop SQLite see the same ORM-backed person data', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pmbook-orm-cli-'));
  const data = path.join(dir, 'isolated.db');
  const cli = path.join(root, 'scripts', 'pmbook-cli.mjs');
  const run = (...args) => {
    const result = spawnSync(process.execPath, [cli, ...args, '--data', data, '--json'], {
      cwd: root, env: isolatedEnv(dir), encoding: 'utf8', timeout: 30_000,
    });
    assert.equal(result.status, 0, result.stderr);
    return JSON.parse(result.stdout);
  };
  try {
    const created = run('people', 'create', '--name', '隔离用户');
    assert.equal(created.person.name, '隔离用户');
    const { openDatabase, readWorkspaceFromDb } = require('../build/dist-electron/db.js');
    const db = openDatabase(data);
    try {
      assert.equal(readWorkspaceFromDb(db).people.find((p) => p.id === created.person.id).name, '隔离用户');
      db.exec('BEGIN IMMEDIATE');
      upsertPerson(db, { ...created.person, name: '桌面已修改' }, 1);
      db.exec('COMMIT');
    } finally {
      db.close();
    }
    assert.equal(run('people', 'list', '--all').find((p) => p.id === created.person.id).name, '桌面已修改');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
