const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

function deferred() {
  let resolve;
  const promise = new Promise((finish) => { resolve = finish; });
  return { promise, resolve };
}

test('late Excel reads cannot overwrite edited, reopened or switched contract forms', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pmbook-import-race-'));
  const { Window } = await import('happy-dom');
  const browser = new Window({ url: 'http://localhost/' });
  const globals = ['window', 'document', 'Node', 'Document', 'ShadowRoot', 'Element', 'HTMLElement', 'SVGElement', 'Event', 'localStorage', 'getComputedStyle'];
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
    async function loadComponent(file) {
      const source = fs.readFileSync(path.resolve(file), 'utf8');
      const descriptor = parse(source).descriptor;
      const bindings = compileScript(descriptor, { id: file }).bindings;
      const compiled = compileTemplate({ source: descriptor.template.content, filename: file, id: file, compilerOptions: { mode: 'function', bindingMetadata: bindings } });
      assert.deepEqual(compiled.errors, []);
      const component = (await server.ssrLoadModule(`/${file}`)).default;
      const code = typescript.transpileModule(compiled.code, { compilerOptions: { target: typescript.ScriptTarget.ES2022 } }).outputText;
      component.render = new Function('Vue', code)(vue);
      return component;
    }
    await loadComponent('src/features/contracts/ContractAttachmentsPanel.vue');
    await loadComponent('src/features/contracts/ContractClausesPanel.vue');
    await loadComponent('src/features/contracts/ContractInstallmentsPanel.vue');
    await loadComponent('src/features/contracts/ContractModulesTreePanel.vue');
    const component = await loadComponent('src/views/ContractsView.vue');
    const { usePmBookStore } = await server.ssrLoadModule('/src/stores/pmbook.ts');
    const { createSeedWorkspace } = await server.ssrLoadModule('/src/data/seed.ts');
    const { exportContractModulesXlsx } = await server.ssrLoadModule('/src/utils/contractModulesXlsx.ts');
    const makeWorkbook = async (name) => (await exportContractModulesXlsx([{ id: 'MOD-FIX', contractId: 'CT-001', parentId: null, code: '', name, scope: 'in' }])).arrayBuffer();
    const oldWorkbook = await makeWorkbook('旧文件内容');
    const newWorkbook = await makeWorkbook('新文件内容');
    const pinia = createPinia();
    setActivePinia(pinia);
    store = usePmBookStore();
    store.$patch(createSeedWorkspace());
    store.activeTab.projectId = null;
    store.selectedContractId = 'CT-001';
    const target = browser.document.createElement('div');
    browser.document.body.append(target);
    app = vue.createApp(component);
    app.use(pinia);
    app.provide(vue.ssrContextKey, { modules: new Set() });
    app.mount(target);
    await vue.nextTick();

    const dialog = () => target.querySelector('[aria-label="Excel 导入与批量编辑功能模块"]');
    const textArea = () => dialog()?.querySelector('textarea[aria-label="批量功能模块文本"]');
    const open = async () => {
      const button = [...target.querySelectorAll('button')].find((entry) => entry.textContent.trim() === 'Excel 导入 / 批量编辑');
      assert.ok(button);
      button.click();
      await vue.nextTick();
      assert.ok(dialog());
    };
    const changeText = async (text) => {
      const area = textArea();
      assert.ok(area);
      area.value = text;
      area.dispatchEvent(new browser.Event('input', { bubbles: true }));
      await vue.nextTick();
    };
    const chooseFile = (read) => {
      const input = dialog()?.querySelector('input[type="file"]');
      assert.ok(input);
      Object.defineProperty(input, 'files', { configurable: true, value: [{ name: 'test.xlsx', arrayBuffer: () => read.promise }] });
      input.dispatchEvent(new browser.Event('change', { bubbles: true }));
    };
    const chooseTextFile = (read) => {
      const input = dialog()?.querySelector('input[type="file"]');
      assert.ok(input);
      Object.defineProperty(input, 'files', { configurable: true, value: [{ name: 'test.csv', text: () => read.promise }] });
      input.dispatchEvent(new browser.Event('change', { bubbles: true }));
    };
    const waitFor = async (predicate) => {
      const deadline = Date.now() + 3000;
      while (!predicate() && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 10));
      assert.ok(predicate(), '异步导入未按预期完成');
      await vue.nextTick();
    };
    const settle = () => new Promise((resolve) => setTimeout(resolve, 100));

    // Exercise the actual export button and intercept the download without touching a user file.
    const originalCreateObjectURL = URL.createObjectURL;
    const originalAnchorClick = browser.HTMLAnchorElement.prototype.click;
    let downloadedBlob;
    let downloadedName = '';
    try {
      URL.createObjectURL = (blob) => { downloadedBlob = blob; return 'blob:pmbook-test'; };
      browser.HTMLAnchorElement.prototype.click = function () { downloadedName = this.download; };
      const exportButton = [...target.querySelectorAll('button')].find((entry) => entry.textContent.trim() === '导出 Excel (.xlsx)');
      assert.ok(exportButton);
      exportButton.click();
      await waitFor(() => Boolean(downloadedBlob && downloadedName));
      assert.match(downloadedName, /\.xlsx$/);
      assert.equal(downloadedBlob.type, 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
      assert.ok(downloadedBlob.size > 0);
    } finally {
      URL.createObjectURL = originalCreateObjectURL;
      browser.HTMLAnchorElement.prototype.click = originalAnchorClick;
    }

    await open();
    const edited = deferred();
    chooseFile(edited);
    await changeText('用户输入，不能被旧读取覆盖');
    edited.resolve(oldWorkbook);
    await settle();
    assert.equal(textArea().value, '用户输入，不能被旧读取覆盖');

    // Input and file completion in the same event-loop turn must still invalidate the read.
    const sameTurn = deferred();
    chooseFile(sameTurn);
    sameTurn.resolve(oldWorkbook);
    textArea().value = '同一轮立即输入';
    textArea().dispatchEvent(new browser.Event('input', { bubbles: true }));
    await settle();
    assert.equal(textArea().value, '同一轮立即输入');
    const sameTurnText = deferred();
    chooseTextFile(sameTurnText);
    sameTurnText.resolve('模块编码,模块名称,上级模块编码,合同范围,说明\n01,旧文件,,合同内,');
    textArea().value = '同一轮输入不被 CSV 覆盖';
    textArea().dispatchEvent(new browser.Event('input', { bubbles: true }));
    await settle();
    assert.equal(textArea().value, '同一轮输入不被 CSV 覆盖');

    // A new read wins over an earlier read, even when the earlier one completes last.
    const first = deferred();
    const second = deferred();
    chooseFile(first);
    chooseFile(second);
    second.resolve(newWorkbook);
    await waitFor(() => textArea()?.value.includes('新文件内容'));
    first.resolve(oldWorkbook);
    await settle();
    assert.match(textArea().value, /新文件内容/);
    assert.doesNotMatch(textArea().value, /旧文件内容/);

    // Switching away and back must invalidate the old request, even if a new dialog is open.
    const switched = deferred();
    chooseFile(switched);
    store.selectedContractId = 'CT-002';
    await vue.nextTick();
    assert.equal(dialog(), null);
    await open();
    await changeText('另一合同的新内容');
    switched.resolve(oldWorkbook);
    await settle();
    assert.equal(textArea().value, '另一合同的新内容');
    assert.equal(store.selectedContractId, 'CT-002');

    // Replacing workspace data can retain the same textual contract ID.
    const switchedWorkspace = deferred();
    chooseFile(switchedWorkspace);
    store.contracts = JSON.parse(JSON.stringify(store.contracts));
    await vue.nextTick();
    assert.equal(dialog(), null);
    await open();
    await changeText('新工作区的新内容');
    switchedWorkspace.resolve(oldWorkbook);
    await settle();
    assert.equal(textArea().value, '新工作区的新内容');

    // Close/reopen the same dialog after acknowledging unsaved edits.
    const closed = deferred();
    chooseFile(closed);
    dialog().querySelector('button[aria-label="关闭弹窗"]').click();
    await vue.nextTick();
    assert.ok(store.confirmDialog);
    store.confirmDialog.onConfirm();
    await vue.nextTick();
    assert.equal(dialog(), null);
    await open();
    await changeText('重开后的内容');
    closed.resolve(oldWorkbook);
    await settle();
    assert.equal(textArea().value, '重开后的内容');
  } finally {
    app?.unmount();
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
