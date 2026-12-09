const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const homeModule = process.env.PMBOOK_TEST_HOME_MODULE || path.resolve('build/dist-electron/pmbookHome.js');
const { saveDraftFile, clearDraftFile, loadAllDraftFilesWithMeta } = require(homeModule);

function createStorage() {
  const values = new Map();
  return {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, String(value)),
    removeItem: (key) => values.delete(key),
    clear: () => values.clear(),
  };
}

test('item draft remaps snapshot chains, preserve collisions and order delayed disk operations', async () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'pmbook-draft-remap-'));
  const oldWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
  const oldStorage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  const storage = createStorage();
  const pending = [];
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, writable: true, value: storage });
  Object.defineProperty(globalThis, 'window', { configurable: true, writable: true, value: { desktop: {
    saveDraftFile: (key, payload, timestamp) => new Promise((resolve) => pending.push({ kind: 'save', key, payload, timestamp, resolve })),
    clearDraftFile: (key, timestamp) => new Promise((resolve) => pending.push({ kind: 'clear', key, timestamp, resolve })),
    loadAllDraftFiles: async () => loadAllDraftFilesWithMeta(temp),
  } } });
  const drafts = await import('../src/utils/drafts.ts');
  const tick = () => new Promise((resolve) => setImmediate(resolve));
  const settle = (entry) => {
    const result = entry.kind === 'save'
      ? saveDraftFile(entry.key, entry.payload, temp, entry.timestamp)
      : clearDraftFile(entry.key, temp, entry.timestamp);
    entry.resolve(result);
    return result;
  };
  try {
    drafts.resetDraftCacheForTests();
    drafts.setActiveDraftNamespace('prod:actual-workspace');
    drafts.saveFormDraft('item-progress:WI-001', { text: 'A 的推进', hoursInput: '1', attachmentIds: ['F-OLD'] });
    drafts.saveFormDraft('item-progress:WI-002', { text: 'B 的推进', hoursInput: '2', attachmentIds: [] });
    drafts.saveFormDraft('item-progress:WI-003', { text: '旧目标推进需留档', hoursInput: '3', attachmentIds: [] });
    drafts.saveFormDraft('item-recurring-editor:WI-001', { rule: { until: '2028-01-01' } });
    drafts.saveFormDraft('item-recurring-editor:WI-002', { rule: { until: '2028-02-02' } });
    drafts.saveFormDraft('item-recurring-editor:WI-003', { rule: { until: '旧目标周期草稿' } });
    drafts.setActiveDraftNamespace('sample:other-workspace');
    drafts.saveFormDraft('item-progress:WI-001', { text: '另一工作区的草稿' });
    drafts.setActiveDraftNamespace('prod:actual-workspace');
    const initialWrites = pending.splice(0);
    const result = drafts.remapItemFormDrafts({ 'WI-001': 'WI-002', 'WI-002': 'WI-003' }, { 'F-OLD': 'F-NEW' });
    assert.equal(result.conflicts, 2, '目标已有两份草稿应独立留档');
    assert.equal(drafts.loadFormDraft('item-progress:WI-001'), null);
    assert.equal(drafts.loadFormDraft('item-recurring-editor:WI-001'), null);
    assert.deepEqual(drafts.loadFormDraft('item-progress:WI-002'), { text: 'A 的推进', hoursInput: '1', attachmentIds: ['F-NEW'] });
    assert.equal(drafts.loadFormDraft('item-progress:WI-003').text, 'B 的推进');
    assert.equal(drafts.loadFormDraft('item-recurring-editor:WI-002').rule.until, '2028-01-01');
    assert.equal(drafts.loadFormDraft('item-recurring-editor:WI-003').rule.until, '2028-02-02');
    const recovery = drafts.loadFormDraft('item-draft-recovery:WI-003');
    assert.equal(recovery.length, 2);
    assert.ok(recovery.some((entry) => entry.kind === 'progress' && entry.payload.text === '旧目标推进需留档'));
    assert.ok(recovery.some((entry) => entry.kind === 'recurring' && entry.payload.rule.until === '旧目标周期草稿'));
    drafts.setActiveDraftNamespace('sample:other-workspace');
    assert.equal(drafts.loadFormDraft('item-progress:WI-001').text, '另一工作区的草稿');
    drafts.setActiveDraftNamespace('prod:actual-workspace');
    // The newly occupying CLI item can begin its own draft while the old move is in flight.
    drafts.saveFormDraft('item-progress:WI-001', { text: '并发 CLI 任务自己的推进' });
    drafts.saveFormDraft('item-recurring-editor:WI-001', { rule: { until: '并发 CLI 任务自己的周期' } });
    await tick();
    const archiveWrites = pending.splice(0);
    assert.ok(archiveWrites.length > 0 && archiveWrites.every((entry) => entry.key.includes('item-draft-recovery:')));
    for (const entry of archiveWrites.reverse()) settle(entry);
    await tick();
    const destinationWrites = pending.splice(0);
    assert.equal(destinationWrites.length, 4);
    assert.ok(destinationWrites.every((entry) => entry.kind === 'save'));
    for (const entry of destinationWrites.reverse()) settle(entry);
    await tick();
    const oldTombstones = pending.splice(0);
    assert.equal(oldTombstones.length, 2);
    assert.ok(oldTombstones.every((entry) => entry.kind === 'clear' && entry.key.includes('WI-001')));
    for (const entry of oldTombstones.reverse()) settle(entry);
    await tick();
    const newCliWrites = pending.splice(0);
    assert.equal(newCliWrites.length, 2);
    for (const entry of newCliWrites.reverse()) settle(entry);
    for (const entry of initialWrites.reverse()) settle(entry);
    assert.equal(await result.diskPersisted, true);
    const disk = loadAllDraftFilesWithMeta(temp);
    assert.equal(disk['prod:actual-workspace::item-progress:WI-001'].payload.text, '并发 CLI 任务自己的推进');
    assert.equal(disk['prod:actual-workspace::item-recurring-editor:WI-001'].payload.rule.until, '并发 CLI 任务自己的周期');
    assert.equal(disk['prod:actual-workspace::item-progress:WI-002'].payload.text, 'A 的推进');
    assert.equal(disk['prod:actual-workspace::item-progress:WI-003'].payload.text, 'B 的推进');
    assert.equal(disk['prod:actual-workspace::item-draft-recovery:WI-003'].payload.length, 2);
    assert.equal(disk['sample:other-workspace::item-progress:WI-001'].payload.text, '另一工作区的草稿');
    drafts.resetDraftCacheForTests(); storage.clear();
    await drafts.hydrateDraftsFromDesktop({ force: true });
    drafts.setActiveDraftNamespace('prod:actual-workspace');
    assert.equal(drafts.loadFormDraft('item-progress:WI-002').text, 'A 的推进');
    assert.equal(drafts.loadFormDraft('item-progress:WI-003').text, 'B 的推进');
    assert.equal(drafts.loadFormDraft('item-draft-recovery:WI-003').length, 2);
    assert.equal(drafts.loadFormDraft('item-progress:WI-001').text, '并发 CLI 任务自己的推进');
  } finally {
    drafts.resetDraftCacheForTests();
    if (oldWindow) Object.defineProperty(globalThis, 'window', oldWindow); else delete globalThis.window;
    if (oldStorage) Object.defineProperty(globalThis, 'localStorage', oldStorage); else delete globalThis.localStorage;
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

test('a temporary target write failure retries recovery and clears the old disk key after storage returns', async () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'pmbook-draft-retry-'));
  const oldWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
  const oldStorage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  const storage = createStorage();
  let failTarget = false;
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, writable: true, value: storage });
  Object.defineProperty(globalThis, 'window', { configurable: true, writable: true, value: { desktop: {
    saveDraftFile: async (key, payload, timestamp) => {
      if (failTarget && key.endsWith('item-recurring-editor:WI-002')) return { ok: false, filePath: '' };
      return saveDraftFile(key, payload, temp, timestamp);
    },
    clearDraftFile: async (key, timestamp) => clearDraftFile(key, temp, timestamp),
    loadAllDraftFiles: async () => loadAllDraftFilesWithMeta(temp),
  } } });
  const drafts = await import('../src/utils/drafts.ts');
  const tick = () => new Promise((resolve) => setImmediate(resolve));
  try {
    drafts.resetDraftCacheForTests(); drafts.setActiveDraftNamespace('prod:retry-test');
    drafts.saveFormDraft('item-recurring-editor:WI-001', { rule: { until: '2028-12-31' } });
    drafts.saveFormDraft('item-recurring-editor:WI-002', { rule: { until: '原目标内容' } });
    failTarget = true;
    const move = drafts.remapItemFormDrafts({ 'WI-001': 'WI-002' });
    assert.equal(await move.diskPersisted, false);
    let disk = loadAllDraftFilesWithMeta(temp);
    assert.equal(disk['prod:retry-test::item-recurring-editor:WI-001'].payload.rule.until, '2028-12-31', '写入失败时原磁盘副本不删除');
    assert.equal(disk['prod:retry-test::item-recurring-editor:WI-002'].payload.rule.until, '原目标内容', '目标备份未确认前不覆盖目标');
    assert.equal(disk['prod:retry-test::item-draft-recovery:WI-002'].payload[0].payload.rule.until, '原目标内容');
    failTarget = false;
    drafts.saveFormDraft('item-recurring-editor:WI-002', { rule: { until: '2029-12-31' } });
    for (let i = 0; i < 8; i += 1) await tick();
    disk = loadAllDraftFilesWithMeta(temp);
    assert.equal(disk['prod:retry-test::item-recurring-editor:WI-002'].payload.rule.until, '2029-12-31', '存储恢复后新编辑应落盘');
    assert.equal(disk['prod:retry-test::item-recurring-editor:WI-001'].deleted, true, '目标重试成功后自动补写旧键墓碑');
    drafts.resetDraftCacheForTests(); storage.clear();
    await drafts.hydrateDraftsFromDesktop({ force: true });
    drafts.setActiveDraftNamespace('prod:retry-test');
    assert.equal(drafts.loadFormDraft('item-recurring-editor:WI-001'), null, '即使 localStorage 不可用，旧键也不能复活');
    assert.equal(drafts.loadFormDraft('item-recurring-editor:WI-002').rule.until, '2029-12-31');
    assert.equal(drafts.loadFormDraft('item-draft-recovery:WI-002')[0].payload.rule.until, '原目标内容');
  } finally {
    drafts.resetDraftCacheForTests();
    if (oldWindow) Object.defineProperty(globalThis, 'window', oldWindow); else delete globalThis.window;
    if (oldStorage) Object.defineProperty(globalThis, 'localStorage', oldStorage); else delete globalThis.localStorage;
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

test('a failed old-key tombstone is retried after a later successful ordinary draft save', async () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'pmbook-draft-clear-retry-'));
  const oldWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
  const oldStorage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  const storage = createStorage();
  let failClear = false;
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, writable: true, value: storage });
  Object.defineProperty(globalThis, 'window', { configurable: true, writable: true, value: { desktop: {
    saveDraftFile: async (key, payload, timestamp) => saveDraftFile(key, payload, temp, timestamp),
    clearDraftFile: async (key, timestamp) => failClear && key.endsWith('item-progress:WI-001')
      ? { ok: false } : clearDraftFile(key, temp, timestamp),
    loadAllDraftFiles: async () => loadAllDraftFilesWithMeta(temp),
  } } });
  const drafts = await import('../src/utils/drafts.ts');
  const tick = () => new Promise((resolve) => setImmediate(resolve));
  try {
    drafts.resetDraftCacheForTests(); drafts.setActiveDraftNamespace('prod:clear-retry');
    drafts.saveFormDraft('item-progress:WI-001', { text: '原事项推进' });
    failClear = true;
    const move = drafts.remapItemFormDrafts({ 'WI-001': 'WI-002' });
    assert.equal(await move.diskPersisted, false);
    let disk = loadAllDraftFilesWithMeta(temp);
    assert.equal(disk['prod:clear-retry::item-progress:WI-001'].payload.text, '原事项推进');
    assert.equal(disk['prod:clear-retry::item-progress:WI-002'].payload.text, '原事项推进');
    failClear = false;
    drafts.saveFormDraft('item-progress:WI-002', { text: '移动后又编辑' });
    for (let i = 0; i < 8; i += 1) await tick();
    disk = loadAllDraftFilesWithMeta(temp);
    assert.equal(disk['prod:clear-retry::item-progress:WI-002'].payload.text, '移动后又编辑');
    assert.equal(disk['prod:clear-retry::item-progress:WI-001'].deleted, true);
    drafts.resetDraftCacheForTests(); storage.clear();
    await drafts.hydrateDraftsFromDesktop({ force: true });
    drafts.setActiveDraftNamespace('prod:clear-retry');
    assert.equal(drafts.loadFormDraft('item-progress:WI-001'), null);
    assert.equal(drafts.loadFormDraft('item-progress:WI-002').text, '移动后又编辑');
  } finally {
    drafts.resetDraftCacheForTests();
    if (oldWindow) Object.defineProperty(globalThis, 'window', oldWindow); else delete globalThis.window;
    if (oldStorage) Object.defineProperty(globalThis, 'localStorage', oldStorage); else delete globalThis.localStorage;
    fs.rmSync(temp, { recursive: true, force: true });
  }
});
