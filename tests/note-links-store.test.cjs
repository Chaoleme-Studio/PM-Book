const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { openDatabase, readWorkspaceFromDb, writeWorkspaceToDb, saveWorkspaceSafe, upsertNoteAtomic, deleteNoteAtomic } = require('../build/dist-electron/db.js');

test('real Pinia note links roundtrip through SQLite and meeting deletion keeps note and item links', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'note-links-store-'));
  const dbPath = path.join(dir, 'db.sqlite');
  const db = openDatabase(dbPath);
  const { Window } = await import('happy-dom');
  const browser = new Window({ url: 'http://localhost/' });
  const globals = ['window', 'document', 'localStorage'];
  const previous = new Map(globals.map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const key of globals) Object.defineProperty(globalThis, key, { configurable: true, writable: true, value: key === 'window' ? browser : browser[key] });
  browser.desktop = {
    loadWorkspace: async () => ({ data: readWorkspaceFromDb(db), storagePath: dbPath, sampleMode: false, backups: [] }),
    saveWorkspace: async (data, options) => ({ ok: true, ...saveWorkspaceSafe(db, data, options) }),
    saveNoteRecord: async (request) => upsertNoteAtomic(db, request),
    deleteNoteRecord: async (request) => deleteNoteAtomic(db, request),
    onExternalWorkspaceChange: () => () => {},
  };
  let server; let store;
  try {
    writeWorkspaceToDb(db, { workspaceUid: 'ws-note-store', projects: [], people: [], workItems: [
      { id: 'WI-1', type: '任务', title: '任务一', projectId: '', status: '未开始', relatedProjectIds: [], actions: [], activities: [], sources: [], fileIds: [] },
    ], meetings: [
      { id: 'M-1', title: '会议一', projectId: '', date: '2028-01-01', location: '', attendees: [], relatedProjectIds: [], mediaFiles: [], notesHtml: ['原纪要'], candidates: [], transcriptSnippet: '' },
      { id: 'M-2', title: '会议二', projectId: '', date: '2028-01-02', location: '', attendees: [], relatedProjectIds: [], mediaFiles: [], notesHtml: [], candidates: [], transcriptSnippet: '' },
    ], worklogs: [], signals: [], files: [], contracts: [], reportSnapshots: [], notifications: [], notes: [], milestones: [], risks: [], mentionTodos: [] });
    const { createServer } = await import('vite');
    server = await createServer({ configFile: path.resolve('vite.config.ts'), cacheDir: path.join(dir, 'vite'), server: { middlewareMode: true, hmr: false, ws: false, watch: null }, appType: 'custom', logLevel: 'silent' });
    const { setActivePinia, createPinia } = await import('pinia');
    const { usePmBookStore } = await server.ssrLoadModule('/src/stores/pmbook.ts');
    setActivePinia(createPinia()); store = usePmBookStore(); assert.equal(await store.hydrate(), true);
    const note = store.createNote({ title: '共享笔记', contentHtml: '<p>唯一正文</p>', linkedMeetingIds: ['M-1', 'M-2'], linkedItemIds: ['WI-1'] });
    assert.ok(note); assert.equal(await store.flushPendingPersistence(), true);
    let persisted = readWorkspaceFromDb(db).notes.find((entry) => entry.id === note.id);
    assert.deepEqual(persisted.linkedMeetingIds, ['M-1', 'M-2']); assert.deepEqual(persisted.linkedItemIds, ['WI-1']);
    store.updateNote(note.id, { title: '不得变更', linkedMeetingIds: ['M-MISSING'] });
    assert.equal(store.notes.find((entry) => entry.id === note.id).title, '共享笔记');
    store.updateNote(note.id, { linkedMeetingIds: ['M-2', 'M-1', 'M-1'] });
    assert.equal(await store.flushPendingPersistence(), true);
    persisted = readWorkspaceFromDb(db).notes.find((entry) => entry.id === note.id);
    assert.deepEqual(persisted.linkedMeetingIds, ['M-2', 'M-1']);
    store.deleteMeeting('M-1');
    assert.equal(await store.flushPendingPersistence(), true);
    persisted = readWorkspaceFromDb(db).notes.find((entry) => entry.id === note.id);
    assert.deepEqual(persisted.linkedMeetingIds, ['M-2']);
    assert.deepEqual(persisted.linkedItemIds, ['WI-1']);
    assert.equal(persisted.contentHtml, '<p>唯一正文</p>');

    const { createSeedWorkspace } = await server.ssrLoadModule('/src/data/seed.ts');
    const sample = createSeedWorkspace();
    const sampleNote = sample.notes.find((entry) => entry.id === 'NOTE-001');
    assert.deepEqual(sampleNote.linkedMeetingIds, ['MTG-001']);
    store.$patch(sample);
    store.isSampleMode = true;
    const existingSampleNote = store.notes.find((entry) => entry.id === 'NOTE-001');
    existingSampleNote.contentHtml = '<p>用户编辑过的示例笔记</p>';
    existingSampleNote.linkedMeetingIds = ['MTG-002'];
    assert.equal(store.supplementSampleTimeline(), true);
    assert.equal(existingSampleNote.contentHtml, '<p>用户编辑过的示例笔记</p>');
    assert.deepEqual(existingSampleNote.linkedMeetingIds, ['MTG-002', 'MTG-001']);
    assert.equal(store.supplementSampleTimeline(), true);
    assert.deepEqual(existingSampleNote.linkedMeetingIds, ['MTG-002', 'MTG-001']);
  } finally {
    if (store) await store.flushPendingPersistence();
    if (server) await server.close();
    await browser.happyDOM.close();
    for (const [key, descriptor] of previous) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor); else delete globalThis[key];
    }
    db.close(); fs.rmSync(dir, { recursive: true, force: true });
  }
});
