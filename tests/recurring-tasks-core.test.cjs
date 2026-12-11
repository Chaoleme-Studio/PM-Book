const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const dbModule = process.env.PMBOOK_TEST_DB_MODULE || path.resolve('build/dist-electron/db.js');
const { openDatabase, readWorkspaceFromDb, writeWorkspaceToDb, saveWorkspaceSafe, mergeWorkspacesThreeWay } = require(dbModule);

test('recurring task dates are windowed, inclusive and anchored to the original day', async () => {
  const { getRecurringTaskOccurrences: occurrences, isRecurringTaskEnded } = await import('../packages/core/src/recurringTasks.ts');
  const monthly = { frequency: 'monthly', startDate: '2028-01-31' };
  assert.deepEqual(occurrences(monthly, '2028-02-01', '2028-05-31'), ['2028-02-29', '2028-03-31', '2028-04-30', '2028-05-31']);
  assert.deepEqual(occurrences({ ...monthly, until: '2028-03-31' }, '2028-02-29', '2028-04-30'), ['2028-02-29', '2028-03-31']);
  assert.deepEqual(occurrences({ frequency: 'monthly', startDate: '2027-01-31' }, '2027-02-01', '2027-03-30'), ['2027-02-28']);
  assert.deepEqual(occurrences({ frequency: 'weekly', startDate: '2027-12-29' }, '2028-01-01', '2028-01-12'), ['2028-01-05', '2028-01-12']);
  assert.deepEqual(occurrences({ frequency: 'weekly', startDate: '2028-02-30' }, '2028-01-01', '2028-04-01'), []);
  assert.deepEqual(occurrences({ ...monthly, until: '2028-01-01' }, '2028-01-01', '2028-12-31'), []);
  assert.deepEqual(occurrences({ ...monthly, until: 'not-a-date' }, '2028-01-01', '2028-12-31'), []);
  assert.deepEqual(occurrences({ frequency: 'monthly', startDate: '0099-01-31' }, '0099-02-01', '0099-03-31'), ['0099-02-28', '0099-03-31']);
  assert.equal(isRecurringTaskEnded({ ...monthly, until: '2028-03-31' }, '2028-03-31'), false);
  assert.equal(isRecurringTaskEnded({ ...monthly, until: '2028-03-31' }, '2028-04-01'), true);
  assert.equal(isRecurringTaskEnded({ ...monthly, startDate: '2029-01-01' }, '2028-01-01'), false);
  assert.equal(isRecurringTaskEnded({ ...monthly, startDate: '2028-05-01', until: '2028-04-01' }, '2028-03-01'), true,
    'a series stopped before its first occurrence is ended even before its until date');
  assert.equal(isRecurringTaskEnded({ ...monthly, startDate: '2028-04-01', until: '2028-04-01' }, '2028-04-01'), false,
    'a normal single-occurrence end date remains inclusive');
  assert.equal(isRecurringTaskEnded({ ...monthly, startDate: 'invalid', until: '2028-04-01' }, '2028-03-01'), false,
    'an invalid start date must not be used to infer an early stop');
});

