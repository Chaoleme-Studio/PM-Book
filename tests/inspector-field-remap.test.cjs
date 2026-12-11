'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { saveDraftFile, clearDraftFile, loadAllDraftFilesWithMeta } = require('../build/dist-electron/pmbookHome.js');

test('field drafts follow item ID remaps and preserve collisions and failed destinations', { timeout: 120000 }, async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'pmbook-field-remap-'));
  const { Window } = await import('happy-dom');
  const browser = new Window({ url: 'http://localhost/' });
  const previousWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
  const previousStorage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'window', { configurable: true, value: browser });
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: browser.localStorage });
  let failDestination = false;
  browser.desktop = {
    saveDraftFile: async (key, payload, timestamp) => failDestination && key.endsWith('item-field:title:WI-004')
      ? { ok: false } : saveDraftFile(key, payload, home, timestamp),
    clearDraftFile: async (key, timestamp) => clearDraftFile(key, home, timestamp),
    loadAllDraftFiles: async () => loadAllDraftFilesWithMeta(home),
  };
  const { createServer } = await import('vite');
  let server;
  try {
    server = await createServer({ configFile: path.resolve('vite.config.ts'), cacheDir: path.join(home, 'vite'), server: { middlewareMode: true, hmr: false, ws: false, watch: null }, appType: 'custom', logLevel: 'silent' });
    const drafts = await server.ssrLoadModule('/src/utils/drafts.ts');
    drafts.setActiveDraftNamespace('prod:one');
    await drafts.saveFormDraftWithStatus('item-field:title:WI-001', { base: '一', value: '新标题' });
    await drafts.saveFormDraftWithStatus('item-field:summary:WI-001', { base: '', value: '新摘要' });
    await drafts.saveFormDraftWithStatus('item-assignment:WI-001', { task: '未提交分工', dueDate: '2027-02-01' });
    await drafts.saveFormDraftWithStatus('item-field:title:WI-002', { base: '二', value: '目标原草稿' });
    const moved = drafts.remapItemFormDrafts({ 'WI-001': 'WI-002' });
    assert.equal(await moved.diskPersisted, true);
    assert.equal(drafts.loadFormDraft('item-field:title:WI-002').value, '新标题');
    assert.equal(drafts.loadFormDraft('item-field:summary:WI-002').value, '新摘要');
    assert.equal(drafts.loadFormDraft('item-assignment:WI-002').task, '未提交分工');
    assert.equal(drafts.loadFormDraft('item-field:title:WI-001'), null);
    assert.equal(drafts.loadFormDraft('item-assignment:WI-001'), null);
    const recovery = drafts.loadFormDraft('item-draft-recovery:WI-002');
    assert.equal(recovery[0].payload.field, 'title');
    assert.equal(recovery[0].payload.draft.value, '目标原草稿');

    await drafts.saveFormDraftWithStatus('item-field:title:WI-003', { base: '', value: '保留源草稿' });
    failDestination = true;
    const failed = drafts.remapItemFormDrafts({ 'WI-003': 'WI-004' });
    assert.equal(await failed.diskPersisted, false);
    const disk = loadAllDraftFilesWithMeta(home);
    const original = disk['prod:one::item-field:title:WI-003'];
    assert.ok(original && !original.deleted && original.payload.value === '保留源草稿', 'failed move deleted the only disk copy');
  } finally {
    await server?.close(); await browser.happyDOM.close();
    if (previousWindow) Object.defineProperty(globalThis, 'window', previousWindow); else delete globalThis.window;
    if (previousStorage) Object.defineProperty(globalThis, 'localStorage', previousStorage); else delete globalThis.localStorage;
    fs.rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});
