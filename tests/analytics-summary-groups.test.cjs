'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { DatabaseSync } = require('node:sqlite');
const { buildSummaryGroups, buildTrendGroups, matchingDatabaseHours } = require('../src/features/analytics/summaryGroups.ts');
const { isValidCalendarDate } = require('../packages/core/src/meetingSchedule.ts');

test('single-pass groups match the original project/person filters including shared items and unlinked work', () => {
  const logs = [
    { id: 'L1', date: '2026-12-01', projectId: 'P1', personId: 'U1', hours: 0.05, workCategory: '  开发  ' },
    { id: 'L2', date: '2026-12-02', projectId: 'P1', personId: 'U1', hours: 0.1, workCategory: '\u00a0开发\u00a0' },
    { id: 'L3', date: '2026-12-02', projectId: 'P1', personId: 'U1', hours: 1.2 },
    { id: 'L4', date: '2026-12-03', projectId: '', personId: 'U2', hours: 2 },
    { id: 'L5', date: '2026-12-03', projectId: 'DELETED', personId: 'U2', hours: null },
    { id: 'L6', date: '2026-12-03', projectId: 'P2', personId: 'U2', hours: -1 },
  ];
  const items = [
    { id: 'I1', projectId: 'P1', relatedProjectIds: ['P1', 'P2', 'P2'], ownerId: 'U1',
      participantIds: ['U1', 'U2'], assignments: [{ personId: 'U2' }], actions: [{ ownerId: 'U2', done: false }],
      status: '已完成', completedAt: '2026-12-02' },
    { id: 'I2', projectId: '', relatedProjectIds: [], ownerId: 'U2', actions: [{ ownerId: 'U1', done: true }], status: '已阻塞' },
    { id: 'I3', projectId: 'P2', relatedProjectIds: ['DELETED'], ownerId: 'U2', actions: [], status: '已完成',
      completedAt: '2026-12-01', recurrence: { frequency: 'weekly', startDate: '2026-01-01' } },
  ];
  const risks = [
    { projectId: 'P1', ownerId: 'U2', status: '开放' }, { projectId: 'P2', ownerId: 'U1', status: '已缓解' },
  ];
  const inRange = (date) => date >= '2026-12-01' && date <= '2026-12-31';
  const groups = buildSummaryGroups(logs, items, risks, inRange);
  for (const project of ['P1', 'P2', 'COMMON', 'DELETED']) {
    const projectItems = items.filter((item) => (item.projectId || 'COMMON') === project || item.relatedProjectIds.includes(project));
    assert.deepEqual(groups.projects.get(project), {
      hours: logs.filter((log) => (log.projectId || 'COMMON') === project).reduce((sum, log) => sum + (log.hours ?? 0), 0),
      itemCount: projectItems.length,
      blocked: projectItems.filter((item) => !item.recurrence && item.status === '已阻塞').length,
      done: projectItems.filter((item) => !item.recurrence && item.status === '已完成').length,
      completedInRange: projectItems.filter((item) => !item.recurrence && item.status === '已完成' && item.completedAt && inRange(item.completedAt)).length,
      openRisks: risks.filter((risk) => risk.projectId === project && risk.status !== '已关闭' && risk.status !== '已缓解').length,
    });
  }
  for (const person of ['U1', 'U2']) {
    const personItems = items.filter((item) => item.ownerId === person || item.participantIds?.includes(person) ||
      item.assignments?.some((a) => a.personId === person) || item.actions.some((a) => a.ownerId === person && !a.done));
    assert.deepEqual(groups.people.get(person), {
      hours: logs.filter((log) => log.personId === person).reduce((sum, log) => sum + (log.hours ?? 0), 0),
      itemCount: personItems.length,
      blocked: personItems.filter((item) => !item.recurrence && item.status === '已阻塞').length,
      done: personItems.filter((item) => !item.recurrence && item.status === '已完成').length,
      completedInRange: personItems.filter((item) => !item.recurrence && item.status === '已完成' && item.completedAt && inRange(item.completedAt)).length,
      openRisks: risks.filter((risk) => risk.ownerId === person && risk.status !== '已关闭' && risk.status !== '已缓解').length,
    });
  }
  assert.deepEqual([...groups.categories], [['开发', 0.15000000000000002], ['未分类', 3.2]]);
});

test('saved SQLite aggregates cannot change the visible result when float rounding differs', () => {
  const db = new DatabaseSync(':memory:');
  try {
    db.exec('CREATE TABLE hours(value REAL); INSERT INTO hours VALUES (0.05),(0.1),(1.2)');
    const database = db.prepare('SELECT sum(value) AS total FROM hours').get().total;
    const live = [0.05, 0.1, 1.2].reduce((sum, value) => sum + value, 0);
    assert.notEqual(database.toFixed(1), live.toFixed(1));
    assert.equal(matchingDatabaseHours(live, database).toFixed(1), '1.4');
    assert.equal(matchingDatabaseHours(3, 3), 3);
    assert.equal(matchingDatabaseHours(3, undefined), 3);
  } finally { db.close(); }
});

test('single-pass trend has the same buckets and series as per-point scans', () => {
  const logs = [
    { date: '2026-12-01', projectId: 'P1', personId: 'U1', hours: 1 },
    { date: '2026-12-02T10:30:00', projectId: 'P1', personId: 'U1', hours: 0.5 },
    { date: '2026-12-02', projectId: '', personId: 'U2', hours: 2 },
    { date: '2026-12-03', projectId: 'P1', personId: 'U2', hours: -1 },
    { date: '2026-12-04', projectId: 'P2', personId: 'U2', hours: 3 },
    { date: 'invalid', projectId: 'P1', personId: 'U1', hours: 5 },
  ];
  for (const perspective of ['project', 'person']) {
    const top = new Set(perspective === 'project' ? ['P1', 'COMMON'] : ['U1', 'U2']);
    const bucket = (date) => date;
    const result = buildTrendGroups(logs, top, perspective, bucket, isValidCalendarDate);
    const keys = [...new Set(logs.filter((log) => log.hours > 0 && isValidCalendarDate(log.date.slice(0, 10)))
      .map((log) => bucket(log.date.slice(0, 10))))].sort();
    assert.deepEqual(result.keys, keys);
    for (const id of top) for (const key of keys) {
      const expected = logs.filter((log) => (perspective === 'project' ? log.projectId || 'COMMON' : log.personId) === id &&
        isValidCalendarDate(log.date.slice(0, 10)) && bucket(log.date.slice(0, 10)) === key)
        .reduce((sum, log) => sum + (log.hours ?? 0), 0);
      assert.equal(result.totals.get(id)?.get(key) ?? 0, expected);
    }
  }
});
