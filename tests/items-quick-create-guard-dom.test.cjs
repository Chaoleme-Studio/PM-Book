const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { openDatabase, readWorkspaceFromDb, writeWorkspaceToDb, saveWorkspaceSafe } = require('../build/dist-electron/db.js');

test('quick creation preserves project drafts and retries safely across SQLite failures and ID remaps', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pmbook-items-drafts-'));
  const dbPath = path.join(dir, 'test.db');
  const db = openDatabase(dbPath);
  const other = openDatabase(dbPath);
  const { Window } = await import('happy-dom');
  const browser = new Window({ url: 'http://localhost/' });
  const globals = ['window', 'document', 'Document', 'ShadowRoot', 'Node', 'Element', 'HTMLElement', 'SVGElement', 'Event', 'localStorage', 'getComputedStyle'];
  const previous = new Map(globals.map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const key of globals) Object.defineProperty(globalThis, key, { configurable: true, writable: true, value: key === 'window' ? browser : browser[key] });
  let server, app, store, releaseSave, enteredSave;
  let failSave = false, blockNext = false;
  browser.desktop = {
    loadWorkspace: async () => ({ data: readWorkspaceFromDb(db), storagePath: dbPath, sampleMode: false, backups: [] }),
    saveWorkspace: async (data, options) => {
      if (blockNext) {
        blockNext = false;
        enteredSave?.();
        await new Promise((resolve) => { releaseSave = resolve; });
      }
      return failSave ? { ok: false, error: '模拟保存失败' } : { ok: true, ...saveWorkspaceSafe(db, data, options) };
    },
    onExternalWorkspaceChange: () => () => {},
  };
  const waitUntil = async (predicate, reason) => {
    for (let i = 0; i < 200 && !predicate(); i += 1) await new Promise((resolve) => setTimeout(resolve, 10));
    assert.ok(predicate(), `${reason}; saveError=${store?.saveError ?? ''}`);
  };
  try {
    const { parse, compileScript, compileTemplate } = require('vue/compiler-sfc');
    const ts = require('typescript');
    const vue = await import('vue');
    const { createPinia, setActivePinia } = await import('pinia');
    const { createServer } = await import('vite');
    server = await createServer({ configFile: path.resolve('vite.config.ts'), cacheDir: path.join(dir, 'vite'), server: { middlewareMode: true, hmr: false, ws: false }, appType: 'custom', logLevel: 'silent' });
    const loadComponent = async (file) => {
      const descriptor = parse(fs.readFileSync(path.resolve(file), 'utf8')).descriptor;
      const bindings = compileScript(descriptor, { id: file }).bindings;
      const compiled = compileTemplate({ source: descriptor.template.content, filename: file, id: file, compilerOptions: { mode: 'function', bindingMetadata: bindings } });
      assert.deepEqual(compiled.errors, []);
      const component = (await server.ssrLoadModule(`/${file}`)).default;
      component.render = new Function('Vue', ts.transpileModule(compiled.code, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText)(vue);
      return component;
    };
    for (const file of ['src/components/MentionEditor.vue', 'src/components/MentionText.vue', 'src/components/RecurringOccurrenceInput.vue', 'src/components/RecurringTaskModal.vue']) await loadComponent(file);
    const view = await loadComponent('src/views/ItemsView.vue');
    const { createSeedWorkspace } = await server.ssrLoadModule('/src/data/seed.ts');
    const { usePmBookStore } = await server.ssrLoadModule('/src/stores/pmbook.ts');
    const drafts = await server.ssrLoadModule('/src/utils/drafts.ts');
    const bookUtils = await server.ssrLoadModule('/src/utils/quickCreateDraftBook.ts');
    const initial = createSeedWorkspace(); initial.workspaceUid = 'ws-items-test'; writeWorkspaceToDb(db, initial);
    const pinia = createPinia(); setActivePinia(pinia); store = usePmBookStore();
    assert.equal(await store.hydrate(), true);
    const [a, b] = store.projects.map((project) => project.id);
    const target = browser.document.createElement('div'); browser.document.body.append(target);
    const mount = async () => { app = vue.createApp(view); app.use(pinia); app.provide(vue.ssrContextKey, { modules: new Set() }); app.mount(target); await vue.nextTick(); };
    const input = async (selector, value) => { const el = target.querySelector(selector); assert.ok(el, selector); el.value = value; el.dispatchEvent(new browser.Event('input', { bubbles: true })); await vue.nextTick(); };
    const choose = async (selector, value) => { const el = target.querySelector(selector); assert.ok(el, selector); el.value = value; el.dispatchEvent(new browser.Event('change', { bubbles: true })); await vue.nextTick(); };
    const title = () => target.querySelector('textarea.inline-add-input').value;
    const create = () => [...target.querySelectorAll('button')].find((button) => button.textContent.trim() === '创建').click();
    store.navigate('items', a); await mount();
    const existingItem = store.workItems.find((item) => item.projectId === a);
    assert.doesNotMatch(target.textContent, /历史 @待办/);
    assert.ok(target.textContent.includes(existingItem.title), '普通需求与任务仍然显示');
    await input('textarea.inline-add-input', '项目 A 的草稿');
    store.navigate('items', b); await vue.nextTick(); assert.equal(title(), '');
    await input('textarea.inline-add-input', '项目 B 的草稿');
    store.navigate('items', a); await vue.nextTick(); assert.equal(title(), '项目 A 的草稿');
    failSave = true; create();
    await waitUntil(() => store.saveError, 'save failure should be visible');
    assert.equal(title(), '项目 A 的草稿');
    assert.equal(store.workItems.filter((item) => item.title === '项目 A 的草稿').length, 1);
    app.unmount(); app = null; await mount(); assert.equal(title(), '项目 A 的草稿');
    failSave = false; create();
    await waitUntil(() => title() === '', 'retry should clear only after save');
    assert.equal(readWorkspaceFromDb(db).workItems.filter((item) => item.title === '项目 A 的草稿' && item.projectId === a).length, 1);
    store.navigate('items', b); await vue.nextTick(); assert.equal(title(), '项目 B 的草稿');
    create(); await waitUntil(() => title() === '', 'project B should save');
    assert.equal(readWorkspaceFromDb(db).workItems.filter((item) => item.title === '项目 B 的草稿' && item.projectId === b).length, 1);

    await input('textarea.inline-add-input', '保存中的旧标题');
    blockNext = true; const entered = new Promise((resolve) => { enteredSave = resolve; }); create(); await entered;
    await input('textarea.inline-add-input', '保存期间的新标题'); releaseSave();
    await waitUntil(() => !target.textContent.includes('保存中…'), 'save should finish');
    assert.equal(title(), '保存期间的新标题');
    create(); await waitUntil(() => title() === '', 'new edit should be independently saved');
    assert.equal(readWorkspaceFromDb(db).workItems.filter((item) => item.title === '保存中的旧标题').length, 1);
    assert.equal(readWorkspaceFromDb(db).workItems.filter((item) => item.title === '保存期间的新标题').length, 1);

    // Keep this new project pending so the later save can race a separate
    // writer. createProject now waits for successful persistence normally.
    failSave = true;
    const project = await store.createProject({ name: '本地并发项目', skipInitialScan: true });
    const originalProjectId = project.id;
    failSave = false;
    const stopThrowingListener = store.onQuickCreateIdRemap(() => { throw new Error('模拟界面监听器异常'); });
    store.navigate('items', project.id); await vue.nextTick();
    await choose('[aria-label="新建工作类型"]', '会议');
    await input('textarea.inline-add-input', '并发创建的会议');
    blockNext = true; const enteredMerge = new Promise((resolve) => { enteredSave = resolve; }); create(); await enteredMerge;
    const book = drafts.loadFormDraft(bookUtils.QUICK_CREATE_BOOK_KEY);
    const nextProject = `P-${String(Number(project.id.slice(2)) + 1).padStart(3, '0')}`;
    const existing = structuredClone(book[project.id][0]);
    existing.id = 'existing-other-draft'; existing.form.title = '目标项目原有草稿'; existing.form.contextProjectId = nextProject;
    delete existing.pending;
    book[nextProject] = [existing]; drafts.saveFormDraft(bookUtils.QUICK_CREATE_BOOK_KEY, book);
    const base = readWorkspaceFromDb(other);
    const external = structuredClone(base);
    external.projects.unshift({ ...JSON.parse(JSON.stringify(project)), name: '外部并发项目' });
    saveWorkspaceSafe(other, external, { baseRevision: base.revision, baseSnapshot: base, expectedWorkspaceUid: base.workspaceUid });
    app.unmount(); app = null; releaseSave();
    await waitUntil(() => store.projects.some((p) => p.name === '本地并发项目' && p.id !== originalProjectId), 'project ID must be remapped');
    assert.equal(await store.flushPendingPersistence(), true);
    stopThrowingListener();
    const localProject = store.projects.find((p) => p.name === '本地并发项目');
    const movedBook = drafts.loadFormDraft(bookUtils.QUICK_CREATE_BOOK_KEY);
    assert.equal(localProject.id, nextProject);
    assert.equal(movedBook[originalProjectId], undefined);
    assert.equal(movedBook[nextProject].length, 2, 'target draft must not be overwritten');
    const moved = movedBook[nextProject].find((entry) => entry.form.title === '并发创建的会议');
    assert.equal(moved.form.contextProjectId, nextProject);
    assert.equal(moved.form.meetingProjectId, nextProject);
    assert.equal(moved.pending.submitted.meetingProjectId, nextProject);
    await mount();
    await choose('[aria-label="选择未提交草稿"]', existing.id); assert.equal(title(), '目标项目原有草稿');
    await choose('[aria-label="选择未提交草稿"]', moved.id); assert.equal(title(), '并发创建的会议');
    create(); await waitUntil(() => title() === '', 'persisted pending meeting should clear on retry');
    assert.equal(readWorkspaceFromDb(db).meetings.filter((meeting) => meeting.title === '并发创建的会议' && meeting.projectId === nextProject).length, 1);

    const currentNamespace = drafts.getActiveDraftNamespace();
    drafts.setActiveDraftNamespace('sample:another-workspace');
    assert.equal(drafts.loadFormDraft(bookUtils.QUICK_CREATE_BOOK_KEY), null, 'draft book is workspace scoped');
    drafts.setActiveDraftNamespace(currentNamespace);
    const mapped = bookUtils.remapQuickCreateDraftBook({ A: [{ id: 'x', form: { contextProjectId: 'A', meetingProjectId: 'A', moduleId: 'MOD-1', ownerId: 'U-1' }, pending: { submitted: { contextProjectId: 'A', meetingProjectId: 'A', moduleId: 'MOD-1', ownerId: 'U-1' } } }] }, { contractModules: { 'MOD-1': 'MOD-2' }, people: { 'U-1': 'U-2' } });
    assert.equal(mapped.A[0].form.moduleId, 'MOD-2'); assert.equal(mapped.A[0].form.ownerId, 'U-2');
    assert.equal(mapped.A[0].pending.submitted.moduleId, 'MOD-2'); assert.equal(mapped.A[0].pending.submitted.ownerId, 'U-2');

    app.unmount(); app = null;
    const malformedBook = { damaged: [null] };
    drafts.saveFormDraft(bookUtils.QUICK_CREATE_BOOK_KEY, malformedBook);
    failSave = true;
    const nextLocal = await store.createProject({ name: '损坏草稿时的本地项目', skipInitialScan: true });
    const nextOriginalId = nextLocal.id;
    failSave = false;
    const nextBase = readWorkspaceFromDb(other);
    const nextExternal = structuredClone(nextBase);
    nextExternal.projects.unshift({ ...JSON.parse(JSON.stringify(nextLocal)), name: '损坏草稿时的并发项目' });
    saveWorkspaceSafe(other, nextExternal, { baseRevision: nextBase.revision, baseSnapshot: nextBase, expectedWorkspaceUid: nextBase.workspaceUid });
    assert.equal(await store.flushPendingPersistence(), true, 'a bad draft must not turn a committed SQLite save into a failure');
    assert.deepEqual(drafts.loadFormDraft(bookUtils.QUICK_CREATE_BOOK_KEY), malformedBook, 'malformed draft must be preserved');
    assert.ok(readWorkspaceFromDb(db).projects.some((p) => p.name === '损坏草稿时的本地项目' && p.id !== nextOriginalId));
  } finally {
    if (releaseSave) releaseSave();
    app?.unmount(); if (store) await store.flushPendingPersistence();
    if (server) await server.close(); await browser.happyDOM.close();
    db.close(); other.close();
    for (const [key, descriptor] of previous) { if (descriptor) Object.defineProperty(globalThis, key, descriptor); else delete globalThis[key]; }
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});
