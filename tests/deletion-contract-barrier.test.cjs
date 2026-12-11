const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { openDatabase, readWorkspaceFromDb, writeWorkspaceToDb, deleteWorkItemAtomic } = require('../build/dist-electron/db.js');

function fixture() {
  const item = (id, parentId, extra = {}) => ({ id, title: id, parentId, type: id === 'WI-CHILD' ? '任务' : '需求',
    projectId: 'P-001', status: '进行中', ownerId: 'U-ME', relatedProjectIds: [], actions: [], activities: [], fileIds: [], sources: [], ...extra });
  return { workspaceUid: 'ws-barrier', hoursPerDay: 8, theme: 'light', tabs: [], activeTabId: '',
    projects: [{ id: 'P-001', name: '项目' }], people: [{ id: 'U-ME', name: '测试人', tags: [] }],
    workItems: [item('WI-GRANDPARENT', null, { attributionMode: 'custom', contractId: 'CT-001', contractModuleId: 'MOD-001' }),
      item('WI-DELETE', 'WI-GRANDPARENT', { attributionMode: 'unassigned' }),
      item('WI-CHILD', 'WI-DELETE', { attributionMode: 'custom', contractId: 'CT-001', contractModuleId: '' })],
    contracts: [{ id: 'CT-001', projectId: 'P-001', name: '合同', modules: [{ id: 'MOD-001', contractId: 'CT-001', name: '模块', scope: 'in' }], clauses: [] }],
    worklogs: [{ id: 'WL-001', projectId: 'P-001', itemId: 'WI-CHILD', personId: 'U-ME', date: '2028-01-01', hours: 3, note: '原工时' }],
    files: [], meetings: [], risks: [], reportSnapshots: [], signals: [], notifications: [], notes: [], milestones: [], workspaceConfig: {} };
}

for (const method of ['sqlite', 'cli']) {
  test(`${method}: retaining a child preserves contract attribution with no module, including new worklogs`, async () => {
    const { resolveItemAttribution, resolveWorklogAttribution } = await import('../packages/core/src/hierarchyRollup.ts');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pmbook-contract-barrier-'));
    const dbPath = path.join(dir, 'workspace.db');
    const db = openDatabase(dbPath);
    const run = (...args) => {
      const result = spawnSync(process.execPath, [path.resolve('scripts/pmbook-cli.mjs'), ...args, '--data', dbPath, '--json'],
        { encoding: 'utf8', env: { ...process.env, PMBOOK_DATA: '', PMBOOK_DB: '' } });
      assert.equal(result.status, 0, result.stderr);
      return JSON.parse(result.stdout);
    };
    const attribution = (snapshot, id) => resolveItemAttribution(snapshot.workItems.find((entry) => entry.id === id),
      new Map(snapshot.workItems.map((entry) => [entry.id, entry])), snapshot.contracts);
    try {
      writeWorkspaceToDb(db, fixture());
      const before = readWorkspaceFromDb(db);
      const original = attribution(before, 'WI-CHILD');
      assert.equal(original.contractId, 'CT-001');
      assert.equal(original.contractModuleId, '');
      if (method === 'sqlite') {
        deleteWorkItemAtomic(db, { itemId: 'WI-DELETE', expectedWorkspaceUid: before.workspaceUid,
          expectedRevision: before.revision, deleteChildren: false, deleteWorklogs: false });
      } else {
        const preview = run('items', 'delete-preview', '--id', 'WI-DELETE');
        run('items', 'delete', '--id', 'WI-DELETE', '--workspace-uid', preview.workspaceUid,
          '--if-revision', String(preview.revision), '--children', 'keep', '--worklogs', 'keep', '--confirm', 'true');
      }
      let after = readWorkspaceFromDb(db);
      assert.deepEqual(attribution(after, 'WI-CHILD'), original, '上提不能给原先无模块的子项新增模块');
      const oldLog = after.worklogs.find((entry) => entry.id === 'WL-001');
      const itemById = new Map(after.workItems.map((entry) => [entry.id, entry]));
      assert.equal(resolveWorklogAttribution(oldLog, itemById, after.contracts).contractModuleId, '');
      run('worklogs', 'add', '--item', 'WI-CHILD', '--date', '2028-01-02', '--hours', '2', '--note', '新工时');
      const summary = run('analytics', 'summary', '--range', 'all');
      assert.equal(summary.totalHours, 5);
      assert.equal(summary.unassignedModuleHours, 5, 'CLI 后续新增工时也不能落入上级模块');
      after = readWorkspaceFromDb(db);
      const newLog = after.worklogs.find((entry) => entry.note === '新工时');
      assert.equal(resolveWorklogAttribution(newLog, new Map(after.workItems.map((entry) => [entry.id, entry])), after.contracts).contractModuleId, '');
      run('items', 'update', '--id', 'WI-CHILD', '--title', '新标题', '--scope', 'out');
      after = readWorkspaceFromDb(db);
      assert.equal(attribution(after, 'WI-CHILD').contractScope, 'out');
      assert.equal(attribution(after, 'WI-CHILD').contractModuleId, '', '只改标题或范围不得恢复上级模块');
      run('items', 'update', '--id', 'WI-CHILD', '--parent', 'none');
      run('items', 'update', '--id', 'WI-CHILD', '--parent', 'WI-GRANDPARENT');
      after = readWorkspaceFromDb(db);
      assert.equal(attribution(after, 'WI-CHILD').contractModuleId, '', '只换父级保留显式的原归属');
      run('items', 'update', '--id', 'WI-CHILD', '--contract', 'CT-001', '--module', 'MOD-001');
      after = readWorkspaceFromDb(db);
      assert.equal(attribution(after, 'WI-CHILD').contractModuleId, 'MOD-001', '明确选择模块应替换原归属');
      assert.equal(after.workItems.find((entry) => entry.id === 'WI-CHILD').attributionBoundary, undefined);
    } finally { db.close(); fs.rmSync(dir, { recursive: true, force: true }); }
  });
}
