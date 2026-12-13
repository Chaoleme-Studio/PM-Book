const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

test('quick capture preserves unassigned, recognized, selected and contextual projects', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pmbook-capture-dom-'));
  const { Window } = await import('happy-dom');
  const browser = new Window({ url: 'http://localhost/' });
  const globals = ['window', 'document', 'Node', 'Element', 'HTMLElement', 'SVGElement', 'Event', 'localStorage', 'getComputedStyle'];
  const previous = new Map(globals.map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const key of globals) {
    const value = key === 'window' ? browser : key === 'getComputedStyle' ? browser.getComputedStyle.bind(browser) : browser[key];
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  }
  let server;
  let app;
  let store;
  try {
    const { parse, compileScript, compileTemplate } = require('vue/compiler-sfc');
    const typescript = require('typescript');
    const vue = await import('vue');
    const { createPinia, setActivePinia } = await import('pinia');
    const { createServer } = await import('vite');
    server = await createServer({ configFile: path.resolve('vite.config.ts'), cacheDir: path.join(dir, 'vite'), server: { middlewareMode: true }, appType: 'custom', logLevel: 'silent' });
    const loadDomComponent = async (file) => {
      const descriptor = parse(fs.readFileSync(path.resolve(`.${file}`), 'utf8')).descriptor;
      const bindings = compileScript(descriptor, { id: 'quick-capture-dom-test' }).bindings;
      const compiled = compileTemplate({ source: descriptor.template.content, filename: file, id: 'quick-capture-dom-test', compilerOptions: { mode: 'function', bindingMetadata: bindings } });
      assert.deepEqual(compiled.errors, []);
      const component = (await server.ssrLoadModule(file)).default;
      const code = typescript.transpileModule(compiled.code, { compilerOptions: { target: typescript.ScriptTarget.ES2022 } }).outputText;
      component.render = new Function('Vue', code)(vue);
      return component;
    };
    await loadDomComponent('/src/components/MentionEditor.vue');
    const component = await loadDomComponent('/src/components/QuickCaptureModal.vue');
    const { usePmBookStore } = await server.ssrLoadModule('/src/stores/pmbook.ts');
    const { createSeedWorkspace } = await server.ssrLoadModule('/src/data/seed.ts');
    const pinia = createPinia();
    setActivePinia(pinia);
    store = usePmBookStore();
    store.$patch(createSeedWorkspace());
    store.activeTab.projectId = null;
    const target = browser.document.createElement('div');
    browser.document.body.append(target);
    app = vue.createApp(component);
    app.use(pinia);
    app.provide(vue.ssrContextKey, { modules: new Set() });
    app.mount(target);
    await vue.nextTick();

    const select = (label) => target.querySelector(`select[aria-label="${label}"]`);
    const choose = async (label, value) => {
      const element = select(label);
      assert.ok(element);
      element.value = value;
      element.dispatchEvent(new browser.Event('change', { bubbles: true }));
      await vue.nextTick();
    };
    const open = async () => {
      store.quickCaptureOpen = true;
      await vue.nextTick();
      await vue.nextTick();
    };
    const typeText = async (text) => {
      const input = target.querySelector('textarea');
      assert.ok(input);
      input.value = text;
      input.setSelectionRange(text.length, text.length);
      input.dispatchEvent(new browser.Event('input', { bubbles: true }));
      await vue.nextTick();
      await vue.nextTick();
    };
    const submit = async () => {
      const button = [...target.querySelectorAll('button')].find((entry) => entry.textContent.trim() === '创建任务');
      assert.ok(button);
      button.click();
      // The composer remains open until the asynchronous persistence succeeds.
      for (let i = 0; i < 40 && store.quickCaptureOpen; i += 1) {
        await new Promise((resolve) => setImmediate(resolve));
        await vue.nextTick();
      }
      assert.equal(store.quickCaptureOpen, false);
      return store.workItems[0];
    };

    await open();
    assert.equal(select('选择归属项目').value, '', '全局视角默认没有归属项目');
    await choose('选择录入类型', '任务');
    await typeText('请 @李薇');
    const personButton = [...target.querySelectorAll('[role="option"]')].find((entry) => entry.textContent.includes('李薇'));
    assert.ok(personButton);
    personButton.click();
    await vue.nextTick();
    let item = await submit();
    assert.equal(item.projectId, '', '未指定和未识别项目时不可自动选择第一个项目');
    assert.deepEqual(item.participantIds, ['U-01']);
    assert.equal(item.ownerId, 'U-ME');
    assert.equal(store.inspector.id, item.id);

    await open();
    await choose('选择录入类型', '任务');
    await typeText('请处理 #城市时空数据治理平台');
    assert.equal(select('选择归属项目').value, 'P-003', '#项目名称应识别项目');
    item = await submit();
    assert.equal(item.projectId, 'P-003');

    await open();
    await choose('选择录入类型', '任务');
    await typeText('手工选择项目');
    await choose('选择归属项目', 'P-003');
    item = await submit();
    assert.equal(item.projectId, 'P-003');

    store.activeTab.projectId = 'P-001';
    await open();
    assert.equal(select('选择归属项目').value, 'P-001', '项目视角应继承当前项目');
    await choose('选择录入类型', '任务');
    await typeText('继承项目上下文');
    item = await submit();
    assert.equal(item.projectId, 'P-001');

    store.activeTab.projectId = null;
    await open();
    await choose('选择录入类型', '任务');
    await typeText('指定合同模块');
    await choose('关联合同功能模块（可选）', 'MOD-001-01');
    item = await submit();
    assert.equal(item.projectId, 'P-001', '指定模块时继承其合同项目');
    assert.equal(item.contractModuleId, 'MOD-001-01');
  } finally {
    app?.unmount();
    if (store) await store.flushPendingPersistence();
    if (server) await server.close();
    await browser.happyDOM.close();
    for (const [key, descriptor] of previous) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete globalThis[key];
    }
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
