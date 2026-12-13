'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { openDatabase, readWorkspaceFromDb, saveWorkspaceSafe, writeWorkspaceToDb } = require('../build/dist-electron/db.js');

test('rapid note typing during in-flight persistence does not trigger false external-conflict banner', { timeout: 60000 }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pmbook-note-rapid-'));
  const { Window } = await import('happy-dom');
  const browser = new Window({ url: 'http://localhost/' });
  const globals = ['window', 'document', 'Document', 'ShadowRoot', 'Node', 'Element', 'HTMLElement', 'SVGElement', 'Event', 'DOMParser', 'localStorage', 'getComputedStyle'];
  const previous = new Map(globals.map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const key of globals) {
    Object.defineProperty(globalThis, key, {
      configurable: true,
      writable: true,
      value: key === 'window' ? browser : key === 'getComputedStyle' ? browser.getComputedStyle.bind(browser) : browser[key],
    });
  }
  let db, server, app, store;
  try {
    const vue = await import('vue');
    const { createPinia, setActivePinia } = await import('pinia');
    const { createServer } = await import('vite');
    const { parse, compileScript, compileTemplate } = require('vue/compiler-sfc');
    const typescript = require('typescript');
    server = await createServer({
      configFile: path.resolve('vite.config.ts'),
      cacheDir: path.join(dir, 'vite'),
      server: { middlewareMode: true, hmr: false, ws: false, watch: null },
      appType: 'custom',
      logLevel: 'silent',
    });
    async function loadComponent(file) {
      const descriptor = parse(fs.readFileSync(path.resolve(file), 'utf8')).descriptor;
      const compiled = compileTemplate({
        source: descriptor.template.content,
        filename: file,
        id: file,
        compilerOptions: { mode: 'function', bindingMetadata: compileScript(descriptor, { id: file }).bindings },
      });
      assert.deepEqual(compiled.errors, []);
      const component = (await server.ssrLoadModule(`/${file}`)).default;
      component.render = new Function('Vue', typescript.transpileModule(compiled.code, {
        compilerOptions: { target: typescript.ScriptTarget.ES2022 },
      }).outputText)(vue);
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

    const data = createSeedWorkspace();
    data.workspaceUid = 'rapid-typing-test';
    const dbPath = path.join(dir, 'workspace.db');
    db = openDatabase(dbPath);
    writeWorkspaceToDb(db, data);

    let releaseSave;
    let saveStarted;
    let hold = false;
    let blocked;
    const blockNextSave = () => {
      hold = true;
      const started = new Promise((resolve) => { saveStarted = resolve; });
      const gate = new Promise((resolve) => { releaseSave = resolve; });
      return { started, gate };
    };
    browser.desktop = {
      loadWorkspace: async () => ({ data: readWorkspaceFromDb(db), storagePath: dbPath, backups: [] }),
      saveWorkspace: async (workspace, options) => {
        if (hold) {
          hold = false;
          saveStarted();
          await blocked.gate;
        }
        return { ok: true, ...saveWorkspaceSafe(db, workspace, options) };
      },
    };

    const pinia = createPinia();
    setActivePinia(pinia);
    store = usePmBookStore();
    assert.equal(await store.hydrate(false), true);
    store.activeTab.projectId = null;

    const root = browser.document.createElement('div');
    browser.document.body.append(root);
    app = vue.createApp(NotesView);
    app.use(pinia);
    app.provide(vue.ssrContextKey, { modules: new Set() });
    app.mount(root);

    const tick = async () => { await new Promise((resolve) => setImmediate(resolve)); await vue.nextTick(); };
    const waitFor = async (predicate, message) => {
      for (let i = 0; i < 400; i += 1) {
        await tick();
        if (predicate()) return;
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      assert.fail(message);
    };
    await tick();

    const note = store.notes.find((entry) => entry.id === 'NOTE-002');
    const row = [...root.querySelectorAll('.note-list-item')].find((el) => el.textContent.includes(note.title));
    assert.ok(row);
    row.click();
    await tick();

    const canvas = () => root.querySelector('[contenteditable="true"]');
    assert.ok(canvas());

    // First keystroke triggers async persistence; hold it in-flight while typing more characters.
    blocked = blockNextSave();
    canvas().innerHTML = '<p>连续输入1</p>';
    canvas().dispatchEvent(new browser.Event('input', { bubbles: true }));
    await blocked.started;

    for (const text of ['连续输入12', '连续输入123', '连续输入1234']) {
      canvas().innerHTML = `<p>${text}</p>`;
      canvas().dispatchEvent(new browser.Event('input', { bubbles: true }));
      await tick();
      assert.equal(root.querySelector('.note-conflict-banner'), null, '快速连续输入期间不应误报外部修改');
    }

    releaseSave();
    await waitFor(
      () => readWorkspaceFromDb(db).notes.find((entry) => entry.id === note.id).contentHtml === '<p>连续输入1234</p>',
      '连续输入最终内容未落盘',
    );
    await tick();
    assert.equal(root.querySelector('.note-conflict-banner'), null, '落盘完成后仍不应误报外部修改');
  } finally {
    app?.unmount();
    if (store) await store.flushPendingPersistence();
    store?.$dispose();
    await server?.close();
    db?.close();
    for (const key of globals) {
      const desc = previous.get(key);
      if (desc) Object.defineProperty(globalThis, key, desc);
      else delete globalThis[key];
    }
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
