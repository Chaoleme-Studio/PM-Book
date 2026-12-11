'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { openDatabase, readWorkspaceFromDb, writeWorkspaceToDb, saveWorkspaceSafe } = require('../build/dist-electron/db.js');

test('a failed old workspace refresh cannot report an error in the newly selected workspace', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pmbook-stale-read-error-'));
  const dbPath = path.join(dir, 'prod.db'), samplePath = path.join(dir, 'sample.db');
  const db = openDatabase(dbPath), sampleDb = openDatabase(samplePath);
  const { Window } = await import('happy-dom');
  const browser = new Window({ url: 'http://localhost/' });
  const names = ['window', 'document', 'Node', 'Element', 'HTMLElement', 'SVGElement', 'Event', 'localStorage'];
  const previous = new Map(names.map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const key of names) Object.defineProperty(globalThis, key, { configurable: true, writable: true, value: key === 'window' ? browser : browser[key] });
  const { createPinia, setActivePinia } = await import('pinia');
  const { createServer } = await import('vite');
  const server = await createServer({ configFile: path.resolve('vite.config.ts'), cacheDir: path.join(dir, 'vite'),
    server: { middlewareMode: true, hmr: false, ws: false, watch: null }, appType: 'custom', logLevel: 'silent' });
  let rejectOldRead, started;
  const readStarted = new Promise((resolve) => { started = resolve; });
  let holdProdRead = false;
  browser.desktop = {
    loadWorkspace: async ({ sampleMode } = {}) => {
      if (!sampleMode && holdProdRead) { holdProdRead = false; started(); return await new Promise((_, reject) => { rejectOldRead = reject; }); }
      return { data: readWorkspaceFromDb(sampleMode ? sampleDb : db), storagePath: sampleMode ? samplePath : dbPath, backups: [] };
    },
    saveWorkspace: async (workspace, options) => ({ ok: true, ...saveWorkspaceSafe(options?.sampleMode ? sampleDb : db, workspace, options) }),
  };
  let store;
  try {
    const { createEmptyWorkspace } = await server.ssrLoadModule('/src/data/seed.ts');
    const prod = createEmptyWorkspace(); prod.workspaceUid = 'ws-prod'; writeWorkspaceToDb(db, prod);
    const sample = createEmptyWorkspace(); sample.workspaceUid = 'ws-sample'; writeWorkspaceToDb(sampleDb, sample);
    const { usePmBookStore } = await server.ssrLoadModule('/src/stores/pmbook.ts');
    setActivePinia(createPinia()); store = usePmBookStore(); assert.equal(await store.hydrate(false), true);
    holdProdRead = true;
    const oldRead = store.hydrate(false, { autoRefresh: true }); await readStarted;
    await store.enterSampleWorkspace();
    assert.equal(store.isSampleMode, true);
    rejectOldRead(new Error('旧正式库读取失败'));
    assert.equal(await oldRead, false);
    assert.equal(store.workspaceReadBlocked, false);
    assert.equal(store.saveError, '', '旧工作区的失败不能显示在示例工作区');

    await store.exitSampleWorkspace();
    let releaseAgain, startedAgain;
    let holdAgain = true;
    const againStarted = new Promise((resolve) => { startedAgain = resolve; });
    const originalLoad = browser.desktop.loadWorkspace;
    browser.desktop.loadWorkspace = async (options = {}) => {
      if (!options.sampleMode && holdAgain) {
        holdAgain = false; startedAgain();
        return await new Promise((_, reject) => { releaseAgain = reject; });
      }
      return originalLoad(options);
    };
    const oldSameUid = store.hydrate(false, { autoRefresh: true }); await againStarted;
    await store.enterSampleWorkspace(); await store.exitSampleWorkspace();
    assert.equal(store.isSampleMode, false);
    releaseAgain(new Error('切走又切回之前的旧错误'));
    assert.equal(await oldSameUid, false);
    assert.equal(store.saveError, '', '即使切回同一 UID，旧读取错误也不能污染新工作区');

    let rejectEarlier, signalEarlier;
    let holdEarlier = true;
    const earlierStarted = new Promise((resolve) => { signalEarlier = resolve; });
    browser.desktop.loadWorkspace = async (options = {}) => {
      if (holdEarlier) { holdEarlier = false; signalEarlier(); return await new Promise((_, reject) => { rejectEarlier = reject; }); }
      return originalLoad(options);
    };
    const earlier = store.hydrate(false, { autoRefresh: true }); await earlierStarted;
    assert.equal(await store.hydrate(false, { autoRefresh: true }), true, '较新的读取成功');
    rejectEarlier(new Error('较旧读取迟到失败'));
    assert.equal(await earlier, false);
    assert.equal(store.workspaceReadBlocked, false);
    assert.equal(store.saveError, '', '较新读取成功后，旧错误不得阻断工作区');

    const beforeNewerRead = readWorkspaceFromDb(db);
    let resolveEarlier, signalEarlierSuccess;
    let holdEarlierSuccess = true;
    const earlierSuccessStarted = new Promise((resolve) => { signalEarlierSuccess = resolve; });
    browser.desktop.loadWorkspace = async (options = {}) => {
      if (holdEarlierSuccess) { holdEarlierSuccess = false; signalEarlierSuccess(); return await new Promise((resolve) => { resolveEarlier = resolve; }); }
      return originalLoad(options);
    };
    const earlierSuccess = store.hydrate(false, { autoRefresh: true }); await earlierSuccessStarted;
    const newerSnapshot = structuredClone(beforeNewerRead);
    newerSnapshot.people.push({ id: 'U-NEWER', name: '较新读取的人员', tags: [] });
    saveWorkspaceSafe(db, newerSnapshot, { baseRevision: beforeNewerRead.revision, baseSnapshot: beforeNewerRead, expectedWorkspaceUid: beforeNewerRead.workspaceUid });
    assert.equal(await store.hydrate(false, { autoRefresh: true }), true);
    assert.ok(store.people.some((person) => person.id === 'U-NEWER'));
    resolveEarlier({ data: beforeNewerRead, storagePath: dbPath, backups: [] });
    assert.equal(await earlierSuccess, false);
    assert.ok(store.people.some((person) => person.id === 'U-NEWER'), '较旧成功快照不得覆盖较新 revision');

    let resolveActuallyNewer, signalActuallyNewer;
    let holdActuallyNewer = true;
    const actuallyNewerStarted = new Promise((resolve) => { signalActuallyNewer = resolve; });
    browser.desktop.loadWorkspace = async (options = {}) => {
      if (holdActuallyNewer) { holdActuallyNewer = false; signalActuallyNewer(); return await new Promise((resolve) => { resolveActuallyNewer = resolve; }); }
      return originalLoad(options);
    };
    const actuallyNewer = store.hydrate(false, { autoRefresh: true }); await actuallyNewerStarted;
    assert.equal(await store.hydrate(false, { autoRefresh: true }), true);
    const beforeActuallyNewer = readWorkspaceFromDb(db);
    const latestSnapshot = structuredClone(beforeActuallyNewer);
    latestSnapshot.people.push({ id: 'U-LATEST', name: '较早请求返回更新的数据', tags: [] });
    saveWorkspaceSafe(db, latestSnapshot, { baseRevision: beforeActuallyNewer.revision, baseSnapshot: beforeActuallyNewer, expectedWorkspaceUid: beforeActuallyNewer.workspaceUid });
    resolveActuallyNewer({ data: readWorkspaceFromDb(db), storagePath: dbPath, backups: [] });
    assert.equal(await actuallyNewer, true, '较早请求如果实际返回更高 revision，应正常接收');
    assert.ok(store.people.some((person) => person.id === 'U-LATEST'));

    let resolveUnknown, signalUnknown, signalRetry;
    let readCount = 0;
    const unknownStarted = new Promise((resolve) => { signalUnknown = resolve; });
    const retryStarted = new Promise((resolve) => { signalRetry = resolve; });
    browser.desktop.loadWorkspace = async (options = {}) => {
      readCount += 1;
      if (readCount === 1) { signalUnknown(); return await new Promise((resolve) => { resolveUnknown = resolve; }); }
      if (readCount === 3) signalRetry();
      return originalLoad(options);
    };
    const unknownRead = store.hydrate(false, { autoRefresh: true }); await unknownStarted;
    assert.equal(await store.hydrate(false, { autoRefresh: true }), true);
    resolveUnknown({ data: { workspaceUid: 'unverified-workspace' }, storagePath: dbPath, backups: [] });
    assert.equal(await unknownRead, false, '无法验证身份和版本时不能直接应用旧响应');
    await retryStarted;
    assert.ok(store.people.some((person) => person.id === 'U-LATEST'), '不确定的响应应重新读取，不能覆盖当前工作区');

    const olderSnapshot = readWorkspaceFromDb(db);
    let resolveOld, signalOld;
    let holdOld = true;
    const oldStarted = new Promise((resolve) => { signalOld = resolve; });
    browser.desktop.loadWorkspace = async (options = {}) => {
      if (holdOld) { holdOld = false; signalOld(); return await new Promise((resolve) => { resolveOld = resolve; }); }
      return originalLoad(options);
    };
    const staleSuccess = store.hydrate(false, { autoRefresh: true }); await oldStarted;
    const changed = structuredClone(olderSnapshot);
    changed.people.push({ id: 'U-EXT', name: '外部新人员', tags: [] });
    saveWorkspaceSafe(db, changed, { baseRevision: olderSnapshot.revision, baseSnapshot: olderSnapshot, expectedWorkspaceUid: olderSnapshot.workspaceUid });
    await store.enterSampleWorkspace(); await store.exitSampleWorkspace();
    assert.ok(store.people.some((person) => person.id === 'U-EXT'));
    resolveOld({ data: olderSnapshot, storagePath: dbPath, backups: [] });
    assert.equal(await staleSuccess, false);
    assert.ok(store.people.some((person) => person.id === 'U-EXT'), '切换前成功返回的旧快照也不得覆盖当前数据');
  } finally {
    store?.$dispose(); await server.close(); await browser.happyDOM.close(); db.close(); sampleDb.close();
    for (const [key, descriptor] of previous) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor); else delete globalThis[key];
    }
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 });
  }
});
