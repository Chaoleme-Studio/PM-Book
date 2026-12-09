const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const dbModule = process.env.PMBOOK_TEST_DB_MODULE || path.resolve('build/dist-electron/db.js');
const { openDatabase, readWorkspaceFromDb, writeWorkspaceToDb, saveWorkspaceSafe } = require(dbModule);

const baseRule = { frequency: 'monthly', startDate: '2026-01-01', showOnCalendar: true };
const scenarios = [
  { name: 'desktop-ends', base: baseRule, desktop: { until: '2026-12-09' }, current: { startDate: '2026-02-01', showOnCalendar: false }, expected: { ...baseRule, until: '2026-12-09', showOnCalendar: false }, conflicts: 1 },
  { name: 'cli-ends', base: baseRule, desktop: { startDate: '2026-02-01', showOnCalendar: false }, current: { until: '2026-12-09' }, expected: { ...baseRule, until: '2026-12-09', showOnCalendar: false }, conflicts: 1 },
  { name: 'cli-shortens-existing-end', base: { ...baseRule, until: '2027-12-31' }, desktop: { frequency: 'weekly' }, current: { until: '2027-10-01' }, expected: { ...baseRule, until: '2027-10-01' }, conflicts: 1 },
  { name: 'desktop-shortens-existing-end', base: { ...baseRule, until: '2027-12-31' }, desktop: { until: '2027-10-01' }, current: { frequency: 'weekly' }, expected: { ...baseRule, until: '2027-10-01' }, conflicts: 1 },
  { name: 'both-shorten-cli-earlier', base: { ...baseRule, until: '2027-12-31' }, desktop: { until: '2027-08-01' }, current: { until: '2027-06-01' }, expected: { ...baseRule, until: '2027-06-01' }, conflicts: 1 },
  { name: 'both-shorten-desktop-earlier', base: { ...baseRule, until: '2027-12-31' }, desktop: { until: '2027-06-01' }, current: { until: '2027-08-01' }, expected: { ...baseRule, until: '2027-06-01' }, conflicts: 1 },
  { name: 'before-start-stop-wins', base: { ...baseRule, until: '2027-12-31' }, desktop: { startDate: '2028-01-01' }, current: { until: '2027-10-01' }, expected: { ...baseRule, startDate: '2028-01-01', until: '2027-12-31' }, conflicts: 1 },
  { name: 'cli-before-start-stop-wins', base: { ...baseRule, until: '2027-12-31' }, desktop: { until: '2027-10-01' }, current: { startDate: '2028-01-01' }, expected: { ...baseRule, startDate: '2028-01-01', until: '2027-12-31' }, conflicts: 1 },
  { name: 'only-display-and-end', base: baseRule, desktop: { showOnCalendar: false }, current: { until: '2026-12-09' }, expected: { ...baseRule, until: '2026-12-09', showOnCalendar: false }, conflicts: 0 },
];

test('SQLite preserves explicit shortened end dates when either client changes the schedule', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pmbook-stop-priority-'));
  try {
    for (const scenario of scenarios) {
      const dbPath = path.join(dir, `${scenario.name}.sqlite`);
      let db = openDatabase(dbPath);
      try {
        writeWorkspaceToDb(db, { workItems: [{ id: 'WI-001', projectId: '', type: '任务', title: '周期任务', status: '未开始', recurrence: scenario.base, activities: [] }], worklogs: [] });
        const base = readWorkspaceFromDb(db);
        const current = structuredClone(base); const desktop = structuredClone(base);
        Object.assign(current.workItems[0].recurrence, scenario.current);
        Object.assign(desktop.workItems[0].recurrence, scenario.desktop);
        saveWorkspaceSafe(db, current, { baseRevision: base.revision, baseSnapshot: base });
        const result = saveWorkspaceSafe(db, desktop, { baseRevision: base.revision, baseSnapshot: base });
        assert.equal(result.conflicts.length, scenario.conflicts, scenario.name);
        if (scenario.conflicts) {
          assert.equal(result.conflicts[0].field, 'recurrence');
          assert.deepEqual(result.conflicts[0].cliValue, current.workItems[0].recurrence);
          assert.deepEqual(result.conflicts[0].desktopValue, desktop.workItems[0].recurrence);
        }
        db.close(); db = openDatabase(dbPath);
        const reopened = readWorkspaceFromDb(db);
        assert.deepEqual(reopened.workItems[0].recurrence, scenario.expected, scenario.name);
        if (scenario.conflicts) {
          const notice = reopened.notifications.find((entry) => entry.message.includes('并发冲突'));
          assert.ok(notice && notice.message.includes('CLI 值') && notice.message.includes('桌面值'), scenario.name);
        }
      } finally { db.close(); }
    }
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
