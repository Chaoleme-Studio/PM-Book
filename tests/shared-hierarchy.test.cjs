const { test } = require('node:test');
const assert = require('node:assert/strict');

test('shared hierarchy handles collapsed deep trees and aggregates work without recursion', async () => {
  const { flattenHierarchyTree, computeHierarchyRollup } = await import('../packages/core/src/hierarchyRollup.ts');
  const count = 20000;
  const items = Array.from({ length: count }, (_, i) => ({
    id: `WI-${i}`,
    parentId: i ? `WI-${i - 1}` : null,
    type: '需求',
    projectId: 'P-1',
    title: `层级 ${i}`,
  }));
  const visible = flattenHierarchyTree(items, (item) => item.title, new Set(['WI-0']));
  assert.deepEqual(visible.map((entry) => entry.node.id), ['WI-0']);
  assert.equal(visible[0].childCount, 1);

  const result = computeHierarchyRollup({
    workItems: items,
    worklogs: [
      { id: 'WL-1', itemId: `WI-${count - 1}`, projectId: 'P-1', hours: 0.01 },
      { id: 'WL-2', itemId: 'WI-0', projectId: 'P-1', hours: 1.5 },
      { id: 'WL-3', itemId: 'WI-0', projectId: 'P-1', hours: 2, entryType: 'planned' },
    ],
    contracts: [],
  });
  assert.equal(result.totalHours, 1.51);
  assert.equal(result.plannedHours, 2);
  assert.equal(result.byItemId.get('WI-0').directHours, 1.5);
  assert.equal(result.byItemId.get('WI-0').cumulativeHours, 1.51);
  assert.equal(result.byItemId.get(`WI-${count - 1}`).cumulativeHours, 0.01);
});

test('shared hierarchy preserves cycle, missing-parent and collapse semantics', async () => {
  const { canSetParent, createParentValidator, flattenHierarchyTree, computeHierarchyRollup } = await import('../packages/core/src/hierarchyRollup.ts');
  const items = [
    { id: 'A', parentId: 'B', title: 'A', projectId: 'P-1' },
    { id: 'B', parentId: 'A', title: 'B', projectId: 'P-1' },
    { id: 'C', parentId: 'A', title: 'C', projectId: 'P-1' },
    { id: 'D', parentId: 'missing', title: 'D', projectId: 'P-1' },
    { id: 'E', parentId: 'D', title: 'E', projectId: 'P-1' },
  ];
  const visible = flattenHierarchyTree(items, (item) => item.title, new Set(['D']));
  assert.deepEqual(visible.map((entry) => [entry.node.id, entry.depth]), [['A', 0], ['B', 0], ['C', 0], ['D', 0]]);
  const validParent = createParentValidator(items, 'D');
  for (const candidate of [null, 'A', 'B', 'C', 'D', 'E', 'missing']) {
    assert.equal(validParent(candidate), canSetParent(items, 'D', candidate));
  }
  const { byItemId, totalHours } = computeHierarchyRollup({
    workItems: items,
    contracts: [],
    worklogs: [
      { id: 'WL-1', itemId: 'A', projectId: 'P-1', hours: 1 },
      { id: 'WL-2', itemId: 'E', projectId: 'P-1', hours: 2 },
    ],
  });
  assert.equal(totalHours, 3);
  assert.equal(byItemId.get('A').cumulativeHours, 1);
  assert.equal(byItemId.get('D').cumulativeHours, 2);
});

test('worklog attribution caching preserves explicit inherit and custom modes', async () => {
  const { computeHierarchyRollup } = await import('../packages/core/src/hierarchyRollup.ts');
  const contracts = [{ id: 'CT-1', modules: [
    { id: 'MOD-A', contractId: 'CT-1', scope: 'in' },
    { id: 'MOD-B', contractId: 'CT-1', scope: 'out' },
  ] }];
  const item = { id: 'WI-1', projectId: 'P-1', contractId: 'CT-1', contractModuleId: 'MOD-A' };
  const common = { itemId: 'WI-1', projectId: 'P-1', contractId: 'CT-1', contractModuleId: 'MOD-B', hours: 1 };
  const result = computeHierarchyRollup({
    workItems: [item], contracts,
    worklogs: [{ id: 'WL-1', ...common, attributionMode: 'custom' }, { id: 'WL-2', ...common, attributionMode: 'inherit' }],
  });
  assert.equal(result.byModuleId.get('MOD-A').directHours, 1);
  assert.equal(result.byModuleId.get('MOD-B').directHours, 1);
  assert.equal(result.inContractHours, 1);
  assert.equal(result.outContractHours, 1);
});
