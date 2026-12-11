'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { test } = require('node:test');

function isolatedEnv(home) {
  const env = { ...process.env, HOME: home, USERPROFILE: home, APPDATA: path.join(home, 'appdata'),
    XDG_CONFIG_HOME: path.join(home, 'config'), XDG_DATA_HOME: path.join(home, 'data'),
    XDG_CACHE_HOME: path.join(home, 'cache') };
  delete env.PMBOOK_HOME;
  delete env.PMBOOK_DATA;
  delete env.PMBOOK_DB;
  return env;
}

test('Pinia desktop and independent CLI share work items, merges, ordering and rollback', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pmbook-items-orm-integration-'));
  const dbPath = path.join(dir, 'workspace.db');
  const cli = path.resolve('scripts/pmbook-cli.mjs');
  const { openDatabase, readWorkspaceFromDb, writeWorkspaceToDb, saveWorkspaceSafe } =
    require(process.env.PMBOOK_TEST_DB_MODULE || '../build/dist-electron/db.js');
  const db = openDatabase(dbPath);
  const { Window } = await import('happy-dom');
  const browser = new Window({ url: 'http://localhost/' });
  const globals = ['window', 'document', 'Document', 'Node', 'Element', 'HTMLElement', 'ShadowRoot', 'SVGElement', 'Event', 'localStorage', 'getComputedStyle'];
  const previous = new Map(globals.map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const key of globals) {
    Object.defineProperty(globalThis, key, { configurable: true, writable: true,
      value: key === 'window' ? browser : key === 'getComputedStyle' ? browser.getComputedStyle.bind(browser) : browser[key] });
  }
  browser.desktop = {
    loadWorkspace: async () => ({ data: readWorkspaceFromDb(db), storagePath: dbPath, sampleMode: false, backups: [] }),
    saveWorkspace: async (data, options) => ({ ok: true, ...saveWorkspaceSafe(db, data, options) }),
    onExternalWorkspaceChange: () => () => {},
  };
  let server;
  let store;
  const runRaw = (...args) => spawnSync(process.execPath, [cli, ...args, '--data', dbPath, '--json'], {
    cwd: process.cwd(), env: isolatedEnv(dir), encoding: 'utf8', timeout: 30_000,
  });
  const run = (...args) => {
    const result = runRaw(...args);
    assert.equal(result.status, 0, result.stderr);
    return JSON.parse(result.stdout);
  };
  try {
    const { createServer } = await import('vite');
    const { createPinia, setActivePinia } = await import('pinia');
    server = await createServer({ configFile: path.resolve('vite.config.ts'), cacheDir: path.join(dir, 'vite'),
      server: { middlewareMode: true, hmr: false, ws: false }, appType: 'custom', logLevel: 'silent' });
    const { createEmptyWorkspace } = await server.ssrLoadModule('/src/data/seed.ts');
    const { usePmBookStore } = await server.ssrLoadModule('/src/stores/pmbook.ts');
    const initial = createEmptyWorkspace();
    initial.workspaceUid = 'ws-work-items-orm-test';
    writeWorkspaceToDb(db, initial);
    setActivePinia(createPinia());
    store = usePmBookStore();
    assert.equal(await store.hydrate(), true);

    const project = await store.createProject({ name: '共享项目', skipInitialScan: true });
    const item = store.createWorkItem({ projectId: project.id, title: '桌面创建需求', type: '需求',
      summary: '桌面原始摘要', dueDate: '2026-12-31', openInInspector: false });
    item.riskNote = '需要保留的风险背景';
    assert.equal(store.addWorkItemActivity(item.id, '桌面推进'), true);
    assert.equal(await store.flushPendingPersistence(), true);
    const guiWritten = run('items', 'list', '--project', project.id).find((row) => row.id === item.id);
    assert.equal(guiWritten.title, '桌面创建需求');
    assert.equal(guiWritten.riskNote, '需要保留的风险背景');
    assert.ok(guiWritten.activities.some((activity) => activity.text === '桌面推进'));

    const external = run('items', 'create', '--project', project.id, '--title', 'CLI 新建任务').item;
    const beforeOrder = db.prepare('SELECT id, sort_order FROM work_items ORDER BY sort_order').all().map((row) => row.id);
    assert.deepEqual(beforeOrder, [external.id, item.id]);
    run('items', 'update', '--id', item.id, '--title', 'CLI 已修改标题');
    assert.deepEqual(db.prepare('SELECT id FROM work_items ORDER BY sort_order').all().map((row) => row.id), beforeOrder);

    // The GUI still has its previous base revision. Its independent edit must
    // merge with both the CLI update and the CLI-created sibling.
    store.updateWorkItem(item.id, { summary: '桌面并发更新摘要' });
    assert.equal(await store.flushPendingPersistence(), true);
    const merged = store.workItems.find((row) => row.id === item.id);
    assert.equal(merged.title, 'CLI 已修改标题');
    assert.equal(merged.summary, '桌面并发更新摘要');
    assert.equal(merged.riskNote, '需要保留的风险背景');
    assert.ok(store.workItems.some((row) => row.id === external.id));
    assert.ok(merged.activities.some((activity) => activity.text === '桌面推进'));

    run('items', 'progress', '--id', item.id, '--text', 'CLI 追加推进');
    assert.equal(await store.retrySyncOrHydrate(), true);
    const reloaded = store.workItems.find((row) => row.id === item.id);
    assert.ok(reloaded.activities.some((activity) => activity.text === 'CLI 追加推进'));
    assert.equal(reloaded.riskNote, '需要保留的风险背景');

    const worklog = run('worklogs', 'add', '--project', project.id, '--item', item.id,
      '--note', '可补录工时', '--hours', 'null', '--date', '2026-12-10').worklog;
    assert.equal(await store.retrySyncOrHydrate(), true);
    assert.equal(store.worklogs.find((row) => row.id === worklog.id).hours, null);
    run('worklogs', 'update', '--id', worklog.id, '--hours', '2.5');
    assert.equal(await store.retrySyncOrHydrate(), true);
    assert.equal(store.worklogs.find((row) => row.id === worklog.id).hours, 2.5);
    assert.equal(store.updateWorklog(worklog.id, { hours: null }), true);
    assert.equal(await store.flushPendingPersistence(), true);
    assert.equal(run('worklogs', 'list').find((row) => row.id === worklog.id).hours, null);

    const beforeFailure = readWorkspaceFromDb(db);
    db.exec("CREATE TRIGGER reject_project_usage BEFORE UPDATE ON projects BEGIN SELECT RAISE(ABORT, '模拟项目汇总失败'); END");
    const failure = runRaw('worklogs', 'add', '--project', project.id, '--item', item.id,
      '--note', '不能部分提交', '--hours', '2', '--date', '2026-12-10');
    assert.notEqual(failure.status, 0);
    assert.match(failure.stderr, /模拟项目汇总失败/);
    const afterFailure = readWorkspaceFromDb(db);
    assert.equal(afterFailure.revision, beforeFailure.revision);
    assert.deepEqual(afterFailure.worklogs, beforeFailure.worklogs);
    assert.deepEqual(afterFailure.workItems, beforeFailure.workItems);
  } finally {
    if (store) await store.flushPendingPersistence();
    if (server) await server.close();
    await browser.happyDOM.close();
    for (const [key, descriptor] of previous) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete globalThis[key];
    }
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
