'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { WORKSPACE_SCHEMA } = require('../packages/sqlite/src/schema.cjs');
const { filesCreateDDL, filesTableState, readFiles, upsertFile, deleteFileReference } = require('../packages/sqlite/src/files.cjs');
const { milestonesCreateDDL, milestonesTableState, readMilestones, upsertMilestone, deleteMilestone } = require('../packages/sqlite/src/milestones.cjs');
const { readWorkItems, upsertWorkItem } = require('../packages/sqlite/src/work-items.cjs');

const file = {
  id: 'F-1', projectId: 'P-1', folder: '04 工作记录/商品', relativePath: '04 工作记录/商品/测试📎.png',
  name: '测试📎.png', size: '2.3 KB', sizeBytes: 2304, mtimeMs: 1760000000123.25, sha256Prefix: 'abc000def', updatedAt: '2026-12-10', ext: 'png',
  status: 'missing', acceptanceCode: '03', linkedItems: ['WI-2', 'WI-missing', 'WI-2'], activityId: 'ACT-old', workItemDir: '项目/合同/商品',
  isImage: false, absolutePath: '\\\\server\\共享\\商品\\测试📎.png', expectedPath: 'D:\\旧地址\\测试.png', detectedCandidate: 'D:\\新地址\\测试.png', preview: '历史预览',
};
const milestone = {
  id: 'MS-1', sampleFixtureKey: 'module-trial', projectId: 'P-1', contractId: 'CT-1', contractModuleId: 'MOD-missing',
  phase: '试运行', title: '商品标准化上线', targetDate: '2026-12-31', completedDate: '2027-01-02', status: '已完成', ownerId: 'U-missing',
  deliverables: '说明', fileIds: ['F-1', 'F-missing', 'F-1'], note: '备注', createdBy: 'CLI', updatedBy: '外部 AI', source: 'cli',
};

