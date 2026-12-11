'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { openDatabase, readWorkspaceFromDb, writeWorkspaceToDb, saveWorkspaceSafe } = require('../build/dist-electron/db.js');

test('simultaneously changing target and scope follows the new item without retaining old module', { timeout: 180000 }, async () => {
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
    for (const source of ['GUI','STORE','CLI']) for (const kind of ['CHANGE','SAME','EXPLICIT']) {
      data.worklogs.push({id:`WL-${source}-${kind}`,date:today,personId:'U-ME',projectId:'P-001',itemId:'WI-001',attributionMode:'custom',contractId:'CT-001',contractModuleId:'MOD-001-01',contractScope:'in',hours:1,note:`${source} ${kind} 原模块`});
    }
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
    const edit = async (logId) => {
      await flush();
      const log = store.worklogs.find((entry) => entry.id === logId);
      const row = [...root.querySelectorAll('tr.worklog-table-row')].find((entry) => entry.textContent.includes(log.note));
      assert.ok(row, log.note); row.querySelector('[title="编辑该条工作记录"]').click(); await flush();
      return root.querySelector('tr.worklog-editing-row');
    };
    const save = async () => { root.querySelector('[title="保存修改"]').click(); await flush(); };
    const getLog = (id) => store.worklogs.find((entry) => entry.id === id);
    const attr = (id) => resolveWorklogAttribution(getLog(id), new Map(store.workItems.map((item) => [item.id, item])), store.contracts);

    await flush();
    const issues=[];
    const check=(id, itemId, moduleId, label)=>{
      const log=getLog(id), attribution=attr(id);
      if (log.itemId!==itemId || log.contractScope!=='out' || attribution.contractModuleId!==moduleId)
        issues.push({id,label,itemId:log.itemId,mode:log.attributionMode,scope:log.contractScope,module:attribution.contractModuleId,storedModule:log.contractModuleId});
    };
    await edit('WL-GUI-CHANGE');
    await pick('[aria-label="编辑关联事项或会议"]','WI-009');
    await pick('[aria-label="编辑合同范围"]','out');
    await save(); check('WL-GUI-CHANGE','WI-009','MOD-004','GUI change item and scope');
    await edit('WL-GUI-SAME');
    await pick('[aria-label="编辑合同范围"]','out');
    await save(); check('WL-GUI-SAME','WI-001','MOD-001-01','GUI scope only');
    await edit('WL-GUI-EXPLICIT');
    await pick('[aria-label="编辑关联事项或会议"]','WI-009');
    await pick('[aria-label="编辑所属合同功能模块"]','MOD-002');
    await pick('[aria-label="编辑合同范围"]','out');
    await save(); check('WL-GUI-EXPLICIT','WI-009','MOD-002','GUI change item with explicitly selected module');
    assert.equal(store.updateWorklog('WL-STORE-EXPLICIT',{itemId:'WI-009',attributionMode:'custom',contractId:'CT-001',contractModuleId:'MOD-002',contractScope:'out'}),true);
    check('WL-STORE-EXPLICIT','WI-009','MOD-002','store change item with explicitly selected module');
    assert.equal(store.updateWorklog('WL-STORE-CHANGE',{itemId:'WI-009',contractScope:'out'}),true);
    check('WL-STORE-CHANGE','WI-009','MOD-004','store change item and scope');
    assert.equal(store.updateWorklog('WL-STORE-SAME',{contractScope:'out'}),true);
    check('WL-STORE-SAME','WI-001','MOD-001-01','store scope only');
    assert.equal(await store.flushPendingPersistence(),true);
    run('worklogs','update','--id','WL-CLI-CHANGE','--item','WI-009','--scope','out');
    run('worklogs','update','--id','WL-CLI-SAME','--scope','out');
    run('worklogs','update','--id','WL-CLI-EXPLICIT','--item','WI-009','--module','MOD-002','--scope','out');
    assert.equal(await store.retrySyncOrHydrate(),true);
    check('WL-CLI-CHANGE','WI-009','MOD-004','CLI change item and scope');
    check('WL-CLI-SAME','WI-001','MOD-001-01','CLI scope only');
    check('WL-CLI-EXPLICIT','WI-009','MOD-002','CLI change item with explicitly selected module');
    assert.deepEqual(issues,[], 'changed target and scope must follow new item; scope-only must retain module');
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