test('store records each occurrence separately and preserves historical work through rule changes and SQLite reload', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pmbook-recurring-store-'));
  const { Window } = await import('happy-dom');
  const browser = new Window({ url: 'http://localhost/' });
  const globals = ['window', 'document', 'Node', 'Element', 'HTMLElement', 'SVGElement', 'Event', 'localStorage'];
  const previous = new Map(globals.map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const key of globals) Object.defineProperty(globalThis, key, { configurable: true, writable: true, value: key === 'window' ? browser : browser[key] });
  let server;
  let store;
  let db;
  try {
    const { createPinia, setActivePinia } = await import('pinia');
    const { createServer } = await import('vite');
    server = await createServer({ configFile: path.resolve('vite.config.ts'), cacheDir: path.join(dir, 'vite'), server: { middlewareMode: true, hmr: false, ws: false }, appType: 'custom', logLevel: 'silent' });
    const { usePmBookStore } = await server.ssrLoadModule('/src/stores/pmbook.ts');
    setActivePinia(createPinia());
    store = usePmBookStore();
    const project = await store.createProject({ name: '隔离测试项目' });
    const ordinary = store.createWorkItem({ title: '普通任务', projectId: project.id, openInInspector: false });
    const item = store.createRecurringTask({ title: '月度巡检', projectId: project.id, frequency: 'monthly', startDate: '2028-01-31', showOnCalendar: true });
    assert.equal(ordinary.recurrence, undefined);
    assert.equal(ordinary.pinned, undefined);
    assert.equal(item.type, '任务');
    assert.equal(item.pinned, false);
    assert.equal(store.createRecurringTask({ title: '无效', frequency: 'monthly', startDate: '2028-02-30' }), null);
    assert.equal(store.updateRecurringTask(ordinary.id, { frequency: 'monthly' }), false);
    store.togglePinWorkItem(ordinary.id);
    assert.equal(store.workItems.find((entry) => entry.id === ordinary.id).pinned, true);
    store.updateWorkItemStatus(ordinary.id, '进行中');
    store.updateWorkItemStatus(item.id, '已完成');
    assert.equal(store.workItems.find((entry) => entry.id === ordinary.id).status, '进行中');
    assert.equal(item.status, '未开始');
    assert.equal(store.getItemStaleDays(item, '2099-01-01'), null);
    assert.equal(store.recordRecurringCompletion(item.id, '2028-02-28', '2028-02-28'), false);
    assert.equal(store.recordRecurringCompletion(item.id, '2028-02-29', '2028-02-30'), false);
    assert.equal(store.recordRecurringCompletion(item.id, '2028-02-29', '2028-03-01T08:15', '第一次'), true);
    assert.equal(store.recordRecurringCompletion(item.id, '2028-02-29', '2028-03-02', '更正'), true);
    assert.equal(store.recordRecurringCompletion(item.id, '2028-03-31', '2028-04-02'), true);
    assert.equal(item.recurringCompletions.length, 2);
    assert.equal(item.recurringCompletions[0].id, 'RC-2028-02-29');
    assert.equal(item.recurringCompletions[0].note, '更正');
    assert.equal(store.addWorklog(project.id, item.id, 1, '缺少期次', '2028-02-29'), null);
    assert.equal(store.addWorklog(project.id, item.id, 1, '错误期次', '2028-02-29', 'U-ME', true, { recurringOccurrenceDate: '2028-02-28' }), null);
    const log = store.addWorklog(project.id, item.id, 2.5, '一次巡检', '2028-03-02', 'U-ME', true, { recurringOccurrenceDate: '2028-02-29' });
    assert.equal(log.recurringOccurrenceDate, '2028-02-29');
    assert.equal(item.activities.find((entry) => entry.worklogId === log.id).recurringOccurrenceDate, '2028-02-29');
    assert.equal(item.recurringCompletions.length, 2, 'worklog must not automatically complete another occurrence');
    assert.equal(store.updateRecurringTask(item.id, { frequency: 'weekly', startDate: '2029-01-01', until: '2028-12-31' }), true);
    assert.equal(store.recordRecurringCompletion(item.id, '2028-02-29', '2028-03-03'), true, 'known historical occurrence stays editable');
    assert.ok(store.addWorklog(project.id, item.id, 1.5, '历史追加', '2028-03-04', 'U-ME', false, { recurringOccurrenceDate: '2028-02-29' }));
    assert.equal(store.addWorklog(project.id, item.id, 1, '未知旧期次', '2028-03-04', 'U-ME', false, { recurringOccurrenceDate: '2028-04-30' }), null);
    assert.equal(store.updateWorklog(log.id, { note: '历史更正', hours: 3 }), true);
    assert.equal(store.getProjectLoggedHours(project.id), 4.5);
    db = openDatabase(path.join(dir, 'recurring.sqlite'));
    writeWorkspaceToDb(db, JSON.parse(JSON.stringify(store.$state)));
    db.close(); db = openDatabase(path.join(dir, 'recurring.sqlite'));
    const reopened = readWorkspaceFromDb(db);
    const saved = reopened.workItems.find((entry) => entry.id === item.id);
    assert.equal(saved.recurringCompletions.length, 2);
    assert.equal(saved.recurrence.until, '2028-12-31');
    assert.equal(saved.recurringCompletions.find((entry) => entry.occurrenceDate === '2028-02-29').completedAt, '2028-03-03');
    assert.equal(reopened.worklogs.find((entry) => entry.id === log.id).recurringOccurrenceDate, '2028-02-29');
    assert.equal(saved.activities.find((entry) => entry.worklogId === log.id).recurringOccurrenceDate, '2028-02-29');
  } finally {
    db?.close();
    if (store) await store.flushPendingPersistence();
    if (server) await server.close();
    await browser.happyDOM.close();
    for (const [key, descriptor] of previous) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete globalThis[key];
    }
    // Vite can finish a cache write just after close() resolves. Retry the
    // temporary-directory cleanup instead of failing an otherwise valid test.
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

const item = (overrides = {}) => ({
  id: 'WI-001', title: '周期事项', type: '任务', status: '未开始', ownerId: 'U-ME', projectId: 'P-001',
  relatedProjectIds: [], recurrence: { frequency: 'monthly', startDate: '2028-01-31' },
  recurringCompletions: [], activities: [], ...overrides,
});
const completion = (date, completedAt, note = '') => ({ id: `RC-${date}`, occurrenceDate: date, completedAt, note });

test('concurrent completion additions merge by occurrence and report same-occurrence disagreement', () => {
  const base = { workItems: [item()], worklogs: [] };
  const left = structuredClone(base); const right = structuredClone(base);
  left.workItems[0].recurringCompletions.push(completion('2028-01-31', '2028-02-01', '甲'));
  right.workItems[0].recurringCompletions.push(completion('2028-01-31', '2028-02-02', '乙'));
  const conflicts = [];
  const same = mergeWorkspacesThreeWay(base, left, right, undefined, conflicts);
  assert.equal(same.workItems[0].recurringCompletions.length, 1);
  assert.ok(conflicts.some((entry) => entry.field.includes('recurringCompletions') && entry.cliValue.note === '乙' && entry.desktopValue.note === '甲'));
  // Even malformed legacy IDs cannot collapse two distinct occurrence dates.
  right.workItems[0].recurringCompletions[0] = { ...completion('2028-02-29', '2028-03-01'), id: 'RC-2028-01-31' };
  const different = mergeWorkspacesThreeWay(base, left, right);
  assert.deepEqual(different.workItems[0].recurringCompletions.map((entry) => entry.occurrenceDate).sort(), ['2028-01-31', '2028-02-29']);
  left.workItems[0].recurrence.until = '2028-12-31';
  right.workItems[0].recurrence.showOnCalendar = true;
  const merged = mergeWorkspacesThreeWay(base, left, right);
  assert.equal(merged.workItems[0].recurrence.until, '2028-12-31');
  assert.equal(merged.workItems[0].recurrence.showOnCalendar, true);
});

test('SQLite concurrent saves keep distinct occurrences, colliding worklogs and durable conflicts', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pmbook-recurring-concurrent-'));
  const dbPath = path.join(dir, 'db.sqlite');
  let db = openDatabase(dbPath);
  try {
    writeWorkspaceToDb(db, { workItems: [item()], worklogs: [], projects: [{ id: 'P-001', name: '项目' }], people: [{ id: 'U-ME', name: '我' }] });
    const base = readWorkspaceFromDb(db);
    const current = structuredClone(base);
    const desktop = structuredClone(base);
    const add = (state, date, note, hours) => {
      state.workItems[0].recurringCompletions.push(completion(date, date, note));
      state.worklogs.push({ id: 'WL-001', itemId: 'WI-001', projectId: 'P-001', personId: 'U-ME', date, recurringOccurrenceDate: date, hours, note });
      state.workItems[0].activities.push({ id: `ACT-${note}`, worklogId: 'WL-001', recurringOccurrenceDate: date, date, kind: 'progress', actor: '我', text: note });
    };
    add(current, '2028-01-31', '当前端', 1);
    add(desktop, '2028-02-29', '桌面端', 2);
    saveWorkspaceSafe(db, current, { baseRevision: base.revision, baseSnapshot: base });
    const mergedResult = saveWorkspaceSafe(db, desktop, { baseRevision: base.revision, baseSnapshot: base });
    assert.equal(mergedResult.merged, true);
    db.close(); db = openDatabase(dbPath);
    const merged = readWorkspaceFromDb(db);
    assert.deepEqual(merged.workItems[0].recurringCompletions.map((entry) => entry.occurrenceDate).sort(), ['2028-01-31', '2028-02-29']);
    assert.equal(merged.worklogs.length, 2);
    assert.equal(new Set(merged.worklogs.map((entry) => entry.id)).size, 2);
    for (const worklog of merged.worklogs) {
      const activity = merged.workItems[0].activities.find((entry) => entry.worklogId === worklog.id);
      assert.equal(activity.recurringOccurrenceDate, worklog.recurringOccurrenceDate);
    }
    assert.equal(merged.projects[0].usedDays, 0.38);
    const left = structuredClone(merged); const right = structuredClone(merged);
    left.workItems[0].recurringCompletions.find((entry) => entry.occurrenceDate === '2028-01-31').note = '当前更改';
    right.workItems[0].recurringCompletions.find((entry) => entry.occurrenceDate === '2028-01-31').note = '桌面更改';
    saveWorkspaceSafe(db, left, { baseRevision: merged.revision, baseSnapshot: merged });
    const conflict = saveWorkspaceSafe(db, right, { baseRevision: merged.revision, baseSnapshot: merged });
    assert.ok(conflict.conflicts.some((entry) => entry.field === 'note'));
    db.close(); db = openDatabase(dbPath);
    const afterConflict = readWorkspaceFromDb(db);
    assert.ok(afterConflict.notifications.some((entry) => entry.message.includes('当前更改') && entry.message.includes('桌面更改')));
    assert.equal(afterConflict.workItems[0].recurringCompletions.length, 2);
  } finally { db.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});

test('SQLite rejects a synthetic invalid recurrence window while preserving both recoverable rules', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pmbook-recurring-window-conflict-'));
  const dbPath = path.join(dir, 'db.sqlite');
  let db = openDatabase(dbPath);
  try {
    const recurrence = { frequency: 'weekly', startDate: '2028-01-01', until: '2028-12-31', showOnCalendar: true };
    writeWorkspaceToDb(db, { workItems: [item({ recurrence })], worklogs: [], projects: [{ id: 'P-001', name: '项目' }] });
    const base = readWorkspaceFromDb(db);
    const current = structuredClone(base);
    const desktop = structuredClone(base);
    current.workItems[0].recurrence.until = '2028-10-01';
    current.workItems[0].recurrence.showOnCalendar = false;
    desktop.workItems[0].recurrence.startDate = '2028-11-01';
    saveWorkspaceSafe(db, current, { baseRevision: base.revision, baseSnapshot: base });
    const result = saveWorkspaceSafe(db, desktop, { baseRevision: base.revision, baseSnapshot: base });
    const conflict = result.conflicts.find((entry) => entry.field === 'recurrence');
    assert.ok(conflict, 'combining two individually valid rules must report a conflict');
    assert.equal(conflict.cliValue.until, '2028-10-01');
    assert.equal(conflict.desktopValue.startDate, '2028-11-01');
    db.close(); db = openDatabase(dbPath);
    const reopened = readWorkspaceFromDb(db);
    assert.deepEqual(reopened.workItems[0].recurrence, {
      ...recurrence, until: '2028-10-01', showOnCalendar: false,
    }, 'retain the explicitly shortened CLI schedule and unrelated CLI edits');
    assert.ok(reopened.notifications.some((entry) => entry.message.includes('并发冲突') && entry.message.includes('2028-10-01') && entry.message.includes('2028-11-01')));
  } finally { db.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});

test('an intentional stop before start survives concurrent unrelated edits from either side', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pmbook-recurring-explicit-stop-'));
  try {
    for (const stopFrom of ['desktop', 'current']) {
      const db = openDatabase(path.join(dir, `${stopFrom}.sqlite`));
      try {
        writeWorkspaceToDb(db, { workItems: [item({ recurrence: { frequency: 'monthly', startDate: '2028-01-01', until: '2028-12-31', showOnCalendar: true } })], worklogs: [] });
        const base = readWorkspaceFromDb(db);
        const current = structuredClone(base); const desktop = structuredClone(base);
        const stop = stopFrom === 'desktop' ? desktop : current;
        const other = stopFrom === 'desktop' ? current : desktop;
        stop.workItems[0].recurrence.until = '2027-12-31';
        other.workItems[0].recurrence.showOnCalendar = false;
        saveWorkspaceSafe(db, current, { baseRevision: base.revision, baseSnapshot: base });
        const result = saveWorkspaceSafe(db, desktop, { baseRevision: base.revision, baseSnapshot: base });
        assert.equal(result.conflicts.length, 0);
        const merged = readWorkspaceFromDb(db).workItems[0].recurrence;
        assert.equal(merged.until, '2027-12-31');
        assert.equal(merged.showOnCalendar, false);
      } finally { db.close(); }
    }
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('SQLite keeps recurrence schedule atomic across concurrent stops, restores and frequency changes', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pmbook-recurring-schedule-merge-'));
  const stoppedBase = { frequency: 'monthly', startDate: '2027-03-01', until: '2027-02-28', showOnCalendar: true };
  const normalBase = { ...stoppedBase, until: '2027-12-31' };
  const cases = [
    {
      label: 'desktop-stops', base: normalBase,
      desktop: { until: '2027-02-28' }, current: { startDate: '2027-01-01', showOnCalendar: false },
      expected: { ...normalBase, until: '2027-02-28', showOnCalendar: false }, conflicts: 1,
    },
    {
      label: 'cli-stops', base: normalBase,
      desktop: { startDate: '2027-01-01', showOnCalendar: false }, current: { until: '2027-02-28' },
      expected: { ...normalBase, until: '2027-02-28', showOnCalendar: false }, conflicts: 1,
    },
    {
      label: 'both-stop', base: normalBase,
      desktop: { until: '2027-02-28', showOnCalendar: false }, current: { until: '2027-02-15' },
      expected: { ...normalBase, until: '2027-02-28', showOnCalendar: false }, conflicts: 1,
    },
    {
      label: 'desktop-restores', base: stoppedBase,
      desktop: { startDate: '2027-01-01' }, current: { showOnCalendar: false },
      expected: { ...stoppedBase, startDate: '2027-01-01', showOnCalendar: false }, conflicts: 0,
    },
    {
      label: 'cli-restores', base: stoppedBase,
      desktop: { showOnCalendar: false }, current: { startDate: '2027-01-01' },
      expected: { ...stoppedBase, startDate: '2027-01-01', showOnCalendar: false }, conflicts: 0,
    },
    {
      label: 'frequency-and-start',
      base: { frequency: 'weekly', startDate: '2027-01-07', showOnCalendar: true },
      desktop: { frequency: 'monthly' }, current: { startDate: '2027-01-08', showOnCalendar: false },
      expected: { frequency: 'monthly', startDate: '2027-01-07', showOnCalendar: false }, conflicts: 1,
    },
    {
      label: 'both-choose-same-schedule', base: normalBase,
      desktop: { frequency: 'weekly' }, current: { frequency: 'weekly', showOnCalendar: false },
      expected: { ...normalBase, frequency: 'weekly', showOnCalendar: false }, conflicts: 0,
    },
  ];
  try {
    for (const scenario of cases) {
      const dbPath = path.join(dir, `${scenario.label}.sqlite`);
      let db = openDatabase(dbPath);
      try {
        writeWorkspaceToDb(db, { workItems: [item({ recurrence: scenario.base })], worklogs: [] });
        const base = readWorkspaceFromDb(db);
        const current = structuredClone(base); const desktop = structuredClone(base);
        Object.assign(current.workItems[0].recurrence, scenario.current);
        Object.assign(desktop.workItems[0].recurrence, scenario.desktop);
        saveWorkspaceSafe(db, current, { baseRevision: base.revision, baseSnapshot: base });
        const result = saveWorkspaceSafe(db, desktop, { baseRevision: base.revision, baseSnapshot: base });
        assert.equal(result.conflicts.length, scenario.conflicts, `${scenario.label}: one group conflict at most`);
        if (scenario.conflicts) {
          const conflict = result.conflicts[0];
          assert.equal(conflict.field, 'recurrence');
          assert.deepEqual(conflict.desktopValue, desktop.workItems[0].recurrence);
          assert.deepEqual(conflict.cliValue, current.workItems[0].recurrence);
        }
        db.close(); db = openDatabase(dbPath);
        const reopened = readWorkspaceFromDb(db);
        assert.deepEqual(reopened.workItems[0].recurrence, scenario.expected, scenario.label);
        if (scenario.conflicts) {
          const notice = reopened.notifications.find((entry) => entry.message.includes('并发冲突'));
          assert.ok(notice && notice.message.includes('CLI 值') && notice.message.includes('桌面值'));
          assert.ok(!notice.message.includes('已保留桌面端修改'));
        }
      } finally { db.close(); }
    }
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('new recurring item ID collision remaps its worklogs and leaves the other item untouched', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pmbook-recurring-remap-'));
  const db = openDatabase(path.join(dir, 'db.sqlite'));
  try {
    writeWorkspaceToDb(db, { projects: [{ id: 'P-001', name: '项目' }], people: [{ id: 'U-ME', name: '我' }], workItems: [], worklogs: [] });
    const base = readWorkspaceFromDb(db);
    const current = structuredClone(base); current.workItems.push(item({ title: '当前事项', recurringCompletions: [completion('2028-01-31', '2028-01-31')] }));
    const desktop = structuredClone(base); desktop.workItems.push(item({ title: '桌面事项', recurringCompletions: [completion('2028-02-29', '2028-03-01')] }));
    desktop.worklogs.push({ id: 'WL-001', itemId: 'WI-001', projectId: 'P-001', personId: 'U-ME', date: '2028-03-01', hours: 1, note: '桌面工时', recurringOccurrenceDate: '2028-02-29' });
    saveWorkspaceSafe(db, current, { baseRevision: base.revision, baseSnapshot: base });
    const result = saveWorkspaceSafe(db, desktop, { baseRevision: base.revision, baseSnapshot: base });
    const merged = readWorkspaceFromDb(db);
    const currentItem = merged.workItems.find((entry) => entry.title === '当前事项');
    const desktopItem = merged.workItems.find((entry) => entry.title === '桌面事项');
    assert.notEqual(currentItem.id, desktopItem.id);
    assert.equal(currentItem.recurringCompletions[0].occurrenceDate, '2028-01-31');
    assert.equal(desktopItem.recurringCompletions[0].occurrenceDate, '2028-02-29');
    assert.equal(merged.worklogs[0].itemId, desktopItem.id);
    const { rebaseInFlightAfterMerge } = await import('../src/utils/rebaseInFlight.ts');
    const live = structuredClone(desktop);
    live.workItems[0].recurringCompletions.push(completion('2028-03-31', '2028-04-01'));
    live.worklogs.push({ id: 'WL-002', itemId: 'WI-001', projectId: 'P-001', date: '2028-04-01', hours: 1, note: '保存中', recurringOccurrenceDate: '2028-03-31' });
    const rebased = rebaseInFlightAfterMerge(desktop, live, result.idRemaps, result.data, base);
    assert.equal(rebased.rebasedLive.workItems[0].id, desktopItem.id);
    assert.equal(rebased.rebasedLive.worklogs.find((entry) => entry.id === 'WL-002').itemId, desktopItem.id);
    assert.equal(rebased.rebasedLive.workItems[0].recurringCompletions.length, 2);
  } finally { db.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});
