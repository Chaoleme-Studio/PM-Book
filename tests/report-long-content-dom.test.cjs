'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { openDatabase, readWorkspaceFromDb, saveWorkspaceSafe, writeWorkspaceToDb } = require('../build/dist-electron/db.js');

test('large note input coalesces parsing, survives switching and retries a failed save', { timeout: 60000 }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pmbook-meeting-report-'));
  const { Window } = await import('happy-dom');
  const browser = new Window({ url: 'http://localhost/' });
  const globals = ['window', 'document', 'Document', 'ShadowRoot', 'Node', 'Element', 'HTMLElement', 'SVGElement', 'Event', 'DOMParser', 'localStorage', 'getComputedStyle'];
  const previous = new Map(globals.map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const key of globals) Object.defineProperty(globalThis, key, { configurable: true, writable: true,
    value: key === 'window' ? browser : key === 'getComputedStyle' ? browser.getComputedStyle.bind(browser) : browser[key] });
  let db, sampleDb, server, app, store;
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
    const samplePath = path.join(dir, 'sample.db'); sampleDb = openDatabase(samplePath);
    const sampleData = createSeedWorkspace(); sampleData.workspaceUid = 'sample-workspace-uid';
    sampleData.notes.find((note) => note.id === 'NOTE-001').contentHtml = '<p>示例库同编号笔记</p>';
    writeWorkspaceToDb(sampleDb, sampleData);
    browser.desktop = {
      loadWorkspace: async ({ sampleMode } = {}) => ({ data: readWorkspaceFromDb(sampleMode ? sampleDb : db), storagePath: sampleMode ? samplePath : dbPath, backups: [] }),
      saveWorkspace: async (workspace, options) => ({ ok: true, ...saveWorkspaceSafe(options?.sampleMode ? sampleDb : db, workspace, options) }),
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
    const row = [...root.querySelectorAll('.note-list-item')].find((entry) => entry.textContent.includes(store.notes.find((note) => note.id === 'NOTE-001').title));
    assert.ok(row); row.click(); await tick();
    const canvas = () => root.querySelector('[contenteditable="true"]');
    assert.ok(canvas());
    const parser = browser.DOMParser.prototype;
    const oldParse = parser.parseFromString;
    let parseCount = 0;
    parser.parseFromString = function (...args) { parseCount++; return oldParse.apply(this, args); };
    const text = '长文'.repeat(25000);
    for (let i = 1; i <= 30; i++) {
      canvas().textContent = `${text}${'字'.repeat(i)}`;
      canvas().dispatchEvent(new browser.Event('input', { bubbles: true }));
    }
    assert.ok(parseCount <= 5, `连续输入不应逐次解析 5 万字，实际 ${parseCount} 次`);
    const expected = `${text}${'字'.repeat(30)}`;
    const second = [...root.querySelectorAll('.note-list-item')].find((entry) => entry.textContent.includes(store.notes.find((note) => note.id === 'NOTE-002').title));
    second.click(); await tick();
    await waitFor(() => readWorkspaceFromDb(db).notes.find((entry) => entry.id === 'NOTE-001').contentHtml.includes(expected), '切换后长文本未保存');
    const firstAgain = [...root.querySelectorAll('.note-list-item')].find((entry) => entry.textContent.includes(store.notes.find((note) => note.id === 'NOTE-001').title));
    firstAgain.click(); await tick();
    assert.equal(canvas().textContent, expected);

    // A failed persistence keeps the large draft; a later blur retries it.
    const originalSave = browser.desktop.saveWorkspace;
    let attempts = 0;
    browser.desktop.saveWorkspace = async () => { attempts++; return { ok: false, error: '模拟磁盘失败' }; };
    const failedText = `${expected}失败后可重试`;
    canvas().textContent = failedText;
    canvas().dispatchEvent(new browser.Event('input', { bubbles: true }));
    canvas().dispatchEvent(new browser.Event('blur', { bubbles: true }));
    await waitFor(() => attempts > 0 && store.saveError, '未观察到保存失败');
    const drafts = await server.ssrLoadModule('/src/utils/drafts.ts');
    assert.ok(drafts.loadFormDraft('note-content:NOTE-001').text.includes(failedText));
    assert.equal(readWorkspaceFromDb(db).notes.find((entry) => entry.id === 'NOTE-001').contentHtml.includes(failedText), false);
    browser.desktop.saveWorkspace = originalSave;
    canvas().dispatchEvent(new browser.Event('blur', { bubbles: true }));
    await waitFor(() => readWorkspaceFromDb(db).notes.find((entry) => entry.id === 'NOTE-001').contentHtml.includes(failedText), '恢复后重试未保存');
    await tick();
    const unsavedBeforeSwitch = `${failedText}切库前的草稿`;
    canvas().textContent = unsavedBeforeSwitch;
    canvas().dispatchEvent(new browser.Event('input', { bubbles: true }));
    await store.enterSampleWorkspace(); await tick();
    assert.equal(store.isSampleMode, true);
    const sampleRow = [...root.querySelectorAll('.note-list-item')].find((entry) => entry.textContent.includes(store.notes.find((note) => note.id === 'NOTE-001').title));
    sampleRow.click(); await tick();
    assert.equal(canvas().textContent, '示例库同编号笔记', '同 ID 示例库不能沿用正式库输入');
    assert.equal(readWorkspaceFromDb(sampleDb).notes.find((entry) => entry.id === 'NOTE-001').contentHtml, '<p>示例库同编号笔记</p>');
    await store.exitSampleWorkspace(); await tick();
    const originalRow = [...root.querySelectorAll('.note-list-item')].find((entry) => entry.textContent.includes(store.notes.find((note) => note.id === 'NOTE-001').title));
    originalRow.click(); await tick();
    assert.equal(canvas().textContent, unsavedBeforeSwitch, '返回正式库应恢复切换前的长文本草稿');
    canvas().dispatchEvent(new browser.Event('blur', { bubbles: true }));
    await waitFor(() => readWorkspaceFromDb(db).notes.find((entry) => entry.id === 'NOTE-001').contentHtml.includes(unsavedBeforeSwitch), '返回后草稿未能保存');
    parser.parseFromString = oldParse;
  } finally {
    app?.unmount(); if (store) await store.flushPendingPersistence(); store?.$dispose(); await server?.close(); db?.close(); sampleDb?.close();
    await browser.happyDOM.close();
    for (const [key, descriptor] of previous) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor); else delete globalThis[key];
    }
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 });
  }
});
