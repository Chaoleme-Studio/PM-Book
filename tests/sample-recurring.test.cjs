const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

test('sample recurring tasks cover the current week and supplement safely without changing existing data', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pmbook-sample-recurring-'));
  const { Window } = await import('happy-dom');
  const browser = new Window({ url: 'http://localhost/' });
  const globals = ['window', 'document', 'Node', 'Element', 'HTMLElement', 'SVGElement', 'Event', 'localStorage'];
  const previous = new Map(globals.map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const key of globals) Object.defineProperty(globalThis, key, { configurable: true, writable: true, value: key === 'window' ? browser : browser[key] });
  let server;
  let store;
  try {
    const { createServer } = await import('vite');
    const { createPinia, setActivePinia } = await import('pinia');
    server = await createServer({ configFile: path.resolve('vite.config.ts'), cacheDir: path.join(dir, 'vite'), server: { middlewareMode: true, hmr: false, ws: false, watch: null }, appType: 'custom', logLevel: 'silent' });
    const { createEmptyWorkspace, createSeedWorkspace } = await server.ssrLoadModule('/src/data/seed.ts');
    const { getWeekRange } = await server.ssrLoadModule('/packages/core/src/week.ts');
    const { getRecurringTaskOccurrences } = await server.ssrLoadModule('/packages/core/src/recurringTasks.ts');
    const empty = createEmptyWorkspace();
    assert.equal(empty.workItems.length, 0);
    assert.equal(empty.worklogs.length, 0);
    const RealDate = globalThis.Date;
    try {
      for (const today of ['2026-02-28', '2026-12-31', '2027-01-01']) {
        const time = new RealDate(`${today}T12:00:00`).getTime();
        globalThis.Date = class extends RealDate {
          constructor(...args) { super(...(args.length ? args : [time])); }
          static now() { return time; }
        };
        const sample = createSeedWorkspace();
        const recurring = sample.workItems.filter((item) => item.sampleFixtureKey?.startsWith('recurring-'));
        assert.equal(recurring.length, 3);
        assert.deepEqual(recurring.map((item) => item.recurrence.frequency).sort(), ['monthly', 'weekly', 'weekly']);
        assert.ok(recurring.every((item) => !item.pinned && item.ownerId === 'U-ME' && item.projectId === 'P-001'));
        assert.ok(recurring.every((item) => !item.startDate && !item.endDate && !item.dueDate));
        assert.ok(recurring.some((item) => item.recurrence.showOnCalendar));
        assert.ok(recurring.some((item) => !item.recurrence.showOnCalendar));
        assert.ok(recurring.some((item) => item.recurrence.until));
        assert.ok(recurring.some((item) => !item.recurrence.until));
        const week = getWeekRange(today);
        const dates = recurring.flatMap((item) => getRecurringTaskOccurrences(item.recurrence, week.start, week.end));
        assert.ok(recurring.every((item) => getRecurringTaskOccurrences(item.recurrence, week.start, week.end).length === 1));
        assert.ok(new Set(dates).size >= 2, 'different weekly tasks must occur on different days');
        const actual = sample.worklogs.find((entry) => entry.sampleFixtureKey === 'recurring-analysis-actual-v1');
        const planned = sample.worklogs.find((entry) => entry.sampleFixtureKey === 'recurring-risk-planned-v1');
        assert.equal(actual.entryType, 'actual');
        assert.equal(planned.entryType, 'planned');
        const actualItem = recurring.find((entry) => entry.id === actual.itemId);
        assert.equal(actualItem.recurringCompletions[0].occurrenceDate, actual.recurringOccurrenceDate);
        assert.equal(actualItem.activities.find((entry) => entry.worklogId === actual.id).recurringOccurrenceDate, actual.recurringOccurrenceDate);
        assert.ok(getRecurringTaskOccurrences(recurring.find((entry) => entry.id === planned.itemId).recurrence,
          planned.recurringOccurrenceDate, planned.recurringOccurrenceDate).includes(planned.recurringOccurrenceDate));
        const series = sample.meetings.find((entry) => entry.sampleFixtureKey === 'meeting-weekly-v1');
        const cancelled = sample.meetings.find((entry) => entry.sampleFixtureKey === 'meeting-weekly-cancel-v1');
        const future = sample.meetings.find((entry) => entry.sampleFixtureKey === 'meeting-tomorrow-v1');
        assert.equal(cancelled.seriesId, series.id);
        assert.equal(series.recurrence.exceptions[cancelled.occurrenceDate], null);
        assert.ok(cancelled.cancelledOccurrence && series.summary && future.summary);
        assert.ok(future.date.slice(0, 10) > today);
      }
    } finally { globalThis.Date = RealDate; }

    const { usePmBookStore } = await server.ssrLoadModule('/src/stores/pmbook.ts');
    setActivePinia(createPinia());
    store = usePmBookStore();
    const sample = createSeedWorkspace();
    // A completely fresh demo database must be writable through the same
    // validation path used by the application, before historical fixtures.
    const { openDatabase: openFresh, writeWorkspaceToDb: writeFresh, readWorkspaceFromDb: readFresh } = require('../build/dist-electron/db.js');
    const freshDb = openFresh(path.join(dir, 'fresh-sample.sqlite'));
    try {
      writeFresh(freshDb, JSON.parse(JSON.stringify(sample)));
      const fresh = readFresh(freshDb);
      assert.equal(fresh.worklogs.length, sample.worklogs.length);
      assert.equal(fresh.workItems.length, sample.workItems.length);
      assert.ok(fresh.workItems.some((entry) => entry.sampleFixtureKey === 'recurring-analysis-v1'));
      assert.ok(fresh.worklogs.some((entry) => entry.sampleFixtureKey === 'recurring-analysis-actual-v1'));
    } finally { freshDb.close(); }
    store.$patch(sample);
    store.workItems = store.workItems.filter((item) => !item.sampleFixtureKey?.startsWith('recurring-'));
    store.worklogs = store.worklogs.filter((entry) => !entry.sampleFixtureKey?.startsWith('recurring-'));
    store.meetings = store.meetings.filter((entry) => !entry.sampleFixtureKey?.startsWith('meeting-'));
    const fixtureCancelled = sample.meetings.find((entry) => entry.sampleFixtureKey === 'meeting-weekly-cancel-v1');
    const occupiedMeeting = { ...sample.meetings.find((entry) => entry.sampleFixtureKey === 'meeting-tomorrow-v1'), id: 'MTG-004', sampleFixtureKey: undefined, title: '用户自建会议' };
    store.meetings.push(occupiedMeeting);
    // A user's own item and worklog occupy fixture IDs; neither may be changed.
    const occupiedItem = { ...sample.workItems.find((item) => item.id === 'WI-018'), sampleFixtureKey: undefined, title: '用户自建任务', recurrence: undefined, recurringCompletions: undefined };
    const occupiedLog = { ...sample.worklogs.find((entry) => entry.id === 'WL-13'), sampleFixtureKey: undefined, note: '用户自建工时' };
    const orphanLog = { ...occupiedLog, id: 'WL-099', itemId: 'WI-019', note: '用户保留的已删除事项工时' };
    const orphanMeetingLog = { ...occupiedLog, id: 'WL-100', itemId: '', meetingId: `MTG-005@${fixtureCancelled.occurrenceDate}`, note: '用户保留的会议历史' };
    store.workItems.push(occupiedItem); store.worklogs.push(occupiedLog, orphanLog, orphanMeetingLog);
    const originalUser = JSON.stringify({ item: occupiedItem, log: occupiedLog, orphan: orphanLog, meeting: occupiedMeeting, meetingLog: orphanMeetingLog });
    const prodBefore = JSON.stringify({ items: store.workItems, logs: store.worklogs, meetings: store.meetings });
    assert.equal(store.supplementSampleTimeline(), false);
    assert.equal(JSON.stringify({ items: store.workItems, logs: store.worklogs, meetings: store.meetings }), prodBefore);
    store.isSampleMode = true;
    assert.equal(store.supplementSampleTimeline(), true);
    assert.equal(JSON.stringify({ item: store.workItems.find((item) => item.id === 'WI-018'), log: store.worklogs.find((entry) => entry.id === 'WL-13'), orphan: store.worklogs.find((entry) => entry.id === 'WL-099'), meeting: store.meetings.find((entry) => entry.id === 'MTG-004'), meetingLog: store.worklogs.find((entry) => entry.id === 'WL-100') }), originalUser);
    const newSeries = store.meetings.find((entry) => entry.sampleFixtureKey === 'meeting-weekly-v1');
    const newCancelled = store.meetings.find((entry) => entry.sampleFixtureKey === 'meeting-weekly-cancel-v1');
    assert.notEqual(newSeries.id, 'MTG-004');
    assert.notEqual(newCancelled.id, orphanMeetingLog.meetingId);
    assert.equal(newCancelled.seriesId, newSeries.id);
    assert.equal(newSeries.recurrence.exceptions[newCancelled.occurrenceDate], null);
    assert.ok(store.meetings.some((entry) => entry.sampleFixtureKey === 'meeting-tomorrow-v1'));
    const recurring = store.workItems.filter((item) => item.sampleFixtureKey?.startsWith('recurring-'));
    const logs = store.worklogs.filter((entry) => entry.sampleFixtureKey?.startsWith('recurring-'));
    assert.equal(recurring.length, 3);
    assert.equal(logs.length, 2);
    assert.ok(recurring.every((item) => item.id !== 'WI-018'));
    assert.ok(recurring.every((item) => item.id !== 'WI-019'), 'a historical orphan worklog must not attach to a new sample item');
    assert.ok(logs.every((entry) => entry.id !== 'WL-13' && recurring.some((item) => item.id === entry.itemId)));
    const analysis = recurring.find((item) => item.sampleFixtureKey === 'recurring-analysis-v1');
    const actual = logs.find((entry) => entry.sampleFixtureKey === 'recurring-analysis-actual-v1');
    assert.equal(analysis.activities.find((entry) => entry.worklogId)?.worklogId, actual.id);
    assert.equal(store.getProject('P-001').usedDays, store.hoursToManDays(store.getProjectLoggedHours('P-001')));
    analysis.title = '用户调整后的周期任务';
    actual.note = '用户修改的示例工时';
    const once = JSON.stringify({ items: store.workItems, logs: store.worklogs, milestones: store.milestones, meetings: store.meetings });
    assert.equal(store.supplementSampleTimeline(), true);
    assert.equal(JSON.stringify({ items: store.workItems, logs: store.worklogs, milestones: store.milestones, meetings: store.meetings }), once);

    const { openDatabase, writeWorkspaceToDb, readWorkspaceFromDb } = require('../build/dist-electron/db.js');
    const dbPath = path.join(dir, 'sample.sqlite');
    let db = openDatabase(dbPath);
    // Restore pre-existing historical entries after seeding the valid workspace.
    // Their referenced recurrence or meeting intentionally no longer exists.
    const diskFixture = JSON.parse(JSON.stringify(store.$state));
    const historicalIds = new Set([occupiedLog.id, orphanLog.id, orphanMeetingLog.id]);
    const historicalLogs = diskFixture.worklogs.filter((entry) => historicalIds.has(entry.id));
    diskFixture.worklogs = diskFixture.worklogs.filter((entry) => !historicalIds.has(entry.id));
    writeWorkspaceToDb(db, diskFixture);
    db.exec('BEGIN IMMEDIATE');
    try {
      const { upsertWorklog } = require('../packages/sqlite/src/worklogs.cjs');
      for (const entry of historicalLogs) upsertWorklog(db, entry, store.worklogs.findIndex((row) => row.id === entry.id));
      db.exec('COMMIT');
    } catch (error) { db.exec('ROLLBACK'); throw error; }
    db.close(); db = openDatabase(dbPath);
    const reopened = readWorkspaceFromDb(db);
    db.close();
    store.$patch(reopened); store.isSampleMode = true;
    const persisted = JSON.stringify({ items: store.workItems, logs: store.worklogs, milestones: store.milestones, meetings: store.meetings });
    assert.equal(store.supplementSampleTimeline(), true);
    assert.equal(JSON.stringify({ items: store.workItems, logs: store.worklogs, milestones: store.milestones, meetings: store.meetings }), persisted);
    const removedLog = store.worklogs.find((entry) => entry.sampleFixtureKey === 'recurring-risk-planned-v1');
    store.worklogs = store.worklogs.filter((entry) => entry.id !== removedLog.id);
    assert.equal(store.supplementSampleTimeline(), true);
    assert.ok(!store.worklogs.some((entry) => entry.sampleFixtureKey === 'recurring-risk-planned-v1'), 'a user-deleted worklog is not silently recreated');
    store.contracts.find((contract) => contract.id === 'CT-001').modules.find((module) => module.id === 'MOD-001-01').name = '用户修改的合同模块';
    const changedModule = JSON.stringify({ items: store.workItems, logs: store.worklogs });
    assert.equal(store.supplementSampleTimeline(), false);
    assert.equal(JSON.stringify({ items: store.workItems, logs: store.worklogs }), changedModule);
  } finally {
    if (store) await store.flushPendingPersistence();
    if (server) await server.close();
    await browser.happyDOM.close();
    for (const [key, descriptor] of previous) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete globalThis[key];
    }
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});
