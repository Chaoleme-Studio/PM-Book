const { test } = require('node:test');
const assert = require('node:assert/strict');
const drafts = require('../src/utils/drafts.ts');

test('long text drafts coalesce, respect workspace namespaces, and recover after disk failure', async () => {
  const oldWindow = globalThis.window;
  const oldStorage = globalThis.localStorage;
  const local = new Map();
  const disk = new Map();
  let localWrites = 0;
  let diskWrites = 0;
  let failDisk = false;
  let failLocal = false;
  globalThis.localStorage = {
    getItem: (key) => local.get(key) ?? null,
    setItem: (key, value) => {
      if (failLocal) throw new Error('localStorage 不可用');
      localWrites += 1;
      local.set(key, String(value));
    },
    removeItem: (key) => local.delete(key),
  };
  globalThis.window = { desktop: {
    saveDraftFile: async (key, payload, updatedAtMs) => {
      diskWrites += 1;
      if (failDisk) return { ok: false };
      const previous = disk.get(key);
      if (!previous || previous.updatedAtMs <= updatedAtMs) disk.set(key, { payload, updatedAtMs });
      return { ok: true };
    },
    clearDraftFile: async (key, updatedAtMs) => {
      const previous = disk.get(key);
      if (!previous || previous.updatedAtMs <= updatedAtMs) disk.set(key, { deleted: true, updatedAtMs });
      return { ok: true };
    },
  } };
  try {
    drafts.resetDraftCacheForTests();
    drafts.setActiveDraftNamespace('ws-a');
    const text = '长'.repeat(50000);
    for (let index = 0; index < 30; index += 1) {
      void drafts.scheduleTextFormDraftWithStatus('meeting-transcript:M-1', { text: text + index, baseline: '原文' });
    }
    assert.equal(localWrites, 0);
    assert.equal(diskWrites, 0);
    assert.equal(drafts.loadFormDraft('meeting-transcript:M-1').text, `${text}29`);
    assert.equal(await drafts.flushPendingFormDraftSaves(), true);
    assert.equal(localWrites, 1);
    assert.equal(diskWrites, 1);
    assert.equal(disk.get('ws-a::meeting-transcript:M-1').payload.text, `${text}29`);

    void drafts.scheduleTextFormDraftWithStatus('meeting-transcript:M-1', { text: '工作区 A' });
    drafts.setActiveDraftNamespace('ws-b');
    void drafts.scheduleTextFormDraftWithStatus('meeting-transcript:M-1', { text: '工作区 B' });
    assert.equal(await drafts.flushPendingFormDraftSaves(), true);
    assert.equal(disk.get('ws-a::meeting-transcript:M-1').payload.text, '工作区 A');
    assert.equal(disk.get('ws-b::meeting-transcript:M-1').payload.text, '工作区 B');

    failDisk = true;
    void drafts.scheduleTextFormDraftWithStatus('meeting-transcript:M-1', { text: '失败时保留的草稿' });
    assert.equal(await drafts.flushPendingFormDraftSaves(), false);
    assert.equal(drafts.loadFormDraft('meeting-transcript:M-1').text, '失败时保留的草稿');
    assert.match(local.get('pmbook_v2_draft:ws-b::meeting-transcript:M-1'), /失败时保留的草稿/);
    failDisk = false;
    assert.equal(await drafts.flushPendingFormDraftSaves(), true);
    assert.equal(disk.get('ws-b::meeting-transcript:M-1').payload.text, '失败时保留的草稿');

    failLocal = true;
    void drafts.scheduleTextFormDraftWithStatus('meeting-transcript:M-1', { text: '本地不可用但磁盘可保存' });
    assert.equal(await drafts.flushPendingFormDraftSaves(), true);
    assert.equal(disk.get('ws-b::meeting-transcript:M-1').payload.text, '本地不可用但磁盘可保存');
    failLocal = false;

    void drafts.scheduleTextFormDraftWithStatus('meeting-transcript:M-1', { text: '不得复活' });
    drafts.clearFormDraft('meeting-transcript:M-1');
    assert.equal(await drafts.flushPendingFormDraftSaves(), true);
    await Promise.resolve();
    assert.equal(drafts.loadFormDraft('meeting-transcript:M-1'), null);
    assert.equal(disk.get('ws-b::meeting-transcript:M-1').deleted, true);
    drafts.setActiveDraftNamespace('ws-a');
    assert.equal(drafts.loadFormDraft('meeting-transcript:M-1').text, '工作区 A');
  } finally {
    await drafts.flushPendingFormDraftSaves();
    drafts.resetDraftCacheForTests();
    if (oldWindow === undefined) delete globalThis.window; else globalThis.window = oldWindow;
    if (oldStorage === undefined) delete globalThis.localStorage; else globalThis.localStorage = oldStorage;
  }
});

test('clearing a draft while its old disk write is in flight cannot resurrect it', async () => {
  const oldWindow = globalThis.window;
  const oldStorage = globalThis.localStorage;
  const local = new Map();
  let disk = null;
  let release;
  let entered;
  const saveEntered = new Promise((resolve) => { entered = resolve; });
  globalThis.localStorage = {
    getItem: (key) => local.get(key) ?? null,
    setItem: (key, value) => { local.set(key, String(value)); },
    removeItem: (key) => local.delete(key),
  };
  globalThis.window = { desktop: {
    saveDraftFile: async (_key, payload, updatedAtMs) => {
      entered();
      await new Promise((resolve) => { release = resolve; });
      if (disk && disk.updatedAtMs >= updatedAtMs) return { ok: true, skippedStale: true };
      disk = { payload, updatedAtMs };
      return { ok: true };
    },
    clearDraftFile: async (_key, updatedAtMs) => { disk = { deleted: true, updatedAtMs }; return { ok: true }; },
  } };
  try {
    drafts.resetDraftCacheForTests();
    drafts.setActiveDraftNamespace('ws-tombstone');
    void drafts.scheduleTextFormDraftWithStatus('meeting-transcript:M-1', { text: '正在写入的旧草稿' });
    const flushing = drafts.flushPendingFormDraftSaves();
    await saveEntered;
    drafts.clearFormDraft('meeting-transcript:M-1');
    await Promise.resolve();
    release();
    assert.equal(await flushing, true);
    assert.equal(drafts.loadFormDraft('meeting-transcript:M-1'), null);
    assert.equal(disk.deleted, true);
  } finally {
    await drafts.flushPendingFormDraftSaves();
    drafts.resetDraftCacheForTests();
    if (oldWindow === undefined) delete globalThis.window; else globalThis.window = oldWindow;
    if (oldStorage === undefined) delete globalThis.localStorage; else globalThis.localStorage = oldStorage;
  }
});
