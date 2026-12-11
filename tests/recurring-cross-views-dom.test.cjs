const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

test('reports, analytics and search distinguish recurring series and retain their hours', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pmbook-recurring-cross-views-'));
  const { Window } = await import('happy-dom');
  const browser = new Window({ url: 'http://localhost/' });
  const globals = ['window', 'document', 'Document', 'ShadowRoot', 'Node', 'Element', 'HTMLElement', 'SVGElement', 'Event', 'DOMParser', 'localStorage', 'getComputedStyle'];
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
    const load = async (file) => {
      const descriptor = parse(fs.readFileSync(path.resolve(`.${file}`), 'utf8')).descriptor;
      const bindings = compileScript(descriptor, { id: file }).bindings;
      const compiled = compileTemplate({ source: descriptor.template.content, filename: file, id: file, compilerOptions: { mode: 'function', bindingMetadata: bindings } });
      assert.deepEqual(compiled.errors, []);
      const component = (await server.ssrLoadModule(file)).default;
      const code = typescript.transpileModule(compiled.code, { compilerOptions: { target: typescript.ScriptTarget.ES2022 } }).outputText;
      component.render = new Function('Vue', code)(vue);
      return component;
    };
    const { usePmBookStore } = await server.ssrLoadModule('/src/stores/pmbook.ts');
    const { createSeedWorkspace } = await server.ssrLoadModule('/src/data/seed.ts');
    const pinia = createPinia();
    setActivePinia(pinia);
    store = usePmBookStore();
    store.$patch(createSeedWorkspace());
    store.currentDate = '2028-03-04';
    store.activeTab.projectId = 'P-001';
    store.workItems = [];
    store.worklogs = [];
    const ordinary = store.createWorkItem({ title: '普通事项', projectId: 'P-001', openInInspector: false });
    const active = store.createRecurringTask({ title: '每周分析', projectId: 'P-001', frequency: 'weekly', startDate: '2028-03-03', until: '2028-06-03' });
    const ended = store.createRecurringTask({ title: '已结束周期分析', projectId: 'P-001', frequency: 'weekly', startDate: '2028-02-02', until: '2028-03-01' });
    assert.ok(ordinary && active && ended);
    ordinary.raisedAt = '2020-01-01';
    ordinary.lastMovedAt = '2020-01-01';
    ordinary.nonWorklogMovedAt = '2020-01-01';
    ordinary.activities = [];
    assert.ok(store.addWorklog('P-001', active.id, 2, '本期实际', '2028-03-04', 'U-ME', true, { recurringOccurrenceDate: '2028-03-03' }));
    assert.ok(store.addWorklog('P-001', active.id, 3, '本期计划', '2028-03-04', 'U-ME', true, { recurringOccurrenceDate: '2028-03-03', entryType: 'planned' }));
    assert.ok(store.addWorklog('P-001', ended.id, 1, '历史补录', '2028-03-04', 'U-ME', true, { recurringOccurrenceDate: '2028-02-23' }));
    const target = browser.document.createElement('div');
    browser.document.body.append(target);
    const flush = async () => { await vue.nextTick(); await vue.nextTick(); };
    const mount = async (component) => {
      app = vue.createApp(component); app.use(pinia); app.provide(vue.ssrContextKey, { modules: new Set() }); app.mount(target); await flush();
    };
    const unmount = () => { app.unmount(); app = undefined; target.replaceChildren(); };

    const report = await load('/src/components/ReportStatistics.vue');
    await mount(report);
    const preview = target.querySelector('pre.report-paper').textContent;
    assert.match(preview, /实际已投入 \*\*3\.0h\*\*/);
    assert.match(preview, /计划\/预填 3\.0h/);
    assert.match(preview, /\[周期任务 · WI-\d+\] 每周分析（每周/);
    assert.doesNotMatch(preview, /每周分析（未开始/);
    assert.match(preview, /\[周期任务·WI-\d+\]/);
    store.worklogs.push({
      id: 'WL-DELETED-HISTORY', date: '2028-03-04', personId: 'U-ME', projectId: 'P-001',
      itemId: '', itemTitle: '已清理的测试需求', attributionMode: 'custom', contractId: 'CT-001',
      contractScope: 'in', hours: null, note: '保留的历史工作',
    });
    await flush();
    assert.match(target.querySelector('pre.report-paper').textContent, /已删除事项·已清理的测试需求/);
    [...target.querySelectorAll('button')].find((button) => button.textContent.includes('保存为可编辑报告')).click();
    await flush();
    assert.equal(store.reportSnapshots[0].entries.find((entry) => entry.worklogId === 'WL-DELETED-HISTORY').itemTitle, '已清理的测试需求');
    unmount();

    await load('/src/components/MentionEditor.vue');
    await load('/src/components/RecurringOccurrenceInput.vue');
    const worklogs = await load('/src/views/WorklogsView.vue');
    await mount(worklogs);
    const historyRow = [...target.querySelectorAll('tr')].find((element) => element.textContent.includes('保留的历史工作'));
    assert.match(historyRow.textContent, /已清理的测试需求（已删除）/);
    historyRow.querySelector('[title="编辑该条工作记录"]').click(); await flush();
    const editingRow = target.querySelector('tr.worklog-editing-row');
    assert.ok(editingRow, 'inline edit row uses dedicated styling class');
    assert.ok(editingRow.querySelector('.worklog-edit-attribution'), 'attribution selects use bounded container');
    const historyNote = editingRow.querySelector('[aria-label="编辑工作内容"]');
    assert.equal(historyNote.closest('.mention-editor')?.classList.contains('mention-editor--compact'), false, 'column flex edit note must not use horizontal compact flex-basis');
    assert.equal(historyNote.closest('.mention-editor')?.classList.contains('mention-editor--surface'), true, 'surface input mention editor preserves input background');
    assert.ok(historyNote.classList.contains('worklog-edit-note'));
    historyNote.value = '先选人 @李薇';
    historyNote.setSelectionRange(historyNote.value.length, historyNote.value.length);
    historyNote.dispatchEvent(new browser.Event('input', { bubbles: true }));
    await flush();
    historyNote.dispatchEvent(new browser.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    await flush();
    assert.ok(target.querySelector('tr.worklog-editing-row'), 'Enter selecting a mention must not exit inline edit');
    historyNote.value = '仅修改历史说明';
    historyNote.dispatchEvent(new browser.Event('input', { bubbles: true }));
    await flush();
    target.querySelector('[title="保存修改"]').click(); await flush();
    const savedHistory = store.worklogs.find((entry) => entry.id === 'WL-DELETED-HISTORY');
    assert.equal(savedHistory.note, '仅修改历史说明');
    assert.equal(savedHistory.contractId, 'CT-001');
    assert.equal(savedHistory.contractScope, 'in');
    assert.equal(savedHistory.attributionMode, 'custom', '编辑说明不能清除已冻结的合同归属');
    unmount();
    store.worklogs = store.worklogs.filter((entry) => entry.id !== 'WL-DELETED-HISTORY');

    store.cmdPaletteOpen = true;
    const command = await load('/src/components/CommandPaletteModal.vue');
    await mount(command);
    const search = target.querySelector('input');
    search.value = '每周分析';
    search.dispatchEvent(new browser.Event('input', { bubbles: true }));
    await flush();
    assert.match(target.textContent, /周期任务/);
    assert.doesNotMatch(target.textContent, /未开始/);
    unmount();

    store.aiOpen = true;
    const ai = await load('/src/components/AiDrawer.vue');
    await mount(ai);
    [...target.querySelectorAll('button')].find((button) => button.textContent.includes('截止与超期事项')).click();
    await flush();
    const response = store.aiHistory[store.aiHistory.length - 1].text;
    assert.match(response, /另有 1 个周期任务/);
    assert.match(response, /未安排时间 1 项/);
    assert.doesNotMatch(response, /未安排时间 3 项/);
    unmount();

    // Avoid rendering real Highcharts in happy-dom while inspecting the
    // actual options passed to the project's chart component.
    const chart = (await server.ssrLoadModule('/src/components/charts/PmChart.vue')).default;
    chart.render = (ctx) => vue.h('div', { class: 'chart-fixture', 'data-chart': JSON.stringify(ctx.$props.options.series ?? []) });
    await load('/src/features/analytics/AnalyticsBudgetTab.vue');
    await load('/src/features/analytics/AnalyticsDeliveryTab.vue');
    const analytics = await load('/src/views/ProjectAnalyticsView.vue');
    await mount(analytics);
    const chartCard = [...target.querySelectorAll('.panel-card')].find((element) => element.textContent.includes('事项状态分布'));
    assert.ok(chartCard);
    const series = JSON.parse(chartCard.querySelector('.chart-fixture').getAttribute('data-chart'));
    const slices = series[0].data;
    assert.equal(slices.find((slice) => slice.name === '周期任务').y, 2);
    assert.equal(slices.find((slice) => slice.name === '未开始')?.y ?? 0, 0, '周期任务不能计入未开始状态');
    assert.match(target.textContent, /周期任务/);
    [...target.querySelectorAll('button')].find((button) => button.textContent.includes('返回全局总览')).click();
    await flush();
    assert.match(target.textContent, /全局未关闭\s*2/);
    unmount();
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
