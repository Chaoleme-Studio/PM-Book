const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const { openDatabase, readWorkspaceFromDb, writeWorkspaceToDb, saveWorkspaceSafe } = require('../build/dist-electron/db.js');
const { saveDraftFile, clearDraftFile, loadAllDraftFilesWithMeta } = require('../build/dist-electron/pmbookHome.js');

function createStorage() {
  const values = new Map();
  return {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, String(value)),
    removeItem: (key) => values.delete(key),
    clear: () => values.clear(),
  };
}

test('meeting draft remapping preserves both editors, chained IDs, destination conflicts and out-of-order writes', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pmbook-meeting-draft-remap-'));
  const oldWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
  const oldStorage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  const storage = createStorage();
  const pending = [];
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, writable: true, value: storage });
  Object.defineProperty(globalThis, 'window', { configurable: true, writable: true, value: { desktop: {
    saveDraftFile: (key, payload, timestamp) => new Promise((resolve) => pending.push({ kind: 'save', key, payload, timestamp, resolve })),
    clearDraftFile: (key, timestamp) => new Promise((resolve) => pending.push({ kind: 'clear', key, timestamp, resolve })),
    loadAllDraftFiles: async () => loadAllDraftFilesWithMeta(dir),
  } } });
  const drafts = await import('../src/utils/drafts.ts');
  const tick = () => new Promise((resolve) => setImmediate(resolve));
  const settle = (entry) => {
    const result = entry.kind === 'save'
      ? saveDraftFile(entry.key, entry.payload, dir, entry.timestamp)
      : clearDraftFile(entry.key, dir, entry.timestamp);
    entry.resolve(result);
    return result;
  };
  try {
    drafts.resetDraftCacheForTests();
    drafts.setActiveDraftNamespace('prod:meeting-workspace');
    drafts.saveFormDraft('meeting-notes:MTG-001', { text: 'A 的纪要' });
    drafts.saveFormDraft('meeting-transcript:MTG-001', { text: 'A 的转写' });
    drafts.saveFormDraft('meeting-metadata:MTG-001', { title: 'A 的会议', summary: '未保存摘要' });
    drafts.saveFormDraft('meeting-notes:MTG-002', { text: 'B 的纪要' });
    drafts.saveFormDraft('meeting-transcript:MTG-002', { text: 'B 的转写' });
    drafts.saveFormDraft('meeting-notes:MTG-003', { text: '目标已有纪要' });
    drafts.saveFormDraft('meeting-transcript:MTG-003', { text: '目标已有转写' });
    drafts.saveFormDraft('meeting-draft-recovery:MTG-003', [{ id: 'prior', kind: 'meeting-notes', originalItemId: 'MTG-003', payload: { text: '已有留档' } }]);
    drafts.setActiveDraftNamespace('sample:other-workspace');
    drafts.saveFormDraft('meeting-notes:MTG-001', { text: '另一工作区的纪要' });
    drafts.setActiveDraftNamespace('prod:meeting-workspace');
    const oldWrites = pending.splice(0);
    const result = drafts.remapMeetingFormDrafts({ 'MTG-001': 'MTG-002', 'MTG-002': 'MTG-003' });
    assert.equal(result.conflicts, 2);
    assert.equal(drafts.loadFormDraft('meeting-notes:MTG-001'), null);
    assert.equal(drafts.loadFormDraft('meeting-transcript:MTG-001'), null);
    assert.equal(drafts.loadFormDraft('meeting-metadata:MTG-001'), null);
    assert.equal(drafts.loadFormDraft('meeting-notes:MTG-002').text, 'A 的纪要');
    assert.equal(drafts.loadFormDraft('meeting-transcript:MTG-002').text, 'A 的转写');
    assert.equal(drafts.loadFormDraft('meeting-metadata:MTG-002').summary, '未保存摘要');
    assert.equal(drafts.loadFormDraft('meeting-notes:MTG-003').text, 'B 的纪要');
    assert.equal(drafts.loadFormDraft('meeting-transcript:MTG-003').text, 'B 的转写');
    const recovery = drafts.loadFormDraft('meeting-draft-recovery:MTG-003');
    assert.equal(recovery.length, 3);
    assert.ok(recovery.some((entry) => entry.id === 'prior'));
    assert.ok(recovery.some((entry) => entry.kind === 'meeting-notes' && entry.payload.text === '目标已有纪要'));
    assert.ok(recovery.some((entry) => entry.kind === 'meeting-transcript' && entry.payload.text === '目标已有转写'));
    drafts.setActiveDraftNamespace('sample:other-workspace');
    assert.equal(drafts.loadFormDraft('meeting-notes:MTG-001').text, '另一工作区的纪要');
    drafts.setActiveDraftNamespace('prod:meeting-workspace');

    // A newly occupying meeting may write its own drafts while the move is still pending.
    drafts.saveFormDraft('meeting-notes:MTG-001', { text: '新会议纪要' });
    drafts.saveFormDraft('meeting-transcript:MTG-001', { text: '新会议转写' });
    for (let round = 0; round < 16; round += 1) {
      await tick();
      const batch = pending.splice(0);
      if (!batch.length) break;
      for (const entry of batch.reverse()) settle(entry);
    }
    assert.equal(await result.diskPersisted, true);
    for (const entry of oldWrites.reverse()) settle(entry);
    await tick();
    const disk = loadAllDraftFilesWithMeta(dir);
    assert.equal(disk['prod:meeting-workspace::meeting-notes:MTG-001'].payload.text, '新会议纪要');
    assert.equal(disk['prod:meeting-workspace::meeting-transcript:MTG-001'].payload.text, '新会议转写');
    assert.equal(disk['prod:meeting-workspace::meeting-notes:MTG-002'].payload.text, 'A 的纪要');
    assert.equal(disk['prod:meeting-workspace::meeting-metadata:MTG-002'].payload.summary, '未保存摘要');
    assert.equal(disk['prod:meeting-workspace::meeting-transcript:MTG-003'].payload.text, 'B 的转写');
    assert.equal(disk['prod:meeting-workspace::meeting-draft-recovery:MTG-003'].payload.length, 3);
    drafts.resetDraftCacheForTests();
    storage.clear();
    await drafts.hydrateDraftsFromDesktop({ force: true });
    drafts.setActiveDraftNamespace('prod:meeting-workspace');
    assert.equal(drafts.loadFormDraft('meeting-notes:MTG-002').text, 'A 的纪要');
    assert.equal(drafts.loadFormDraft('meeting-notes:MTG-003').text, 'B 的纪要');
    assert.equal(drafts.loadFormDraft('meeting-transcript:MTG-001').text, '新会议转写');
    assert.equal(drafts.loadFormDraft('meeting-draft-recovery:MTG-003').length, 3);
  } finally {
    drafts.resetDraftCacheForTests();
    if (oldWindow) Object.defineProperty(globalThis, 'window', oldWindow); else delete globalThis.window;
    if (oldStorage) Object.defineProperty(globalThis, 'localStorage', oldStorage); else delete globalThis.localStorage;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('meeting draft remapping retries a failed target write before clearing the old disk key', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pmbook-meeting-draft-retry-'));
  const oldWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
  const oldStorage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  const storage = createStorage();
  let failTarget = false;
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, writable: true, value: storage });
  Object.defineProperty(globalThis, 'window', { configurable: true, writable: true, value: { desktop: {
    saveDraftFile: async (key, payload, timestamp) => failTarget && key.endsWith('meeting-transcript:MTG-002')
      ? { ok: false, filePath: '' } : saveDraftFile(key, payload, dir, timestamp),
    clearDraftFile: async (key, timestamp) => clearDraftFile(key, dir, timestamp),
    loadAllDraftFiles: async () => loadAllDraftFilesWithMeta(dir),
  } } });
  const drafts = await import('../src/utils/drafts.ts');
  const tick = () => new Promise((resolve) => setImmediate(resolve));
  try {
    drafts.resetDraftCacheForTests();
    drafts.setActiveDraftNamespace('prod:meeting-retry');
    drafts.saveFormDraft('meeting-transcript:MTG-001', { text: '待迁移的转写' });
    failTarget = true;
    const result = drafts.remapMeetingFormDrafts({ 'MTG-001': 'MTG-002' });
    assert.equal(await result.diskPersisted, false);
    let disk = loadAllDraftFilesWithMeta(dir);
    assert.equal(disk['prod:meeting-retry::meeting-transcript:MTG-001'].payload.text, '待迁移的转写');
    failTarget = false;
    drafts.saveFormDraft('meeting-transcript:MTG-002', { text: '恢复后的转写' });
    for (let i = 0; i < 8; i += 1) await tick();
    disk = loadAllDraftFilesWithMeta(dir);
    assert.equal(disk['prod:meeting-retry::meeting-transcript:MTG-001'].deleted, true);
    assert.equal(disk['prod:meeting-retry::meeting-transcript:MTG-002'].payload.text, '恢复后的转写');
    drafts.resetDraftCacheForTests();
    storage.clear();
    await drafts.hydrateDraftsFromDesktop({ force: true });
    drafts.setActiveDraftNamespace('prod:meeting-retry');
    assert.equal(drafts.loadFormDraft('meeting-transcript:MTG-001'), null);
    assert.equal(drafts.loadFormDraft('meeting-transcript:MTG-002').text, '恢复后的转写');
  } finally {
    drafts.resetDraftCacheForTests();
    if (oldWindow) Object.defineProperty(globalThis, 'window', oldWindow); else delete globalThis.window;
    if (oldStorage) Object.defineProperty(globalThis, 'localStorage', oldStorage); else delete globalThis.localStorage;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('meeting drafts stay in their workspace through remapping and restart', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pmbook-meeting-draft-workspace-'));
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
    drafts.resetDraftCacheForTests();
    // Older unscoped entries are not imported into a new workspace.
    storage.setItem('pmbook_v2_draft:meeting-notes:MTG-001', JSON.stringify({
      __pmbookDraftEnvelope: 1, updatedAtMs: 100, payload: { text: '无工作区草稿' },
    }));
    saveDraftFile('meeting-transcript:MTG-001', '无工作区转写', dir, 100);
    storage.setItem('pmbook_v2_draft:prod:meeting-uid::meeting-notes:MTG-005', JSON.stringify({ text: '无时间戳草稿' }));
    const obsolete = saveDraftFile('prod:meeting-uid::meeting-notes:MTG-006', { text: '占位' }, dir, 100);
    fs.writeFileSync(obsolete.filePath, JSON.stringify({
      key: 'prod:meeting-uid::meeting-notes:MTG-006', updatedAt: '2099-01-01T00:00:00.000Z', payload: '无毫秒时间戳',
    }));
    assert.equal(loadAllDraftFilesWithMeta(dir)['prod:meeting-uid::meeting-notes:MTG-006'], undefined);
    assert.equal(saveDraftFile('prod:meeting-uid::meeting-notes:MTG-006', { text: '当前格式' }, dir, 100).skippedStale, undefined);
    await drafts.hydrateDraftsFromDesktop({ force: true });
    drafts.setActiveDraftNamespace('prod:meeting-uid');
    assert.equal(drafts.loadFormDraft('meeting-notes:MTG-001'), null);
    assert.equal(drafts.loadFormDraft('meeting-transcript:MTG-001'), null);
    assert.equal(drafts.loadFormDraft('meeting-notes:MTG-005'), null);
    assert.equal(drafts.loadFormDraft('meeting-notes:MTG-006').text, '当前格式');
    drafts.saveFormDraft('meeting-notes:MTG-003', { text: '本工作区纪要草稿' });
    drafts.saveFormDraft('meeting-transcript:MTG-003', { text: '本工作区转写草稿' });
    const result = drafts.remapMeetingFormDrafts({ 'MTG-001': 'MTG-002', 'MTG-003': 'MTG-004' });
    assert.equal(await result.diskPersisted, true);
    assert.equal(drafts.loadFormDraft('meeting-notes:MTG-001'), null);
    assert.equal(drafts.loadFormDraft('meeting-notes:MTG-002'), null);
    assert.equal(drafts.loadFormDraft('meeting-notes:MTG-004').text, '本工作区纪要草稿');
    assert.equal(drafts.loadFormDraft('meeting-transcript:MTG-004').text, '本工作区转写草稿');
    drafts.setActiveDraftNamespace('sample:meeting-uid');
    assert.equal(drafts.loadFormDraft('meeting-notes:MTG-004'), null);
    drafts.setActiveDraftNamespace('prod:replacement-uid');
    assert.equal(drafts.loadFormDraft('meeting-notes:MTG-004'), null);
    drafts.resetDraftCacheForTests();
    storage.clear();
    await drafts.hydrateDraftsFromDesktop({ force: true });
    drafts.setActiveDraftNamespace('prod:meeting-uid');
    assert.equal(drafts.loadFormDraft('meeting-notes:MTG-001'), null);
    assert.equal(drafts.loadFormDraft('meeting-notes:MTG-004').text, '本工作区纪要草稿');
  } finally {
    drafts.resetDraftCacheForTests();
    if (oldWindow) Object.defineProperty(globalThis, 'window', oldWindow); else delete globalThis.window;
    if (oldStorage) Object.defineProperty(globalThis, 'localStorage', oldStorage); else delete globalThis.localStorage;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a real CLI collision remaps selected meeting drafts across both save response paths', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pmbook-meeting-draft-sqlite-'));
  const { Window } = await import('happy-dom');
  const browser = new Window({ url: 'http://localhost/' });
  const keys = ['window', 'document', 'Document', 'Node', 'Element', 'HTMLElement', 'SVGElement', 'Event', 'localStorage'];
  const previous = new Map(keys.map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const key of keys) Object.defineProperty(globalThis, key, { configurable: true, writable: true, value: key === 'window' ? browser : browser[key] });
  const { createPinia, setActivePinia } = await import('pinia');
  const { createServer } = await import('vite');
  const server = await createServer({ configFile: path.resolve('vite.config.ts'), cacheDir: path.join(dir, 'vite'), server: { middlewareMode: true }, appType: 'custom', logLevel: 'silent' });
  const { usePmBookStore } = await server.ssrLoadModule('/src/stores/pmbook.ts');
  const { createEmptyWorkspace } = await server.ssrLoadModule('/src/data/seed.ts');
  const drafts = await server.ssrLoadModule('/src/utils/drafts.ts');
  const tick = () => new Promise((resolve) => setImmediate(resolve));
  let db;
  let store;
  try {
    for (const secondDuringSave of [false, true]) {
      drafts.resetDraftCacheForTests();
      browser.localStorage.clear();
      const base = path.join(dir, secondDuringSave ? 'rebase' : 'response');
      const draftHome = path.join(base, 'home');
      fs.mkdirSync(draftHome, { recursive: true });
      const dbPath = path.join(base, 'pmbook.db');
      db = openDatabase(dbPath);
      writeWorkspaceToDb(db, createEmptyWorkspace());
      let releaseSave;
      let notifySave;
      const saveStarted = new Promise((resolve) => { notifySave = resolve; });
      const saveGate = new Promise((resolve) => { releaseSave = resolve; });
      let saveCount = 0;
      browser.desktop = {
        loadWorkspace: async () => ({ data: readWorkspaceFromDb(db), storagePath: dbPath, sampleMode: false, backups: [] }),
        saveWorkspace: async (payload, options) => {
          saveCount += 1;
          if (saveCount === 1) { notifySave(); await saveGate; }
          return { ok: true, ...saveWorkspaceSafe(db, payload, options) };
        },
        saveDraftFile: async (key, payload, timestamp) => saveDraftFile(key, payload, draftHome, timestamp),
        clearDraftFile: async (key, timestamp) => clearDraftFile(key, draftHome, timestamp),
        loadAllDraftFiles: async () => loadAllDraftFilesWithMeta(draftHome),
      };
      setActivePinia(createPinia());
      store = usePmBookStore();
      assert.equal(await store.hydrate(), true);
      const first = store.createMeeting({ projectId: '', title: '桌面会议 A', date: '2028-01-01' });
      assert.equal(first.id, 'MTG-001');
      const saving = store.flushPendingPersistence();
      await saveStarted;
      drafts.saveFormDraft('meeting-notes:MTG-001', { text: 'A 未保存纪要' });
      drafts.saveFormDraft('meeting-transcript:MTG-001', { text: 'A 未保存转写' });
      if (secondDuringSave) {
        const second = store.createMeeting({ projectId: '', title: '桌面会议 B', date: '2028-01-02' });
        assert.equal(second.id, 'MTG-002');
        drafts.saveFormDraft('meeting-notes:MTG-002', { text: 'B 未保存纪要' });
        drafts.saveFormDraft('meeting-transcript:MTG-002', { text: 'B 未保存转写' });
      }
      const cli = spawnSync(process.execPath, ['scripts/pmbook-cli.mjs', 'meetings', 'create', '--title', 'CLI 会议', '--date', '2028-01-03', '--data', dbPath, '--json'], { cwd: process.cwd(), env: process.env, encoding: 'utf8' });
      assert.equal(cli.status, 0, cli.stderr);
      assert.equal(JSON.parse(cli.stdout).meeting.id, 'MTG-001');
      releaseSave();
      assert.equal(await saving, true);
      const firstSaved = store.meetings.find((entry) => entry.title === '桌面会议 A');
      const secondSaved = store.meetings.find((entry) => entry.title === '桌面会议 B');
      const cliSaved = store.meetings.find((entry) => entry.title === 'CLI 会议');
      assert.equal(firstSaved.id, 'MTG-002');
      assert.equal(cliSaved.id, 'MTG-001');
      if (secondDuringSave) assert.equal(secondSaved.id, 'MTG-003');
      assert.equal(store.selectedMeetingId, secondDuringSave ? 'MTG-003' : 'MTG-002');
      assert.equal(drafts.loadFormDraft('meeting-notes:MTG-002').text, 'A 未保存纪要');
      assert.equal(drafts.loadFormDraft('meeting-transcript:MTG-002').text, 'A 未保存转写');
      assert.equal(drafts.loadFormDraft('meeting-notes:MTG-001'), null);
      assert.equal(drafts.loadFormDraft('meeting-transcript:MTG-001'), null);
      if (secondDuringSave) {
        assert.equal(drafts.loadFormDraft('meeting-notes:MTG-003').text, 'B 未保存纪要');
        assert.equal(drafts.loadFormDraft('meeting-transcript:MTG-003').text, 'B 未保存转写');
      }
      const namespace = drafts.getActiveDraftNamespace();
      for (let i = 0; i < 8; i += 1) await tick();
      drafts.resetDraftCacheForTests();
      browser.localStorage.clear();
      await drafts.hydrateDraftsFromDesktop({ force: true });
      drafts.setActiveDraftNamespace(namespace);
      assert.equal(drafts.loadFormDraft('meeting-notes:MTG-002').text, 'A 未保存纪要');
      assert.equal(drafts.loadFormDraft('meeting-transcript:MTG-001'), null);
      if (secondDuringSave) assert.equal(drafts.loadFormDraft('meeting-transcript:MTG-003').text, 'B 未保存转写');
      store.$dispose();
      store = null;
      db.close();
      db = null;
    }
  } finally {
    if (store) { await store.flushPendingPersistence(); store.$dispose(); }
    db?.close();
    await server.close();
    await browser.happyDOM.close();
    for (const [key, descriptor] of previous) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete globalThis[key];
    }
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
