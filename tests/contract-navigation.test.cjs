const { test } = require('node:test');
const assert = require('node:assert/strict');
const { resolveContractNavigation } = require('../src/utils/contracts.ts');

test('contract navigation uses the contract project and never falls back to another contract', () => {
  const contracts = [
    { id: 'CT-A', projectId: 'P-A' },
    { id: 'CT-B', projectId: 'P-B' },
    { id: 'CT-OTHER-B', projectId: 'P-B' },
    { id: 'CT-GLOBAL', projectId: '' },
  ];

  assert.deepEqual(resolveContractNavigation(contracts, 'CT-B'), {
    contractId: 'CT-B',
    projectId: 'P-B',
  });
  assert.deepEqual(resolveContractNavigation(contracts, 'CT-GLOBAL'), {
    contractId: 'CT-GLOBAL',
    projectId: null,
  });
  assert.equal(resolveContractNavigation(contracts, 'CT-MISSING'), null);
});
