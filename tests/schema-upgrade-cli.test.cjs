'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { spawnSync } = require('node:child_process');
const { DatabaseSync } = require('node:sqlite');
const { WORKSPACE_SCHEMA } = require('../packages/sqlite/src/schema.cjs');
const previousSchema = fs.readFileSync(path.join(__dirname, 'fixtures/workspace-schema-v4.sql'), 'utf8');

test('CLI refuses an older relational schema without modifying it and still accepts current databases', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pmbook-schema-check-'));
  const oldFile = path.join(dir, 'previous.db');
  const db = new DatabaseSync(oldFile);
  db.exec(previousSchema);
  db.exec(`INSERT INTO meta(key,value) VALUES('initialized','1'),('workspace_uid','ws-cli-check'),('revision','7');
    INSERT INTO work_items(id,type,title,contract_ref_id) VALUES('WI-1','任务','原事项','CT-1');
    INSERT INTO work_item_sources(item_id,position,type,label) VALUES('WI-1',0,'手工记录','原始来源');`);
  db.close();
  const run = (target) => spawnSync(process.execPath, [path.resolve('scripts/pmbook-cli.mjs'), 'db', 'upgrade', '--data', target, '--json'],
    { encoding: 'utf8', env: { ...process.env, NODE_NO_WARNINGS: '1', PMBOOK_HOME: path.join(dir, 'home') } });
  const hash = (file) => createHash('sha256').update(fs.readFileSync(file)).digest('hex');
  try {
    const before = hash(oldFile);
    const rejected = run(oldFile);
    assert.notEqual(rejected.status, 0);
    assert.match(rejected.stderr, /版本标记不匹配/);
    assert.equal(hash(oldFile), before);
    const old = new DatabaseSync(oldFile, { readOnly: true });
    try {
      assert.equal(old.prepare('SELECT title FROM work_items').get().title, '原事项');
      assert.equal(old.prepare('SELECT label FROM work_item_sources').get().label, '原始来源');
      assert.equal(old.prepare("SELECT COUNT(*) AS n FROM schema_migrations WHERE name='workspace_schema_v5'").get().n, 0);
    } finally { old.close(); }

    const currentFile = path.join(dir, 'current.db');
    const current = new DatabaseSync(currentFile);
    current.exec(WORKSPACE_SCHEMA);
    current.exec(`INSERT INTO meta(key,value) VALUES('initialized','1'),('workspace_uid','ws-current'),('revision','7');
      INSERT INTO work_items(id,type,title) VALUES('WI-1','任务','当前事项');
      INSERT INTO work_item_sources(item_id,position,source_id,label) VALUES('WI-1',0,'SRC-1','当前来源');`);
    current.close();
    const accepted = run(currentFile);
    assert.equal(accepted.status, 0, accepted.stderr);
    assert.equal(JSON.parse(accepted.stdout).revision, 8);
    const check = new DatabaseSync(currentFile, { readOnly: true });
    try {
      assert.equal(check.prepare('SELECT title FROM work_items').get().title, '当前事项');
      assert.equal(check.prepare('SELECT source_id FROM work_item_sources').get().source_id, 'SRC-1');
      assert.equal(check.prepare('PRAGMA quick_check').get().quick_check, 'ok');
    } finally { check.close(); }
    const missing = path.join(dir, 'missing.db');
    assert.notEqual(run(missing).status, 0);
    assert.equal(fs.existsSync(missing), false);
    const empty = path.join(dir, 'empty.db');
    fs.writeFileSync(empty, '');
    assert.notEqual(run(empty).status, 0);
    assert.equal(fs.statSync(empty).size, 0);
  } finally {
    assert.equal(path.dirname(dir), path.resolve(os.tmpdir()));
    assert.ok(path.basename(dir).startsWith('pmbook-schema-check-'));
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
