'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { openDatabase, readWorkspaceFromDb, saveWorkspaceSafe, writeWorkspaceToDb, ProtectedWorkspaceConflictError } = require('../build/dist-electron/db.js');

test('late meeting-minute conflict survives editor closure and requires explicit retry', { timeout: 60000 }, async () => {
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
    app = vue.createApp(NotesView, { reports: true }); app.use(pinia);
    app.provide(vue.ssrContextKey, { modules: new Set() }); app.mount(root);
    const tick = async () => { await new Promise((resolve) => setImmediate(resolve)); await vue.nextTick(); };
    const waitFor = async (predicate, message) => {
      for (let i = 0; i < 500; i++) { await tick(); if (predicate()) return; await new Promise((resolve) => setTimeout(resolve, 10)); }
      assert.fail(message);
    };
    const button = (label) => [...root.querySelectorAll('button')].find((entry) => entry.textContent.trim() === label);
    await tick();
    const selectMeeting = async () => {
      const kind = root.querySelector('[aria-label="按类型筛选报告"]');
      kind.value = 'meeting'; kind.dispatchEvent(new browser.Event('change', { bubbles: true })); await tick();
      const meeting = store.meetings.find((entry) => entry.id === 'MTG-001');
      const row = [...root.querySelectorAll('.note-list-item')].find((entry) => entry.textContent.includes(meeting.title));
      assert.ok(row); row.click(); await tick();
    };
    await selectMeeting();
    const input = () => root.querySelector('[aria-label="会议纪要正文"]');
    input().value = '第一次提交的纪要'; input().dispatchEvent(new browser.Event('input', { bubbles: true })); await tick();
    button('保存纪要').click(); await started;
    input().value = '保存期间继续输入的纪要'; input().dispatchEvent(new browser.Event('input', { bubbles: true })); await tick();
    app.unmount();
    const cli = spawnSync(process.execPath, [path.resolve('scripts/pmbook-cli.mjs'), 'meetings', 'update', '--id', 'MTG-001', '--note', '其他来源纪要', '--data', dbPath, '--json'], {
      cwd: process.cwd(), encoding: 'utf8', timeout: 30000,
      env: { ...process.env, HOME: dir, USERPROFILE: dir, APPDATA: path.join(dir, 'appdata'), XDG_CONFIG_HOME: path.join(dir, 'config'), XDG_DATA_HOME: path.join(dir, 'data'), TMPDIR: dir, PMBOOK_HOME: '', PMBOOK_DATA: '', PMBOOK_DB: '' },
    });
    assert.equal(cli.status, 0, cli.stderr);
    const external = openDatabase(dbPath);
    try {
      const base = readWorkspaceFromDb(external), next = structuredClone(base);
      next.meetings.find((entry) => entry.id === 'MTG-001').location = '其他来源地点';
      saveWorkspaceSafe(external, next, { baseRevision: base.revision, baseSnapshot: base, expectedWorkspaceUid: base.workspaceUid });
    } finally { external.close(); }
    releaseSave();
    await waitFor(() => store.protectedSaveConflicts.length > 0, '未报告迟到的纪要冲突');
    assert.deepEqual(readWorkspaceFromDb(db).meetings.find((entry) => entry.id === 'MTG-001').notesHtml, ['其他来源纪要']);
    const drafts = await server.ssrLoadModule('/src/utils/drafts.ts');
    assert.equal(drafts.loadFormDraft('meeting-notes:MTG-001').text, '保存期间继续输入的纪要');
    // The conflict is stored in the workspace, not the disposed editor.
    app = vue.createApp(NotesView, { reports: true }); app.use(pinia);
    app.provide(vue.ssrContextKey, { modules: new Set() }); app.mount(root); await tick(); await selectMeeting();
    assert.equal(input().value, '保存期间继续输入的纪要');
    store.showProtectedSaveConflicts(); assert.ok(store.confirmDialog); store.closeConfirmDialog();
    assert.ok(store.protectedSaveConflicts.length);
    store.showProtectedSaveConflicts(); store.confirmActiveDialog();
    await waitFor(() => readWorkspaceFromDb(db).meetings.find((entry) => entry.id === 'MTG-001').notesHtml.join('\n') === '第一次提交的纪要', '确认后未保存已提交版本');
    assert.equal(readWorkspaceFromDb(db).meetings.find((entry) => entry.id === 'MTG-001').location, '其他来源地点');
    assert.equal(input().value, '保存期间继续输入的纪要');
    assert.equal(drafts.loadFormDraft('meeting-notes:MTG-001').text, '保存期间继续输入的纪要');
  } finally {
    app?.unmount(); if (store) await store.flushPendingPersistence(); store?.$dispose(); await server?.close(); db?.close();
    await browser.happyDOM.close();
    for (const [key, descriptor] of previous) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor); else delete globalThis[key];
    }
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 });
  }
});
