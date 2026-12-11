const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { openDatabase, readWorkspaceFromDb, writeWorkspaceToDb, saveWorkspaceSafe } = require('../build/dist-electron/db.js');

test('ItemsView remembers quick-create preferences per project and ContractsView defaults to modules tab', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pmbook-sticky-quick-create-'));
  const dbPath = path.join(dir, 'test.db');
  const db = openDatabase(dbPath);
  const { Window } = await import('happy-dom');
  const browser = new Window({ url: 'http://localhost/' });
  const globals = ['window', 'document', 'Document', 'ShadowRoot', 'Node', 'Element', 'HTMLElement', 'SVGElement', 'Event', 'localStorage', 'getComputedStyle'];
  const previous = new Map(globals.map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const key of globals) {
    const value = key === 'window' ? browser : key === 'getComputedStyle' ? browser.getComputedStyle.bind(browser) : browser[key];
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  }
  let server;
  let app;
  let store;
  browser.desktop = {
    loadWorkspace: async () => ({ data: readWorkspaceFromDb(db), storagePath: dbPath, sampleMode: false, backups: [] }),
    saveWorkspace: async (data, options) => ({ ok: true, ...saveWorkspaceSafe(db, data, options) }),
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
    for (const file of ['src/components/MentionEditor.vue', 'src/components/MentionText.vue', 'src/components/RecurringOccurrenceInput.vue', 'src/components/RecurringTaskModal.vue', 'src/features/contracts/ContractAttachmentsPanel.vue', 'src/features/contracts/ContractClausesPanel.vue', 'src/features/contracts/ContractInstallmentsPanel.vue', 'src/features/contracts/ContractModulesTreePanel.vue']) {
      await loadComponent(file);
    }
    const ItemsView = await loadComponent('src/views/ItemsView.vue');
    const ContractsView = await loadComponent('src/views/ContractsView.vue');
    const { createSeedWorkspace } = await server.ssrLoadModule('/src/data/seed.ts');
    const { usePmBookStore } = await server.ssrLoadModule('/src/stores/pmbook.ts');
    const drafts = await server.ssrLoadModule('/src/utils/drafts.ts');
    const bookUtils = await server.ssrLoadModule('/src/utils/quickCreateDraftBook.ts');

    const initial = createSeedWorkspace();
    initial.workspaceUid = 'ws-sticky-quick-create';
    writeWorkspaceToDb(db, initial);
    const pinia = createPinia();
    setActivePinia(pinia);
    store = usePmBookStore();
    assert.equal(await store.hydrate(), true);

    const projectWithMods = store.contracts.find((c) => (c.modules ?? []).length > 0)?.projectId;
    assert.ok(projectWithMods, 'seed must have a contract with modules');
    const contractA = store.contracts.find((c) => c.projectId === projectWithMods && (c.modules ?? []).length > 0);
    const modA = contractA.modules.find((m) => m.scope === 'in') ?? contractA.modules[0];
    const otherProject = store.projects.find((p) => p.id !== projectWithMods)?.id;
    assert.ok(otherProject, 'seed must have a second project');
    const otherOwner = store.internalActivePeople.find((p) => p.id !== 'U-ME')?.id ?? 'U-ME';

    const target = browser.document.createElement('div');
    browser.document.body.append(target);
    const mount = async (comp) => {
      app = vue.createApp(comp);
      app.use(pinia);
      app.provide(vue.ssrContextKey, { modules: new Set() });
      app.mount(target);
      await vue.nextTick();
    };
    const input = async (selector, value) => {
      const el = target.querySelector(selector);
      assert.ok(el, selector);
      el.value = value;
      el.dispatchEvent(new browser.Event('input', { bubbles: true }));
      await vue.nextTick();
    };
    const choose = async (selector, value) => {
      const el = target.querySelector(selector);
      assert.ok(el, selector);
      el.value = value;
      el.dispatchEvent(new browser.Event('change', { bubbles: true }));
      await vue.nextTick();
    };
    const val = (selector) => target.querySelector(selector)?.value;
    const createBtn = () => [...target.querySelectorAll('button')].find((b) => b.textContent.trim() === '创建');

    // 1. Initial mount defaults: type === '需求', scope === 'in', moduleId === '', ownerId === 'U-ME'
    store.navigate('items', projectWithMods);
    await mount(ItemsView);
    assert.equal(val('[aria-label="新建工作类型"]'), '需求');
    assert.equal(val('[aria-label="合同内外范围"]'), 'in');
    assert.equal(val('[aria-label="所属合同功能模块"]'), '');
    assert.equal(val('[aria-label="新建事项负责人"]'), 'U-ME');
    assert.equal(drafts.loadFormDraft(bookUtils.QUICK_CREATE_BOOK_KEY), null, 'fresh defaults must not create empty draft');

    // 2. Select module (syncs scope to module.scope), explicitly toggle scope, pick type '任务' & owner,
    //    create Item 1 -> title clears while sticky fields remain preserved for Item 2
    await choose('[aria-label="所属合同功能模块"]', modA.id);
    assert.equal(val('[aria-label="合同内外范围"]'), modA.scope);
    const toggledScope = modA.scope === 'in' ? 'out' : 'in';
    await choose('[aria-label="合同内外范围"]', toggledScope);
    await choose('[aria-label="新建工作类型"]', '任务');
    await choose('[aria-label="新建事项负责人"]', otherOwner);
    assert.equal(drafts.loadFormDraft(bookUtils.QUICK_CREATE_BOOK_KEY), null, 'changing prefs alone must not pollute draft book');

    await input('textarea.inline-add-input', '第一条连续任务');
    createBtn().click();
    await waitUntil(() => val('textarea.inline-add-input') === '', 'Item 1 should finish saving and clear title');
    const created1 = store.workItems.find((w) => w.title === '第一条连续任务');
    assert.ok(created1);
    assert.equal(created1.type, '任务');
    assert.equal(created1.contractModuleId, modA.id);
    assert.equal(created1.contractScope, toggledScope);
    assert.equal(created1.ownerId, otherOwner);

    assert.equal(val('[aria-label="新建工作类型"]'), '任务');
    assert.equal(val('[aria-label="所属合同功能模块"]'), modA.id);
    assert.equal(val('[aria-label="合同内外范围"]'), toggledScope);
    assert.equal(val('[aria-label="新建事项负责人"]'), otherOwner);

    await input('textarea.inline-add-input', '第二条连续任务');
    createBtn().click();
    await waitUntil(() => val('textarea.inline-add-input') === '', 'Item 2 should finish saving and clear title');
    const created2 = store.workItems.find((w) => w.title === '第二条连续任务');
    assert.ok(created2);
    assert.equal(created2.type, '任务');
    assert.equal(created2.contractModuleId, modA.id);
    assert.equal(created2.contractScope, toggledScope);
    assert.equal(created2.ownerId, otherOwner);

    // 3. Switch to Project B (defaults to 需求 + in, or keeps its own prefs) and back to Project A,
    //    then unmount/remount ItemsView to verify persistence
    store.navigate('items', otherProject);
    await vue.nextTick();
    assert.equal(val('[aria-label="新建工作类型"]'), '需求');
    assert.equal(val('[aria-label="合同内外范围"]'), 'in');
    assert.equal(val('[aria-label="所属合同功能模块"]'), '');
    assert.equal(val('[aria-label="新建事项负责人"]'), 'U-ME');

    await choose('[aria-label="新建工作类型"]', '会议');
    assert.equal(val('[aria-label="新建工作类型"]'), '会议');

    store.navigate('items', projectWithMods);
    await vue.nextTick();
    assert.equal(val('[aria-label="新建工作类型"]'), '任务');
    assert.equal(val('[aria-label="所属合同功能模块"]'), modA.id);
    assert.equal(val('[aria-label="合同内外范围"]'), toggledScope);
    assert.equal(val('[aria-label="新建事项负责人"]'), otherOwner);

    app.unmount();
    app = null;
    await mount(ItemsView);
    assert.equal(val('[aria-label="新建工作类型"]'), '任务');
    assert.equal(val('[aria-label="所属合同功能模块"]'), modA.id);
    assert.equal(val('[aria-label="合同内外范围"]'), toggledScope);
    assert.equal(val('[aria-label="新建事项负责人"]'), otherOwner);

    store.navigate('items', otherProject);
    await vue.nextTick();
    assert.equal(val('[aria-label="新建工作类型"]'), '会议');

    // Graceful fallback if remembered moduleId is deleted: moduleId -> '' while keeping scope
    store.navigate('items', projectWithMods);
    await vue.nextTick();
    contractA.modules = contractA.modules.filter((m) => m.id !== modA.id);
    await vue.nextTick();
    assert.equal(val('[aria-label="所属合同功能模块"]'), '');
    assert.equal(val('[aria-label="合同内外范围"]'), toggledScope);

    const mappedPrefs = bookUtils.remapQuickCreatePrefsBook(
      { P1: { type: '任务', moduleId: 'MOD-1', scope: 'out', ownerId: 'U-1' }, __ALL__: { type: '需求', moduleId: '', scope: 'in', ownerId: 'U-ME' } },
      { projects: { P1: 'P2' }, contractModules: { 'MOD-1': 'MOD-2' }, people: { 'U-1': 'U-2' } },
    );
    assert.deepEqual(mappedPrefs.P2, { type: '任务', moduleId: 'MOD-2', scope: 'out', ownerId: 'U-2' });
    assert.deepEqual(mappedPrefs.__ALL__, { type: '需求', moduleId: '', scope: 'in', ownerId: 'U-ME' });

    // 4. ContractsView defaults to 'modules' tab active while clicking '全部视图' reveals all sections
    app.unmount();
    app = null;
    store.navigate('contracts', projectWithMods);
    store.selectedContractId = contractA.id;
    await mount(ContractsView);

    const tabButtons = () => [...target.querySelectorAll('[aria-label="合同详情标签页切换"] button')];
    const modulesTab = tabButtons().find((b) => b.textContent.includes('功能清单'));
    const allTab = tabButtons().find((b) => b.textContent.includes('全部视图'));
    assert.ok(modulesTab?.classList.contains('active'), 'ContractsView must default to modules tab active');
    assert.ok(!allTab?.classList.contains('active'));
    assert.ok(target.querySelector('.module-panel-card'), 'module list should be visible by default');
    assert.equal(target.querySelector('.signal-strip'), null, 'other sections hidden when modules tab is active');

    allTab.click();
    await vue.nextTick();
    assert.ok(allTab.classList.contains('active'), '全部视图 tab becomes active when clicked');
    assert.ok(target.querySelector('.module-panel-card'), 'modules section still visible under 全部视图');
    assert.ok(target.querySelector('.signal-strip'), 'signal strip revealed under 全部视图');
    assert.ok(target.querySelector('[aria-label="新增条款编号"]'), 'clause panel is visible under 全部视图');
  } finally {
    app?.unmount();
    if (store) await store.flushPendingPersistence();
    if (server) await server.close();
    await browser.happyDOM.close();
    db.close();
    for (const [key, descriptor] of previous) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete globalThis[key];
    }
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});
