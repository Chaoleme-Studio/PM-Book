'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { openDatabase, readWorkspaceFromDb, writeWorkspaceToDb, saveWorkspaceSafe } = require('../build/dist-electron/db.js');

test('cross-project form describes the actual inherited module and scope', { timeout: 180000 }, async () => {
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
    await loadComponent('src/components/RecurringOccurrenceInput.vue');
    const view = await loadComponent('src/views/WorklogsView.vue');
    const { createSeedWorkspace } = await server.ssrLoadModule('/src/data/seed.ts');
    const { usePmBookStore, todayStr } = await server.ssrLoadModule('/src/stores/pmbook.ts');
    const { resolveWorklogAttribution } = await server.ssrLoadModule('/packages/core/src/hierarchyRollup.ts');
    const data = createSeedWorkspace();
    data.workspaceUid = 'ws-worklog-attribution-ui-cli';
    data.worklogs = [];
    const today = todayStr();
    data.worklogs.push({ id: 'WL-LEGACY', date: today, personId: 'U-ME', projectId: 'P-001', itemId: 'WI-001',
      attributionMode: 'custom', contractId: 'CT-001', contractModuleId: 'MOD-001-01', contractScope: 'in',
      hours: 1, note: '旧记录明确范围' });
    data.worklogs.push({ id: 'WL-STALE', date: today, personId: 'U-ME', projectId: 'P-002', itemId: 'WI-001',
      hours: 1, note: '历史项目不匹配' });
    data.worklogs.push({id:'WL-CROSS-LABEL',date:today,personId:'U-ME',projectId:'P-003',itemId:'WI-001',attributionMode:'inherit',hours:1,note:'跨项目标签测试'});
    data.contracts.push({id:'CT-P3',projectId:'P-003',name:'第三项目合同',modules:[],clauses:[]});
    data.worklogs.push({id:'WL-CROSS-CONTRACT',date:today,personId:'U-ME',projectId:'P-003',itemId:'WI-001',attributionMode:'inherit',contractId:'CT-P3',hours:1,note:'跨项目已有合同'});
    // Create the mismatched row as pre-existing history, not as a new
    // worklog through the now-validating workspace command.
    const stale = data.worklogs.find((row) => row.id === 'WL-STALE');
    data.worklogs = data.worklogs.filter((row) => row.id !== 'WL-STALE');
    writeWorkspaceToDb(db, data);
    db.exec('BEGIN IMMEDIATE');
    try { require('../packages/sqlite/src/worklogs.cjs').upsertWorklog(db, stale, data.worklogs.length); db.exec('COMMIT'); }
    catch (error) { db.exec('ROLLBACK'); throw error; }
    const pinia = createPinia();
    setActivePinia(pinia);
    store = usePmBookStore();
    assert.equal(await store.hydrate(), true);
    const root = browser.document.createElement('div');
    browser.document.body.append(root);
    app = vue.createApp(view); app.use(pinia); app.provide(vue.ssrContextKey, { modules: new Set() }); app.mount(root);
    const flush = async () => { await vue.nextTick(); await vue.nextTick(); };
    const pick = async (selector, value) => {
      const el = root.querySelector(selector); assert.ok(el, selector); el.value = value;
      el.dispatchEvent(new browser.Event('change', { bubbles: true })); await flush();
      assert.equal(el.value, value, `${selector} has option ${value}`);
    };
    const fill = async (selector, value) => {
      const el = root.querySelector(selector); assert.ok(el, selector); el.value = value;
      el.dispatchEvent(new browser.Event('input', { bubbles: true })); await flush();
    };
    const compose = async (targetId, moduleId, text) => {
      await pick('[aria-label="关联事项或会议"]', targetId);
      if (moduleId) await pick('[aria-label="所属合同功能模块"]', moduleId);
      await fill('[aria-label="工作内容"]', text);
      root.querySelector('form.worklog-card').dispatchEvent(new browser.Event('submit', { bubbles: true, cancelable: true }));
      await flush();
      const log = store.worklogs.find((entry) => entry.note === text); assert.ok(log, text); return log;
    };
    const edit = async (logId) => {
      await flush();
      const log = store.worklogs.find((entry) => entry.id === logId);
      const row = [...root.querySelectorAll('tr.worklog-table-row')].find((entry) => entry.textContent.includes(log.note));
      assert.ok(row, log.note); row.querySelector('[title="编辑该条工作记录"]').click(); await flush();
      return root.querySelector('tr.worklog-editing-row');
    };
    const getLog = (id) => store.worklogs.find((entry) => entry.id === id);
    const attr = (id) => resolveWorklogAttribution(getLog(id), new Map(store.workItems.map((item) => [item.id, item])), store.contracts);

    await flush();
    await pick('[aria-label="归属项目"]','P-003');
    await pick('[aria-label="关联事项或会议"]','WI-001');
    const optionText = (selector, option) => root.querySelector(`${selector} option[value="${option}"]`)?.textContent.trim();
    const composerModule = optionText('[aria-label="所属合同功能模块"]','__INHERIT__');
    const composerScope = optionText('[aria-label="合同范围"]','__AUTO__');
    const gui = await compose('WI-001',null,'新建跨项目标签');
    assert.equal(attr(gui.id).contractModuleId,''); assert.equal(attr(gui.id).contractScope,'out');
    await edit('WL-CROSS-LABEL');
    const editModule = optionText('[aria-label="编辑所属合同功能模块"]','__INHERIT__');
    const editScope = optionText('[aria-label="编辑合同范围"]','__AUTO__');
    assert.equal(attr('WL-CROSS-LABEL').contractModuleId,''); assert.equal(attr('WL-CROSS-LABEL').contractScope,'out');
    await pick('[aria-label="编辑归属项目"]','P-001');
    const matchingModule = optionText('[aria-label="编辑所属合同功能模块"]','__INHERIT__');
    const matchingScope = optionText('[aria-label="编辑合同范围"]','__AUTO__');
    root.querySelector('[title="取消编辑"]').click(); await flush();
    await edit('WL-CROSS-CONTRACT');
    const contractModule = optionText('[aria-label="编辑所属合同功能模块"]','__INHERIT__');
    const contractScope = optionText('[aria-label="编辑合同范围"]','__AUTO__');
    assert.equal(attr('WL-CROSS-CONTRACT').contractId,'CT-P3');
    assert.equal(attr('WL-CROSS-CONTRACT').contractModuleId,''); assert.equal(attr('WL-CROSS-CONTRACT').contractScope,'in');
    const labels = {composerModule, composerScope, editModule, editScope, matchingModule, matchingScope, contractModule, contractScope};
    const issues = [];
    if (!/未关联合同模块|未归属|不属于/.test(composerModule)) issues.push('composerModule');
    if (!/合同外/.test(composerScope)) issues.push('composerScope');
    if (!/未关联合同模块|未归属|不属于/.test(editModule)) issues.push('editModule');
    if (!/合同外/.test(editScope)) issues.push('editScope');
    if (!/路网运行态势实时监测/.test(matchingModule)) issues.push('matchingModule');
    if (!/合同内/.test(matchingScope)) issues.push('matchingScope');
    if (!/未关联合同模块|未归属|不属于/.test(contractModule)) issues.push('contractModule');
    if (!/合同内/.test(contractScope)) issues.push('contractScope');

    assert.deepEqual(issues,[],JSON.stringify(labels));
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
