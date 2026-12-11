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

test('failed meeting draft destination write keeps the source through a restart', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pmbook-note-remap-fail-'));
  const oldWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
  const oldStorage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  const storage = createStorage(); let failTarget = false;
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, writable: true, value: storage });
  Object.defineProperty(globalThis, 'window', { configurable: true, writable: true, value: { desktop: {
    saveDraftFile: async (key, payload, timestamp) => failTarget && key.endsWith('meeting-notes:MTG-002')
      ? { ok: false, filePath: '' } : saveDraftFile(key, payload, dir, timestamp),
    clearDraftFile: async (key, timestamp) => clearDraftFile(key, dir, timestamp),
    loadAllDraftFiles: async () => loadAllDraftFilesWithMeta(dir),
  } } });
  const drafts = await import('../src/utils/drafts.ts');
  try {
    drafts.resetDraftCacheForTests(); drafts.setActiveDraftNamespace('prod:failure');
    drafts.saveFormDraft('meeting-notes:MTG-001', { text: '原始长草稿', baseline: '' });
    drafts.saveFormDraft('meeting-notes:MTG-002', { text: '目标原有草稿', baseline: '' });
    failTarget = true;
    const moved = drafts.remapMeetingFormDrafts({ 'MTG-001': 'MTG-002' });
    assert.equal(await moved.diskPersisted, false);
    let disk = loadAllDraftFilesWithMeta(dir);
    assert.equal(disk['prod:failure::meeting-notes:MTG-001'].payload.text, '原始长草稿');
    assert.equal(disk['prod:failure::meeting-notes:MTG-002'].payload.text, '目标原有草稿');
    assert.equal(disk['prod:failure::meeting-draft-recovery:MTG-002'].payload[0].payload.text, '目标原有草稿');
    drafts.resetDraftCacheForTests();
    await drafts.hydrateDraftsFromDesktop({ force: true }); drafts.setActiveDraftNamespace('prod:failure');
    await new Promise((resolve) => setImmediate(resolve));
    disk = loadAllDraftFilesWithMeta(dir);
    assert.equal(disk['prod:failure::meeting-notes:MTG-001'].payload.text, '原始长草稿', '失败后重启也不得先清除旧磁盘草稿');
    assert.equal(drafts.loadFormDraft('meeting-notes:MTG-001').text, '原始长草稿');
    assert.equal(drafts.loadFormDraft('meeting-notes:MTG-002').text, '原始长草稿');
    assert.equal(drafts.loadFormDraft('meeting-draft-recovery:MTG-002')[0].payload.text, '目标原有草稿');
  } finally {
    drafts.resetDraftCacheForTests();
    if (oldWindow) Object.defineProperty(globalThis, 'window', oldWindow); else delete globalThis.window;
    if (oldStorage) Object.defineProperty(globalThis, 'localStorage', oldStorage); else delete globalThis.localStorage;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
