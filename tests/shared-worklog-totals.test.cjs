'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { sumActualProjectHours, hoursToPersonDays } = require('../packages/core/src/worklogTotals.ts');

test('project totals include only finite actual hours in the selected project', () => {
  const logs = [
    {projectId:'P-1',hours:0.125},
    {projectId:'P-1',hours:1.75,entryType:'actual'},
    {projectId:'P-1',hours:12,entryType:'planned'},
    {projectId:'P-1',hours:8,entryType:'prefill'},
    {projectId:'P-1',hours:null},
    {projectId:'P-1',hours:NaN},
    {projectId:'P-1',hours:Infinity},
    {projectId:'P-1',hours:-0.25},
    {projectId:'P-2',hours:100},
  ];
  assert.equal(sumActualProjectHours(logs,'P-1'),1.625);
  assert.equal(sumActualProjectHours(logs,'P-2'),100);
  assert.equal(sumActualProjectHours(logs,'P-none'),0);
  assert.equal(hoursToPersonDays(sumActualProjectHours(logs,'P-1'),8),0.2);
});

test('person-days are rounded after summing and use the existing default divisor', () => {
  const hours=sumActualProjectHours([{projectId:'P',hours:0.04},{projectId:'P',hours:0.04}], 'P');
  assert.equal(hoursToPersonDays(hours,8),0.01);
  assert.equal(hoursToPersonDays(hours,0),0.01);
  assert.equal(hoursToPersonDays(hours,NaN),0.01);
  assert.equal(hoursToPersonDays(8,6),1.33);
  assert.equal(hoursToPersonDays(0,8),0);
});
