'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { openDatabase, readWorkspaceFromDb, saveWorkspaceSafe, writeWorkspaceToDb } = require('../build/dist-electron/db.js');
const { saveNoteMedia, resolveNoteMedia, copyNoteMedia, relocateNoteMedia } = require('../build/dist-electron/noteMedia.js');

test('large report edits preserve mentions and inline images across a record switch', { timeout: 60000 }, async () => {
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
    const firstRoot = path.join(dir, 'project-one'), secondRoot = path.join(dir, 'project-two'), home = path.join(dir, 'home');
    for (const rootPath of [firstRoot, secondRoot, home]) fs.mkdirSync(rootPath);
    const [firstProject, secondProject] = data.projects;
    firstProject.rootPath = firstRoot; secondProject.rootPath = secondRoot;
    const dbPath = path.join(dir, 'workspace.db'); db = openDatabase(dbPath); writeWorkspaceToDb(db, data);
    browser.desktop = {
      loadWorkspace: async () => ({ data: readWorkspaceFromDb(db), storagePath: dbPath, backups: [] }),
      saveWorkspace: async (workspace, options) => ({ ok: true, ...saveWorkspaceSafe(db, workspace, options) }),
      copyNoteMedia: async (request) => copyNoteMedia(db, home, request),
      relocateNoteMedia: async (request) => relocateNoteMedia(db, home, request),
    };
    const pinia = createPinia(); setActivePinia(pinia); store = usePmBookStore();
    assert.equal(await store.hydrate(false), true);
    store.activeTab.projectId = null;
    const root = browser.document.createElement('div'); browser.document.body.append(root);
    const report = store.createReport({ title: '长报告测试', kind: 'weekly', projectId: '' });
    const other = store.createReport({ title: '另一篇报告', kind: 'monthly', projectId: '' });
    assert.equal(await store.flushPendingPersistence(), true);
    const version = readWorkspaceFromDb(db);
    const image = saveNoteMedia(db, home, { workspaceUid: version.workspaceUid, expectedRevision: version.revision,
      kind: 'report', ownerId: report.id, projectId: '', fileName: '示意.png', bytes: Buffer.from([1, 2, 3]) });
    app = vue.createApp(NotesView, { reports: true, selectedReportId: report.id }); app.use(pinia);
    app.provide(vue.ssrContextKey, { modules: new Set() }); app.mount(root);
    const tick = async () => { await new Promise((resolve) => setImmediate(resolve)); await vue.nextTick(); };
    const waitFor = async (predicate, message) => {
      for (let i = 0; i < 500; i++) { await tick(); if (predicate()) return; await new Promise((resolve) => setTimeout(resolve, 10)); }
      assert.fail(message);
    };
    await tick();
    const row = [...root.querySelectorAll('.note-list-item')].find((entry) => entry.textContent.includes('长报告测试'));
    assert.ok(row); row.click(); await tick();
    const canvas = () => root.querySelector('[contenteditable="true"]');
    assert.ok(canvas());
    const parser = browser.DOMParser.prototype;
    const oldParse = parser.parseFromString;
    let parseCount = 0;
    parser.parseFromString = function (...args) { parseCount++; return oldParse.apply(this, args); };
    const text = '报'.repeat(50000);
    for (let i = 1; i <= 30; i++) {
      canvas().innerHTML = `<p>${text}${'字'.repeat(i)}</p><p><span class="pm-mention" data-person-id="U-01">@李薇</span><img src="${image.src}" alt="示意" /></p>`;
      canvas().dispatchEvent(new browser.Event('input', { bubbles: true }));
    }
    assert.ok(parseCount <= 5, `报告输入不应逐字全量解析，实际 ${parseCount} 次`);
    const otherRow = [...root.querySelectorAll('.note-list-item')].find((entry) => entry.textContent.includes('另一篇报告'));
    assert.ok(otherRow); otherRow.click(); await tick();
    await waitFor(() => readWorkspaceFromDb(db).reportSnapshots.find((entry) => entry.id === report.id).reportContentHtml?.includes(`${text}${'字'.repeat(30)}`), '切换后报告未保存');
    const saved = readWorkspaceFromDb(db).reportSnapshots.find((entry) => entry.id === report.id).reportContentHtml;
    assert.match(saved, /data-person-id="U-01"/);
    assert.ok(saved.includes(image.src));
    assert.doesNotMatch(saved, /data:image/);
    assert.deepEqual(fs.readFileSync(resolveNoteMedia(db, home, new URL(image.src))), Buffer.from([1, 2, 3]));
    assert.equal(readWorkspaceFromDb(db).reportSnapshots.find((entry) => entry.id === other.id).reportContentHtml || '', '');
    parser.parseFromString = oldParse;

    // A copied report adopts the source asset when assigned to another project.
    const copied = store.createReport({ title: '跨项目报告副本', kind: 'weekly', projectId: firstProject.id, contentHtml: saved });
    assert.ok(copied); assert.equal(await store.flushPendingPersistence(), true);
    await tick();
    const copyRow = [...root.querySelectorAll('.note-list-item')].find((entry) => entry.textContent.includes('跨项目报告副本'));
    assert.ok(copyRow); copyRow.click(); await tick();
    const projectSelect = root.querySelector('select[aria-label="报告归属项目"]');
    assert.ok(projectSelect); projectSelect.value = secondProject.id;
    projectSelect.dispatchEvent(new browser.Event('change', { bubbles: true }));
    await waitFor(() => {
      const current = readWorkspaceFromDb(db).reportSnapshots.find((entry) => entry.id === copied.id);
      const match = /pmbook-media:\/\/asset\/[a-f0-9-]+/i.exec(current?.reportContentHtml || '');
      if (!match || match[0] === image.src || current.reportProjectId !== secondProject.id) return false;
      const file = resolveNoteMedia(db, home, new URL(match[0]));
      return Boolean(file && file.startsWith(fs.realpathSync(secondRoot) + path.sep));
    }, '报告副本切换项目后应复制图片到新项目');
    const original = readWorkspaceFromDb(db).reportSnapshots.find((entry) => entry.id === report.id).reportContentHtml;
    assert.ok(original.includes(image.src));
    assert.deepEqual(fs.readFileSync(resolveNoteMedia(db, home, new URL(image.src))), Buffer.from([1, 2, 3]));
  } finally {
    app?.unmount(); if (store) await store.flushPendingPersistence(); store?.$dispose(); await server?.close(); db?.close();
    await browser.happyDOM.close();
    for (const [key, descriptor] of previous) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor); else delete globalThis[key];
    }
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 });
  }
});
