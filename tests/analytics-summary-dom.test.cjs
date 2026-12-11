'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { openDatabase, writeWorkspaceToDb, readWorkspaceFromDb, saveWorkspaceSafe } = require('../build/dist-electron/db.js');
const { queryWorkspaceAnalytics } = require('../packages/sqlite/src/analytics-queries.cjs');

test('analytics dashboard uses only a matching persisted summary and falls back on edits', { timeout: 30000 }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pmbook-analytics-summary-'));
  const db = openDatabase(path.join(dir, 'workspace.db'));
  const { Window } = await import('happy-dom');
  const browser = new Window({ url: 'http://localhost/' });
  const names = ['window', 'document', 'Document', 'ShadowRoot', 'Node', 'Element', 'HTMLElement', 'SVGElement', 'Event', 'localStorage', 'getComputedStyle'];
  const previous = new Map(names.map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)]));
  for (const name of names) Object.defineProperty(globalThis, name, { configurable: true, writable: true,
    value: name === 'window' ? browser : name === 'getComputedStyle' ? browser.getComputedStyle.bind(browser) : browser[name] });
  let server, app, store;
  try {
    const { parse, compileScript, compileTemplate } = require('vue/compiler-sfc');
    const ts = require('typescript');
    const vue = await import('vue');
    const { createPinia, setActivePinia } = await import('pinia');
    const { createServer } = await import('vite');
    server = await createServer({ configFile: path.resolve('vite.config.ts'), cacheDir: path.join(dir, 'vite'),
      server: { middlewareMode: true, hmr: false, ws: false, watch: null }, appType: 'custom', logLevel: 'silent' });
    const loadComponent = async (file) => {
      const descriptor = parse(fs.readFileSync(path.resolve(file), 'utf8')).descriptor;
      const bindings = compileScript(descriptor, { id: file }).bindings;
      const compiled = compileTemplate({ source: descriptor.template.content, filename: file, id: file,
        compilerOptions: { mode: 'function', bindingMetadata: bindings } });
      assert.deepEqual(compiled.errors, []);
      const component = (await server.ssrLoadModule(`/${file}`)).default;
      component.render = new Function('Vue', ts.transpileModule(compiled.code,
        { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText)(vue);
      return component;
    };
    const chart = (await server.ssrLoadModule('/src/components/charts/PmChart.vue')).default;
    chart.render = (ctx) => vue.h('div', { class: 'chart-fixture',
      'data-series': JSON.stringify((ctx.$props.options?.series ?? []).map((series) => ({ name: series.name, data: series.data }))) });
    await loadComponent('src/features/analytics/AnalyticsBudgetTab.vue');
    await loadComponent('src/features/analytics/AnalyticsDeliveryTab.vue');
    const View = await loadComponent('src/views/ProjectAnalyticsView.vue');
    const { usePmBookStore } = await server.ssrLoadModule('/src/stores/pmbook.ts');
    const { createEmptyWorkspace } = await server.ssrLoadModule('/src/data/seed.ts');
    const date = new Date();
    const today = `${date.getFullYear()}-${String(date.getMonth()+1).padStart(2,'0')}-${String(date.getDate()).padStart(2,'0')}`;
    const data = { ...createEmptyWorkspace(), workspaceUid: 'analytics-ui',
      projects: [{ id: 'P-1', name: '项目', members: [] }],
      people: [{ id: 'U-ME', name: '我', tags: [] }],
      workItems: [{ id: 'WI-1', projectId: 'P-1', type: '任务', title: '任务', status: '进行中', ownerId: 'U-ME' }],
      worklogs: [0.05, 0.1, 1.2].map((hours, index) => ({ id: `WL-${index + 1}`, date: today,
        personId: 'U-ME', projectId: 'P-1', itemId: 'WI-1', hours, note: '实际工作' })) };
    writeWorkspaceToDb(db, data);
    const calls = [];
    browser.desktop = {
      loadWorkspace: async () => ({ data: readWorkspaceFromDb(db), storagePath: path.join(dir, 'workspace.db'), sampleMode: false, backups: [] }),
      saveWorkspace: async (payload, options) => ({ ok: true, ...saveWorkspaceSafe(db, payload, options) }),
      getAnalyticsSummary: (options) => new Promise((resolve) => calls.push({ options, resolve, result: queryWorkspaceAnalytics(db, options) })),
    };
    const pinia = createPinia(); setActivePinia(pinia); store = usePmBookStore();
    assert.equal(await store.hydrate(false), true);
    const target = browser.document.createElement('div'); browser.document.body.append(target);
    app = vue.createApp(View); app.use(pinia); app.provide(vue.ssrContextKey, { modules: new Set() }); app.mount(target);
    const waitFor = async (predicate) => {
      for (let i = 0; i < 200; i++) { await vue.nextTick(); if (predicate()) return; await new Promise((resolve) => setTimeout(resolve, 10)); }
      assert.fail('condition timed out');
    };
    const metric = () => target.querySelectorAll('.metric-strip .metric-tile .metric-value')[1]?.textContent.trim();
    const button = (title) => [...target.querySelectorAll('button')].find((entry) => entry.textContent.trim() === title);
    const chartSeries = (title) => {
      const card = [...target.querySelectorAll('.panel-card')].find((entry) => entry.querySelector('.panel-title')?.textContent.includes(title));
      assert.ok(card, title);
      return JSON.parse(card.querySelector('.chart-fixture').getAttribute('data-series'));
    };
    await waitFor(() => calls.length === 1);
    assert.equal(metric(), '1.4h');
    assert.equal(calls[0].result.hoursSummary.totalActualHours.toFixed(1), '1.3', 'SQLite sum differs for this valid set of hours');
    const wrong = calls[0];
    wrong.resolve({ ...wrong.result, workspaceUid: 'wrong-workspace', hoursSummary: { ...wrong.result.hoursSummary, totalActualHours: 123 } });
    await vue.nextTick(); await vue.nextTick();
    assert.equal(metric(), '1.4h', 'a response for another workspace must not replace live data');
    const all = [...target.querySelectorAll('button')].find((button) => button.textContent.trim() === '全部');
    assert.ok(all); all.click(); await waitFor(() => calls.length === 2);
    const correct = calls[1];
    correct.resolve({ ...correct.result, hoursSummary: { ...correct.result.hoursSummary, totalActualHours: 123 },
      byProject: correct.result.byProject.map((row) => ({ ...row, actualHours: 123 })),
      byPerson: correct.result.byPerson.map((row) => ({ ...row, actualHours: 123 })),
      byWorkCategory: correct.result.byWorkCategory.map((row) => ({ ...row, actualHours: 123 })) });
    await vue.nextTick(); await vue.nextTick();
    assert.equal(metric(), '1.4h', 'even the current revision cannot override a conflicting live total');
    assert.equal(chartSeries('工时投入排行')[0].data[0].y, 1.4, 'project bars use the matching live total');
    button('工作类别').click(); await vue.nextTick();
    assert.equal(chartSeries('占比分布')[0].data[0].y, 1.4, 'category totals reject a mismatched aggregate');
    button('人员维度').click(); await vue.nextTick();
    assert.equal(chartSeries('工时投入排行')[0].data[0].y, 1.4, 'person bars reject a mismatched aggregate');
    button('时间堆积面积图').click(); await vue.nextTick();
    assert.equal(chartSeries('工时投入面积图')[0].data[0], 1.4, 'trend uses the same live calculation');
    const month = [...target.querySelectorAll('button')].find((button) => button.textContent.trim() === '本月');
    assert.ok(month); month.click(); await waitFor(() => calls.length === 3);
    const matching = calls[2];
    let summaryReads = 0;
    matching.resolve({ ...matching.result, hoursSummary: { ...matching.result.hoursSummary,
      get totalActualHours() { summaryReads++; return [0.05, 0.1, 1.2].reduce((sum, hours) => sum + hours, 0); } } });
    await waitFor(() => summaryReads > 0);
    assert.equal(metric(), '1.4h', 'a matching saved aggregate may be used');
    store.setHoursPerDay(7);
    await vue.nextTick();
    assert.equal(metric(), '1.4h', 'an unsaved edit immediately invalidates the database result');
    await store.flushPendingPersistence();
    await waitFor(() => calls.length >= 4);
    const stale = calls[calls.length - 1];
    store.setHoursPerDay(6);
    stale.resolve({ ...stale.result, hoursSummary: { ...stale.result.hoursSummary, totalActualHours: 456 } });
    await vue.nextTick(); await vue.nextTick();
    assert.equal(metric(), '1.4h', 'a response started before the latest edit must be ignored');
  } finally {
    app?.unmount(); if (store) await store.flushPendingPersistence(); store?.$dispose(); await server?.close(); db.close();
    await browser.happyDOM.close();
    for (const [name, descriptor] of previous) { if (descriptor) Object.defineProperty(globalThis, name, descriptor); else delete globalThis[name]; }
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
