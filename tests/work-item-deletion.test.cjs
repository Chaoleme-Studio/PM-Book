const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { openDatabase, readWorkspaceFromDb, writeWorkspaceToDb, saveWorkspaceSafe, deleteWorkItemAtomic } = require('../build/dist-electron/db.js');

function fixture() {
  const item = (id, title, parentId, extra = {}) => ({ id, title, parentId, type: id === 'WI-001' ? '需求' : '任务',
    projectId: 'P-001', relatedProjectIds: [], status: '进行中', ownerId: 'U-ME', raisedAt: '2028-01-01',
    raisedPrecision: 'day', lastMovedAt: '2028-01-01', summary: '', sources: [], actions: [], activities: [], fileIds: [], ...extra });
  return {
    workspaceUid: 'ws-delete-test', hoursPerDay: 8, theme: 'light', tabs: [], activeTabId: 'T-1',
    projects: [{ id: 'P-001', name: '测试项目', code: 'T', usedDays: 1.5 }], people: [{ id: 'U-ME', name: '我', tags: [] }],
    workItems: [
      item('WI-001', '父需求', null, { contractId: 'CT-001', contractScope: 'in', activities: [{ id: 'ACT-1', worklogId: 'WL-1' }] }),
      item('WI-002', '子任务', 'WI-001'),
      item('WI-003', '其他事项', null, { linkedItemIds: ['WI-001'] }),
    ],
    worklogs: [
      { id: 'WL-1', personId: 'U-ME', projectId: 'P-001', itemId: 'WI-001', date: '2028-01-01', hours: 8, note: '父级工时' },
      { id: 'WL-2', personId: 'U-ME', projectId: 'P-001', itemId: 'WI-002', date: '2028-01-02', hours: 4, note: '继承父级合同' },
    ],
    contracts: [{ id: 'CT-001', projectId: 'P-001', name: '合同', modules: [], clauses: [{ no: '1', linkedItemIds: ['WI-001'] }] }],
    files: [{ id: 'F-1', projectId: 'P-001', name: '原文件.txt', linkedItems: ['WI-001'], activityId: 'ACT-1' }],
    meetings: [{ id: 'MTG-1', projectId: 'P-001', title: '会议', candidates: [{ id: 'C-1', targetItemId: 'WI-001', confirmed: true, mode: 'append' }] }],
    risks: [{ id: 'RSK-1', projectId: 'P-001', linkedItemId: 'WI-001' }],
    mentionTodos: [{ id: 'MTD-1', sourceKind: 'meeting', targetItemId: 'WI-001' }],
    reportSnapshots: [{ id: 'R-1', period: '历史报告', summary: '原始快照', referenceIds: { itemIds: ['WI-001'] } }],
    signals: [], notifications: [], notes: [], milestones: [], workspaceConfig: {},
  };
}

