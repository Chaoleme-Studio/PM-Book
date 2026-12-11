const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { openDatabase, readWorkspaceFromDb, saveWorkspaceSafe, writeWorkspaceToDb } = require('../build/dist-electron/db.js');

test('desktop and CLI apply the same completion, reopen and termination rules', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pmbook-status-parity-'));
  const uiPath = path.join(dir, 'ui.db');
  const cliPath = path.join(dir, 'cli.db');
  const uiDb = openDatabase(uiPath);
  const cliDb = openDatabase(cliPath);
  const { Window } = await import('happy-dom');
  const browser = new Window({ url: 'http://localhost/' });
  const globals = ['window', 'document', 'Document', 'ShadowRoot', 'Node', 'Element', 'HTMLElement', 'SVGElement', 'Event', 'localStorage', 'getComputedStyle'];
  const previous = new Map(globals.map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const key of globals) Object.defineProperty(globalThis, key, { configurable: true, writable: true, value: key === 'window' ? browser : browser[key] });
  let server; let store;
  browser.desktop = {
    loadWorkspace: async () => ({ data: readWorkspaceFromDb(uiDb), storagePath: uiPath, sampleMode: false, backups: [] }),
    saveWorkspace: async (data, options) => ({ ok: true, ...saveWorkspaceSafe(uiDb, data, options) }),
    onExternalWorkspaceChange: () => () => {},
  };
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('PMBOOK_')));
  Object.assign(env, { HOME: dir, USERPROFILE: dir, APPDATA: path.join(dir, 'appdata'),
    XDG_CONFIG_HOME: path.join(dir, 'config'), XDG_DATA_HOME: path.join(dir, 'data'), XDG_CACHE_HOME: path.join(dir, 'cache'), TMPDIR: dir });
  const runCli = (status, reason) => spawnSync(process.execPath, [path.resolve('scripts/pmbook-cli.mjs'), 'items', 'status',
    '--id', 'WI-001', '--status', status, '--actor', '我自己', ...(reason === undefined ? [] : ['--reason', reason]),
    '--data', cliPath, '--json'], { env, encoding: 'utf8' });
  const projectItem = {
    id: 'WI-001', projectId: '', relatedProjectIds: [], type: '任务', title: '状态核验', status: '未开始',
    priority: '中', ownerId: 'U-ME', raisedAt: '', raisedPrecision: 'unknown', plannedAt: '',
    lastMovedAt: '', nextFollowUpAt: '2028-01-01', contractRef: null, summary: '', sources: [], actions: [], activities: [], fileIds: [],
  };
  const fixture = {
    workspaceUid: 'ws-status-test', projects: [], people: [{ id: 'U-ME', name: '我自己', short: '我', title: '', dept: '', capacityHours: 40, tags: [] }],
    workItems: [projectItem], signals: [], meetings: [], files: [], contracts: [], worklogs: [], reportSnapshots: [],
    notifications: [], notes: [], milestones: [], risks: [], mentionTodos: [], theme: 'light', tabs: [], activeTabId: 'T-1',
  };
  const comparable = (item) => ({
    status: item.status, completedAt: item.completedAt, statusUpdatedAt: item.statusUpdatedAt,
    lastMovedAt: item.lastMovedAt, nonWorklogMovedAt: item.nonWorklogMovedAt,
    nextFollowUpAt: item.nextFollowUpAt, terminationReason: item.terminationReason,
    activities: item.activities.map(({ id: _id, ...activity }) => activity),
  });
  try {
    writeWorkspaceToDb(uiDb, fixture);
    writeWorkspaceToDb(cliDb, fixture);
    const { createServer } = await import('vite');
    const { createPinia, setActivePinia } = await import('pinia');
    server = await createServer({ configFile: path.resolve('vite.config.ts'), cacheDir: path.join(dir, 'vite'), server: { middlewareMode: true }, appType: 'custom', logLevel: 'silent' });
    const { usePmBookStore } = await server.ssrLoadModule('/src/stores/pmbook.ts');
    setActivePinia(createPinia());
    store = usePmBookStore();
    assert.equal(await store.hydrate(), true);
    for (const status of ['已完成', '进行中', '进行中']) {
      store.updateWorkItemStatus('WI-001', status);
      assert.equal(await store.flushPendingPersistence(), true);
      const cli = runCli(status);
      assert.equal(cli.status, 0, cli.stderr);
      assert.deepEqual(comparable(readWorkspaceFromDb(uiDb).workItems[0]), comparable(readWorkspaceFromDb(cliDb).workItems[0]));
    }
    store.confirmTerminateWorkItem('WI-001', ' ');
    assert.notEqual(runCli('已终止', ' ').status, 0);
    assert.equal(store.workItems[0].status, '进行中');
    store.confirmTerminateWorkItem('WI-001', '计划调整');
    assert.equal(await store.flushPendingPersistence(), true);
    const cli = runCli('已终止', '计划调整');
    assert.equal(cli.status, 0, cli.stderr);
    assert.deepEqual(comparable(readWorkspaceFromDb(uiDb).workItems[0]), comparable(readWorkspaceFromDb(cliDb).workItems[0]));
  } finally {
    if (store) await store.flushPendingPersistence();
    if (server) await server.close();
    await browser.happyDOM.close();
    for (const [key, descriptor] of previous) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor); else delete globalThis[key];
    }
    uiDb.close(); cliDb.close(); fs.rmSync(dir, { recursive: true, force: true });
  }
});
