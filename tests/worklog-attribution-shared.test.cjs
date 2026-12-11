'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createWorklogAttribution, isValidNewWorklogTarget, isValidWorklogTarget, isWorklogProjectCompatible,
  resolveNewWorklogProject, resolveUpdatedWorklogProject } = require('../packages/core/src/worklogAttribution.ts');
const { resolveWorklogAttribution, computeHierarchyRollup } = require('../packages/core/src/hierarchyRollup.ts');
const { deleteWorkItemFromWorkspace } = require('../scripts/work-item-deletion.cjs');

test('worklog target and project rules allow related projects without rewriting stale history', () => {
  const item = { id: 'WI-1', projectId: 'P-1', relatedProjectIds: ['P-2'] };
  const meeting = { id: 'MTG-1', projectId: 'P-3', relatedProjectIds: ['P-2'] };
  assert.equal(isValidNewWorklogTarget('WI-1', '', item, null), true);
  assert.equal(isValidNewWorklogTarget('', 'MTG-1', null, meeting), true);
  assert.equal(isValidNewWorklogTarget('WI-1', 'MTG-1', item, meeting), false);
  assert.equal(isValidNewWorklogTarget('WI-1', '', null, null), false);
  assert.equal(isValidNewWorklogTarget('', '', null, null), false);
  assert.equal(isValidWorklogTarget('WI-DELETED', '', undefined, undefined, false, 'WI-DELETED', ''), true);
  assert.equal(isValidWorklogTarget('WI-DELETED', '', undefined, undefined, true, 'WI-1', ''), false);
  assert.equal(isValidWorklogTarget('', '', undefined, undefined, true, 'WI-1', ''), false);
  assert.equal(isWorklogProjectCompatible('P-2', item), true);
  assert.equal(isWorklogProjectCompatible('P-2', meeting), true);
  assert.equal(isWorklogProjectCompatible('P-3', item), false);
  assert.equal(isWorklogProjectCompatible('', item), true);
  assert.equal(resolveNewWorklogProject('', item), 'P-1');
  assert.equal(resolveNewWorklogProject('P-2', item), 'P-2');
  assert.equal(resolveUpdatedWorklogProject(undefined, 'P-2', false, item), 'P-2');
  assert.equal(resolveUpdatedWorklogProject(undefined, 'P-2', true, meeting), 'P-3');
  assert.equal(resolveUpdatedWorklogProject('', 'P-2', false, item), '');
});

test('only an explicitly selected scope is frozen for new and unassigned worklogs', () => {
  const custom = createWorklogAttribution({ attributionMode: 'custom', contractId: 'C', contractModuleId: 'M' });
  const fixed = createWorklogAttribution({ ...custom, contractScope: 'in' });
  const unassigned = createWorklogAttribution({ attributionMode: 'unassigned' });
  assert.deepEqual(custom, { attributionMode: 'custom', contractId: 'C', contractModuleId: 'M' });
  assert.deepEqual(unassigned, { attributionMode: 'unassigned', contractId: '', contractModuleId: '' });
  assert.equal(createWorklogAttribution({ attributionMode: 'unassigned', contractScope: 'in' }).contractScope, 'in');
  const contracts = [{ id: 'C', modules: [{ id: 'M', scope: 'in' }] }];
  const items = new Map([['I', { id: 'I', projectId: 'P', contractId: 'C', contractModuleId: 'M' }]]);
  const attr = (fields) => resolveWorklogAttribution({ itemId: 'I', projectId: 'P', ...fields }, items, contracts);
  assert.equal(attr(custom).contractScope, 'in');
  assert.equal(attr(unassigned).contractScope, 'out');
  contracts[0].modules[0].scope = 'out';
  assert.equal(attr(custom).contractScope, 'out');
  assert.equal(attr(fixed).contractScope, 'in');
  const other = { id: 'OTHER', scope: 'in' };
  contracts[0].modules.push(other);
  assert.throws(() => attr({ contractId: 'C', contractModuleId: 'OTHER' }), /缺少明确归属方式/);
  assert.equal(attr({ attributionMode: 'custom', contractId: 'C', contractModuleId: 'OTHER' }).contractModuleId, 'OTHER');
  assert.throws(() => attr({ attributionMode: null, contractId: 'C', contractModuleId: 'OTHER' }), /归属方式无效/);
});

