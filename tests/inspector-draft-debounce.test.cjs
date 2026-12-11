'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { saveDraftFile, clearDraftFile, loadAllDraftFilesWithMeta } = require('../build/dist-electron/pmbookHome.js');

test('inspector draft writes coalesce, flush, retry and respect tombstones and namespace', { timeout: 120000 }, async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'pmbook-field-debounce-'));
  const { Window } = await import('happy-dom');
  const browser = new Window({ url: 'http://localhost/' });
  const previousWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
  const previousStorage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'window', { configurable: true, value: browser });
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: browser.localStorage });
  let calls = 0; let fail = false; let gate = null; let entered = null;
  browser.desktop = {
    saveDraftFile: async (key, payload, timestamp) => {
      calls += 1;
      if (gate) { entered?.(); await gate; }
      return fail ? { ok: false } : saveDraftFile(key, payload, home, timestamp);
    },
    clearDraftFile: async (key, timestamp) => clearDraftFile(key, home, timestamp),
    loadAllDraftFiles: async () => loadAllDraftFilesWithMeta(home),
  };
  const { createServer } = await import('vite');
  let server;
  try {
    server = await createServer({ configFile: path.resolve('vite.config.ts'), cacheDir: path.join(home, 'vite'), server: { middlewareMode: true, hmr: false, ws: false, watch: null }, appType: 'custom', logLevel: 'silent' });
    const drafts = await server.ssrLoadModule('/src/utils/drafts.ts');
    drafts.setActiveDraftNamespace('prod:one');
    let first; let latest;
    for (let i = 1; i <= 200; i += 1) {
      latest = drafts.scheduleFormDraftWithStatus('item-field:summary:WI-001', { base: '', value: String(i) });
      if (i === 1) first = latest;
    }
    assert.equal(await first, false, 'a coalesced earlier write must not claim persistence');
    assert.equal(calls, 0);
    assert.equal(drafts.loadFormDraft('item-field:summary:WI-001').value, '200');
    assert.equal(await drafts.flushPendingFormDraftSaves(), true);
    assert.equal(await latest, true);
    assert.equal(calls, 1);
    assert.equal(loadAllDraftFilesWithMeta(home)['prod:one::item-field:summary:WI-001'].payload.value, '200');

    drafts.scheduleFormDraftWithStatus('item-field:title:WI-001', { base: '', value: 'prod' });
    drafts.setActiveDraftNamespace('sample:two');
    drafts.scheduleFormDraftWithStatus('item-field:title:WI-001', { base: '', value: 'sample' });
    assert.equal(await drafts.flushPendingFormDraftSaves(), true);
    const namespaced = loadAllDraftFilesWithMeta(home);
    assert.equal(namespaced['prod:one::item-field:title:WI-001'].payload.value, 'prod');
    assert.equal(namespaced['sample:two::item-field:title:WI-001'].payload.value, 'sample');

    fail = true;
    const failed = drafts.scheduleFormDraftWithStatus('item-field:summary:WI-002', { base: '', value: 'retry' });
    assert.equal(await drafts.flushPendingFormDraftSaves(), false);
    assert.equal(await failed, false);
    assert.equal(drafts.loadFormDraft('item-field:summary:WI-002').value, 'retry');
    fail = false;
    assert.equal(await drafts.flushPendingFormDraftSaves(), true);
    assert.equal(loadAllDraftFilesWithMeta(home)['sample:two::item-field:summary:WI-002'].payload.value, 'retry');

    const originalBridge = browser.desktop.saveDraftFile;
    const missingBridge = drafts.scheduleFormDraftWithStatus('item-field:title:WI-009', { base: '', value: 'bridge missing' });
    delete browser.desktop.saveDraftFile;
    assert.equal(await drafts.flushPendingFormDraftSaves(), false);
    assert.equal(await missingBridge, false);
    browser.desktop.saveDraftFile = originalBridge;
    assert.equal(await drafts.flushPendingFormDraftSaves(), true);
    assert.equal(loadAllDraftFilesWithMeta(home)['sample:two::item-field:title:WI-009'].payload.value, 'bridge missing');

    const cancelled = drafts.scheduleFormDraftWithStatus('item-field:title:WI-003', { base: '', value: 'cancelled' });
    drafts.clearFormDraft('item-field:title:WI-003');
    assert.equal(await cancelled, false, 'cancelled saves must not claim persistence');
    assert.equal(await drafts.flushPendingFormDraftSaves(), true);
    assert.equal(loadAllDraftFilesWithMeta(home)['sample:two::item-field:title:WI-003'].deleted, true);

    drafts.scheduleFormDraftWithStatus('item-field:title:WI-004', { base: '', value: 'moved' });
    const remapped = drafts.remapItemFormDrafts({ 'WI-004': 'WI-005' });
    assert.equal(await remapped.diskPersisted, true);
    assert.equal(await drafts.flushPendingFormDraftSaves(), true);
    const moved = loadAllDraftFilesWithMeta(home);
    assert.equal(moved['sample:two::item-field:title:WI-004'].deleted, true);
    assert.equal(moved['sample:two::item-field:title:WI-005'].payload.value, 'moved');

    let release; const waiting = new Promise((resolve) => { entered = resolve; });
    gate = new Promise((resolve) => { release = resolve; });
    const supersededInFlight = drafts.scheduleFormDraftWithStatus('item-field:title:WI-006', { base: '', value: 'in flight' });
    const flushing = drafts.flushPendingFormDraftSaves(); await waiting;
    drafts.clearFormDraft('item-field:title:WI-006');
    release(); gate = null; entered = null;
    assert.equal(await flushing, true);
    assert.equal(await supersededInFlight, false, 'stale in-flight write was not persisted');
    assert.equal(loadAllDraftFilesWithMeta(home)['sample:two::item-field:title:WI-006'].deleted, true);

    const callsBeforeReset = calls;
    const cancelledByReset = drafts.scheduleFormDraftWithStatus('item-field:title:WI-007', { base: '', value: 'not written' });
    drafts.resetDraftCacheForTests();
    assert.equal(await cancelledByReset, false, 'cancelled writes must not claim persistence');
    await new Promise((resolve) => setTimeout(resolve, 400));
    assert.equal(calls, callsBeforeReset, 'reset left a delayed disk write behind');

    let releaseAgain; const waitingAgain = new Promise((resolve) => { entered = resolve; });
    gate = new Promise((resolve) => { releaseAgain = resolve; });
    drafts.scheduleFormDraftWithStatus('item-field:title:WI-008', { base: '', value: 'already dispatched' });
    const activeFlush = drafts.flushPendingFormDraftSaves(); await waitingAgain;
    assert.throws(() => drafts.resetDraftCacheForTests(), /writes are still in flight/);
    releaseAgain(); gate = null; entered = null;
    assert.equal(await activeFlush, true);
    assert.doesNotThrow(() => drafts.resetDraftCacheForTests());
  } finally {
    gate = null;
    await server?.close(); await browser.happyDOM.close();
    if (previousWindow) Object.defineProperty(globalThis, 'window', previousWindow); else delete globalThis.window;
    if (previousStorage) Object.defineProperty(globalThis, 'localStorage', previousStorage); else delete globalThis.localStorage;
    fs.rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});
