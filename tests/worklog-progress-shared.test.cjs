'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');

const load = () => import('../packages/core/src/worklogs.ts');

test('worklog hours allow only a finite positive value up to 24 or an omitted value', async () => {
  const { isValidWorklogHours } = await load();
  for (const value of [null, 0.25, 1, 24]) assert.equal(isValidWorklogHours(value), true);
  for (const value of [undefined, 0, -1, 24.01, NaN, Infinity, '2']) assert.equal(isValidWorklogHours(value), false);
});

test('worklog progress preserves independent movement and ignores future or planned activity', async () => {
  const { preserveNonWorklogMove, worklogLastMovedAt } = await load();
  const item = {
    lastMovedAt: '2026-12-20', nonWorklogMovedAt: '', statusUpdatedAt: '2026-12-06', completedAt: '2026-12-05',
    assignments: [{ updatedAt: '2026-12-04' }],
    activities: [
      { worklogId: 'actual', date: '2026-12-02', text: '实际' },
      { worklogId: 'planned', date: '2026-12-09', text: '计划' },
      { worklogId: 'future', date: '2026-12-15', text: '未来' },
      { date: '2026-12-03', text: '独立推进' },
    ],
  };
  const logs = new Map([['actual', { entryType: 'actual' }], ['planned', { entryType: 'planned' }], ['future', { entryType: 'actual' }]]);
  preserveNonWorklogMove(item, 'exact');
  assert.equal(item.nonWorklogMovedAt, '2026-12-20');
  item.lastMovedAt = '2026-12-10';
  item.nonWorklogMovedAt = '2026-12-01';
  assert.equal(worklogLastMovedAt(item, '2026-12-10', logs, '2026-12-10', 'exact'), '2026-12-06');
  item.lastMovedAt = '2026-12-08';
  assert.equal(worklogLastMovedAt(item, '2026-12-10', logs, '2026-12-05', 'exact'), '2026-12-08');
  item.lastMovedAt = '2026-12-02';
  item.nonWorklogMovedAt = '';
  preserveNonWorklogMove(item, 'exact');
  assert.equal(item.nonWorklogMovedAt, '');
});

test('removing a worklog is non-mutating and removes only linked activities', async () => {
  const { planWorklogProgressRemoval } = await load();
  const item = {
    lastMovedAt: '2026-12-10', nonWorklogMovedAt: '2026-12-04', assignments: [],
    activities: [
      { id: 'a', worklogId: 'WL-1', date: '2026-12-10', attachmentFileIds: ['F-1'] },
      { id: 'b', worklogId: 'WL-2', date: '2026-12-08', attachmentFileIds: ['F-2'] },
      { id: 'c', worklogId: 'WL-1', date: '2026-12-10' },
    ],
  };
  const original = structuredClone(item);
  const result = planWorklogProgressRemoval(item, 'WL-1', '2026-12-10', '2026-12-10', new Map([['WL-2', {}]]), 'exact');
  assert.deepEqual(item, original);
  assert.deepEqual(result.activities, [item.activities[1]]);
  assert.equal(result.lastMovedAt, '2026-12-08');
  assert.equal(planWorklogProgressRemoval(item, 'missing', '', '2026-12-10', new Map(), 'exact'), null);
});

test('legacy whitespace follows each existing entry point date policy', async () => {
  const { worklogLastMovedAt, preserveNonWorklogMove } = await load();
  const item = { lastMovedAt: '', nonWorklogMovedAt: '', activities: [{ date: ' 2026-12-08 ' }], assignments: [] };
  assert.equal(worklogLastMovedAt(item, '2026-12-10', new Map(), undefined, 'trim'), '2026-12-08');
  assert.equal(worklogLastMovedAt(item, '2026-12-10', new Map(), undefined, 'exact'), '');
  item.lastMovedAt = ' 2026-12-08 ';
  preserveNonWorklogMove(item, 'exact');
  assert.equal(item.nonWorklogMovedAt, '');
  preserveNonWorklogMove(item, 'trim');
  assert.equal(item.nonWorklogMovedAt, ' 2026-12-08 ');
});
