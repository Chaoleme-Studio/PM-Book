'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { openDatabase, readWorkspaceFromDb, writeWorkspaceToDb, saveWorkspaceSafe } = require('../build/dist-electron/db.js');

test('desktop worklogs, concurrent CLI writes and meeting time survive SQLite round trips', { timeout: 180000 }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pmbook-worklog-actions-'));
  const file = path.join(dir, 'workspace.db');
  const db = openDatabase(file);
  const { Window } = await import('happy-dom');
  const browser = new Window({ url: 'http://localhost/' });
  const globals = ['window', 'document', 'Document', 'Node', 'Element', 'HTMLElement', 'ShadowRoot', 'SVGElement', 'Event', 'localStorage', 'getComputedStyle'];
  const previous = new Map(globals.map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const key of globals) Object.defineProperty(globalThis, key, { configurable: true, writable: true,
    value: key === 'window' ? browser : key === 'getComputedStyle' ? browser.getComputedStyle.bind(browser) : browser[key] });
  browser.desktop = {
    loadWorkspace: async () => ({ data: readWorkspaceFromDb(db), storagePath: file, sampleMode: false, backups: [] }),
    saveWorkspace: async (data, options) => ({ ok: true, ...saveWorkspaceSafe(db, data, options) }),
    onExternalWorkspaceChange: () => () => {},
  };
  const env = { ...process.env, HOME: dir, USERPROFILE: dir, APPDATA: path.join(dir, 'appdata'),
    LOCALAPPDATA: path.join(dir, 'local'), XDG_CONFIG_HOME: path.join(dir, 'config'), XDG_DATA_HOME: path.join(dir, 'data'),
    XDG_CACHE_HOME: path.join(dir, 'cache'), TMPDIR: dir, NODE_NO_WARNINGS: '1' };
  delete env.PMBOOK_HOME; delete env.PMBOOK_DATA; delete env.PMBOOK_DB;
  const runRaw = (...args) => spawnSync(process.execPath,
    [path.resolve('scripts/pmbook-cli.mjs'), ...args, '--data', file, '--json'],
    { cwd: process.cwd(), env, encoding: 'utf8', timeout: 45000 });
  const run = (...args) => {
    const result = runRaw(...args);
    assert.equal(result.status, 0, result.stderr);
    return JSON.parse(result.stdout);
  };
  let server, store;
  try {
    const { createServer } = await import('vite');
    const { createPinia, setActivePinia } = await import('pinia');
    server = await createServer({ configFile: path.resolve('vite.config.ts'), cacheDir: path.join(dir, 'vite'),
      server: { middlewareMode: true, hmr: false, ws: false, watch: null }, appType: 'custom', logLevel: 'silent' });
    const { createSeedWorkspace } = await server.ssrLoadModule('/src/data/seed.ts');
    const { usePmBookStore, todayStr } = await server.ssrLoadModule('/src/stores/pmbook.ts');
    const data = createSeedWorkspace();
    data.workspaceUid = 'ws-worklog-actions-cross-end';
    data.worklogs = [];
    data.files.push({ ...data.files[0], id: 'F-WL-TEST', linkedItems: [] });
    writeWorkspaceToDb(db, data);
    setActivePinia(createPinia());
    store = usePmBookStore();
    assert.equal(await store.hydrate(), true);
    const item = store.createWorkItem({ projectId: 'P-001', title: '工作记录跨端验证', type: '任务', openInInspector: false });
    const target = store.createWorkItem({ projectId: 'P-001', title: '关联迁移目标', type: '任务', openInInspector: false });
    assert.equal(await store.flushPendingPersistence(), true);

    const today = todayStr();
    const pending = store.addWorklog('P-001', item.id, 2, '桌面联调 @李薇(U-01)', today, 'U-ME', true,
      { attributionMode: 'custom', contractId: 'CT-001', contractModuleId: 'MOD-001-01', attachmentFileIds: ['F-WL-TEST'] });
    assert.ok(pending);
    // The GUI has an unsaved new record when another connection creates a worklog.
    const cliAdded = run('worklogs', 'add', '--item', item.id, '--project', 'P-001', '--hours', '3',
      '--date', today, '--note', 'CLI 并发登记').worklog;
    assert.equal(store.updateWorklog(pending.id, { hours: 4, note: '桌面联调已修改 @李薇(U-01)' }), true);
    assert.equal(await store.flushPendingPersistence(), true);
    let desktopLog = store.worklogs.find((entry) => entry.note.includes('桌面联调已修改'));
    assert.ok(desktopLog);
    assert.notEqual(desktopLog.id, cliAdded.id);
    let rows = run('worklogs', 'list');
    assert.equal(rows.find((entry) => entry.id === desktopLog.id).hours, 4);
    assert.equal(rows.find((entry) => entry.id === cliAdded.id).hours, 3);
    assert.equal(desktopLog.contractId, 'CT-001');
    assert.equal(desktopLog.contractModuleId, 'MOD-001-01');
    let savedItem = readWorkspaceFromDb(db).workItems.find((entry) => entry.id === item.id);
    assert.ok(savedItem.participantIds.includes('U-01'));
    const savedActivity = savedItem.activities.find((entry) => entry.worklogId === desktopLog.id);
    assert.ok(savedActivity.attachmentFileIds.includes('F-WL-TEST'));

    // Moving a GUI worklog retains the physical-file index and moves its activity.
    assert.equal(store.updateWorklog(desktopLog.id, { itemId: target.id }), true);
    assert.equal(await store.flushPendingPersistence(), true);
    let saved = readWorkspaceFromDb(db);
    assert.ok(!saved.workItems.find((entry) => entry.id === item.id).activities.some((entry) => entry.worklogId === desktopLog.id));
    const movedActivity = saved.workItems.find((entry) => entry.id === target.id).activities.find((entry) => entry.worklogId === desktopLog.id);
    assert.ok(movedActivity.attachmentFileIds.includes('F-WL-TEST'));
    assert.ok(saved.files.find((entry) => entry.id === 'F-WL-TEST').linkedItems.includes(target.id));

    run('worklogs', 'update', '--id', desktopLog.id, '--hours', '5', '--note', 'CLI 更新后的记录');
    assert.equal(await store.retrySyncOrHydrate(), true);
    desktopLog = store.worklogs.find((entry) => entry.id === desktopLog.id);
    assert.equal(desktopLog.hours, 5);
    assert.equal(desktopLog.itemId, target.id);
    store.deleteWorklog(desktopLog.id);
    assert.equal(await store.flushPendingPersistence(), true);
    saved = readWorkspaceFromDb(db);
    assert.ok(!saved.worklogs.some((entry) => entry.id === desktopLog.id));
    assert.ok(!saved.workItems.find((entry) => entry.id === target.id).activities.some((entry) => entry.worklogId === desktopLog.id));
    assert.ok(saved.files.some((entry) => entry.id === 'F-WL-TEST'));
    assert.ok(saved.worklogs.some((entry) => entry.id === cliAdded.id));

    const meetingLog = store.addWorklog('P-001', '', 2, '独立会议投入', today, 'U-ME', true, { meetingId: 'MTG-001' });
    assert.ok(meetingLog);
    assert.equal(await store.flushPendingPersistence(), true);
    const listedMeeting = run('worklogs', 'list').find((entry) => entry.id === meetingLog.id);
    assert.equal(listedMeeting.meetingId, 'MTG-001');
    assert.equal(listedMeeting.itemId, '');
    assert.equal(listedMeeting.hours, 2);
    run('worklogs', 'delete', '--id', meetingLog.id);
    assert.equal(await store.retrySyncOrHydrate(), true);
    assert.ok(!store.worklogs.some((entry) => entry.id === meetingLog.id));

    // Desktop already receives numbers/null; CLI first parses the text entered
    // on its command line. Keep both entry-point contracts unchanged.
    const emptyHours = store.addWorklog('P-001', target.id, null, '桌面无工时', today);
    const maximumHours = store.addWorklog('P-001', target.id, 24, '桌面最大工时', today);
    assert.ok(emptyHours && maximumHours);
    for (const value of [0, -1, 24.01, NaN, Infinity, '', '1e0']) {
      assert.equal(store.addWorklog('P-001', target.id, value, '桌面非法工时', today), null);
      assert.equal(store.updateWorklog(maximumHours.id, { hours: value }), false);
      assert.equal(store.worklogs.find((entry) => entry.id === maximumHours.id).hours, 24);
    }
    assert.equal(await store.flushPendingPersistence(), true);
    for (const [raw, expected] of [['', null], ['  ', null], ['null', null], ['24', 24], ['1e0', 1]]) {
      const created = run('worklogs', 'add', '--item', target.id, '--hours', raw, '--note', `CLI 小时输入 ${JSON.stringify(raw)}`).worklog;
      assert.equal(created.hours, expected);
    }
    const beforeInvalid = readWorkspaceFromDb(db).worklogs.length;
    for (const raw of ['0', '-1', '24.01', 'NaN', 'Infinity']) {
      const result = runRaw('worklogs', 'add', '--item', target.id, '--hours', raw, '--note', 'CLI 非法工时');
      assert.notEqual(result.status, 0, `CLI should reject ${raw}`);
    }
    assert.equal(readWorkspaceFromDb(db).worklogs.length, beforeInvalid);
    assert.equal(run('worklogs', 'update', '--id', maximumHours.id, '--hours', '1e0').worklog.hours, 1);
    assert.equal(run('worklogs', 'update', '--id', maximumHours.id, '--hours', ' ').worklog.hours, null);
    assert.notEqual(runRaw('worklogs', 'update', '--id', maximumHours.id, '--hours', '0').status, 0);
    assert.equal(readWorkspaceFromDb(db).worklogs.find((entry) => entry.id === maximumHours.id).hours, null);
    assert.equal(db.prepare('PRAGMA quick_check').get().quick_check, 'ok');
  } finally {
    if (store) { await store.flushPendingPersistence(); store.$dispose(); }
    if (server) await server.close();
    await browser.happyDOM.close();
    for (const [key, descriptor] of previous) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete globalThis[key];
    }
    db.close();
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
