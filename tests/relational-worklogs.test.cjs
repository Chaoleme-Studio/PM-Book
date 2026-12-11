'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { WORKSPACE_SCHEMA } = require('../packages/sqlite/src/schema.cjs');
const { worklogsCreateDDL, worklogsTableState, readWorklogs, upsertWorklog, deleteWorklog } =
  require('../packages/sqlite/src/worklogs.cjs');

const base = { id: 'WL-1', date: '2026-12-10', personId: 'U-ME', projectId: 'P-1', itemId: 'WI-1', hours: 1 / 3, note: '原始工作内容' };

test('structured worklogs roundtrip, attribution modes, meetings, removed items and rollback', async () => {
  const db = new DatabaseSync(':memory:');
  try {
    db.exec('PRAGMA foreign_keys=ON');
    db.exec(WORKSPACE_SCHEMA);
    assert.equal(worklogsTableState(db), 'relational');
    const records = [
      { ...base, contractModuleId: 'MOD-X', syncToItemProgress: false, updatedBy: 'U-2', source: 'cli' },
      { ...base, id: 'WL-2', hours: 0.1, contractModuleId: 'MOD-X', itemTitle: '已删除的事项', itemId: '' },
      { ...base, id: 'WL-3', hours: null, itemId: '', meetingId: 'MTG-1', meetingOccurrenceDate: '2026-12-04', meetingActualDate: '2026-12-05', meetingTitle: '项目周会', attributionMode: 'inherit' },
      { ...base, id: 'WL-4', hours: 0.0000000000000001, sampleFixtureKey: 'fixture', recorderId: 'U-2', recurringOccurrenceDate: '2026-12-03', contractId: 'C-1', contractScope: 'out', workCategory: '项目管理', entryType: 'planned', createdBy: 'U-1', syncToItemProgress: true },
    ];
    records.forEach((record, index) => upsertWorklog(db, record, index));
    assert.deepEqual(readWorklogs(db), records);
    const columns = db.prepare("PRAGMA table_info('worklogs')").all().map((column) => column.name);
    assert.ok(columns.includes('note') && columns.includes('meeting_id') && columns.includes('contract_module_id'));
    assert.ok(!columns.includes('payload') && !columns.includes('extra_json') && !columns.includes('present_json'));
    const before = readWorklogs(db);
    assert.equal(Object.hasOwn(before[0], 'attributionMode'), false);
    assert.equal(Object.hasOwn(before[1], 'attributionMode'), false);
    assert.equal(before[2].hours, null);
    const { resolveWorklogAttribution } = await import('../packages/core/src/hierarchyRollup.ts');
    const linked = { id: 'WI-1', projectId: 'P-1', contractId: 'C-1', contractModuleId: 'MOD-Y', attributionMode: 'custom' };
    const items = new Map([[linked.id, linked]]);
    const contracts = [{ id: 'C-1', projectId: 'P-1', modules: [{ id: 'MOD-X', contractId: 'C-1', name: 'X', scope: 'out' }, { id: 'MOD-Y', contractId: 'C-1', name: 'Y', scope: 'in' }] }];
    assert.equal(resolveWorklogAttribution(before[0], items, contracts).contractModuleId, 'MOD-X');
    const indexNames = db.prepare("PRAGMA index_list('worklogs')").all().map((row) => row.name);
    assert.ok(indexNames.includes('idx_worklogs_person_date'));
    assert.ok(indexNames.includes('idx_worklogs_module_date'));

    db.exec('CREATE TABLE audit (id TEXT); CREATE TRIGGER audit_wl AFTER UPDATE ON worklogs BEGIN INSERT INTO audit VALUES(new.id); END');
    upsertWorklog(db, records[0], 7);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM audit').get().n, 0);
    const changed = { ...records[0], hours: null, note: '已补充' };
    upsertWorklog(db, changed, 7);
    assert.equal(db.prepare("SELECT sort_order FROM worklogs WHERE id='WL-1'").get().sort_order, 0);
    upsertWorklog(db, changed, 7, { updateSortOrder: true });
    assert.equal(db.prepare("SELECT sort_order FROM worklogs WHERE id='WL-1'").get().sort_order, 7);
    db.exec('BEGIN IMMEDIATE');
    upsertWorklog(db, { ...records[1], note: '事务内' }, 1);
    deleteWorklog(db, records[2].id);
    db.exec('ROLLBACK');
    assert.equal(readWorklogs(db).find((row) => row.id === records[1].id).note, records[1].note);
    assert.ok(readWorklogs(db).some((row) => row.id === records[2].id));
  } finally {
    db.close();
  }
});

