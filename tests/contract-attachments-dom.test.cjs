const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

test('contract attachment panel retains drafts, opens files and removes only confirmed links', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pmbook-contract-attachments-'));
  const { Window } = await import('happy-dom');
  const browser = new Window({ url: 'http://localhost/' });
  const globals = ['window', 'document', 'Node', 'Document', 'ShadowRoot', 'Element', 'HTMLElement', 'SVGElement', 'Event', 'localStorage', 'getComputedStyle'];
  const previous = new Map(globals.map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const key of globals) Object.defineProperty(globalThis, key, { configurable: true, writable: true,
    value: key === 'window' ? browser : key === 'getComputedStyle' ? browser.getComputedStyle.bind(browser) : browser[key] });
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
    async function loadComponent(file) {
      const descriptor = parse(fs.readFileSync(path.resolve(file), 'utf8')).descriptor;
      const bindings = compileScript(descriptor, { id: file }).bindings;
      const compiled = compileTemplate({ source: descriptor.template.content, filename: file, id: file, compilerOptions: { mode: 'function', bindingMetadata: bindings } });
      assert.deepEqual(compiled.errors, []);
      const component = (await server.ssrLoadModule(`/${file}`)).default;
      component.render = new Function('Vue', typescript.transpileModule(compiled.code, { compilerOptions: { target: typescript.ScriptTarget.ES2022 } }).outputText)(vue);
      return component;
    }
    await loadComponent('src/features/contracts/ContractAttachmentsPanel.vue');
    await loadComponent('src/features/contracts/ContractClausesPanel.vue');
    await loadComponent('src/features/contracts/ContractInstallmentsPanel.vue');
    await loadComponent('src/features/contracts/ContractModulesTreePanel.vue');
    const component = await loadComponent('src/views/ContractsView.vue');
    const { usePmBookStore } = await server.ssrLoadModule('/src/stores/pmbook.ts');
    const { createSeedWorkspace } = await server.ssrLoadModule('/src/data/seed.ts');
    const pinia = createPinia();
    setActivePinia(pinia);
    store = usePmBookStore();
    store.$patch(createSeedWorkspace());
    store.activeTab.projectId = null;
    store.selectedContractId = 'CT-001';
    let resolvePick;
    let openedPath;
    browser.desktop = {
      saveWorkspace: async () => ({ ok: true }),
      selectFiles: async () => new Promise((resolve) => { resolvePick = resolve; }),
      openLocalPath: async (filePath) => { openedPath = filePath; return ''; },
    };
    const target = browser.document.createElement('div');
    browser.document.body.append(target);
    app = vue.createApp(component);
    app.use(pinia);
    app.provide(vue.ssrContextKey, { modules: new Set() });
    app.mount(target);
    const tick = async () => { await new Promise((resolve) => setImmediate(resolve)); await vue.nextTick(); };
    const tab = async (label) => {
      const button = [...target.querySelectorAll('[role="tablist"] button')].find((entry) => entry.textContent.includes(label));
      assert.ok(button, `缺少标签 ${label}`);
      button.click();
      await vue.nextTick();
    };
    const change = async (selector, value) => {
      const input = target.querySelector(selector);
      assert.ok(input, selector);
      input.value = value;
      input.dispatchEvent(new browser.Event(input.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true }));
      await vue.nextTick();
    };
    const getFirstContract = () => store.contracts.find((entry) => entry.id === 'CT-001');
    await tab('合同信息与附件');
    await change('[aria-label="合同附件类型"]', '验收证明');
    await change('[aria-label="手动录入合同附件名称"]', '  手工材料.pdf  ');
    await tab('付款管理');
    const installment = getFirstContract().installments[0];
    store.addInstallmentAttachment('CT-001', installment.id, { name: '测试发票.pdf', category: '发票', path: '/isolated-test/invoice.pdf' });
    store.addInstallmentAttachment('CT-001', installment.id, { name: '测试银行回单.pdf', category: '银行回单', path: '/isolated-test/receipt.pdf' });
    await vue.nextTick();
    const receiptRow = [...target.querySelectorAll('.zone-source-row')].find((entry) => entry.textContent.includes('测试银行回单.pdf'));
    assert.ok(receiptRow, '统一附件区显示银行回单');
    assert.match(receiptRow.textContent, /银行回单/);
    assert.ok([...target.querySelectorAll('.zone-source-row')].some((entry) => entry.textContent.includes('测试发票.pdf')), '统一附件区显示发票');
    receiptRow.querySelector('input[type="checkbox"]').click();
    await vue.nextTick();
    assert.equal(installment.attachments.find((entry) => entry.name === '测试银行回单.pdf').verified, true);
    receiptRow.querySelector('[aria-label="移除该材料关联"]').click();
    assert.match(store.confirmDialog.message, /不会删除本地原文件/);
    store.confirmActiveDialog(); await vue.nextTick();
    assert.ok(!installment.attachments.some((entry) => entry.name === '测试银行回单.pdf'));
    assert.ok(installment.attachments.some((entry) => entry.name === '测试发票.pdf'));
    assert.match(target.textContent, /本期未收/, '余额来自批次金额和流水');
    await tab('合同信息与附件');
    assert.equal(target.querySelector('[aria-label="合同附件类型"]').value, '验收证明');
    assert.equal(target.querySelector('[aria-label="手动录入合同附件名称"]').value, '  手工材料.pdf  ');
    target.querySelector('[aria-label="手动录入合同附件名称"]').closest('form')
      .dispatchEvent(new browser.Event('submit', { bubbles: true, cancelable: true }));
    await vue.nextTick();
    const manual = getFirstContract().attachments.find((entry) => entry.name === '手工材料.pdf');
    assert.ok(manual);
    assert.equal(manual.category, '验收证明');
    assert.equal(target.querySelector('[aria-label="手动录入合同附件名称"]').value, '');

    // The selected contract is captured when opening the picker, while the
    // category keeps the existing parent-level behavior if changed meanwhile.
    [...target.querySelectorAll('button')].find((button) => button.textContent.trim() === '选择本地文件').click();
    await tick();
    store.selectedContractId = 'CT-002';
    await vue.nextTick();
    await change('[aria-label="合同附件类型"]', '银行回单');
    resolvePick([{ name: '本地附件.pdf', absolutePath: '/isolated-test/attachment.pdf' }]);
    await tick();
    const attached = getFirstContract().attachments.find((entry) => entry.name === '本地附件.pdf');
    assert.equal(attached.category, '银行回单');
    assert.equal(attached.path, '/isolated-test/attachment.pdf');
    assert.ok(!store.contracts.find((entry) => entry.id === 'CT-002').attachments?.some((entry) => entry.name === attached.name));

    store.selectedContractId = 'CT-001';
    await vue.nextTick();
    const row = [...target.querySelectorAll('.att-row')].find((entry) => entry.textContent.includes('本地附件.pdf'));
    assert.ok(row);
    row.querySelector('.att-file-btn').click();
    await tick();
    assert.equal(openedPath, attached.path);
    row.querySelector('[aria-label="移除该附件关联"]').click();
    assert.match(store.confirmDialog.message, /不会删除本地磁盘原文件/);
    store.selectedContractId = 'CT-002';
    await vue.nextTick();
    store.confirmDialog.onConfirm();
    assert.ok(!getFirstContract().attachments.some((entry) => entry.id === attached.id));
    assert.ok(getFirstContract().attachments.some((entry) => entry.id === manual.id));
    assert.equal(await store.flushPendingPersistence(), true);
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
