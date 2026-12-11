'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');
const { DatabaseSync } = require('node:sqlite');
const { WORKSPACE_SCHEMA } = require('../packages/sqlite/src/schema.cjs');

function fixture() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pmbook-home-move-'));
  const profile = path.join(dir, 'profile'), source = path.join(profile, '.pmbook');
  const externalDb = path.join(dir, 'separate-database'), target = path.join(dir, 'new-home');
  for (const folder of [source, externalDb, target, path.join(source, 'backups'), path.join(source, 'drafts'),
    path.join(source, '媒体资料'), path.join(source, 'electron')]) fs.mkdirSync(folder, { recursive: true });
  fs.writeFileSync(path.join(source, 'config.json'), JSON.stringify({ dbDir: externalDb, projectBaseDir: 'independent-project-root', showTray: false }));
  fs.writeFileSync(path.join(source, 'backups', 'keep.txt'), 'backup');
  fs.writeFileSync(path.join(source, 'drafts', 'draft.json'), '{"draft":true}');
  fs.writeFileSync(path.join(source, 'electron', 'profile-setting'), 'setting');
  const bytes = Buffer.from('global media contents');
  fs.writeFileSync(path.join(source, '媒体资料', 'image.png'), bytes);
  const sha = crypto.createHash('sha256').update(bytes).digest('hex');
  const db = new DatabaseSync(path.join(externalDb, 'pmbook.db'));
  db.exec(WORKSPACE_SCHEMA);
  const meta = db.prepare('INSERT OR REPLACE INTO meta(key,value) VALUES(?,?)');
  for (const [key, value] of [['initialized', '1'], ['workspace_uid', 'ws-home-move'], ['revision', '7']]) meta.run(key, value);
  db.prepare('INSERT INTO projects(id,name,root_path) VALUES(?,?,?)').run('P-1', '独立项目', path.join(dir, 'project'));
  db.prepare('INSERT INTO note_media(id,note_id,project_id,relative_path,root_snapshot,original_name,sha256,created_at) VALUES(?,?,?,?,?,?,?,?)')
    .run('M-1', 'N-1', '', '媒体资料/image.png', source, 'image.png', sha, '2026-01-01');
  db.close();
  const env = { ...process.env, HOME: profile, USERPROFILE: profile, PMBOOK_HOME: '', PMBOOK_DATA: '', PMBOOK_DB: '', NODE_NO_WARNINGS: '1' };
  const run = (...args) => spawnSync(process.execPath, [path.resolve('scripts/pmbook-cli.mjs'), ...args, '--json'], { env, encoding: 'utf8', timeout: 30000 });
  return { dir, profile, source, externalDb, target, env, run, close() {
    assert.equal(path.dirname(dir), path.resolve(os.tmpdir()));
    assert.ok(path.basename(dir).startsWith('pmbook-home-move-'));
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  } };
}

test('CLI moves all data to an empty home, validates it, and can switch back to an existing home', () => {
  const f = fixture();
  try {
    const occupied = path.join(f.dir, 'occupied');
    fs.mkdirSync(occupied); fs.writeFileSync(path.join(occupied, 'keep.txt'), 'untouched');
    const rejected = f.run('config', 'move-home', '--root', occupied);
    assert.notEqual(rejected.status, 0);
    assert.equal(fs.readFileSync(path.join(occupied, 'keep.txt'), 'utf8'), 'untouched');
    assert.equal(fs.existsSync(path.join(f.profile, '.pmbook-location.json')), false);

    const moved = f.run('config', 'move-home', '--root', f.target);
    assert.equal(moved.status, 0, moved.stderr);
    assert.equal(JSON.parse(moved.stdout).homeDir, fs.realpathSync(f.target));
    assert.equal(fs.readFileSync(path.join(f.target, 'backups', 'keep.txt'), 'utf8'), 'backup');
    assert.equal(fs.readFileSync(path.join(f.target, 'drafts', 'draft.json'), 'utf8'), '{"draft":true}');
    assert.equal(fs.readFileSync(path.join(f.target, 'electron', 'profile-setting'), 'utf8'), 'setting');
    assert.equal(fs.readFileSync(path.join(f.target, '媒体资料', 'image.png'), 'utf8'), 'global media contents');
    assert.ok(fs.existsSync(path.join(f.externalDb, 'pmbook.db')), 'original remains available for verification');
    const cfg = JSON.parse(fs.readFileSync(path.join(f.target, 'config.json'), 'utf8'));
    assert.equal(cfg.dbDir, ''); assert.equal(cfg.projectBaseDir, 'independent-project-root'); assert.equal(cfg.showTray, false);
    const db = new DatabaseSync(path.join(f.target, 'pmbook.db'), { readOnly: true });
    try {
      assert.equal(db.prepare('SELECT root_snapshot FROM note_media').get().root_snapshot, fs.realpathSync(f.target));
      assert.equal(db.prepare('SELECT root_path FROM projects').get().root_path, path.join(f.dir, 'project'));
      assert.equal(db.prepare('PRAGMA quick_check').get().quick_check, 'ok');
    } finally { db.close(); }
    const selected = f.run('db', 'path');
    assert.equal(selected.status, 0, selected.stderr);
    assert.equal(JSON.parse(selected.stdout).dbPath, path.join(fs.realpathSync(f.target), 'pmbook.db'));
    const switched = f.run('config', 'use-home', '--root', f.source);
    assert.equal(switched.status, 0, switched.stderr);
    assert.equal(JSON.parse(switched.stdout).homeDir, fs.realpathSync(f.source));
    const old = f.run('db', 'path');
    assert.equal(JSON.parse(old.stdout).dbPath, path.join(f.externalDb, 'pmbook.db'));
  } finally { f.close(); }
});

test('active processes block a full home move and a missing selected home fails closed', async () => {
  const f = fixture();
  const moduleFile = path.resolve('packages/sqlite/src/home-location.cjs');
  const holder = spawn(process.execPath, ['-e', `const lease=require(${JSON.stringify(moduleFile)}).acquireHomeLease();console.log('ready');process.stdin.once('data',()=>{lease.close();process.exit(0)})`], { env: f.env, stdio: ['pipe', 'pipe', 'pipe'] });
  try {
    await new Promise((resolve, reject) => {
      holder.stdout.once('data', resolve);
      holder.once('error', reject);
      holder.once('exit', (code) => { if (code) reject(new Error(`lock holder exited ${code}`)); });
    });
    const rejected = f.run('config', 'move-home', '--root', f.target);
    assert.notEqual(rejected.status, 0);
    assert.match(rejected.stderr, /仍在使用数据目录/);
    assert.equal(fs.existsSync(path.join(f.profile, '.pmbook-location.json')), false);
    holder.stdin.write('close');
    await new Promise((resolve) => holder.once('exit', resolve));
    const moved = f.run('config', 'move-home', '--root', f.target);
    assert.equal(moved.status, 0, moved.stderr);
    const pointer = path.join(f.profile, '.pmbook-location.json');
    fs.writeFileSync(pointer, JSON.stringify({ homeDir: path.join(f.dir, 'unavailable') }));
    const unavailable = f.run('db', 'path');
    assert.notEqual(unavailable.status, 0);
    assert.match(unavailable.stderr, /已阻止回退/);
    assert.ok(fs.existsSync(path.join(f.externalDb, 'pmbook.db')));
  } finally { holder.kill(); f.close(); }
});