test('atomic delete rejects stale revisions and preserves selected children, worklog attribution, references and real files', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pmbook-delete-'));
  const dbPath = path.join(dir, 'workspace.db');
  const realFile = path.join(dir, '原文件.txt');
  fs.writeFileSync(realFile, '保留原件');
  const db = openDatabase(dbPath);
  const other = openDatabase(dbPath);
  try {
    writeWorkspaceToDb(db, fixture());
    const base = readWorkspaceFromDb(db);
    const external = structuredClone(base);
    external.workItems.find((entry) => entry.id === 'WI-001').title = '外部修改';
    saveWorkspaceSafe(other, external, { baseRevision: base.revision, baseSnapshot: base, expectedWorkspaceUid: base.workspaceUid });
    assert.throws(() => deleteWorkItemAtomic(db, { itemId: 'WI-001', expectedWorkspaceUid: base.workspaceUid,
      expectedRevision: base.revision, deleteChildren: false, deleteWorklogs: false }), /发生变化/);
    let current = readWorkspaceFromDb(db);
    assert.equal(current.workItems.find((entry) => entry.id === 'WI-001').title, '外部修改');
    assert.equal(current.worklogs[0].itemId, 'WI-001');
    const result = deleteWorkItemAtomic(db, { itemId: 'WI-001', expectedWorkspaceUid: current.workspaceUid,
      expectedRevision: current.revision, deleteChildren: false, deleteWorklogs: false });
    current = result.data;
    assert.deepEqual(result.deletedItemIds, ['WI-001']);
    assert.equal(current.workItems.find((entry) => entry.id === 'WI-002').parentId, null);
    assert.equal(current.workItems.find((entry) => entry.id === 'WI-002').contractId, 'CT-001', '保留子项自身也要固定原合同归属');
    assert.equal(current.workItems.find((entry) => entry.id === 'WI-002').contractScope, 'in');
    const parentLog = current.worklogs.find((entry) => entry.id === 'WL-1');
    const childLog = current.worklogs.find((entry) => entry.id === 'WL-2');
    assert.equal(parentLog.itemId, '');
    assert.equal(parentLog.itemTitle, '外部修改');
    assert.equal(parentLog.contractId, 'CT-001');
    assert.equal(parentLog.contractModuleId, '');
    assert.equal(parentLog.contractScope, 'in');
    assert.equal(childLog.itemId, 'WI-002');
    assert.equal(childLog.contractId, 'CT-001', '子项上提前的无模块合同归属须保留');
    assert.equal(childLog.contractScope, 'in');
    assert.deepEqual(current.files[0].linkedItems, []);
    assert.equal(current.files[0].activityId, undefined);
    assert.deepEqual(current.contracts[0].clauses[0].linkedItemIds, []);
    assert.equal(current.meetings[0].candidates[0].targetItemId, '');
    assert.equal(current.risks[0].linkedItemId, undefined);
    assert.equal(current.mentionTodos[0].targetItemId, undefined);
    assert.deepEqual(current.reportSnapshots[0].referenceIds.itemIds, ['WI-001']);
    assert.equal(fs.readFileSync(realFile, 'utf8'), '保留原件');
    assert.deepEqual(readWorkspaceFromDb(db).worklogs, current.worklogs);
  } finally {
    other.close(); db.close(); fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('reparented children preserve inherited module and contract scope without changing explicitly unassigned children', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pmbook-delete-attribution-'));
  const db = openDatabase(path.join(dir, 'workspace.db'));
  try {
    const data = fixture();
    data.contracts[0].modules.push({ id: 'MOD-1', name: '合同外模块', scope: 'in' });
    data.contracts.push({ id: 'CT-2', projectId: 'P-001', name: '其他合同', modules: [{ id: 'MOD-2', name: '上级模块', scope: 'in' }], clauses: [] });
    data.workItems.push({ ...data.workItems[0], id: 'WI-ROOT', title: '更上级', parentId: null, contractId: 'CT-2', contractModuleId: 'MOD-2', contractScope: 'in', activities: [] });
    Object.assign(data.workItems[0], { parentId: 'WI-ROOT', contractId: 'CT-001', contractModuleId: 'MOD-1', contractScope: 'out' });
    data.workItems.push({ ...data.workItems[1], id: 'WI-UNASSIGNED', title: '明确不归属', attributionMode: 'unassigned', contractScope: 'out' });
    data.workItems.push({ ...data.workItems[1], id: 'WI-GRANDCHILD', title: '子项的子项', parentId: 'WI-002', type: '任务' });
    writeWorkspaceToDb(db, data);
    const current = readWorkspaceFromDb(db);
    const result = deleteWorkItemAtomic(db, { itemId: 'WI-001', expectedWorkspaceUid: current.workspaceUid,
      expectedRevision: current.revision, deleteChildren: false, deleteWorklogs: false });
    const child = result.data.workItems.find((entry) => entry.id === 'WI-002');
    assert.equal(child.parentId, 'WI-ROOT');
    assert.equal(child.attributionMode, 'custom');
    assert.equal(child.contractId, 'CT-001');
    assert.equal(child.contractModuleId, 'MOD-1');
    assert.equal(child.contractScope, 'out');
    const unassigned = result.data.workItems.find((entry) => entry.id === 'WI-UNASSIGNED');
    assert.equal(unassigned.parentId, 'WI-ROOT');
    assert.equal(unassigned.attributionMode, 'unassigned');
    assert.equal(unassigned.contractScope, 'out');
    assert.equal(result.data.workItems.find((entry) => entry.id === 'WI-GRANDCHILD').parentId, 'WI-002');
    assert.equal(readWorkspaceFromDb(db).workItems.find((entry) => entry.id === 'WI-002').contractModuleId, 'MOD-1');
  } finally { db.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});

test('deeper descendants retain scope even when their direct parent attribution does not change', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pmbook-delete-descendant-scope-'));
  const db = openDatabase(path.join(dir, 'workspace.db'));
  try {
    const data = fixture();
    data.contracts[0].modules.push({ id: 'MOD-IN', name: '合同内模块', scope: 'in' }, { id: 'MOD-OUT', name: '合同外模块', scope: 'out' });
    data.workItems.push({ ...data.workItems[0], id: 'WI-ROOT', title: '上级', parentId: null, contractId: 'CT-001', contractModuleId: 'MOD-IN', contractScope: undefined, activities: [] });
    Object.assign(data.workItems[0], { parentId: 'WI-ROOT', contractId: '', contractModuleId: '', contractScope: 'in' });
    data.workItems.push({ ...data.workItems[1], id: 'WI-GRANDCHILD', title: '合同外模块的孙项', parentId: 'WI-002', contractId: 'CT-001', contractModuleId: 'MOD-OUT', contractScope: undefined, attributionMode: 'custom' });
    writeWorkspaceToDb(db, data);
    const current = readWorkspaceFromDb(db);
    const result = deleteWorkItemAtomic(db, { itemId: 'WI-001', expectedWorkspaceUid: current.workspaceUid,
      expectedRevision: current.revision, deleteChildren: false, deleteWorklogs: false });
    const child = result.data.workItems.find((entry) => entry.id === 'WI-002');
    const grandchild = result.data.workItems.find((entry) => entry.id === 'WI-GRANDCHILD');
    assert.equal(child.parentId, 'WI-ROOT');
    assert.equal(child.attributionMode, undefined, '直接子项有效归属未变时不用固化');
    assert.equal(grandchild.parentId, 'WI-002');
    assert.equal(grandchild.contractModuleId, 'MOD-OUT');
    assert.equal(grandchild.contractScope, 'in', '后代原本继承的合同内范围不得变为模块默认的合同外');
    assert.equal(readWorkspaceFromDb(db).workItems.find((entry) => entry.id === 'WI-GRANDCHILD').contractScope, 'in');
  } finally { db.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});

test('CLI preview and revision-checked delete share the desktop transaction semantics', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pmbook-delete-cli-'));
  const dbPath = path.join(dir, 'workspace.db');
  const db = openDatabase(dbPath);
  const run = (...args) => spawnSync(process.execPath, [path.resolve('scripts/pmbook-cli.mjs'), ...args, '--data', dbPath, '--json'],
    { encoding: 'utf8', env: { ...process.env, PMBOOK_DATA: '', PMBOOK_DB: '' } });
  try {
    writeWorkspaceToDb(db, fixture());
    const first = run('items', 'delete-preview', '--id', 'WI-001');
    assert.equal(first.status, 0, first.stderr);
    const preview = JSON.parse(first.stdout);
    const update = run('items', 'update', '--id', 'WI-001', '--title', '并发更新');
    assert.equal(update.status, 0, update.stderr);
    const args = ['items', 'delete', '--id', 'WI-001', '--workspace-uid', preview.workspaceUid,
      '--if-revision', String(preview.revision), '--children', 'delete', '--worklogs', 'delete', '--confirm', 'true'];
    const stale = run(...args);
    assert.notEqual(stale.status, 0);
    assert.match(stale.stderr, /发生变化/);
    assert.equal(readWorkspaceFromDb(db).worklogs.length, 2);
    const current = JSON.parse(run('items', 'delete-preview', '--id', 'WI-001').stdout);
    const deleted = run('items', 'delete', '--id', 'WI-001', '--workspace-uid', current.workspaceUid,
      '--if-revision', String(current.revision), '--children', 'delete', '--worklogs', 'delete', '--confirm', 'true');
    assert.equal(deleted.status, 0, deleted.stderr);
    const after = readWorkspaceFromDb(db);
    assert.deepEqual(after.workItems.map((entry) => entry.id), ['WI-003']);
    assert.equal(after.worklogs.length, 0);
    assert.equal(after.projects[0].usedDays, 0);
    assert.equal(after.files.length, 1);
    assert.equal(after.reportSnapshots.length, 1);
  } finally {
    db.close(); fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('CLI reassigning a retained worklog clears its deleted item title', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pmbook-delete-cli-reassign-'));
  const dbPath = path.join(dir, 'workspace.db');
  const db = openDatabase(dbPath);
  const run = (...args) => spawnSync(process.execPath, [path.resolve('scripts/pmbook-cli.mjs'), ...args, '--data', dbPath, '--json'],
    { encoding: 'utf8', env: { ...process.env, PMBOOK_DATA: '', PMBOOK_DB: '' } });
  try {
    writeWorkspaceToDb(db, fixture());
    const preview = JSON.parse(run('items', 'delete-preview', '--id', 'WI-001').stdout);
    const deleted = run('items', 'delete', '--id', 'WI-001', '--workspace-uid', preview.workspaceUid,
      '--if-revision', String(preview.revision), '--children', 'keep', '--worklogs', 'keep', '--confirm', 'true');
    assert.equal(deleted.status, 0, deleted.stderr);
    assert.equal(readWorkspaceFromDb(db).worklogs.find((entry) => entry.id === 'WL-1').itemTitle, '父需求');
    const reassigned = run('worklogs', 'update', '--id', 'WL-1', '--item', 'WI-002');
    assert.equal(reassigned.status, 0, reassigned.stderr);
    const log = readWorkspaceFromDb(db).worklogs.find((entry) => entry.id === 'WL-1');
    assert.equal(log.itemId, 'WI-002');
    assert.equal(log.itemTitle, undefined);
  } finally { db.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});

test('deletion helper is available from the packaged app directory layout', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pmbook-delete-pack-'));
  try {
    const app = path.join(dir, 'resources', 'app');
    fs.mkdirSync(path.join(app, 'build', 'dist-electron'), { recursive: true });
    fs.mkdirSync(path.join(app, 'scripts'), { recursive: true });
    fs.mkdirSync(path.join(app, 'packages'), { recursive: true });
    fs.mkdirSync(path.join(app, 'node_modules'), { recursive: true });
    fs.copyFileSync(path.resolve('build/dist-electron/db.js'), path.join(app, 'build', 'dist-electron', 'db.js'));
    fs.copyFileSync(path.resolve('scripts/work-item-deletion.cjs'), path.join(app, 'scripts', 'work-item-deletion.cjs'));
    fs.cpSync(path.resolve('packages/core'), path.join(app, 'packages', 'core'), {
      recursive: true,
      filter: (source) => path.basename(source) !== 'node_modules',
    });
    fs.cpSync(path.resolve('packages/sqlite'), path.join(app, 'packages', 'sqlite'), {
      recursive: true,
      filter: (source) => path.basename(source) !== 'node_modules',
    });
    fs.cpSync(path.dirname(require.resolve('drizzle-orm')), path.join(app, 'node_modules', 'drizzle-orm'), { recursive: true });
    const packagedDb = require(path.join(app, 'build', 'dist-electron', 'db.js'));
    const db = packagedDb.openDatabase(path.join(dir, 'packaged.db'));
    try {
      packagedDb.writeWorkspaceToDb(db, fixture());
      const data = packagedDb.readWorkspaceFromDb(db);
      const result = packagedDb.deleteWorkItemAtomic(db, { itemId: 'WI-001', expectedWorkspaceUid: data.workspaceUid,
        expectedRevision: data.revision, deleteChildren: false, deleteWorklogs: false });
      assert.equal(result.deletedItemIds[0], 'WI-001');
    } finally { db.close(); }
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