test('cross-project automatic attribution follows actual project without changing explicit or unknown history', () => {
  const contracts = [{ id: 'C1', projectId: 'P1', modules: [{ id: 'M1', scope: 'in' }] },
    { id: 'C2', projectId: 'P2', modules: [{ id: 'M2', scope: 'out' }] }];
  const workItems = [
    { id: 'ROOT', type: '需求', title: 'ROOT', parentId: null, projectId: 'P1', contractId: 'C1', contractModuleId: 'M1' },
    { id: 'CHILD', type: '任务', title: 'CHILD', parentId: 'ROOT', projectId: 'P1', relatedProjectIds: ['P2'] },
  ];
  const worklogs = [
    { id: 'AUTO-CROSS', itemId: 'CHILD', projectId: 'P2', hours: 2, attributionMode: 'inherit' },
    { id: 'AUTO-SAME', itemId: 'CHILD', projectId: 'P1', hours: 3, attributionMode: 'inherit' },
    { id: 'OLD-CT2', itemId: 'CHILD', projectId: 'P2', hours: 4, attributionMode: 'inherit', contractId: 'C2' },
    { id: 'EXPLICIT-OLD', itemId: 'CHILD', projectId: 'P2', hours: 5, attributionMode: 'custom', contractId: 'C1', contractModuleId: 'M1' },
    { id: 'PLANNED', itemId: 'CHILD', projectId: 'P2', hours: 7, attributionMode: 'inherit', entryType: 'planned' },
  ];
  const before = JSON.parse(JSON.stringify({ workItems, worklogs, contracts }));
  const itemMap = new Map(workItems.map((item) => [item.id, item]));
  const resolve = (log) => resolveWorklogAttribution(log, itemMap, contracts);
  assert.deepEqual(resolve(worklogs[0]), { projectId: 'P2', contractId: '', contractModuleId: '', contractScope: 'out' });
  assert.deepEqual(resolve(worklogs[1]), { projectId: 'P1', contractId: 'C1', contractModuleId: 'M1', contractScope: 'in' });
  assert.deepEqual(resolve(worklogs[2]), { projectId: 'P2', contractId: 'C2', contractModuleId: '', contractScope: 'in' });
  assert.equal(resolve(worklogs[3]).contractModuleId, 'M1', '历史显式 custom 不推断改写');
  assert.equal(resolve({ ...worklogs[0], contractScope: 'in' }).contractScope, 'in');
  assert.equal(resolve({ ...worklogs[0], projectId: '' }).contractModuleId, 'M1', '无项目时继续回退到关联事项项目');
  assert.equal(resolve({ ...worklogs[0], projectId: 'P2', attributionMode: 'unassigned' }).contractModuleId, '');
  const missing = [{ id: 'MISSING-ROOT', projectId: 'P1', contractId: 'MISSING' }];
  assert.equal(resolveWorklogAttribution({ projectId: 'P2', itemId: 'MISSING-ROOT' }, new Map(missing.map((item) => [item.id, item])), contracts).contractId, 'MISSING');
  const rollup = computeHierarchyRollup({ worklogs: [...worklogs, worklogs[0]], workItems, contracts });
  assert.equal(rollup.totalHours, 14);
  assert.equal(rollup.plannedHours, 7);
  assert.equal(rollup.inContractHours, 12);
  assert.equal(rollup.outContractHours, 2);
  assert.equal(rollup.unassignedModuleHours, 6);
  assert.equal(rollup.byItemId.get('ROOT').cumulativeHours, 14);
  assert.equal(rollup.byModuleId.get('M1').directHours, 8);
  assert.deepEqual({ workItems, worklogs, contracts }, before, '只计算统计不改原始记录');
  const snapshot = { id: 'REPORT-FROZEN', entries: [{ worklogId: 'AUTO-CROSS', contractId: 'C1' }] };
  const workspace = { projects: [{ id: 'P1' }, { id: 'P2' }], workItems, worklogs, contracts, files: [], reportSnapshots: [snapshot] };
  const { data: after } = deleteWorkItemFromWorkspace(workspace, 'CHILD', { deleteChildren: false, deleteWorklogs: false });
  const afterMap = new Map(after.workItems.map((item) => [item.id, item]));
  for (const log of after.worklogs) assert.deepEqual(resolveWorklogAttribution(log, afterMap, after.contracts), resolve(worklogs.find((old) => old.id === log.id)));
  assert.deepEqual(after.reportSnapshots[0], snapshot, '已保存的报告快照不应被改写');
});
