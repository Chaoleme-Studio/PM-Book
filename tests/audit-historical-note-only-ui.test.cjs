'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { openDatabase, readWorkspaceFromDb, writeWorkspaceToDb, saveWorkspaceSafe } = require('../build/dist-electron/db.js');

test('historical worklogs preserve untouched fields through note-only UI edit', { timeout: 180000 }, async () => {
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
    const data = createSeedWorkspace();
    data.workspaceUid = 'ws-worklog-attribution-ui-cli';
    data.worklogs = [];
    const today = todayStr();
    data.worklogs.push({ id: 'WL-LEGACY', date: today, personId: 'U-ME', projectId: 'P-001', itemId: 'WI-001',
      attributionMode: 'custom', contractId: 'CT-001', contractModuleId: 'MOD-001-01', contractScope: 'in',
      hours: 1, note: '旧记录明确范围' });
    data.worklogs.push({ id: 'WL-STALE', date: today, personId: 'U-ME', projectId: 'P-002', itemId: 'WI-001',
      hours: 1, note: '历史项目不匹配' });
    data.worklogs.push({ id: 'WL-NOPROJ', date: today, personId: 'U-ME', projectId: '', itemId: 'WI-001', attributionMode: 'inherit', hours: 1, note: '旧记录无项目' });
    data.worklogs.push({ id: 'WL-NOPERSON', date: today, personId: '', projectId: 'P-001', itemId: 'WI-001', attributionMode: 'inherit', hours: 1, note: '旧记录无人员' });
    data.worklogs.push({ id: 'WL-MTGSTALE', date: today, personId: 'U-ME', projectId: 'P-002', itemId: '', meetingId: 'MTG-001', attributionMode: 'inherit', hours: 1, note: '历史会议项目不匹配' });
    data.worklogs.push({ id: 'WL-CLI-MISSING', date: today, itemId: 'WI-001', attributionMode: 'inherit', hours: 1, note: '旧 CLI 缺失人员项目' });
    data.worklogs.push({ id: 'WL-CLI-EMPTY', date: today, personId: '', projectId: '', itemId: 'WI-001', attributionMode: 'inherit', hours: 1, note: '旧 CLI 空人员项目' });
    data.worklogs.push({ id: 'WL-MISSING', date: today, itemId: 'WI-001', attributionMode: 'inherit', hours: 1, note: '旧记录缺失人员项目' });
    data.worklogs.push({ id: 'WL-MTGEMPTY', date: today, personId: '', projectId: '', itemId: '', meetingId: 'MTG-001', attributionMode: 'inherit', hours: 1, note: '旧会议空人员项目' });
    data.worklogs.push({ id: 'WL-EXPLICIT', date: today, personId: '', projectId: '', itemId: 'WI-001', attributionMode: 'inherit', hours: 1, note: '显式设置人员项目' });
    data.worklogs.push({ id: 'WL-HOURS25', date: today, personId: 'U-ME', projectId: 'P-001', itemId: 'WI-001', attributionMode: 'inherit', hours: 2.5, note: '已登记小时' });
    data.worklogs.push({ id: 'WL-HOURS0', date: today, personId: 'U-ME', projectId: 'P-001', itemId: 'WI-001', attributionMode: 'inherit', hours: null, note: '待补小时' });
    data.worklogs.push({ id: 'WL-INVALID', date: today, personId: 'U-ME', projectId: 'P-001', itemId: 'WI-001', attributionMode: 'inherit', hours: 25.5, note: '需要修正的工时' });
    // Seed the old rows through the repository as pre-existing history; the
    // workspace command now rejects creating these invalid associations anew.
    const historicalRows = data.worklogs;
    data.worklogs = [];
    writeWorkspaceToDb(db, data);
    const { upsertWorklog } = require('../packages/sqlite/src/worklogs.cjs');
    db.exec('BEGIN IMMEDIATE');
    try { historicalRows.forEach((row, index) => upsertWorklog(db, row, index)); db.exec('COMMIT'); }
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
    const edit = async (logId) => {
      await flush();
      const log = store.worklogs.find((entry) => entry.id === logId);
      const row = [...root.querySelectorAll('tr.worklog-table-row')].find((entry) => entry.textContent.includes(log.note));
      assert.ok(row, log.note); row.querySelector('[title="编辑该条工作记录"]').click(); await flush();
      return root.querySelector('tr.worklog-editing-row');
    };
    const save = async () => { root.querySelector('[title="保存修改"]').click(); await flush(); };
    const getLog = (id) => store.worklogs.find((entry) => entry.id === id);

    const changes = [];
    for (const id of ['WL-LEGACY', 'WL-STALE', 'WL-NOPROJ', 'WL-NOPERSON', 'WL-MTGSTALE', 'WL-MISSING', 'WL-MTGEMPTY', 'WL-HOURS25', 'WL-HOURS0']) {
      const before = JSON.parse(JSON.stringify(getLog(id)));
      await edit(id);
      if (id === 'WL-NOPROJ') {
        const control = root.querySelector('[aria-label="编辑归属项目"]');
        if (control?.value !== '') changes.push({id, error: 'historical empty project displays differently', shown: control?.value});
      }
      if (id === 'WL-NOPERSON') {
        const control = root.querySelector('[aria-label="编辑执行人"]');
        if (control?.value !== '') changes.push({id, error: 'historical empty person displays differently', shown: control?.value});
      }
      const updatedNote = `仅修改正文 ${id}`;
      await fill('[aria-label="编辑工作内容"]', updatedNote);
      await save();
      const after = JSON.parse(JSON.stringify(getLog(id)));
      if (after.note !== updatedNote) changes.push({id, error: 'note not saved', before, after});
      before.note = updatedNote;
      if (JSON.stringify(before) !== JSON.stringify(after)) changes.push({id, error: 'unexpected fields changed', before, after});
      assert.equal(await store.flushPendingPersistence(), true);
      const stored = readWorkspaceFromDb(db).worklogs.find((log) => log.id === id);
      if (stored.note !== updatedNote) changes.push({id, error: 'note not persisted', stored});
      const cliNote = `CLI 仅修改正文 ${id}`;
      const result = runRaw('worklogs', 'update', '--id', id, '--note', cliNote);
      if (result.status !== 0) changes.push({id, error: 'CLI note update failed', stderr: result.stderr});
      else {
        const cliStored = readWorkspaceFromDb(db).worklogs.find((log) => log.id === id);
        const relevant = ({createdBy: _createdBy, updatedBy: _updatedBy, source: _source, ...rest}) => rest;
        const expected = relevant({ ...stored, note: cliNote });
        if (JSON.stringify(expected) !== JSON.stringify(relevant(cliStored))) changes.push({id, error: 'CLI changed unrelated business fields', before: expected, after: cliStored});
        assert.equal(await store.retrySyncOrHydrate(), true);
      }
    }
    for (const id of ['WL-CLI-MISSING', 'WL-CLI-EMPTY']) {
      const before = readWorkspaceFromDb(db).worklogs.find((log) => log.id === id);
      const cliNote = `CLI 仅修改正文 ${id}`;
      const result = runRaw('worklogs', 'update', '--id', id, '--note', cliNote);
      if (result.status !== 0) changes.push({id, error: 'CLI note update failed', stderr: result.stderr});
      else {
        const after = readWorkspaceFromDb(db).worklogs.find((log) => log.id === id);
        const relevant = ({createdBy: _createdBy, updatedBy: _updatedBy, source: _source, ...rest}) => rest;
        const expected = relevant({ ...before, note: cliNote });
        if (JSON.stringify(expected) !== JSON.stringify(relevant(after))) changes.push({id, error: 'CLI changed unrelated business fields', before: expected, after});
      }
    }
    await edit('WL-INVALID');
    await fill('[aria-label="编辑工作内容"]', '修改内容');
    await save();
    assert.equal(getLog('WL-INVALID').note, '需要修正的工时');
    assert.equal(getLog('WL-INVALID').hours, 25.5);
    await fill('[aria-label="编辑工时"]', '3');
    await save();
    assert.equal(getLog('WL-INVALID').note, '修改内容');
    assert.equal(getLog('WL-INVALID').hours, 3);
    assert.equal(await store.flushPendingPersistence(), true);
    assert.equal(readWorkspaceFromDb(db).worklogs.find((log) => log.id === 'WL-INVALID').hours, 3);
    await edit('WL-EXPLICIT');
    await pick('[aria-label="编辑归属项目"]', 'P-001');
    await pick('[aria-label="编辑执行人"]', 'U-ME');
    await fill('[aria-label="编辑工作内容"]', '显式选择项目和人员');
    await save();
    assert.equal(getLog('WL-EXPLICIT').projectId, 'P-001');
    assert.equal(getLog('WL-EXPLICIT').personId, 'U-ME');
    assert.equal(await store.flushPendingPersistence(), true);
    const explicitlySelected = readWorkspaceFromDb(db).worklogs.find((log) => log.id === 'WL-EXPLICIT');
    assert.equal(explicitlySelected.projectId, 'P-001');
    assert.equal(explicitlySelected.personId, 'U-ME');
    const cliSelection = runRaw('worklogs', 'update', '--id', 'WL-CLI-EMPTY', '--project', 'P-001', '--person', 'U-ME');
    assert.equal(cliSelection.status, 0, cliSelection.stderr);
    const cliSelected = readWorkspaceFromDb(db).worklogs.find((log) => log.id === 'WL-CLI-EMPTY');
    assert.equal(cliSelected.projectId, 'P-001');
    assert.equal(cliSelected.personId, 'U-ME');
    assert.deepEqual(changes, [], 'editing historical worklog note must not rewrite historical fields');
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
