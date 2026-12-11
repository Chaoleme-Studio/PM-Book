'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { openDatabase, readWorkspaceFromDb, writeWorkspaceToDb, saveWorkspaceSafe } = require('../build/dist-electron/db.js');

test('historical worklog without date remains visible in all-history view', { timeout: 180000 }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pmbook-worklog-attribution-'));
  const dbPath = path.join(dir, 'workspace.db');
  const db = openDatabase(dbPath);
  const { Window } = await import('happy-dom');
  const browser = new Window({ url: 'http://localhost/' });
  const globals = ['window', 'document', 'Document', 'Node', 'Element', 'HTMLElement', 'ShadowRoot', 'SVGElement', 'Event', 'localStorage', 'getComputedStyle'];
  const previous = new Map(globals.map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const key of globals) Object.defineProperty(globalThis, key, { configurable: true, writable: true,
    value: key === 'window' ? browser : key === 'getComputedStyle' ? browser.getComputedStyle.bind(browser) : browser[key] });
  browser.desktop = {
    loadWorkspace: async () => ({ data: readWorkspaceFromDb(db), storagePath: dbPath, sampleMode: false, backups: [] }),
    saveWorkspace: async (data, options) => ({ ok: true, ...saveWorkspaceSafe(db, data, options) }),
    onExternalWorkspaceChange: () => () => {},
  };
  const env = { ...process.env, HOME: dir, USERPROFILE: dir, APPDATA: path.join(dir, 'appdata'),
    LOCALAPPDATA: path.join(dir, 'local'), XDG_CONFIG_HOME: path.join(dir, 'config'), XDG_DATA_HOME: path.join(dir, 'data'),
    XDG_CACHE_HOME: path.join(dir, 'cache'), TMPDIR: dir, NODE_NO_WARNINGS: '1' };
  delete env.PMBOOK_HOME; delete env.PMBOOK_DATA; delete env.PMBOOK_DB;
  const runRaw = (...args) => spawnSync(process.execPath, [path.resolve('scripts/pmbook-cli.mjs'), ...args, '--data', dbPath, '--json'],
    { cwd: process.cwd(), env, encoding: 'utf8', timeout: 45000 });
  const run = (...args) => {
    const result = runRaw(...args);
    assert.equal(result.status, 0, result.stderr);
    return JSON.parse(result.stdout);
  };
  let app, server, store;
  try {
    const { parse, compileScript, compileTemplate } = require('vue/compiler-sfc');
    const typescript = require('typescript');
    const vue = await import('vue');
    const { createPinia, setActivePinia } = await import('pinia');
    const { createServer } = await import('vite');
    server = await createServer({ configFile: path.resolve('vite.config.ts'), cacheDir: path.join(dir, 'vite'),
      server: { middlewareMode: true, hmr: false, ws: false, watch: null }, appType: 'custom', logLevel: 'silent' });
    async function loadComponent(file) {
      const descriptor = parse(fs.readFileSync(path.resolve(file), 'utf8')).descriptor;
      const bindings = compileScript(descriptor, { id: file }).bindings;
      const compiled = compileTemplate({ source: descriptor.template.content, filename: file, id: file,
        compilerOptions: { mode: 'function', bindingMetadata: bindings } });
      assert.deepEqual(compiled.errors, []);
      const component = (await server.ssrLoadModule(`/${file}`)).default;
      component.render = new Function('Vue', typescript.transpileModule(compiled.code,
        { compilerOptions: { target: typescript.ScriptTarget.ES2022 } }).outputText)(vue);
      return component;
    }
    await loadComponent('src/components/MentionEditor.vue');
    await loadComponent('src/components/MentionText.vue');
    await loadComponent('src/components/RecurringOccurrenceInput.vue');
    const view = await loadComponent('src/views/WorklogsView.vue');
    const { createSeedWorkspace } = await server.ssrLoadModule('/src/data/seed.ts');
    const { usePmBookStore, todayStr } = await server.ssrLoadModule('/src/stores/pmbook.ts');
    const data = createSeedWorkspace();
    data.workspaceUid = 'ws-worklog-attribution-ui-cli';
    data.worklogs = [];
    const today = todayStr();
    data.worklogs.push({ id: 'WL-LEGACY', date: today, personId: 'U-ME', projectId: 'P-001', itemId: 'WI-001',
      attributionMode: 'custom', contractId: 'CT-001', contractModuleId: 'MOD-001-01', contractScope: 'in',
      hours: 1, note: '旧记录明确范围' });
    data.worklogs.push({ id: 'WL-STALE', date: today, personId: 'U-ME', projectId: 'P-002', itemId: 'WI-001',
      hours: 1, note: '历史项目不匹配' });
    data.worklogs.unshift({ id:'WL-UNDATED', personId:'U-ME', projectId:'P-001', itemId:'WI-001', hours:8, note:'旧记录日期缺失' });
    data.worklogs.unshift({ id:'WL-EMPTYDATE', date:'', personId:'U-ME', projectId:'P-001', itemId:'WI-001', hours:5, note:'旧记录空日期' });
    const historical = data.worklogs.filter((row) => ['WL-STALE', 'WL-UNDATED', 'WL-EMPTYDATE'].includes(row.id));
    data.worklogs = data.worklogs.filter((row) => !historical.includes(row));
    writeWorkspaceToDb(db, data);
    db.exec('BEGIN IMMEDIATE');
    try { historical.forEach((row, index) => require('../packages/sqlite/src/worklogs.cjs').upsertWorklog(db, row, index - historical.length)); db.exec('COMMIT'); }
    catch (error) { db.exec('ROLLBACK'); throw error; }
    const pinia = createPinia();
    setActivePinia(pinia);
    store = usePmBookStore();
    assert.equal(await store.hydrate(), true);
    const root = browser.document.createElement('div');
    browser.document.body.append(root);
    const vueErrors = [];
    app = vue.createApp(view); app.config.errorHandler = (error) => vueErrors.push(error); app.use(pinia); app.provide(vue.ssrContextKey, { modules: new Set() }); app.mount(root);
    const flush = async () => { await vue.nextTick(); await vue.nextTick(); };
    const fill = async (selector, value) => {
      const el = root.querySelector(selector); assert.ok(el, selector); el.value = value;
      el.dispatchEvent(new browser.Event('input', { bubbles: true })); await flush();
    };
    const getLog = (id) => store.worklogs.find((entry) => entry.id === id);

    await flush();
    const group = root.querySelector('[aria-label="统计周期切换"]');
    const all = [...group.querySelectorAll('button')].find((button) => button.textContent.trim() === '全部历史');
    assert.ok(all);
    all.click(); await flush();
    assert.deepEqual(vueErrors.map((error) => String(error)), [], 'opening all history must not throw for absent historical date');
    for (const id of ['WL-UNDATED', 'WL-EMPTYDATE']) {
      const before = JSON.parse(JSON.stringify(getLog(id)));
      const row = [...root.querySelectorAll('tr.worklog-table-row')].find((entry) => entry.textContent.includes(before.note));
      assert.ok(row, `visible worklog ${id}`);
      row.querySelector('[title="编辑该条工作记录"]').click(); await flush();
      await fill('[aria-label="编辑工作内容"]', `仅修改正文 ${id}`);
      root.querySelector('[title="保存修改"]').click(); await flush();
      assert.equal(getLog(id).note, before.note, '修改记录前应先补全有效日期');
      assert.ok(root.querySelector('[aria-label="编辑工作内容"]'), '校验失败时编辑框应保留');
      root.querySelector('[title="取消编辑"]').click(); await flush();
      assert.equal(Object.prototype.hasOwnProperty.call(getLog(id), 'date'), Object.prototype.hasOwnProperty.call(before, 'date'));
      assert.equal(getLog(id).date, before.date);
      assert.equal(await store.flushPendingPersistence(), true);
      const stored = readWorkspaceFromDb(db).worklogs.find((log) => log.id === id);
      assert.equal(Object.prototype.hasOwnProperty.call(stored, 'date'), Object.prototype.hasOwnProperty.call(before, 'date'));
      assert.equal(stored.date, before.date);
    }
    assert.match(root.textContent, /未设置日期/);
    const cliList = spawnSync(process.execPath, [path.resolve('scripts/pmbook-cli.mjs'), 'worklogs', 'list', '--data', dbPath],
      { cwd: process.cwd(), env, encoding: 'utf8', timeout: 45000 });
    assert.equal(cliList.status, 0, cliList.stderr);
    assert.match(cliList.stdout, /未设置日期/);
    const summary = run('analytics', 'summary', '--range', 'all');
    assert.equal(summary.totalHours, 15, '无日期记录依然进入全部范围的实际总工时');
    assert.equal(summary.extraHours, 0, '无日期记录不能当成同一天计算加班');

    const chart = (await server.ssrLoadModule('/src/components/charts/PmChart.vue')).default;
    chart.render = () => vue.h('div', { class: 'chart-fixture' });
    async function mountView(file) {
      app.unmount(); root.replaceChildren();
      const component = await loadComponent(file);
      app = vue.createApp(component); app.config.errorHandler = (error) => vueErrors.push(error);
      app.use(pinia); app.provide(vue.ssrContextKey, { modules: new Set() }); app.mount(root); await flush();
    }
    await mountView('src/views/CalendarView.vue');
    await loadComponent('src/features/analytics/AnalyticsBudgetTab.vue');
    await loadComponent('src/features/analytics/AnalyticsDeliveryTab.vue');
    await mountView('src/views/ProjectAnalyticsView.vue');
    const analyticsAll = [...root.querySelectorAll('button')].find((button) => button.textContent.trim() === '全部');
    assert.ok(analyticsAll); analyticsAll.click(); await flush();
    await mountView('src/views/HoursDashboardView.vue');
    const hoursAll = [...root.querySelectorAll('button')].find((button) => button.textContent.trim() === '全部');
    assert.ok(hoursAll); hoursAll.click(); await flush();
    const metrics = [...root.querySelectorAll('.metric-tile .metric-value')].map((entry) => entry.textContent.trim());
    assert.equal(metrics[0], '15.0h', '全部范围计入无日期实际工时');
    assert.equal(metrics[1], '1 天', '无日期工时不能额外计算成一天');
    assert.equal(metrics[2], '2.0h', '日均只按有日期的工时计算');
    const rule = store.getHolidayRule(today);
    const weekday = new Date(`${today}T12:00:00`).getDay();
    const restDay = rule ? rule.type === 'holiday' : weekday === 0 || weekday === 6;
    assert.equal(metrics[3], restDay ? '2.0h' : '0.0h', '无日期工时不能算作加班');
    assert.match(root.textContent, /2 条未设置有效日期/);
    await mountView('src/components/ReportStatistics.vue');
    const monthly = [...root.querySelectorAll('button')].find((button) => button.textContent.trim() === '月报生成');
    assert.ok(monthly); monthly.click(); await flush();
    store.freezeMonthlySnapshot(today.slice(0, 7));
    assert.deepEqual(vueErrors.map((error) => String(error)), [], 'calendar, analytics and reports must tolerate undated records');

  } finally {
    app?.unmount();
    if (store) { await store.flushPendingPersistence(); store.$dispose(); }
    if (server) await server.close();
    await browser.happyDOM.close();
    for (const [key, descriptor] of previous) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete globalThis[key];
    }
    db.close();
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
