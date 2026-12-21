'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { DatabaseSync } = require('node:sqlite');
const { WORKSPACE_SCHEMA } = require('../packages/sqlite/src/schema.cjs');
const { findProjectDirectoryConflict } = require('../packages/core/src/projectDirectories.ts');

test('project folder comparisons distinguish siblings from shared or nested roots across platforms', () => {
  const windows = [{ id: 'P-1', rootPath: 'D:\\项目\\甲' }];
  assert.equal(findProjectDirectoryConflict('d:/项目/甲/子目录', windows, '', true)?.id, 'P-1');
  assert.equal(findProjectDirectoryConflict('D:/项目/乙', windows, '', true), undefined);
  assert.equal(findProjectDirectoryConflict('D:/项目/甲', windows, 'P-1', true), undefined);
  assert.equal(findProjectDirectoryConflict('/', [{ id: 'P-2', rootPath: '/projects/two' }], '', false)?.id, 'P-2');
});

test('CLI configures a machine-local parent for separate project directories without changing other settings', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pmbook-project-base-'));
  const home = path.join(dir, 'home');
  const root = path.join(dir, 'project parent');
  fs.mkdirSync(home);
  fs.mkdirSync(root);
  const configPath = path.join(home, 'config.json');
  fs.writeFileSync(configPath, JSON.stringify({ dbDir: 'existing-db', showTray: false }));
  const run = (...args) => spawnSync(process.execPath, [path.resolve('scripts/pmbook-cli.mjs'), 'config', 'project-base', ...args, '--json'], {
    encoding: 'utf8', env: { ...process.env, PMBOOK_HOME: home, NODE_NO_WARNINGS: '1' },
  });
  try {
    const write = run('--root', root);
    assert.equal(write.status, 0, write.stderr);
    assert.equal(JSON.parse(write.stdout).projectBaseDir, fs.realpathSync(root));
    const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    assert.deepEqual(config, { dbDir: 'existing-db', showTray: false, projectBaseDir: fs.realpathSync(root) });
    const read = run();
    assert.equal(read.status, 0, read.stderr);
    assert.equal(JSON.parse(read.stdout).projectBaseDir, fs.realpathSync(root));
    const invalid = run('--root', path.join(dir, 'missing'));
    assert.notEqual(invalid.status, 0);
    assert.deepEqual(JSON.parse(fs.readFileSync(configPath, 'utf8')), config);
    fs.writeFileSync(configPath, '{invalid');
    assert.notEqual(run('--root', root).status, 0);
    assert.equal(fs.readFileSync(configPath, 'utf8'), '{invalid');
  } finally {
    assert.equal(path.dirname(dir), path.resolve(os.tmpdir()));
    assert.ok(path.basename(dir).startsWith('pmbook-project-base-'));
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('projects cannot share or nest a root, and the parent directory is not used as a project root', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pmbook-project-isolation-'));
  const home = path.join(dir, 'home'), base = path.join(dir, 'projects'), first = path.join(base, '项目一'), second = path.join(base, '项目二');
  for (const folder of [home, first, second]) fs.mkdirSync(folder, { recursive: true });
  fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify({ projectBaseDir: base }));
  const file = path.join(home, 'pmbook.db');
  const db = new DatabaseSync(file);
  db.exec(WORKSPACE_SCHEMA);
  db.exec("INSERT INTO meta(key,value) VALUES('initialized','1'),('workspace_uid','ws-project-isolation'),('revision','1')");
  db.prepare('INSERT INTO projects(id,name,root_path) VALUES(?,?,?)').run('P-001', '项目一', first);
  db.close();
  const run = (root) => spawnSync(process.execPath, [path.resolve('scripts/pmbook-cli.mjs'), 'projects', 'create',
    '--name', '新项目', '--data', file, '--root', root, '--json'], { encoding: 'utf8', env: { ...process.env, PMBOOK_HOME: home, NODE_NO_WARNINGS: '1' } });
  try {
    for (const root of [base, first, path.join(first, '子目录')]) {
      const rejected = run(root);
      assert.notEqual(rejected.status, 0);
      assert.match(rejected.stderr, /独立.*文件夹|目录重叠/);
    }
    const created = run(second);
    assert.equal(created.status, 0, created.stderr);
    assert.equal(JSON.parse(created.stdout).project.rootPath, second);
    const read = new DatabaseSync(file, { readOnly: true });
    try { assert.equal(read.prepare('SELECT COUNT(*) n FROM projects').get().n, 2); } finally { read.close(); }
  } finally {
    assert.equal(path.dirname(dir), path.resolve(os.tmpdir()));
    assert.ok(path.basename(dir).startsWith('pmbook-project-isolation-'));
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('ensureProjectSubdir creates a single direct child folder inside projectBaseDir safely', () => {
  const { ensureProjectSubdir } = require('../build/dist-electron/filesystem.js');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pmbook-subdir-'));
  try {
    const created = ensureProjectSubdir(dir, 'PRJ-003 老王的个人事项:v1');
    assert.equal(fs.existsSync(created), true);
    assert.equal(path.dirname(created), fs.realpathSync(dir));
    assert.match(path.basename(created), /^PRJ-003 老王的个人事项_v1$/);
    assert.throws(() => ensureProjectSubdir(dir, '..'), /无效/);
    assert.throws(() => ensureProjectSubdir(path.join(dir, 'nonexistent'), 'child'), /不存在/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
