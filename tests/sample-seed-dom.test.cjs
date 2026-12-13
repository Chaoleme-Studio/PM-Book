const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

test('new sample has calendar spans and module milestones without changing the empty workspace', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pmbook-sample-seed-'));
  const { Window } = await import('happy-dom');
  const browser = new Window({ url: 'http://localhost/' });
  const globals = ['window', 'document', 'Node', 'Element', 'HTMLElement', 'SVGElement', 'Event', 'localStorage', 'getComputedStyle'];
  const previous = new Map(globals.map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const key of globals) {
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value: key === 'window' ? browser : key === 'getComputedStyle' ? browser.getComputedStyle.bind(browser) : browser[key] });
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
    const { createEmptyWorkspace, createSeedWorkspace, PM_ACCEPTANCE_CHECKLIST, PM_LIFECYCLE_FOLDERS } = await server.ssrLoadModule('/src/data/seed.ts');
    assert.equal(createEmptyWorkspace().workItems.length, 0);
    assert.equal(createEmptyWorkspace().milestones.length, 0);
    assert.equal(PM_ACCEPTANCE_CHECKLIST.length, 17);
    assert.ok(PM_ACCEPTANCE_CHECKLIST.every((entry) => entry.folder === '04 工作记录'));
    assert.ok(PM_LIFECYCLE_FOLDERS.includes('04 工作记录'));

    const RealDate = globalThis.Date;
    try {
      for (const today of ['2026-02-28', '2026-12-31', '2027-01-01']) {
        const time = new RealDate(`${today}T12:00:00`).getTime();
        globalThis.Date = class extends RealDate {
          constructor(...args) { super(...(args.length ? args : [time])); }
          static now() { return time; }
        };
        const sample = createSeedWorkspace();
        const pinnedProjects = sample.projects.filter((project) => project.pinned);
        assert.deepEqual(pinnedProjects.map((project) => project.id), ['P-001'], 'sample should keep only one pinned project so auto-recommendation works');
        assert.ok(sample.projects.every((project) => project.rootPath === ''), 'sample projects must not contain OS-specific hardcoded paths');
        assert.ok(sample.files.every((file) => !['04-项目档案', '08-研发与交付', '06-事项资料', '07-会议记录', '10-汇报与沟通', '03-合同与付款', '11-验收与移交'].includes(file.folder)), 'sample files must use V2 folders');
        assert.ok((sample.notes ?? []).length >= 2, 'sample workspace should include initial notes');
        assert.ok(sample.reportSnapshots[0]?.entries?.length > 0 && sample.reportSnapshots[0]?.referenceIds?.itemIds?.length > 0, 'sample report snapshot should include V2 frozen entries and references');
        assert.ok(sample.workItems.filter((entry) => entry.recurrence).every((entry) => entry.status === '进行中'));
        const item = sample.workItems.find((entry) => entry.id === 'WI-017');
        assert.ok(item.startDate < today && item.endDate > today);
        assert.equal(item.ownerId, 'U-ME');
        assert.equal(item.contractModuleId, 'MOD-001-02');
        assert.deepEqual(sample.milestones.slice(0, 3).map((entry) => entry.id), ['MS-001', 'MS-002', 'MS-003']);
        for (const moduleId of ['MOD-001-02', 'MOD-003-01']) {
          assert.deepEqual(sample.milestones.filter((entry) => entry.contractModuleId === moduleId).map((entry) => entry.phase), ['试运行', '上线', '验收']);
        }
      }
    } finally {
      globalThis.Date = RealDate;
    }

    const loadClientComponent = async (name, area = 'views') => {
      const filename = `src/${area}/${name}.vue`;
      const descriptor = parse(fs.readFileSync(path.resolve(filename), 'utf8')).descriptor;
      const bindings = compileScript(descriptor, { id: `sample-${name}` }).bindings;
      const compiled = compileTemplate({ source: descriptor.template.content, filename, id: `sample-${name}`, compilerOptions: { mode: 'function', bindingMetadata: bindings } });
      assert.deepEqual(compiled.errors, []);
      const component = (await server.ssrLoadModule(`/${filename}`)).default;
      const code = typescript.transpileModule(compiled.code, { compilerOptions: { target: typescript.ScriptTarget.ES2022 } }).outputText;
      component.render = new Function('Vue', code)(vue);
      return component;
    };
    const { usePmBookStore } = await server.ssrLoadModule('/src/stores/pmbook.ts');
    const pinia = createPinia();
    setActivePinia(pinia);
    store = usePmBookStore();
    store.$patch(createSeedWorkspace());
    const productionBefore = JSON.stringify({ items: store.workItems, milestones: store.milestones });
    assert.equal(store.supplementSampleTimeline(), false, 'production must never be supplemented');
    assert.equal(JSON.stringify({ items: store.workItems, milestones: store.milestones }), productionBefore);
    store.isSampleMode = true;
    const occupiedItem = { ...store.workItems.find((item) => item.id === 'WI-017'), sampleFixtureKey: undefined, title: '用户自建示例事项' };
    const occupiedMilestone = { ...store.milestones.find((item) => item.id === 'MS-004'), sampleFixtureKey: undefined, title: '用户自建示例节点' };
    store.workItems = [...store.workItems.filter((item) => !item.sampleFixtureKey), occupiedItem];
    store.milestones = [...store.milestones.filter((item) => !item.sampleFixtureKey), occupiedMilestone];
    assert.equal(store.supplementSampleTimeline(), true);
    assert.equal(store.workItems.find((item) => item.id === 'WI-017').title, '用户自建示例事项');
    assert.equal(store.milestones.find((item) => item.id === 'MS-004').title, '用户自建示例节点');
    assert.notEqual(store.workItems.find((item) => item.sampleFixtureKey === 'module-schedule-v1').id, 'WI-017');
    assert.equal(store.milestones.filter((item) => item.sampleFixtureKey).length, 6);
    const once = JSON.stringify({ items: store.workItems, milestones: store.milestones });
    assert.equal(store.supplementSampleTimeline(), true);
    assert.equal(JSON.stringify({ items: store.workItems, milestones: store.milestones }), once, 'repeated supplement is idempotent');
    const { openDatabase, writeWorkspaceToDb, readWorkspaceFromDb } = require('../build/dist-electron/db.js');
    const sampleDbPath = path.join(dir, 'sample.db');
    let sampleDb = openDatabase(sampleDbPath);
    // The test intentionally removes sample tasks while retaining their history.
    const diskFixture = JSON.parse(JSON.stringify(store.$state));
    const itemIds = new Set(diskFixture.workItems.map((item) => item.id));
    const historicalLogs = diskFixture.worklogs.filter((entry) => entry.itemId && !itemIds.has(entry.itemId));
    diskFixture.worklogs = diskFixture.worklogs.filter((entry) => !entry.itemId || itemIds.has(entry.itemId));
    writeWorkspaceToDb(sampleDb, diskFixture);
    sampleDb.exec('BEGIN IMMEDIATE');
    try {
      const { upsertWorklog } = require('../packages/sqlite/src/worklogs.cjs');
      for (const entry of historicalLogs) upsertWorklog(sampleDb, entry, store.worklogs.findIndex((row) => row.id === entry.id));
      sampleDb.exec('COMMIT');
    } catch (error) { sampleDb.exec('ROLLBACK'); throw error; }
    sampleDb.close();
    sampleDb = openDatabase(sampleDbPath);
    const reopened = readWorkspaceFromDb(sampleDb);
    sampleDb.close();
    store.$patch(reopened);
    store.isSampleMode = true;
    const afterReload = JSON.stringify({ items: store.workItems, milestones: store.milestones });
    assert.equal(store.supplementSampleTimeline(), true);
    assert.equal(JSON.stringify({ items: store.workItems, milestones: store.milestones }), afterReload, 'idempotency survives SQLite reload');
    store.contracts.find((contract) => contract.id === 'CT-001').modules.find((module) => module.id === 'MOD-001-02').name = '被修改的模块';
    const mismatch = JSON.stringify({ items: store.workItems, milestones: store.milestones });
    assert.equal(store.supplementSampleTimeline(), false, 'changed sample module must block');
    assert.equal(JSON.stringify({ items: store.workItems, milestones: store.milestones }), mismatch);
    store.$patch(createSeedWorkspace());
    const target = browser.document.createElement('div');
    browser.document.body.append(target);
    // Vite's SSR-loaded child component only has ssrRender. Compile its real
    // client template before mounting CalendarView, just like the view itself.
    await loadClientComponent('MentionEditor', 'components');
    await loadClientComponent('MentionText', 'components');
    const vueWarnings = [];
    const mount = async (name) => {
      app?.unmount();
      app = vue.createApp(await loadClientComponent(name));
      app.config.warnHandler = (message, _instance, trace) => vueWarnings.push(`${message}${trace}`);
      app.use(pinia);
      app.provide(vue.ssrContextKey, { modules: new Set() });
      app.mount(target);
      await vue.nextTick();
    };
    await mount('CalendarView');
    assert.ok(target.querySelector('textarea[aria-label="工作内容说明"]'), 'the real mention editor must render its textarea');
    assert.deepEqual(vueWarnings, [], 'mounting the calendar must not emit Vue warnings');
    assert.ok([...target.querySelectorAll('[title]')].some((element) => element.title.includes('路网监测接口联调与验收准备（示例排期）') && element.title.includes(' ~ ')), 'default month should render the explicit multiday item');
    assert.match(target.textContent, /直接关联二期付款 35% 节点/, 'WI-009 summary should display on calendar today view');
    const fixedWeek = target.querySelector('[aria-label="本周固定事项"]');
    assert.ok(fixedWeek);
    for (const title of ['每周四设备标准化定量分析', '每周五项目风险回顾', '每月投入与人天复核']) {
      assert.ok(fixedWeek.textContent.includes(title), `默认日历未显示周期示例 ${title}`);
    }
    const projectFilter = target.querySelector('[aria-label="筛选项目"]');
    const personFilter = target.querySelector('[aria-label="筛选人员"]');
    projectFilter.value = 'P-001'; projectFilter.dispatchEvent(new browser.Event('change', { bubbles: true }));
    personFilter.value = 'U-ME'; personFilter.dispatchEvent(new browser.Event('change', { bubbles: true }));
    await vue.nextTick();
    assert.equal(fixedWeek.querySelectorAll('button.source-row').length, 3, '本人及示例项目筛选下仍显示三条周期示例');
    await mount('MilestonesView');
    assert.match(target.textContent, /二期核心需求与外部感知数据方案终审/);
    const button = [...target.querySelectorAll('button')].find((element) => element.textContent.trim() === '合同功能时间轴');
    assert.ok(button);
    button.click();
    await vue.nextTick();
    for (const title of ['路网监测功能试运行', '路网监测功能上线', '路网监测功能验收', '信号配时与效果评估试运行', '信号配时与效果评估上线', '信号配时与效果评估验收']) {
      assert.ok([...target.querySelectorAll('.module-gantt__point')].some((point) => point.title.includes(title)), `missing milestone ${title}`);
    }
    assert.ok([...target.querySelectorAll('.module-gantt__range')].some((bar) => bar.title.includes('路网监测接口联调与验收准备')));
    assert.deepEqual(vueWarnings, [], 'mounting the milestone view must not emit Vue warnings');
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
