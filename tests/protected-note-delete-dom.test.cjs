'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { openDatabase, readWorkspaceFromDb, saveWorkspaceSafe, writeWorkspaceToDb, ProtectedWorkspaceConflictError } = require('../build/dist-electron/db.js');

test('note deletion rechecks visible content and rejects a later database edit until reconfirmed', { timeout: 60000 }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pmbook-meeting-report-'));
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
    const typescript = require('typescript');
    server = await createServer({ configFile: path.resolve('vite.config.ts'), cacheDir: path.join(dir, 'vite'),
      server: { middlewareMode: true, hmr: false, ws: false, watch: null }, appType: 'custom', logLevel: 'silent' });
    async function loadComponent(file) {
      const descriptor = parse(fs.readFileSync(path.resolve(file), 'utf8')).descriptor;
      const compiled = compileTemplate({ source: descriptor.template.content, filename: file, id: file,
        compilerOptions: { mode: 'function', bindingMetadata: compileScript(descriptor, { id: file }).bindings } });
      assert.deepEqual(compiled.errors, []);
      const component = (await server.ssrLoadModule(`/${file}`)).default;
      component.render = new Function('Vue', typescript.transpileModule(compiled.code,
        { compilerOptions: { target: typescript.ScriptTarget.ES2022 } }).outputText)(vue);
      return component;
    }
    await loadComponent('src/components/MentionEditor.vue');
    await loadComponent('src/components/MentionText.vue');
    await loadComponent('src/features/meetings/MeetingChaptersPanel.vue');
    await loadComponent('src/features/reports/MeetingMinutesEditor.vue');
    await loadComponent('src/features/reports/NoteAssociations.vue');
    const NotesView = await loadComponent('src/views/NotesView.vue');
    const { usePmBookStore } = await server.ssrLoadModule('/src/stores/pmbook.ts');
    const { createSeedWorkspace } = await server.ssrLoadModule('/src/data/seed.ts');
    const data = createSeedWorkspace(); data.workspaceUid = 'shared-minutes-test';
    const dbPath = path.join(dir, 'workspace.db'); db = openDatabase(dbPath); writeWorkspaceToDb(db, data);
    let releaseSave; let saveStarted;
    const started = new Promise((resolve) => { saveStarted = resolve; });
    const gate = new Promise((resolve) => { releaseSave = resolve; });
    let hold = true;
    browser.desktop = {
      loadWorkspace: async () => ({ data: readWorkspaceFromDb(db), storagePath: dbPath, backups: [] }),
      saveWorkspace: async (workspace, options) => {
        if (hold) { hold = false; saveStarted(); await gate; }
        try { return { ok: true, ...saveWorkspaceSafe(db, workspace, options) }; }
        catch (error) { if (error instanceof ProtectedWorkspaceConflictError) return { ok: false, error: error.message, protectedConflicts: error.protectedConflicts }; throw error; }
      },
    };
    const pinia = createPinia(); setActivePinia(pinia); store = usePmBookStore();
    assert.equal(await store.hydrate(false), true);
    store.activeTab.projectId = null;
    const root = browser.document.createElement('div'); browser.document.body.append(root);
    app = vue.createApp(NotesView); app.use(pinia);
    app.provide(vue.ssrContextKey, { modules: new Set() }); app.mount(root);
    const tick = async () => { await new Promise((resolve) => setImmediate(resolve)); await vue.nextTick(); };
    const waitFor = async (predicate, message) => {
      for (let i = 0; i < 500; i++) { await tick(); if (predicate()) return; await new Promise((resolve) => setTimeout(resolve, 10)); }
      assert.fail(message);
    };
    await tick();
    const row = [...root.querySelectorAll('.note-list-item')].find((entry) => entry.textContent.includes('多项目周度'));
    assert.ok(row); row.click(); await tick();
    const deleteButton = () => root.querySelector('[aria-label="删除当前笔记"]');
    assert.ok(deleteButton());
    deleteButton().click(); await tick();
    assert.ok(store.confirmDialog);
    // An already observed body update invalidates the confirmation.
    store.notes.find((entry) => entry.id === 'NOTE-002').contentHtml = '<p>已观察到的正文</p>';
    store.confirmActiveDialog(); await tick();
    assert.ok(store.notes.find((entry) => entry.id === 'NOTE-002'));
    // Start a fresh confirmation, then race a real SQLite writer after confirmation.
    deleteButton().click(); await tick(); store.confirmActiveDialog(); await started;
    const external = openDatabase(dbPath);
    try {
      const base = readWorkspaceFromDb(external), next = structuredClone(base);
      next.notes.find((entry) => entry.id === 'NOTE-002').contentHtml = '<p>提交后并发正文</p>';
      saveWorkspaceSafe(external, next, { baseRevision: base.revision, baseSnapshot: base, expectedWorkspaceUid: base.workspaceUid });
    } finally { external.close(); }
    releaseSave();
    await waitFor(() => store.protectedSaveConflicts.length > 0, '删除冲突未被报告');
    assert.equal(readWorkspaceFromDb(db).notes.find((entry) => entry.id === 'NOTE-002').contentHtml, '<p>提交后并发正文</p>');
    assert.ok(store.protectedSaveConflicts.some((entry) => entry.field === '$delete'));
    store.showProtectedSaveConflicts(); assert.ok(store.confirmDialog); store.closeConfirmDialog();
    assert.ok(store.protectedSaveConflicts.length, '关闭面板后仍有全局冲突入口');
    assert.ok(readWorkspaceFromDb(db).notes.find((entry) => entry.id === 'NOTE-002'));
    store.showProtectedSaveConflicts(); store.confirmActiveDialog();
    await waitFor(() => !readWorkspaceFromDb(db).notes.find((entry) => entry.id === 'NOTE-002'), '重新确认删除后未落盘');
  } finally {
    app?.unmount(); if (store) await store.flushPendingPersistence(); store?.$dispose(); await server?.close(); db?.close();
    await browser.happyDOM.close();
    for (const [key, descriptor] of previous) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor); else delete globalThis[key];
    }
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 });
  }
});
