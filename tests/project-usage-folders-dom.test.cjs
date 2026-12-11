const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

test('recommended projects persist by workspace, respect pinning and tabs have unique IDs', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pmbook-project-usage-'));
  const { Window } = await import('happy-dom');
  const browser = new Window({ url: 'http://localhost/' });
  const globals = ['window', 'document', 'Node', 'Element', 'HTMLElement', 'SVGElement', 'Event', 'localStorage'];
  const previous = new Map(globals.map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const key of globals) Object.defineProperty(globalThis, key, { configurable: true, writable: true, value: key === 'window' ? browser : browser[key] });
  let server, store;
  const realNow = Date.now;
  try {
    const { createPinia, setActivePinia } = await import('pinia');
    const { createServer } = await import('vite');
    server = await createServer({ configFile: path.resolve('vite.config.ts'), cacheDir: path.join(dir, 'vite'), server: { middlewareMode: true, hmr: false, ws: false }, appType: 'custom', logLevel: 'silent' });
    const { usePmBookStore } = await server.ssrLoadModule('/src/stores/pmbook.ts');
    const { createSeedWorkspace } = await server.ssrLoadModule('/src/data/seed.ts');
    const drafts = await server.ssrLoadModule('/src/utils/drafts.ts');
    const usage = await server.ssrLoadModule('/src/utils/projectUsage.ts');
    drafts.resetDraftCacheForTests();
    setActivePinia(createPinia());
    store = usePmBookStore();
    assert.equal(await store.hydrate(false), true);
    const seed = createSeedWorkspace();
    const template = seed.projects[0];
    store.projects = Array.from({ length: 6 }, (_, i) => ({ ...template, id: `P-90${i}`, code: `P${i}`, name: `项目${i}`, pinned: false, archived: false, rootPath: '' }));
    Date.now = () => 123456789;
    store.openInNewTab('items', 'P-900');
    const firstTab = store.activeTabId;
    store.openInNewTab('items', 'P-901');
    const secondTab = store.activeTabId;
    assert.notEqual(firstTab, secondTab, 'two tabs created in the same millisecond need distinct IDs');
    assert.equal(store.activeTab.projectId, 'P-901');
    store.selectTab(firstTab);
    store.navigate('calendar');
    store.navigate('items');
    const ns = drafts.getActiveDraftNamespace();
    const key = `project-usage:${ns}`;
    let recorded = drafts.loadFormDraft(key);
    const today = new Date().toLocaleDateString('sv-SE');
    assert.equal(recorded['P-900'].days[today], 2, 'same-project page navigation must not inflate visits');
    assert.equal(recorded['P-901'].days[today], 1);
    assert.deepEqual(store.recommendedProjects.slice(0, 2).map((project) => project.id), ['P-900', 'P-901']);
    assert.equal(store.recommendedProjects.length, 5);
    store.togglePinProject('P-905');
    assert.equal(store.recommendedProjects[0].id, 'P-905', 'manual pins must stay first');
    await store.flushPendingPersistence();
    assert.equal(await store.hydrate(false), true);
    assert.equal(store.recommendedProjects[0].id, 'P-905');
    recorded = drafts.loadFormDraft(key);
    assert.equal(recorded['P-900'].days[today], 2, 'visits survive a workspace reload');
    await store.enterSampleWorkspace();
    const sampleKey = `project-usage:${drafts.getActiveDraftNamespace()}`;
    assert.notEqual(sampleKey, key);
    assert.equal(drafts.loadFormDraft(sampleKey), null, 'sample workspace must not inherit production usage');
    await store.exitSampleWorkspace();
    assert.equal(drafts.getActiveDraftNamespace(), ns);
    assert.equal(drafts.loadFormDraft(key)['P-900'].days[today], 2);
    const filtered = usage.normalizeProjectUsage({ x: { days: { '2000-01-01': 9, '2028-01-30': 3 }, lastUsedAt: '2028-01-30T00:00:00.000Z' } }, '2028-01-31');
    assert.deepEqual(filtered.x.days, { '2028-01-30': 3 }, 'visits outside the rolling window do not influence frequency');
  } finally {
    Date.now = realNow;
    if (store) await store.flushPendingPersistence();
    if (server) await server.close();
    await browser.happyDOM.close();
    for (const [key, descriptor] of previous) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete globalThis[key];
    }
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test('directory tree folds independently of selecting a folder', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pmbook-folders-'));
  const { Window } = await import('happy-dom');
  const browser = new Window({ url: 'http://localhost/' });
  const globals = ['window', 'document', 'Node', 'Element', 'HTMLElement', 'SVGElement', 'Event', 'localStorage', 'getComputedStyle'];
  const previous = new Map(globals.map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const key of globals) Object.defineProperty(globalThis, key, { configurable: true, writable: true,
    value: key === 'window' ? browser : key === 'getComputedStyle' ? browser.getComputedStyle.bind(browser) : browser[key] });
  let server, app, store;
  try {
    const { parse, compileScript, compileTemplate } = require('vue/compiler-sfc');
    const ts = require('typescript');
    const vue = await import('vue');
    const { createPinia, setActivePinia } = await import('pinia');
    const { createServer } = await import('vite');
    server = await createServer({ configFile: path.resolve('vite.config.ts'), cacheDir: path.join(dir, 'vite'), server: { middlewareMode: true, hmr: false, ws: false }, appType: 'custom', logLevel: 'silent' });
    const file = 'src/views/FilesView.vue';
    const descriptor = parse(fs.readFileSync(path.resolve(file), 'utf8')).descriptor;
    const bindings = compileScript(descriptor, { id: file }).bindings;
    const compiled = compileTemplate({ source: descriptor.template.content, filename: file, id: file, compilerOptions: { mode: 'function', bindingMetadata: bindings } });
    assert.deepEqual(compiled.errors, []);
    const component = (await server.ssrLoadModule(`/${file}`)).default;
    component.render = new Function('Vue', ts.transpileModule(compiled.code, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText)(vue);
    const { usePmBookStore } = await server.ssrLoadModule('/src/stores/pmbook.ts');
    const { createSeedWorkspace } = await server.ssrLoadModule('/src/data/seed.ts');
    const pinia = createPinia(); setActivePinia(pinia); store = usePmBookStore();
    store.$patch(createSeedWorkspace()); store.activeTab.projectId = null;
    const projectId = store.projects[0].id;
    store.files.push({ id: 'F-TEST', projectId, folder: '04 工作记录/目录甲/目录乙', relativePath: '04 工作记录/目录甲/目录乙/文件.txt', name: '文件.txt', size: '', updatedAt: '', ext: 'txt', status: 'ok', acceptanceCode: '', linkedItems: [], preview: '' });
    const target = browser.document.createElement('div'); browser.document.body.append(target);
    app = vue.createApp(component); app.use(pinia); app.provide(vue.ssrContextKey, { modules: new Set() }); app.mount(target); await vue.nextTick();
    const byLabel = (label) => target.querySelector(`[aria-label="${label}"]`);
    assert.ok(byLabel('筛选目录 04 工作记录/目录甲/目录乙'));
    byLabel('筛选目录 04 工作记录').click(); await vue.nextTick();
    assert.match(target.textContent, /文件\.txt/);
    byLabel('收起目录 04 工作记录').click(); await vue.nextTick();
    assert.equal(byLabel('筛选目录 04 工作记录/目录甲/目录乙'), null, 'all descendants are hidden');
    assert.match(target.textContent, /文件\.txt/, 'collapsing must not change the selected folder filter');
    assert.equal(byLabel('展开目录 04 工作记录').getAttribute('aria-expanded'), 'false');
    byLabel('展开目录 04 工作记录').click(); await vue.nextTick();
    assert.ok(byLabel('筛选目录 04 工作记录/目录甲/目录乙'));
  } finally {
    app?.unmount(); if (store) await store.flushPendingPersistence(); if (server) await server.close();
    await browser.happyDOM.close();
    for (const [key, descriptor] of previous) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete globalThis[key];
    }
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});
