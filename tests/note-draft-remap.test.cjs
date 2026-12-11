'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { saveDraftFile, clearDraftFile, loadAllDraftFilesWithMeta } = require('../build/dist-electron/pmbookHome.js');
function createStorage() {
  const values = new Map();
  return { getItem: (key) => values.get(key) ?? null, setItem: (key, value) => values.set(key, String(value)),
    removeItem: (key) => values.delete(key), clear: () => values.clear() };
}

test('note draft remap preserves chained moves, target conflicts, and workspace identity', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pmbook-note-remap-'));
  const oldWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
  const oldStorage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  const storage = createStorage();
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, writable: true, value: storage });
  Object.defineProperty(globalThis, 'window', { configurable: true, writable: true, value: { desktop: {
    saveDraftFile: async (key, payload, timestamp) => saveDraftFile(key, payload, dir, timestamp),
    clearDraftFile: async (key, timestamp) => clearDraftFile(key, dir, timestamp),
    loadAllDraftFiles: async () => loadAllDraftFilesWithMeta(dir),
  } } });
  const drafts = await import('../src/utils/drafts.ts');
  try {
    drafts.resetDraftCacheForTests(); drafts.setActiveDraftNamespace('prod:first');
    drafts.saveFormDraft('note-content:NOTE-001', { text: 'A'.repeat(50000), baseline: '' });
    drafts.saveFormDraft('note-content:NOTE-002', { text: 'B 未保存', baseline: '' });
    drafts.saveFormDraft('note-content:NOTE-003', { text: '目标已有草稿', baseline: '' });
    drafts.setActiveDraftNamespace('sample:second');
    drafts.saveFormDraft('note-content:NOTE-001', { text: '另一工作区', baseline: '' });
    drafts.setActiveDraftNamespace('prod:first');
    const moved = drafts.remapNoteFormDrafts({ 'NOTE-001': 'NOTE-002', 'NOTE-002': 'NOTE-003' });
    assert.equal(moved.conflicts, 1);
    assert.equal(await moved.diskPersisted, true);
    assert.equal(drafts.loadFormDraft('note-content:NOTE-001'), null);
    assert.equal(drafts.loadFormDraft('note-content:NOTE-002').text, 'A'.repeat(50000));
    assert.equal(drafts.loadFormDraft('note-content:NOTE-003').text, 'B 未保存');
    assert.equal(drafts.loadFormDraft('note-draft-recovery:NOTE-003')[0].payload.text, '目标已有草稿');
    drafts.setActiveDraftNamespace('sample:second');
    assert.equal(drafts.loadFormDraft('note-content:NOTE-001').text, '另一工作区');
    drafts.resetDraftCacheForTests(); storage.clear();
    await drafts.hydrateDraftsFromDesktop({ force: true }); drafts.setActiveDraftNamespace('prod:first');
    assert.equal(drafts.loadFormDraft('note-content:NOTE-002').text, 'A'.repeat(50000));
    assert.equal(drafts.loadFormDraft('note-draft-recovery:NOTE-003')[0].payload.text, '目标已有草稿');
  } finally {
    drafts.resetDraftCacheForTests();
    if (oldWindow) Object.defineProperty(globalThis, 'window', oldWindow); else delete globalThis.window;
    if (oldStorage) Object.defineProperty(globalThis, 'localStorage', oldStorage); else delete globalThis.localStorage;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('failed note draft destination write keeps the source through a restart', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pmbook-note-remap-fail-'));
  const oldWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
  const oldStorage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  const storage = createStorage(); let failTarget = false;
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, writable: true, value: storage });
  Object.defineProperty(globalThis, 'window', { configurable: true, writable: true, value: { desktop: {
    saveDraftFile: async (key, payload, timestamp) => failTarget && key.endsWith('note-content:NOTE-002')
      ? { ok: false, filePath: '' } : saveDraftFile(key, payload, dir, timestamp),
    clearDraftFile: async (key, timestamp) => clearDraftFile(key, dir, timestamp),
    loadAllDraftFiles: async () => loadAllDraftFilesWithMeta(dir),
  } } });
  const drafts = await import('../src/utils/drafts.ts');
  try {
    drafts.resetDraftCacheForTests(); drafts.setActiveDraftNamespace('prod:failure');
    drafts.saveFormDraft('note-content:NOTE-001', { text: '原始长草稿', baseline: '' });
    drafts.saveFormDraft('note-content:NOTE-002', { text: '目标原有草稿', baseline: '' });
    failTarget = true;
    const moved = drafts.remapNoteFormDrafts({ 'NOTE-001': 'NOTE-002' });
    assert.equal(await moved.diskPersisted, false);
    let disk = loadAllDraftFilesWithMeta(dir);
    assert.equal(disk['prod:failure::note-content:NOTE-001'].payload.text, '原始长草稿');
    assert.equal(disk['prod:failure::note-content:NOTE-002'].payload.text, '目标原有草稿');
    assert.equal(disk['prod:failure::note-draft-recovery:NOTE-002'].payload[0].payload.text, '目标原有草稿');
    drafts.resetDraftCacheForTests();
    await drafts.hydrateDraftsFromDesktop({ force: true }); drafts.setActiveDraftNamespace('prod:failure');
    await new Promise((resolve) => setImmediate(resolve));
    disk = loadAllDraftFilesWithMeta(dir);
    assert.equal(disk['prod:failure::note-content:NOTE-001'].payload.text, '原始长草稿', '失败后重启也不得先清除旧磁盘草稿');
    assert.equal(drafts.loadFormDraft('note-content:NOTE-001').text, '原始长草稿');
    assert.equal(drafts.loadFormDraft('note-content:NOTE-002').text, '原始长草稿');
    assert.equal(drafts.loadFormDraft('note-draft-recovery:NOTE-002')[0].payload.text, '目标原有草稿');
  } finally {
    drafts.resetDraftCacheForTests();
    if (oldWindow) Object.defineProperty(globalThis, 'window', oldWindow); else delete globalThis.window;
    if (oldStorage) Object.defineProperty(globalThis, 'localStorage', oldStorage); else delete globalThis.localStorage;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
