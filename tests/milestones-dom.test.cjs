const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

test('milestone contract and module selectors render and filter in both views', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pmbook-milestones-dom-'));
  const { Window } = await import('happy-dom');
  const browser = new Window({ url: 'http://localhost/' });
  const globals = ['window', 'document', 'Node', 'Element', 'HTMLElement', 'SVGElement', 'Event', 'localStorage'];
  const previous = new Map(globals.map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const key of globals) {
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value: key === 'window' ? browser : browser[key] });
  }
  let server;
  let app;
  let store;
  try {
    // The SSR loader resolves the real script/setup and the client compiler supplies
    // its DOM render function, so assertions operate on mounted Vue output.
    const { parse, compileScript, compileTemplate } = require('vue/compiler-sfc');
    const typescript = require('typescript');
    const vue = await import('vue');
    const { createPinia, setActivePinia } = await import('pinia');
    const { createServer } = await import('vite');
    server = await createServer({ configFile: path.resolve('vite.config.ts'), cacheDir: path.join(dir, 'vite'), server: { middlewareMode: true }, appType: 'custom', logLevel: 'silent' });
    const source = fs.readFileSync(path.resolve('src/views/MilestonesView.vue'), 'utf8');
    const descriptor = parse(source).descriptor;
    const bindings = compileScript(descriptor, { id: 'milestones-dom-test' }).bindings;
    const compiled = compileTemplate({ source: descriptor.template.content, filename: 'MilestonesView.vue', id: 'milestones-dom-test', compilerOptions: { mode: 'function', bindingMetadata: bindings } });
    assert.deepEqual(compiled.errors, []);
    const component = (await server.ssrLoadModule('/src/views/MilestonesView.vue')).default;
    const renderCode = typescript.transpileModule(compiled.code, { compilerOptions: { target: typescript.ScriptTarget.ES2022 } }).outputText;
    component.render = new Function('Vue', renderCode)(vue);
    const { usePmBookStore } = await server.ssrLoadModule('/src/stores/pmbook.ts');
    const { createSeedWorkspace } = await server.ssrLoadModule('/src/data/seed.ts');
    const pinia = createPinia();
    setActivePinia(pinia);
    store = usePmBookStore();
    store.$patch(createSeedWorkspace());
    store.milestones = [
      { id: 'MS-001', projectId: 'P-001', contractId: 'CT-001', phase: '初验', title: '合同整体初验', targetDate: '2027-03-01', status: '未开始', ownerId: 'U-ME', deliverables: '', note: '' },
      { id: 'MS-002', projectId: 'P-001', contractId: 'CT-001', contractModuleId: 'MOD-001-01', phase: '上线', title: '商品模块上线', targetDate: '2027-03-10', status: '未开始', ownerId: 'U-ME', deliverables: '', note: '' },
      { id: 'MS-003', projectId: 'P-001', contractId: 'CT-001', contractModuleId: 'MOD-002', phase: '试运行', title: '订单模块试运行', targetDate: '2027-03-11', status: '未开始', ownerId: 'U-ME', deliverables: '', note: '' },
    ];
    const target = browser.document.createElement('div');
    browser.document.body.append(target);
    app = vue.createApp(component);
    app.use(pinia);
    app.provide(vue.ssrContextKey, { modules: new Set() });
    app.mount(target);
    await vue.nextTick();

    const contractSelect = () => browser.document.querySelector('select[aria-label="按合同筛选"]');
    const moduleSelect = () => browser.document.querySelector('select[aria-label="按功能模块筛选"]');
    const choose = async (select, value) => {
      assert.ok(select, '筛选控件应存在于可见 DOM，而不是原生 template 内容中');
      select.value = value;
      select.dispatchEvent(new browser.Event('change', { bubbles: true }));
      await vue.nextTick();
    };
    assert.ok(contractSelect(), '项目里程碑视图应显示合同筛选');
    assert.equal(moduleSelect(), null, '项目里程碑视图不显示模块筛选');
    await choose(contractSelect(), 'CT-001');
    assert.match(target.textContent, /合同整体初验/);
    assert.doesNotMatch(target.textContent, /商品模块上线/);

    const contractViewButton = [...target.querySelectorAll('button')].find((button) => button.textContent.trim() === '合同功能时间轴');
    assert.ok(contractViewButton);
    contractViewButton.click();
    await vue.nextTick();
    assert.ok(contractSelect(), '模块时间轴视图仍应显示合同筛选');
    assert.ok(moduleSelect(), '选中合同后应显示模块筛选');
    const findModuleRow = (name) => [...target.querySelectorAll('.module-gantt__name')].find((row) => row.querySelector('.module-gantt__module')?.textContent.trim() === name);
    const goodsRow = findModuleRow('感知设备标准化');
    assert.ok(goodsRow, '功能模块名应作为主要内容显示');
    assert.match(goodsRow.querySelector('.module-gantt__path').textContent, /城市体征感知\s*\/\s*感知设备标准化/);
    assert.match(goodsRow.title, /城市大脑综合治理平台二期研发与集成技术服务合同.*城市体征感知.*感知设备标准化/);
    assert.equal(goodsRow.querySelector('.module-gantt__contract'), null, '选定合同后不重复合同名');
    await choose(moduleSelect(), 'MOD-001');
    assert.match(target.textContent, /商品模块上线/);
    assert.doesNotMatch(target.textContent, /订单模块试运行/);
    await choose(moduleSelect(), 'MOD-002');
    assert.match(target.textContent, /订单模块试运行/);
    assert.doesNotMatch(target.textContent, /商品模块上线/);
    await choose(contractSelect(), 'ALL');
    assert.equal(moduleSelect(), null, '全部合同时模块筛选应隐藏');
    const globalGoodsRow = findModuleRow('感知设备标准化');
    assert.ok(globalGoodsRow);
    assert.match(globalGoodsRow.querySelector('.module-gantt__contract').textContent, /HT-2026-CITY-002/);
    assert.match(globalGoodsRow.querySelector('.module-gantt__contract').textContent, /城市大脑综合治理平台/);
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
