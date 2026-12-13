'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

test('ContractModulesTreePanel uses fixed column layout, metadata tags, and expandable long descriptions', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pmbook-contract-layout-'));
  const { Window } = await import('happy-dom');
  const browser = new Window({ url: 'http://localhost/' });
  const globals = ['window', 'document', 'Node', 'Document', 'ShadowRoot', 'Element', 'HTMLElement', 'SVGElement', 'Event', 'localStorage', 'getComputedStyle'];
  const previous = new Map(globals.map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const key of globals) {
    Object.defineProperty(globalThis, key, {
      configurable: true,
      writable: true,
      value: key === 'window' ? browser : key === 'getComputedStyle' ? browser.getComputedStyle.bind(browser) : browser[key],
    });
  }
  let server, app, store;
  try {
    const { parse, compileScript, compileTemplate } = require('vue/compiler-sfc');
    const typescript = require('typescript');
    const vue = await import('vue');
    const { createPinia, setActivePinia } = await import('pinia');
    const { createServer } = await import('vite');
    server = await createServer({
      configFile: path.resolve('vite.config.ts'),
      cacheDir: path.join(dir, 'vite'),
      server: { middlewareMode: true },
      appType: 'custom',
      logLevel: 'silent',
    });
    async function loadComponent(file) {
      const descriptor = parse(fs.readFileSync(path.resolve(file), 'utf8')).descriptor;
      const bindings = compileScript(descriptor, { id: file }).bindings;
      const compiled = compileTemplate({
        source: descriptor.template.content,
        filename: file,
        id: file,
        compilerOptions: { mode: 'function', bindingMetadata: bindings },
      });
      assert.deepEqual(compiled.errors, []);
      const component = (await server.ssrLoadModule(`/${file}`)).default;
      component.render = new Function('Vue', typescript.transpileModule(compiled.code, {
        compilerOptions: { target: typescript.ScriptTarget.ES2022 },
      }).outputText)(vue);
      return component;
    }

    await loadComponent('src/components/MentionEditor.vue');
    const Panel = await loadComponent('src/features/contracts/ContractModulesTreePanel.vue');
    const { usePmBookStore } = await server.ssrLoadModule('/src/stores/pmbook.ts');
    const { createSeedWorkspace } = await server.ssrLoadModule('/src/data/seed.ts');

    const pinia = createPinia();
    setActivePinia(pinia);
    store = usePmBookStore();
    const seed = createSeedWorkspace();
    const ct = seed.contracts[0];
    ct.modules.push({
      id: 'MOD-LONG',
      contractId: ct.id,
      parentId: null,
      code: '09.01',
      codeSource: 'explicit',
      name: '商品标化及标品治理',
      scope: 'in',
      description: '[序号 77] [完成情况: 部分完成] [评估工作量: 100人天] 物联感知标准化定义是指在从设备准入、编码、监测、告警、派单、验收、评估结算各个环节中，以一套统一的标准服务于运维、网格员和指挥中心，通过自动生成国标编码构建标准化体系。',
      sortOrder: 99,
    });
    store.$patch(seed);
    browser.desktop = { saveWorkspace: async () => ({ ok: true }) };

    const target = browser.document.createElement('div');
    browser.document.body.append(target);
    app = vue.createApp(Panel, { contract: store.contracts[0] });
    app.use(pinia);
    app.provide(vue.ssrContextKey, { modules: new Set() });
    app.mount(target);
    await vue.nextTick();

    const table = target.querySelector('table.module-tree-table');
    assert.ok(table, 'should render fixed-layout module-tree-table');
    assert.equal(table.querySelectorAll('colgroup col').length, 6);
    assert.ok(table.querySelector('col.module-col-actions'));

    const tags = [...target.querySelectorAll('.module-desc-tag')].map((el) => el.textContent.trim());
    assert.ok(tags.includes('#77'));
    assert.ok(tags.includes('部分完成'));
    assert.ok(tags.includes('100人天'));

    // Original dual pills in column 3 remain intact
    assert.ok(target.querySelector('.module-link-pills'));

    const descEl = [...target.querySelectorAll('.module-tree-desc')].find((el) => el.textContent.includes('物联感知标准化定义'));
    assert.ok(descEl);
    assert.equal(descEl.classList.contains('expanded'), false);

    const toggleBtn = descEl.parentElement.querySelector('.module-desc-toggle');
    assert.ok(toggleBtn);
    assert.equal(toggleBtn.textContent.trim(), '展开全文');
    toggleBtn.click();
    await vue.nextTick();
    assert.equal(descEl.classList.contains('expanded'), true);
    assert.equal(toggleBtn.textContent.trim(), '收起说明');
  } finally {
    app?.unmount();
    store?.$dispose();
    await server?.close();
    for (const key of globals) {
      const desc = previous.get(key);
      if (desc) Object.defineProperty(globalThis, key, desc);
      else delete globalThis[key];
    }
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