test('negative zero normalizes to zero and invalid or legacy worklogs are rejected', () => {
  const db = new DatabaseSync(':memory:');
  try {
    db.exec(worklogsCreateDDL);
    upsertWorklog(db, { ...base, hours: -0 }, 0);
    assert.equal(Object.is(readWorklogs(db)[0].hours, 0), true);

    const cases = [
      { ...base, unexpected: { cannot: 'discard' } },
      { ...base, hours: '0.1' },
      { ...base, date: null },
      { ...base, meetingId: null },
      { ...base, syncToItemProgress: 'false' },
    ];
    for (const record of cases) {
      assert.throws(() => upsertWorklog(db, record, 0));
    }
  } finally {
    db.close();
  }

  const legacy = new DatabaseSync(':memory:');
  try {
    legacy.exec('CREATE TABLE worklogs(id TEXT PRIMARY KEY,sort_order INTEGER,payload TEXT NOT NULL)');
    assert.equal(worklogsTableState(legacy), 'legacy');
    assert.throws(() => readWorklogs(legacy), /payload/);
  } finally {
    legacy.close();
  }
});

test('new database initializes clean relational worklogs directly', () => {
  const db = new DatabaseSync(':memory:');
  try {
    db.exec(worklogsCreateDDL);
    assert.equal(worklogsTableState(db), 'relational');
    const row = { ...base, hours: 0.000125, itemId: '', meetingId: 'M-1' };
    upsertWorklog(db, row, 0);
    assert.deepEqual(readWorklogs(db), [row]);
    const columns = db.prepare("PRAGMA table_info('worklogs')").all().map((r) => r.name);
    assert.ok(!columns.includes('payload'));
    assert.ok(db.prepare("PRAGMA index_list('worklogs')").all().some((r) => r.name === 'idx_worklogs_person_date'));
  } finally {
    db.close();
  }
});

test('missing person stays missing and missing hours normalize safely to null', () => {
  const db = new DatabaseSync(':memory:');
  try {
    db.exec(worklogsCreateDDL);
    const withoutPerson = { id: 'WL-1', itemId: 'WI-1', projectId: 'P-1', date: '2028-03-01', hours: 1, note: '桌面工时' };
    const withoutHours = { id: 'WL-2', date: '2028-03-02', personId: 'U-ME', note: '工时未录入' };
    upsertWorklog(db, withoutPerson, 0);
    upsertWorklog(db, withoutHours, 1);
    assert.deepEqual(readWorklogs(db), [withoutPerson, { ...withoutHours, hours: null }]);
    assert.equal(Object.hasOwn(readWorklogs(db)[0], 'personId'), false);
    assert.equal(readWorklogs(db)[1].hours, null);
    const changed = { ...withoutPerson, note: '后续修改' };
    upsertWorklog(db, changed, 0);
    assert.deepEqual(readWorklogs(db)[0], changed);
  } finally {
    db.close();
  }
});

test('a relational worklog with missing hours renders in the report and statistics without crashing', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pmbook-worklogs-report-'));
  const { Window } = await import('happy-dom');
  const browser = new Window({ url: 'http://localhost/' });
  const globals = ['window', 'document', 'Document', 'Node', 'Element', 'HTMLElement', 'ShadowRoot', 'SVGElement', 'Event', 'localStorage', 'getComputedStyle'];
  const previous = new Map(globals.map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const key of globals) Object.defineProperty(globalThis, key, { configurable: true, writable: true, value: key === 'window' ? browser : browser[key] });
  const db = new DatabaseSync(':memory:');
  let server;
  let store;
  try {
    db.exec(worklogsCreateDDL);
    upsertWorklog(db, { id: 'WL-1', date: '2028-03-01', personId: 'U-ME', projectId: 'P-1', itemId: 'WI-1', note: '历史未填写工时' }, 0);
    const logs = readWorklogs(db);
    assert.equal(logs[0].hours, null);
    const { computeHierarchyRollup } = await import('../packages/core/src/hierarchyRollup.ts');
    const stats = computeHierarchyRollup({ workItems: [{ id: 'WI-1', projectId: 'P-1' }], worklogs: logs, contracts: [] });
    assert.equal(stats.totalHours, 0);
    const { createServer } = await import('vite');
    const { createPinia, setActivePinia } = await import('pinia');
    server = await createServer({ configFile: path.resolve('vite.config.ts'), cacheDir: path.join(dir, 'vite'), server: { middlewareMode: true, hmr: false, ws: false }, appType: 'custom', logLevel: 'silent' });
    const { usePmBookStore } = await server.ssrLoadModule('/src/stores/pmbook.ts');
    setActivePinia(createPinia());
    store = usePmBookStore();
    store.worklogs = logs;
    store.freezeMonthlySnapshot('2028-03');
    assert.match(store.reportSnapshots[0].markdown, /待补工时/);
    assert.equal(store.reportSnapshots[0].totalHours, 0);
  } finally {
    if (store) await store.flushPendingPersistence();
    if (server) await server.close();
    db.close();
    await browser.happyDOM.close();
    for (const [key, descriptor] of previous) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete globalThis[key];
    }
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
