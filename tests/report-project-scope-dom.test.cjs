const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

test('report scope shows historical source evidence without treating it as an explicit assignment', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pmbook-report-scope-dom-'));
  const { Window } = await import('happy-dom');
  const browser = new Window({ url: 'http://localhost/' });
  const globals = ['window', 'document', 'Document', 'ShadowRoot', 'Node', 'Element', 'HTMLElement', 'HTMLSelectElement', 'SVGElement', 'Event', 'DOMParser', 'localStorage', 'getComputedStyle'];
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
    server = await createServer({ configFile: path.resolve('vite.config.ts'), cacheDir: path.join(dir, 'vite'), server: { middlewareMode: true, hmr: false, ws: false, watch: null }, appType: 'custom', logLevel: 'silent' });
    const file = '/src/views/NotesView.vue';
    const descriptor = parse(fs.readFileSync(path.resolve(`.${file}`), 'utf8')).descriptor;
    const bindings = compileScript(descriptor, { id: 'report-scope-dom' }).bindings;
    const compiled = compileTemplate({ source: descriptor.template.content, filename: file, id: 'report-scope-dom', compilerOptions: { mode: 'function', bindingMetadata: bindings } });
    assert.deepEqual(compiled.errors, []);
    const component = (await server.ssrLoadModule(file)).default;
    const code = typescript.transpileModule(compiled.code, { compilerOptions: { target: typescript.ScriptTarget.ES2022 } }).outputText;
    component.render = new Function('Vue', code)(vue);
    const { usePmBookStore } = await server.ssrLoadModule('/src/stores/pmbook.ts');
    const { createSeedWorkspace } = await server.ssrLoadModule('/src/data/seed.ts');
    const pinia = createPinia();
    setActivePinia(pinia);
    store = usePmBookStore();
    store.$patch(createSeedWorkspace());
    // Meeting projections have dedicated tests.
    store.meetings = [];
    store.activeTab.projectId = 'P-001';
    const make = (id, patch = {}) => ({ id, period: id, kind: 'weekly', createdAt: '2025-01-01', totalHours: 0, totalDays: 0, summary: '', ...patch });
    const refs = (...projectIds) => ({ projectIds, personIds: [], itemIds: [] });
    const entry = (projectId) => ({ projectId, date: '2025-01-01', personId: 'U-ME', itemId: '', hours: 1, note: '' });
    store.reportSnapshots = [
      make('旧单项目', { reportSourceProjectId: 'P-001', referenceIds: refs('P-001'), entries: [entry('P-001')] }),
      make('仅项目引用', { reportSourceProjectId: 'P-001', referenceIds: refs('P-001') }),
      make('跨项目', { referenceIds: refs('P-001', 'P-002'), entries: [entry('P-001'), entry('P-002')] }),
      make('来源冲突', { referenceIds: refs('P-001'), entries: [entry('P-002')] }),
      make('含无项目记录', { referenceIds: refs('P-001'), entries: [entry('')] }),
      make('没有来源'),
      make('已清除归属', { reportProjectId: '', referenceIds: refs('P-001') }),
      make('明确归属', { reportProjectId: 'P-001', referenceIds: refs('P-001', 'P-002') }),
    ];
    const target = browser.document.createElement('div');
    browser.document.body.append(target);
    app = vue.createApp(component, { reports: true, selectedReportId: '旧单项目' });
    app.use(pinia);
    app.provide(vue.ssrContextKey, { modules: new Set() });
    app.mount(target);
    const flush = async () => { await vue.nextTick(); await vue.nextTick(); await vue.nextTick(); };
    await flush();
    const rows = () => [...target.querySelectorAll('.note-list-item')];
    const count = () => target.querySelector('.view-title-row .pill.accent').textContent.trim();
    const filter = target.querySelector('select[aria-label="按项目筛选报告"]');
    assert.equal(filter.value, 'P-001');
    assert.equal(rows().length, 3);
    assert.equal(count(), '3 篇');
    const legacyRow = rows().find((row) => row.textContent.includes('旧单项目'));
    assert.ok(legacyRow);
    assert.match(legacyRow.textContent, /来源项目/);
    assert.equal(Object.prototype.hasOwnProperty.call(store.reportSnapshots[0], 'reportProjectId'), false, '只读显示不应写回归属');
    filter.value = '__NONE__';
    filter.dispatchEvent(new browser.Event('change', { bubbles: true }));
    await flush();
    assert.equal(rows().length, 7);
    assert.equal(count(), '7 篇');
    assert.ok(rows().some((row) => row.textContent.includes('旧单项目')), '只有来源项目时仍未显式归属');
    assert.ok(rows().some((row) => row.textContent.includes('仅项目引用')));
    assert.ok(rows().some((row) => row.textContent.includes('已清除归属')));
    assert.ok(rows().some((row) => row.textContent.includes('没有来源')));
    assert.equal(rows().some((row) => row.textContent.includes('明确归属')), false);
    filter.value = 'P-001';
    filter.dispatchEvent(new browser.Event('change', { bubbles: true }));
    await flush();
    const originalRow = rows().find((row) => row.textContent.includes('旧单项目'));
    assert.ok(originalRow);
    originalRow.click();
    await flush();
    const projectSelect = target.querySelector('select[aria-label="报告归属项目"]');
    assert.equal(projectSelect.value, '__REPORT_SOURCE__');
    assert.match(projectSelect.selectedOptions[0].textContent, /来源项目.*非显式归属/);
    projectSelect.value = '';
    projectSelect.dispatchEvent(new browser.Event('change', { bubbles: true }));
    await flush();
    const cleared = store.reportSnapshots.find((report) => report.id === '旧单项目');
    assert.equal(cleared.reportProjectId, '');
    assert.deepEqual(cleared.referenceIds.projectIds, ['P-001']);
    assert.equal(rows().length, 2);
    assert.equal(count(), '2 篇');
    const sourceRow = rows().find((row) => row.textContent.includes('仅项目引用'));
    assert.ok(sourceRow);
    sourceRow.click();
    await flush();
    const canvas = target.querySelector('.note-rich-canvas');
    canvas.focus();
    store.updateReport('仅项目引用', { contentHtml: '<p>外部版本</p>' });
    await flush();
    assert.match(target.textContent, /已被外部修改/);
    canvas.innerHTML = '<p>本地版本</p>';
    canvas.dispatchEvent(new browser.Event('input', { bubbles: true }));
    await flush();
    const copy = store.reportSnapshots.find((report) => report.reportTitle?.includes('本地编辑冲突副本'));
    assert.ok(copy);
    assert.equal(Object.prototype.hasOwnProperty.call(copy, 'reportProjectId'), false, '冲突副本不能把来源推断转成显式归属');
    assert.deepEqual(copy.referenceIds.projectIds, ['P-001']);
    assert.equal(rows().length, 3);
    assert.equal(count(), '3 篇');
    filter.value = '';
    filter.dispatchEvent(new browser.Event('change', { bubbles: true }));
    await flush();
    assert.equal(rows().length, 9);
    assert.equal(count(), '9 篇');
    const clearedRow = rows().find((row) => row.textContent.includes('旧单项目'));
    assert.match(clearedRow.textContent, /未关联项目/);
    assert.doesNotMatch(clearedRow.textContent, /来源项目/);
    const search = target.querySelector('input[placeholder="搜索标题、标签或正文…"]');
    search.value = '跨项目';
    search.dispatchEvent(new browser.Event('input', { bubbles: true }));
    await flush();
    assert.equal(rows().length, 1);
    assert.equal(count(), '1 篇');
  } finally {
    try { app?.unmount(); } catch { /* preserve any earlier failure */ }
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
