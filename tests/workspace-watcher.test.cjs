const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { openDatabase, readWorkspaceFromDb, saveWorkspaceSafe, getWorkspaceVersion } = require('../build/dist-electron/db.js');
const { watchWorkspaceVersion } = require('../build/dist-electron/workspaceWatcher.js');

test('watcher reports the latest SQLite revision when two connections write in a short burst', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pmbook-watcher-'));
  const dbPath = path.join(dir, 'pmbook.db');
  const desktop = openDatabase(dbPath);
  const external = openDatabase(dbPath);
  let watcher;
  try {
    saveWorkspaceSafe(desktop, { projects: [], people: [], workItems: [], contracts: [], worklogs: [], meetings: [], files: [], theme: 'light', tabs: [], activeTabId: '' });
    const events = [];
    let resolveLatest;
    const observed = new Promise((resolve) => { resolveLatest = resolve; });
    watcher = watchWorkspaceVersion(dbPath, () => getWorkspaceVersion(desktop), (version) => {
      events.push(version);
      if (version?.revision >= 3) resolveLatest(version);
    }, 60);
    const first = readWorkspaceFromDb(desktop);
    const beganAt = Date.now();
    saveWorkspaceSafe(desktop, { ...first, theme: 'dark' });
    const second = readWorkspaceFromDb(external);
    saveWorkspaceSafe(external, { ...second, theme: 'light' });
    assert.ok(Date.now() - beganAt < 800, 'the second writer must land inside the old dropped-event window');
    const result = await Promise.race([
      observed,
      new Promise((_, reject) => setTimeout(() => reject(new Error('latest revision was not observed')), 4000)),
    ]);
    assert.deepEqual(result, getWorkspaceVersion(external));
    assert.equal(result.revision, 3);
    assert.ok(result.workspaceUid);
    assert.equal(readWorkspaceFromDb(desktop).theme, 'light');
    await new Promise((resolve) => setTimeout(resolve, 200));
    assert.ok(events.length <= 2, 'reading the version must not produce an event loop');
  } finally {
    watcher?.close();
    external.close();
    desktop.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('renderer ignores its own in-flight revision and reloads a subsequent external revision', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pmbook-watcher-store-'));
  const dbPath = path.join(dir, 'pmbook.db');
  const desktop = openDatabase(dbPath);
  const external = openDatabase(dbPath);
  const previous = { window: globalThis.window, document: globalThis.document, localStorage: globalThis.localStorage };
  const { Window } = await import('happy-dom');
  const browser = new Window({ url: 'http://localhost/' });
  globalThis.localStorage = browser.localStorage;
  globalThis.document = browser.document;
  let listener;
  let saves = 0;
  globalThis.window = browser;
  browser.desktop = {
    loadWorkspace: async () => ({ data: readWorkspaceFromDb(desktop), storagePath: dbPath, sampleMode: false, backups: [] }),
    saveWorkspace: async (payload, options) => {
      saves += 1;
      const result = saveWorkspaceSafe(desktop, payload, options);
      setTimeout(() => listener?.({ dbPath, sampleMode: false, ...getWorkspaceVersion(desktop) }), 0);
      await new Promise((resolve) => setTimeout(resolve, 30));
      return { ok: true, ...result };
    },
    onExternalWorkspaceChange: (callback) => { listener = callback; return () => {}; },
  };
  let server;
  let store;
  try {
    const { createServer } = await import('vite');
    const { createPinia, setActivePinia } = await import('pinia');
    server = await createServer({ configFile: path.resolve('vite.config.ts'), cacheDir: path.join(dir, 'vite'), server: { middlewareMode: true }, appType: 'custom', logLevel: 'silent' });
    const { createEmptyWorkspace } = await server.ssrLoadModule('/src/data/seed.ts');
    const { usePmBookStore } = await server.ssrLoadModule('/src/stores/pmbook.ts');
    saveWorkspaceSafe(desktop, createEmptyWorkspace());
    setActivePinia(createPinia());
    store = usePmBookStore();
    assert.equal(await store.hydrate(), true);
    store.createPerson({ name: '桌面写入' });
    assert.equal(await store.flushPendingPersistence(), true);
    await new Promise((resolve) => setTimeout(resolve, 200));
    assert.equal(saves, 1, 'own watcher event must not trigger another save');
    const newer = readWorkspaceFromDb(external);
    newer.people.push({ id: 'U-99', name: '外部写入', short: '外', title: '', dept: '', capacityHours: 0, tags: [] });
    saveWorkspaceSafe(external, newer);
    listener({ dbPath, sampleMode: false, ...getWorkspaceVersion(external) });
    const deadline = Date.now() + 2000;
    while (!store.people.some((person) => person.id === 'U-99') && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    assert.ok(store.people.some((person) => person.id === 'U-99'));
    assert.equal(saves, 1);
  } finally {
    if (store) await store.flushPendingPersistence();
    if (server) await server.close();
    await browser.happyDOM.close();
    globalThis.window = previous.window;
    globalThis.document = previous.document;
    globalThis.localStorage = previous.localStorage;
    external.close();
    desktop.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
