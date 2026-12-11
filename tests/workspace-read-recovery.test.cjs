const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { openDatabase, readWorkspaceFromDb, writeWorkspaceToDb, saveWorkspaceSafe } = require('../build/dist-electron/db.js');

test('failed refresh preserves in-flight edits through manual and watcher recovery, UID changes and failed writes', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pmbook-read-recovery-'));
  const db = openDatabase(path.join(dir, 'workspace.db'));
  const { Window } = await import('happy-dom');
  const browser = new Window({ url: 'http://localhost/' });
  const names = ['window', 'document', 'Node', 'Element', 'HTMLElement', 'SVGElement', 'Event', 'localStorage'];
  const previous = new Map(names.map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const key of names) Object.defineProperty(globalThis, key, { configurable: true, writable: true, value: key === 'window' ? browser : browser[key] });
  const { createPinia, setActivePinia } = await import('pinia');
  const { createServer } = await import('vite');
  const server = await createServer({ configFile: path.resolve('vite.config.ts'), cacheDir: path.join(dir, 'vite'),
    server: { middlewareMode: true, hmr: false, ws: false, watch: null }, appType: 'custom', logLevel: 'silent' });
  let listener;
  let delayedReject;
  let entered;
  let holdNextRead = false;
  let wrongUid = false;
  let failSave = false;
  let startupFailure = '';
  let writes = 0;
  let store;
  let concurrentReads = null;
  browser.desktop = {
    loadWorkspace: async () => {
      if (startupFailure) {
        const mode = startupFailure;
        startupFailure = '';
        if (mode === 'throw') throw new Error('模拟首次读取故障');
        return { data: null, migrationError: '模拟首次迁移失败', sampleMode: false, storagePath: path.join(dir, 'workspace.db'), backups: [] };
      }
      if (concurrentReads) return new Promise((resolve, reject) => concurrentReads.push({ resolve, reject }));
      if (holdNextRead) {
        holdNextRead = false;
        entered();
        return new Promise((_, reject) => { delayedReject = reject; });
      }
      const data = readWorkspaceFromDb(db);
      if (wrongUid) data.workspaceUid = 'ws-other-workspace';
      return { data, sampleMode: false, storagePath: path.join(dir, 'workspace.db'), backups: [] };
    },
    saveWorkspace: async (data, options) => {
      writes += 1;
      if (failSave) return { ok: false, error: '模拟写入失败' };
      return { ok: true, ...saveWorkspaceSafe(db, data, options) };
    },
    onExternalWorkspaceChange: (callback) => { listener = callback; return () => {}; },
  };
  const waitUntil = async (predicate) => {
    for (let i = 0; i < 80 && !predicate(); i += 1) await new Promise((resolve) => setTimeout(resolve, 10));
    assert.ok(predicate(), '等待工作区恢复超时');
  };
  try {
    const { createEmptyWorkspace } = await server.ssrLoadModule('/src/data/seed.ts');
    const { usePmBookStore } = await server.ssrLoadModule('/src/stores/pmbook.ts');
    const initial = createEmptyWorkspace();
    initial.workspaceUid = 'ws-recovery-test';
    writeWorkspaceToDb(db, initial);
    for (const mode of ['throw', 'migration']) {
      setActivePinia(createPinia());
      const startupStore = usePmBookStore();
      startupFailure = mode;
      assert.equal(await startupStore.hydrate(), false);
      assert.equal(startupStore.workspaceReadBlocked, true);
      assert.equal(await startupStore.retrySyncOrHydrate(), true, `${mode}: 首次读取失败应允许重试`);
      assert.equal(startupStore.workspaceReadBlocked, false);
      assert.equal(writes, 0, '首次读取恢复不得写入默认空数据');
    }
    setActivePinia(createPinia());
    store = usePmBookStore();
    assert.equal(await store.hydrate(), true);

    async function failRefreshWhileEditing(name) {
      let signal;
      const started = new Promise((resolve) => { signal = resolve; });
      entered = signal;
      holdNextRead = true;
      listener({ sampleMode: false, workspaceUid: 'ws-recovery-test', revision: readWorkspaceFromDb(db).revision + 1 });
      await started;
      store.createPerson({ name });
      assert.ok(store.people.some((person) => person.name === name));
      delayedReject(new Error('模拟读取故障'));
      await waitUntil(() => store.workspaceReadBlocked);
      assert.ok(store.people.some((person) => person.name === name));
    }

    await failRefreshWhileEditing('本地未保存人员');
    const base = readWorkspaceFromDb(db);
    const external = structuredClone(base);
    external.people.push({ id: 'U-EXT', name: '外部并发人员', title: '', dept: '', capacityHours: 0, tags: [] });
    saveWorkspaceSafe(db, external, { baseRevision: base.revision, baseSnapshot: base, expectedWorkspaceUid: base.workspaceUid });
    wrongUid = true;
    assert.equal(await store.retrySyncOrHydrate(), false);
    assert.equal(writes, 0, 'different workspaces never receive the pending edit');
    assert.ok(store.people.some((person) => person.name === '本地未保存人员'));
    wrongUid = false;
    failSave = true;
    assert.equal(await store.retrySyncOrHydrate(), false);
    assert.equal(store.workspaceReadBlocked, true);
    assert.ok(store.people.some((person) => person.name === '本地未保存人员'));
    await store.enterSampleWorkspace();
    assert.equal(store.isSampleMode, false, 'unsaved blocked edits prevent switching workspace');
    failSave = false;
    assert.equal(await store.retrySyncOrHydrate(), true);
    assert.equal(store.workspaceReadBlocked, false);
    assert.ok(store.people.some((person) => person.name === '本地未保存人员'));
    assert.ok(store.people.some((person) => person.name === '外部并发人员'));
    assert.ok(readWorkspaceFromDb(db).people.some((person) => person.name === '本地未保存人员'));

    // Toasts also create notification records. Persist them before simulating a
    // second otherwise-clean external refresh.
    store.markAllNotificationsRead();
    assert.equal(await store.flushPendingPersistence(), true);
    await failRefreshWhileEditing('自动恢复人员');
    await new Promise((resolve) => setTimeout(resolve, 160));
    listener({ sampleMode: false, workspaceUid: 'ws-recovery-test', revision: readWorkspaceFromDb(db).revision + 1 });
    await waitUntil(() => !store.workspaceReadBlocked && !store.workspaceTransitionLabel);
    assert.ok(store.people.some((person) => person.name === '自动恢复人员'));
    assert.ok(readWorkspaceFromDb(db).people.some((person) => person.name === '自动恢复人员'));

    store.markAllNotificationsRead();
    assert.equal(await store.flushPendingPersistence(), true);
    concurrentReads = [];
    const hint = { sampleMode: false, workspaceUid: 'ws-recovery-test', revision: readWorkspaceFromDb(db).revision + 1 };
    listener(hint); listener(hint);
    await waitUntil(() => concurrentReads.length === 2);
    const staleSnapshot = readWorkspaceFromDb(db);
    store.createPerson({ name: '两次读取之间新增' });
    const [first, second] = concurrentReads;
    first.reject(new Error('并发读取中的第一个失败'));
    await waitUntil(() => store.workspaceReadBlocked);
    concurrentReads = null;
    second.resolve({ data: staleSnapshot, sampleMode: false, storagePath: path.join(dir, 'workspace.db'), backups: [] });
    await waitUntil(() => !store.workspaceReadBlocked && !store.workspaceTransitionLabel);
    assert.ok(store.people.some((person) => person.name === '两次读取之间新增'), '迟到的成功读取不得覆盖已阻断期间的编辑');
    assert.ok(readWorkspaceFromDb(db).people.some((person) => person.name === '两次读取之间新增'));
  } finally {
    if (store) await store.flushPendingPersistence();
    await server.close();
    await browser.happyDOM.close();
    for (const [key, descriptor] of previous) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor); else delete globalThis[key];
    }
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
