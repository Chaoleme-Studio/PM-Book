'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { openDatabase, readWorkspaceFromDb, saveWorkspaceSafe, writeWorkspaceToDb, ProtectedWorkspaceConflictError } = require('../build/dist-electron/db.js');

test('save guidance distinguishes the current conflict from a later disk failure', { timeout: 30000 }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pmbook-save-guidance-'));
  const { Window } = await import('happy-dom');
  const browser = new Window({ url: 'http://localhost/' });
  const keys = ['window', 'document', 'Document', 'ShadowRoot', 'Node', 'Element', 'HTMLElement', 'SVGElement', 'Event', 'localStorage', 'getComputedStyle'];
  const previous = new Map(keys.map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const key of keys) Object.defineProperty(globalThis, key, { configurable: true, writable: true,
    value: key === 'window' ? browser : key === 'getComputedStyle' ? browser.getComputedStyle.bind(browser) : browser[key] });
  let db, server, store;
  try {
    const { createServer } = await import('vite');
    server = await createServer({ configFile: path.resolve('vite.config.ts'), cacheDir: path.join(dir, 'vite'),
      server: { middlewareMode: true, hmr: false, ws: false, watch: null }, appType: 'custom', logLevel: 'silent' });
    const { createSeedWorkspace } = await server.ssrLoadModule('/src/data/seed.ts');
    const { usePmBookStore } = await server.ssrLoadModule('/src/stores/pmbook.ts');
    const { createPinia, setActivePinia } = await import('pinia');
    const file = path.join(dir, 'workspace.db'); db = openDatabase(file);
    const data = createSeedWorkspace(); data.workspaceUid = 'save-guidance-test'; writeWorkspaceToDb(db, data);
    let failDisk = false;
    browser.desktop = {
      loadWorkspace: async () => ({ data: readWorkspaceFromDb(db), storagePath: file, backups: [] }),
      saveWorkspace: async (workspace, options) => {
        if (failDisk) return { ok: false, error: 'EACCES: permission denied' };
        try { return { ok: true, ...saveWorkspaceSafe(db, workspace, options) }; }
        catch (error) {
          if (error instanceof ProtectedWorkspaceConflictError) return { ok: false, error: error.message, protectedConflicts: error.protectedConflicts };
          throw error;
        }
      },
    };
    setActivePinia(createPinia()); store = usePmBookStore();
    assert.equal(await store.hydrate(false), true);
    assert.equal(await store.flushPendingPersistence(), true);
    store.updateContract('CT-001', { name: '本地名称' });
    const external = openDatabase(file);
    try {
      const baseline = readWorkspaceFromDb(external), changed = structuredClone(baseline);
      changed.contracts.find((entry) => entry.id === 'CT-001').name = '外部名称';
      saveWorkspaceSafe(external, changed, { baseRevision: baseline.revision, baseSnapshot: baseline, expectedWorkspaceUid: baseline.workspaceUid });
    } finally { external.close(); }
    assert.equal(await store.flushPendingPersistence(), false);
    assert.ok(store.protectedSaveConflicts.length);
    assert.match(store.saveError, /并发修改/);
    assert.match(store.toasts.at(-1).message, /并发修改.*查看并处理冲突/);
    assert.doesNotMatch(store.toasts.at(-1).message, /磁盘权限/);
    assert.equal(readWorkspaceFromDb(db).contracts.find((entry) => entry.id === 'CT-001').name, '外部名称');

    // A prior conflict remains pending, but it must not misclassify this new failure.
    failDisk = true;
    assert.equal(await store.flushPendingPersistence(), false);
    assert.ok(store.protectedSaveConflicts.length);
    assert.match(store.saveError, /EACCES/);
    assert.match(store.toasts.at(-1).message, /EACCES.*磁盘权限/);
    assert.doesNotMatch(store.toasts.at(-1).message, /并发修改/);
  } finally {
    store?.$dispose(); await server?.close(); db?.close(); await browser.happyDOM.close();
    for (const [key, descriptor] of previous) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor); else delete globalThis[key];
    }
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 });
  }
});
