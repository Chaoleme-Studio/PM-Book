const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const cli = path.resolve(__dirname, '..', 'scripts', 'pmbook-cli.mjs');

test('CLI uses SQLite only and rejects JSON targets without changing them', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pmbook-sqlite-only-'));
  try {
    const env = { ...process.env, HOME: dir, USERPROFILE: dir, XDG_CONFIG_HOME: path.join(dir, '.config'), APPDATA: path.join(dir, 'AppData', 'Roaming'), PMBOOK_HOME: '', PMBOOK_DATA: '', PMBOOK_DB: '' };
    const run = (...args) => spawnSync(process.execPath, [cli, ...args], { encoding: 'utf8', env });
    const profileDir = process.platform === 'darwin'
      ? path.join(dir, 'Library', 'Application Support', 'PM Book')
      : process.platform === 'win32'
        ? path.join(env.APPDATA, 'PM Book')
        : path.join(env.XDG_CONFIG_HOME, 'PM Book');
    fs.mkdirSync(profileDir, { recursive: true });
    const oldFile = path.join(profileDir, 'pmbook-workspace.json');
    const contents = '{"projects":[{"name":"do not mutate"}]}\n';
    fs.writeFileSync(oldFile, contents);

    const target = run('db', 'path', '--json');
    assert.equal(target.status, 0, target.stderr);
    assert.equal(JSON.parse(target.stdout).dbPath, path.join(dir, '.pmbook', 'pmbook.db'));
    assert.equal(fs.readFileSync(oldFile, 'utf8'), contents);

    for (const command of [['db', 'path'], ['projects', 'list'], ['projects', 'create', '--name', 'test']]) {
      const rejected = run(...command, '--data', oldFile, '--json');
      assert.notEqual(rejected.status, 0);
      assert.match(rejected.stderr, /JSON.*SQLite|SQLite.*JSON/);
      assert.equal(fs.readFileSync(oldFile, 'utf8'), contents);
    }
    const uppercase = path.join(dir, 'workspace.JSON');
    fs.writeFileSync(uppercase, contents);
    const rejectedUppercase = run('projects', 'create', '--name', 'test', '--data', uppercase);
    assert.notEqual(rejectedUppercase.status, 0);
    assert.equal(fs.readFileSync(uppercase, 'utf8'), contents);

    const disguised = path.join(dir, 'workspace.db');
    fs.writeFileSync(disguised, contents);
    const rejectedDisguised = run('projects', 'create', '--name', 'test', '--data', disguised);
    assert.notEqual(rejectedDisguised.status, 0);
    assert.match(rejectedDisguised.stderr, /不是 SQLite 格式/);
    assert.equal(fs.readFileSync(disguised, 'utf8'), contents);
    assert.equal(fs.existsSync(`${disguised}-wal`), false);
    assert.equal(fs.existsSync(`${disguised}-shm`), false);

    const missingJson = path.join(dir, 'new.json');
    assert.notEqual(run('projects', 'create', '--name', 'test', '--data', missingJson).status, 0);
    assert.equal(fs.existsSync(missingJson), false);

    const dbPath = path.join(dir, 'actual.db');
    const create = run('projects', 'create', '--name', 'SQLite project', '--data', dbPath, '--json');
    assert.equal(create.status, 0, create.stderr);
    const list = run('projects', 'list', '--data', dbPath, '--json');
    assert.equal(list.status, 0, list.stderr);
    assert.equal(JSON.parse(list.stdout)[0].name, 'SQLite project');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
