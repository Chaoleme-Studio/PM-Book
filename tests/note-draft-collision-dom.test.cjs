'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { openDatabase, readWorkspaceFromDb, saveWorkspaceSafe, writeWorkspaceToDb } = require('../build/dist-electron/db.js');
const { saveDraftFile, clearDraftFile, loadAllDraftFilesWithMeta } = require('../build/dist-electron/pmbookHome.js');

const scenarios = [
  ...[false, true].flatMap((embedded) => [false, true].map((dirtyDuringSave) => ({ embedded, dirtyDuringSave, listenerFailure: false }))),
  ...[false, true].map((dirtyDuringSave) => ({ embedded: true, dirtyDuringSave, listenerFailure: true })),
  { embedded: true, dirtyDuringSave: false, listenerFailure: true, restartAfterFailure: true },
];
for (const { embedded, dirtyDuringSave, listenerFailure, restartAfterFailure } of scenarios) test(`active note ID reassignment (embedded=${embedded}, dirty=${dirtyDuringSave}, listenerFailure=${listenerFailure}, restart=${Boolean(restartAfterFailure)})`, { timeout: 60000 }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pmbook-note-draft-collision-'));
  const { Window } = await import('happy-dom');
  const browser = new Window({ url: 'http://localhost/' });
  const globals = ['window', 'document', 'Document', 'ShadowRoot', 'Node', 'Element', 'HTMLElement', 'SVGElement', 'Event', 'DOMParser', 'localStorage', 'getComputedStyle'];
  const previous = new Map(globals.map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const key of globals) Object.defineProperty(globalThis, key, { configurable: true, writable: true,
    value: key === 'window' ? browser : key === 'getComputedStyle' ? browser.getComputedStyle.bind(browser) : browser[key] });
  let db, server, app, store;
  try {
    const vue = await import('vue');
    const { createPinia, setActivePinia } = await import('pinia');
    const { createServer } = await import('vite');
    const { parse, compileScript, compileTemplate } = require('vue/compiler-sfc');
    const ts = require('typescript');
    server = await createServer({ configFile: path.resolve('vite.config.ts'), cacheDir: path.join(dir, 'vite'),
      server: { middlewareMode: true, hmr: false, ws: false, watch: null }, appType: 'custom', logLevel: 'silent' });
    async function loadComponent(file) {
      const descriptor = parse(fs.readFileSync(path.resolve(file), 'utf8')).descriptor;
      const compiled = compileTemplate({ source: descriptor.template.content, filename: file, id: file,
        compilerOptions: { mode: 'function', bindingMetadata: compileScript(descriptor, { id: file }).bindings } });
      assert.deepEqual(compiled.errors, []);
      const component = (await server.ssrLoadModule(`/${file}`)).default;
      component.render = new Function('Vue', ts.transpileModule(compiled.code,
        { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText)(vue);
      return component;
    }
    for (const file of ['src/components/MentionEditor.vue', 'src/components/MentionText.vue',
      'src/features/reports/MeetingMinutesEditor.vue', 'src/features/reports/NoteAssociations.vue']) await loadComponent(file);
    const NotesView = await loadComponent('src/views/NotesView.vue');
    const { usePmBookStore } = await server.ssrLoadModule('/src/stores/pmbook.ts');
    const { createEmptyWorkspace } = await server.ssrLoadModule('/src/data/seed.ts');
    const drafts = await server.ssrLoadModule('/src/utils/drafts.ts');
    const dbPath = path.join(dir, 'workspace.db'); db = openDatabase(dbPath);
    const initial = createEmptyWorkspace();
    if (embedded) initial.meetings.push({ id: 'MTG-001', title: '会议', date: '2028-01-01', projectId: '', relatedProjectIds: [], attendees: [], candidates: [], notesHtml: [] });
    writeWorkspaceToDb(db, initial);
    const draftHome = path.join(dir, 'home'); fs.mkdirSync(draftHome);
    let releaseSave, notifySave;
    const saveStarted = new Promise((resolve) => { notifySave = resolve; });
    const saveGate = new Promise((resolve) => { releaseSave = resolve; });
    let saves = 0;
    browser.desktop = {
      loadWorkspace: async () => ({ data: readWorkspaceFromDb(db), storagePath: dbPath, sampleMode: false, backups: [] }),
      saveWorkspace: async (payload, options) => {
        if (++saves === 1) { notifySave(); await saveGate; }
        return { ok: true, ...saveWorkspaceSafe(db, payload, options) };
      },
      saveDraftFile: async (key, payload, timestamp) => saveDraftFile(key, payload, draftHome, timestamp),
      clearDraftFile: async (key, timestamp) => clearDraftFile(key, draftHome, timestamp),
      loadAllDraftFiles: async () => loadAllDraftFilesWithMeta(draftHome),
    };
    const pinia = createPinia(); setActivePinia(pinia); store = usePmBookStore(); assert.equal(await store.hydrate(false), true);
    const root = browser.document.createElement('div'); browser.document.body.append(root);
    app = vue.createApp(NotesView, embedded ? { embedded: true, meetingId: 'MTG-001' } : {});
    app.use(pinia); app.provide(vue.ssrContextKey, { modules: new Set() }); app.mount(root);
    const tick = async () => { await new Promise((resolve) => setImmediate(resolve)); await vue.nextTick(); };
    const waitFor = async (predicate, message) => {
      for (let i = 0; i < 500; i++) { await tick(); if (predicate()) return; await new Promise((resolve) => setTimeout(resolve, 10)); }
      assert.fail(message);
    };
    const button = [...root.querySelectorAll('button')].find((entry) => entry.textContent.trim() === '新建');
    assert.ok(button); button.click(); await tick();
    const stopThrow = listenerFailure ? store.onBeforeNoteIdRemap(() => { throw new Error('模拟编辑器重排失败'); }) : () => {};
    const local = store.notes[0]; assert.equal(local.id, 'NOTE-001');
    const savePromise = store.flushPendingPersistence(); await saveStarted;
    const canvas = () => root.querySelector('[contenteditable="true"]');
    await waitFor(() => canvas(), '桌面笔记编辑器未打开');
    const text = `${'草稿'.repeat(25000)}最后一次输入`;
    canvas().textContent = text; canvas().dispatchEvent(new browser.Event('input', { bubbles: true }));
    assert.equal(await drafts.flushPendingFormDraftSaves(), true);
    if (dirtyDuringSave) store.updateNote(local.id, { title: '桌面笔记在途修改' });
    const cli = spawnSync(process.execPath, ['scripts/pmbook-cli.mjs', 'notes', 'create', '--title', 'CLI 笔记', '--data', dbPath, '--json'],
      { cwd: process.cwd(), env: process.env, encoding: 'utf8' });
    assert.equal(cli.status, 0, cli.stderr);
    assert.equal(JSON.parse(cli.stdout).note.id, 'NOTE-001');
    releaseSave();
    assert.equal(await savePromise, !listenerFailure);
    if (listenerFailure) {
      assert.equal(store.workspaceReadBlocked, true, '回调失败后必须阻止旧 ID 继续写入');
      assert.match(store.saveError, /数据库已保存.*本地笔记编号同步失败/);
      assert.ok(drafts.loadFormDraft('note-content:NOTE-002')?.text === text, '失败时应将草稿保存在已提交的笔记 ID 下');
      await new Promise((resolve) => setTimeout(resolve, 300));
      assert.ok(!readWorkspaceFromDb(db).notes.find((note) => note.title === 'CLI 笔记').contentHtml, '失败时不能写入 CLI 笔记');
      assert.equal(readWorkspaceFromDb(db).notes.length, 2, '首个合并已提交且没有重复笔记');
      const external = openDatabase(dbPath);
      try {
        const base = readWorkspaceFromDb(external), changed = structuredClone(base);
        changed.meetings[0].summary = '阻断期间外部更新';
        saveWorkspaceSafe(external, changed, { baseRevision: base.revision, baseSnapshot: base, expectedWorkspaceUid: base.workspaceUid });
      } finally { external.close(); }
      stopThrow();
      if (restartAfterFailure) {
        const namespace = drafts.getActiveDraftNamespace();
        await waitFor(() => loadAllDraftFilesWithMeta(draftHome)[`${namespace}::note-content:NOTE-002`]?.payload?.text === text,
          '异常时重排后的草稿未写入磁盘');
        app.unmount(); app = null; store.$dispose(); store = null;
        assert.equal(await drafts.flushPendingFormDraftSaves(), true);
        drafts.resetDraftCacheForTests(); browser.localStorage.clear();
        const nextPinia = createPinia(); setActivePinia(nextPinia); store = usePmBookStore();
        assert.equal(await store.hydrate(false), true);
        app = vue.createApp(NotesView, { embedded: true, meetingId: 'MTG-001' });
        app.use(nextPinia); app.provide(vue.ssrContextKey, { modules: new Set() }); app.mount(root);
        await tick();
      } else {
        const originalLoad = browser.desktop.loadWorkspace;
        browser.desktop.loadWorkspace = async () => ({ data: { workspaceUid: 'different-workspace' }, storagePath: dbPath, backups: [] });
        assert.equal(await store.retrySyncOrHydrate(), false, '工作区身份变化时不能套用已提交响应');
        assert.equal(store.workspaceReadBlocked, true);
        browser.desktop.loadWorkspace = originalLoad;
        assert.equal(await store.retrySyncOrHydrate(), true, '重试只应完成已提交响应的本地同步');
      }
      assert.equal(readWorkspaceFromDb(db).notes.length, 2, '恢复不能重复创建已提交笔记');
      assert.equal(store.meetings[0].summary, '阻断期间外部更新', '恢复应读取阻断期间的外部修改');
    }
    await waitFor(() => store.notes.some((note) => note.id === 'NOTE-002' && note.title === local.title), '桌面笔记未重排');
    await waitFor(() => canvas()?.textContent === text, '重排后当前编辑内容丢失');
    const movedDraft = drafts.loadFormDraft('note-content:NOTE-002');
    if (movedDraft) assert.ok(movedDraft.text === text, '重排后的草稿不完整');
    else assert.ok(readWorkspaceFromDb(db).notes.find((note) => note.id === 'NOTE-002')?.contentHtml.includes(text), '草稿未迁移也未成功保存');
    if (restartAfterFailure) canvas().dispatchEvent(new browser.Event('blur', { bubbles: true }));
    await new Promise((resolve) => setTimeout(resolve, 500));
    assert.equal(await store.flushPendingPersistence(), true);
    assert.ok(!readWorkspaceFromDb(db).notes.find((note) => note.title === 'CLI 笔记').contentHtml, '不能把桌面草稿写进 CLI 笔记');
    assert.match(readWorkspaceFromDb(db).notes.find((note) => note.id === 'NOTE-002').contentHtml, /最后一次输入/);
  } finally {
    app?.unmount(); if (store) await store.flushPendingPersistence(); store?.$dispose(); await server?.close(); db?.close();
    await browser.happyDOM.close();
    for (const [key, descriptor] of previous) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor); else delete globalThis[key];
    }
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 });
  }
});
