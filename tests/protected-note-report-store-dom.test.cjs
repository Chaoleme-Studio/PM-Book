'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { openDatabase, readWorkspaceFromDb, saveWorkspaceSafe, writeWorkspaceToDb, ProtectedWorkspaceConflictError } = require('../build/dist-electron/db.js');

test('note conflicts retain drafts and report conflicts preserve both complete versions', { timeout: 60000 }, async () => {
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
    data.meetings.find((entry) => entry.id === 'MTG-001').relatedProjectIds = ['P-002'];
    const dbPath = path.join(dir, 'workspace.db'); db = openDatabase(dbPath); writeWorkspaceToDb(db, data);
    let releaseSave; let saveStarted; let hold = false;
    const blockNextSave = () => {
      hold = true;
      const started = new Promise((resolve) => { saveStarted = resolve; });
      const gate = new Promise((resolve) => { releaseSave = resolve; });
      return { started, gate };
    };
    let blocked;
    browser.desktop = {
      loadWorkspace: async () => ({ data: readWorkspaceFromDb(db), storagePath: dbPath, backups: [] }),
      saveWorkspace: async (workspace, options) => {
        if (hold) { hold = false; saveStarted(); await blocked.gate; }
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
    const drafts = await server.ssrLoadModule('/src/utils/drafts.ts');
    const canvas = () => root.querySelector('[contenteditable="true"]');
    const findRow = (label) => [...root.querySelectorAll('.note-list-item')].find((entry) => entry.textContent.includes(label));
    const note = store.notes.find((entry) => entry.id === 'NOTE-002');
    findRow(note.title).click(); await tick();
    blocked = blockNextSave();
    canvas().innerHTML = '<p>本地短笔记</p>';
    canvas().dispatchEvent(new browser.Event('input', { bubbles: true }));
    await blocked.started;
    const external = openDatabase(dbPath);
    try {
      const base = readWorkspaceFromDb(external), next = structuredClone(base);
      next.notes.find((entry) => entry.id === note.id).contentHtml = '<p>外部正文</p>';
      next.notes.find((entry) => entry.id === note.id).title = '外部笔记标题';
      saveWorkspaceSafe(external, next, { baseRevision: base.revision, baseSnapshot: base, expectedWorkspaceUid: base.workspaceUid });
    } finally { external.close(); }
    releaseSave();
    await waitFor(() => store.protectedSaveConflicts.some((entry) => entry.collection === 'notes'), '笔记冲突未阻断');
    assert.equal(readWorkspaceFromDb(db).notes.find((entry) => entry.id === note.id).contentHtml, '<p>外部正文</p>');
    assert.equal(drafts.loadFormDraft(`note-content:${note.id}`).text, '<p>本地短笔记</p>');
    store.showProtectedSaveConflicts(); store.confirmActiveDialog();
    await waitFor(() => readWorkspaceFromDb(db).notes.find((entry) => entry.id === note.id).contentHtml === '<p>本地短笔记</p>', '笔记确认后未保存');
    assert.equal(readWorkspaceFromDb(db).notes.find((entry) => entry.id === note.id).title, '外部笔记标题');
    await waitFor(() => drafts.loadFormDraft(`note-content:${note.id}`) === null, '已落库正文的旧草稿应清理');
    await waitFor(() => !store.protectedSaveConflicts.length, '笔记冲突状态未清除');
    assert.equal(await store.flushPendingPersistence(), true);
    app.unmount();
    const savedEntry = { date: '2026-12-09', personId: 'U-ME', projectId: 'P-001', itemId: 'WI-001', hours: 2.25, note: '工作来源' };
    const refs = { projectIds: ['P-001'], personIds: ['U-ME'], itemIds: ['WI-001'] };
    const report = store.createReport({ title: '正文并发报告', kind: 'weekly', projectId: '', source: {
      period: '来源周报', summary: '原始摘要', markdown: '# 原始快照', entries: [savedEntry], referenceIds: refs, totalHours: 2.25, totalDays: 0.28,
    } });
    assert.equal(await store.flushPendingPersistence(), true);
    app = vue.createApp(NotesView, { reports: true, selectedReportId: report.id }); app.use(pinia);
    app.provide(vue.ssrContextKey, { modules: new Set() }); app.mount(root); await tick();
    findRow('正文并发报告').click(); await tick();
    blocked = blockNextSave();
    canvas().innerHTML = '<p>本地短报告</p>';
    canvas().dispatchEvent(new browser.Event('input', { bubbles: true }));
    await blocked.started;
    const externalReport = openDatabase(dbPath);
    try {
      const base = readWorkspaceFromDb(externalReport), next = structuredClone(base);
      next.reportSnapshots.find((entry) => entry.id === report.id).reportContentHtml = '<p>外部报告正文</p>';
      next.reportSnapshots.find((entry) => entry.id === report.id).reportTitle = '外部报告标题';
      saveWorkspaceSafe(externalReport, next, { baseRevision: base.revision, baseSnapshot: base, expectedWorkspaceUid: base.workspaceUid });
    } finally { externalReport.close(); }
    releaseSave();
    await waitFor(() => readWorkspaceFromDb(db).reportSnapshots.find((entry) => entry.id === report.id).reportContentHtml === '<p>本地短报告</p>', '报告本地正文未保存');
    const savedReports = readWorkspaceFromDb(db).reportSnapshots;
    const savedReport = savedReports.find((entry) => entry.id === report.id);
    const externalCopy = savedReports.find((entry) => entry.reportTitle?.includes('外部修改冲突副本'));
    assert.equal(savedReport.reportTitle, '外部报告标题');
    assert.ok(externalCopy, '外部报告须保留为完整冲突副本');
    assert.equal(externalCopy.reportContentHtml, '<p>外部报告正文</p>');
    assert.deepEqual(externalCopy.entries, [savedEntry]);
    assert.deepEqual(externalCopy.referenceIds, refs);
    assert.equal(externalCopy.summary, '原始摘要');
    assert.deepEqual(savedReport.entries, [savedEntry]);
    assert.deepEqual(savedReport.referenceIds, refs);
    assert.equal(store.protectedSaveConflicts.some((entry) => entry.collection === 'reportSnapshots'), false);
    await waitFor(() => drafts.loadFormDraft(`report-content:${report.id}`) === null, '已落库报告的旧草稿应清理');
  } finally {
    app?.unmount(); if (store) await store.flushPendingPersistence(); store?.$dispose(); await server?.close(); db?.close();
    await browser.happyDOM.close();
    for (const [key, descriptor] of previous) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor); else delete globalThis[key];
    }
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 });
  }
});