test('relational files and milestones preserve all fields, ordered broken references and actual local files', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pmbook-files-milestones-'));
  const db = new DatabaseSync(':memory:');
  try {
    db.exec('PRAGMA foreign_keys=ON');
    db.exec(WORKSPACE_SCHEMA);
    const physical = path.join(dir, 'real-file.txt');
    fs.writeFileSync(physical, '内容不得丢失');
    const physicalRef = { ...file, id: 'F-physical', absolutePath: physical, sizeBytes: 0, mtimeMs: 1.125, isImage: true, linkedItems: [] };
    const oldMs = { ...milestone, id: 'MS-old' };
    delete oldMs.fileIds;
    db.exec('BEGIN IMMEDIATE');
    upsertFile(db, file, 0);
    upsertFile(db, physicalRef, 1);
    upsertMilestone(db, milestone, 0);
    upsertMilestone(db, oldMs, 1);
    upsertWorkItem(db, { id: 'WI-2', projectId: 'P-1', status: '进行中', ownerId: 'U-ME', fileIds: ['F-physical'] }, 0);
    db.exec('COMMIT');

    assert.equal(filesTableState(db), 'relational');
    assert.equal(milestonesTableState(db), 'relational');
    assert.deepEqual(readFiles(db), [file, physicalRef]);
    assert.deepEqual(readMilestones(db), [milestone, { ...oldMs, fileIds: [] }]);
    for (const table of ['files', 'milestones']) {
      const cols = db.prepare(`PRAGMA table_info('${table}')`).all().map((row) => row.name);
      assert.ok(!cols.includes('payload') && !cols.includes('present_json') && !cols.includes('extra_json'));
    }
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);

    db.exec('BEGIN IMMEDIATE');
    deleteFileReference(db, 'F-physical');
    db.exec('COMMIT');
    assert.equal(fs.readFileSync(physical, 'utf8'), '内容不得丢失');
    assert.equal(readWorkItems(db).find((item) => item.id === 'WI-2').fileIds[0], 'F-physical');
    db.exec('BEGIN IMMEDIATE');
    deleteFileReference(db, 'F-1');
    db.exec('COMMIT');
    assert.deepEqual(readMilestones(db)[0].fileIds, ['F-1', 'F-missing', 'F-1']);
    db.exec('BEGIN IMMEDIATE');
    deleteMilestone(db, 'MS-1');
    db.exec('COMMIT');
    assert.equal(fs.readFileSync(physical, 'utf8'), '内容不得丢失');
  } finally {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('transactional writes modify only differing positions and preserve large ordered relations', () => {
  const db = new DatabaseSync(':memory:');
  try {
    db.exec('PRAGMA foreign_keys=ON');
    db.exec(filesCreateDDL);
    db.exec(milestonesCreateDDL);
    const many = { ...file, linkedItems: Array.from({ length: 1500 }, (_, i) => `WI-${i}`) };
    assert.throws(() => upsertFile(db, many, 0), /事务/);
    assert.throws(() => upsertMilestone(db, milestone, 0), /事务/);
    db.exec('BEGIN IMMEDIATE');
    upsertFile(db, many, 0);
    upsertMilestone(db, milestone, 0);
    db.exec('COMMIT');
    db.exec("CREATE TABLE audits(op TEXT); CREATE TRIGGER count_link_update AFTER UPDATE ON file_linked_items BEGIN INSERT INTO audits VALUES('update'); END; CREATE TRIGGER count_link_insert AFTER INSERT ON file_linked_items BEGIN INSERT INTO audits VALUES('insert'); END; CREATE TRIGGER count_link_delete AFTER DELETE ON file_linked_items BEGIN INSERT INTO audits VALUES('delete'); END");
    db.exec('BEGIN IMMEDIATE');
    upsertFile(db, many, 0);
    upsertFile(db, { ...many, name: '更名' }, 0);
    db.exec('COMMIT');
    assert.deepEqual(db.prepare('SELECT * FROM audits').all(), []);
    const changed = structuredClone(many);
    changed.linkedItems[777] = 'WI-different';
    db.exec('BEGIN IMMEDIATE');
    upsertFile(db, changed, 0);
    db.exec('COMMIT');
    assert.deepEqual(db.prepare('SELECT op FROM audits').all().map((row) => row.op), ['update']);
    assert.deepEqual(readFiles(db)[0].linkedItems, changed.linkedItems);
    db.exec('DELETE FROM audits');
    const trimmed = { ...changed, linkedItems: changed.linkedItems.slice(0, 1498) };
    db.exec('BEGIN IMMEDIATE');
    upsertFile(db, trimmed, 0);
    db.exec('COMMIT');
    assert.deepEqual(db.prepare('SELECT op FROM audits').all().map((row) => row.op), ['delete', 'delete']);
    assert.deepEqual(readFiles(db)[0].linkedItems, trimmed.linkedItems);
    db.exec("CREATE TRIGGER reject_link BEFORE INSERT ON file_linked_items WHEN NEW.item_id='bad' BEGIN SELECT RAISE(ABORT,'reject link'); END");
    db.exec('BEGIN IMMEDIATE');
    assert.throws(() => upsertFile(db, { ...trimmed, name: '不应提交', linkedItems: [...trimmed.linkedItems, 'bad'] }, 0), /reject link/);
    db.exec('ROLLBACK');
    assert.equal(readFiles(db)[0].name, file.name);
    assert.deepEqual(readFiles(db)[0].linkedItems, trimmed.linkedItems);
  } finally {
    db.close();
  }
});

test('unknown fields, invalid data and legacy payload tables are rejected cleanly', () => {
  const db = new DatabaseSync(':memory:');
  try {
    db.exec(filesCreateDDL);
    db.exec(milestonesCreateDDL);
    for (const bad of [{ ...file, unknown: { data: 'x' } }, { ...file, mtimeMs: null }, { ...file, isImage: 'false' }, { ...file, linkedItems: ['WI-1', 42] }]) {
      db.exec('BEGIN IMMEDIATE');
      assert.throws(() => upsertFile(db, bad, 0));
      db.exec('ROLLBACK');
    }
    db.exec('BEGIN IMMEDIATE');
    assert.throws(() => upsertMilestone(db, { ...milestone, unknown: 'x' }, 0), /未映射/);
    db.exec('ROLLBACK');
    assert.deepEqual(readFiles(db), []);
    assert.deepEqual(readMilestones(db), []);
  } finally {
    db.close();
  }

  const legacy = new DatabaseSync(':memory:');
  try {
    legacy.exec('CREATE TABLE files(id TEXT PRIMARY KEY,payload TEXT NOT NULL); CREATE TABLE milestones(id TEXT PRIMARY KEY,payload TEXT NOT NULL)');
    assert.equal(filesTableState(legacy), 'legacy');
    assert.equal(milestonesTableState(legacy), 'legacy');
    assert.throws(() => readFiles(legacy), /payload/);
    assert.throws(() => readMilestones(legacy), /payload/);
  } finally {
    legacy.close();
  }
});

test('missing optional values and finite numbers roundtrip without synthetic IDs', () => {
  const db = new DatabaseSync(':memory:');
  try {
    db.exec('PRAGMA foreign_keys=ON');
    db.exec(filesCreateDDL);
    db.exec(milestonesCreateDDL);
    db.exec('BEGIN IMMEDIATE');
    upsertFile(db, { id: 'F-min', sizeBytes: -0, mtimeMs: 0.03125 }, 0);
    upsertMilestone(db, { id: 'MS-min' }, 0);
    db.exec('COMMIT');
    assert.deepEqual(readFiles(db), [{ id: 'F-min', sizeBytes: 0, mtimeMs: 0.03125, linkedItems: [] }]);
    assert.deepEqual(readMilestones(db), [{ id: 'MS-min', fileIds: [] }]);
    db.exec('BEGIN IMMEDIATE');
    assert.throws(() => upsertFile(db, { id: 'bad', sizeBytes: Infinity }, 0), /有限数字/);
    db.exec('ROLLBACK');
  } finally {
    db.close();
  }
});

test('real sample workspace files and contract-module milestones save and reload', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pmbook-files-milestones-seed-'));
  const db = new DatabaseSync(':memory:');
  let server;
  try {
    db.exec(filesCreateDDL);
    db.exec(milestonesCreateDDL);
    const { createServer } = await import('vite');
    server = await createServer({ configFile: path.resolve('vite.config.ts'), cacheDir: path.join(dir, 'vite'), server: { middlewareMode: true, hmr: false, ws: false }, appType: 'custom', logLevel: 'silent' });
    const { createSeedWorkspace } = await server.ssrLoadModule('/src/data/seed.ts');
    const sample = JSON.parse(JSON.stringify(createSeedWorkspace()));
    assert.ok(sample.files.length > 0 && sample.milestones.some((entry) => entry.contractModuleId));
    db.exec('BEGIN IMMEDIATE');
    sample.files.forEach((entry, index) => upsertFile(db, entry, index));
    sample.milestones.forEach((entry, index) => upsertMilestone(db, entry, index));
    db.exec('COMMIT');
    assert.deepEqual(readFiles(db), sample.files);
    assert.deepEqual(readMilestones(db), sample.milestones.map((entry) => ({ ...entry, fileIds: entry.fileIds ?? [] })));
  } finally {
    if (server) await server.close();
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
