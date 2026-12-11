'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { openDatabase, readWorkspaceFromDb, writeWorkspaceToDb, saveWorkspaceSafe } = require('../build/dist-electron/db.js');

test('worklog scope and meeting attribution remain consistent across UI, SQLite and CLI', { timeout: 180000 }, async () => {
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
      contractId: 'CT-001', attributionMode: 'custom', contractModuleId: 'MOD-001-01', contractScope: 'in',
      hours: 1, note: '旧记录明确范围' });
    data.worklogs.push({ id: 'WL-STALE', date: today, personId: 'U-ME', projectId: 'P-002', itemId: 'WI-001',
      hours: 1, note: '历史项目不匹配' });
    data.worklogs.push({ id: 'WL-OLD-CONTRACT', date: today, personId: 'U-ME', projectId: 'P-001', itemId: 'WI-003',
      attributionMode: 'inherit', contractId: 'CT-001', hours: 1, note: '旧记录明确合同' });
    // Simulate an already-existing mismatched historical record without allowing
    // creation of a new one through the validating workspace API.
    const stale = data.worklogs.find((row) => row.id === 'WL-STALE');
    data.worklogs = data.worklogs.filter((row) => row.id !== 'WL-STALE');
    writeWorkspaceToDb(db, data);
    db.exec('BEGIN IMMEDIATE');
    try { require('../packages/sqlite/src/worklogs.cjs').upsertWorklog(db, stale, data.worklogs.length); db.exec('COMMIT'); }
    catch (error) { db.exec('ROLLBACK'); throw error; }
    const originalReports = JSON.parse(JSON.stringify(readWorkspaceFromDb(db).reportSnapshots));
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
    const save = async () => { root.querySelector('[title="保存修改"]').click(); await flush(); };
    const getLog = (id) => store.worklogs.find((entry) => entry.id === id);
    const attr = (id) => resolveWorklogAttribution(getLog(id), new Map(store.workItems.map((item) => [item.id, item])), store.contracts);

    await flush();
    assert.deepEqual(attr('WL-OLD-CONTRACT'), { projectId: 'P-001', contractId: 'CT-001', contractModuleId: '', contractScope: 'in' });
    assert.equal(getLog('WL-OLD-CONTRACT').attributionMode, 'inherit');
    await edit('WL-OLD-CONTRACT');
    const oldContractLabel = root.querySelector('[aria-label="编辑所属合同功能模块"] option[value="__INHERIT__"]').textContent;
    assert.ok(oldContractLabel.includes(store.contracts.find((entry) => entry.id === 'CT-001').name),
      '历史工时显式合同需出现在自动归属预览中');
    assert.match(root.querySelector('[aria-label="编辑合同范围"] option[value="__AUTO__"]').textContent, /合同内/);
    root.querySelector('[title="取消编辑"]').click(); await flush();
    const gui = await compose('WI-001', 'MOD-001-01', '桌面自选模块自动范围');
    assert.equal(gui.attributionMode, 'custom');
    assert.equal(gui.contractModuleId, 'MOD-001-01');
    assert.equal(gui.contractScope, undefined, 'UI 明示默认跟随时不能固化当前模块范围');
    assert.equal(await store.flushPendingPersistence(), true);
    const cli = run('worklogs', 'add', '--item', 'WI-001', '--module', 'MOD-001-01', '--note', 'CLI 自选模块自动范围').worklog;
    assert.equal(cli.contractScope, undefined);
    assert.equal(await store.retrySyncOrHydrate(), true);
    assert.equal(attr(gui.id).contractScope, 'in');
    assert.equal(attr(cli.id).contractScope, 'in');

    // Editing an existing in/out value must preserve it, even if it equals the
    // current default. The explicit mode and selected module also survive.
    await edit('WL-LEGACY');
    assert.equal(root.querySelector('[aria-label="编辑合同范围"]').value, 'in');
    await fill('[aria-label="编辑工作内容"]', '旧记录只改说明');
    await save();
    assert.equal(getLog('WL-LEGACY').attributionMode, 'custom');
    assert.equal(getLog('WL-LEGACY').contractModuleId, 'MOD-001-01');
    assert.equal(getLog('WL-LEGACY').contractScope, 'in');
    assert.equal(await store.flushPendingPersistence(), true);
    store.updateContractModule('CT-001', 'MOD-001-01', { scope: 'out' });
    assert.equal(await store.flushPendingPersistence(), true);
    assert.equal(attr(gui.id).contractScope, 'out');
    assert.equal(attr(cli.id).contractScope, 'out');
    assert.equal(attr('WL-LEGACY').contractScope, 'in');
    assert.equal(readWorkspaceFromDb(db).worklogs.find((log) => log.id === 'WL-LEGACY').contractScope, 'in');

    await edit(gui.id);
    await pick('[aria-label="编辑合同范围"]', 'in');
    await save();
    assert.equal(getLog(gui.id).contractScope, 'in');
    await edit(gui.id);
    await pick('[aria-label="编辑所属合同功能模块"]', 'MOD-005');
    await save();
    assert.equal(attr(gui.id).contractModuleId, 'MOD-005');
    assert.equal(attr(gui.id).contractScope, 'in', '更换模块保留用户明确范围');
    await edit(gui.id);
    await pick('[aria-label="编辑合同范围"]', '__AUTO__');
    await save();
    assert.equal(getLog(gui.id).contractScope, undefined);
    assert.equal(attr(gui.id).contractScope, 'out');
    await edit(gui.id);
    await pick('[aria-label="编辑所属合同功能模块"]', 'MOD-002');
    await save();
    assert.equal(attr(gui.id).contractModuleId, 'MOD-002');
    assert.equal(attr(gui.id).contractScope, 'in');

    // The UI can explicitly return an old fixed value to automatic following.
    await edit('WL-LEGACY');
    await pick('[aria-label="编辑合同范围"]', '__AUTO__');
    await save();
    assert.equal(getLog('WL-LEGACY').contractScope, undefined);
    assert.equal(getLog('WL-LEGACY').attributionMode, 'custom', '只改范围不重写归属模式');
    assert.equal(getLog('WL-LEGACY').contractModuleId, 'MOD-001-01', '只改范围不重写显式模块字段');
    assert.equal(attr('WL-LEGACY').contractModuleId, 'MOD-001-01', '显式模块归属保持不变');
    assert.equal(await store.flushPendingPersistence(), true);
    await edit('WL-LEGACY');
    assert.equal(root.querySelector('[aria-label="编辑合同范围"]').value, '__AUTO__');
    root.querySelector('[title="取消编辑"]').click(); await flush();

    run('worklogs', 'update', '--id', cli.id, '--scope', 'in');
    assert.equal(run('worklogs', 'update', '--id', cli.id, '--module', 'MOD-005').worklog.contractScope, 'in');
    assert.equal(run('worklogs', 'update', '--id', cli.id, '--scope', 'auto').worklog.contractScope, undefined);
    assert.equal(await store.retrySyncOrHydrate(), true);
    assert.equal(attr(cli.id).contractScope, 'out');
    run('worklogs', 'update', '--id', cli.id, '--module', 'MOD-002');
    assert.equal(await store.retrySyncOrHydrate(), true);
    assert.equal(attr(cli.id).contractModuleId, 'MOD-002');
    assert.equal(attr(cli.id).contractScope, 'in');

    // Meeting records are inherit by default at both entry points; a later
    // task association inherits its module. Explicitly unassigned stays so.
    const meeting = await compose('meeting:MTG-001', null, '桌面会议默认归属');
    assert.equal(meeting.attributionMode, 'inherit');
    assert.equal(await store.flushPendingPersistence(), true);
    const cliMeeting = run('worklogs', 'add', '--meeting', 'MTG-001', '--note', 'CLI 会议默认归属').worklog;
    assert.equal(cliMeeting.attributionMode, 'inherit');
    assert.equal(await store.retrySyncOrHydrate(), true);
    await edit(meeting.id);
    await pick('[aria-label="编辑合同范围"]', 'out');
    await save();
    await edit(meeting.id);
    await pick('[aria-label="编辑关联事项或会议"]', 'WI-001');
    assert.equal(root.querySelector('[aria-label="编辑所属合同功能模块"]').value, '__INHERIT__');
    await save();
    assert.equal(getLog(meeting.id).attributionMode, 'inherit');
    assert.equal(attr(meeting.id).contractModuleId, 'MOD-001-02');
    assert.equal(attr(meeting.id).contractScope, 'out', '改绑任务保留明确范围');
    assert.equal(await store.flushPendingPersistence(), true);
    run('worklogs', 'update', '--id', cliMeeting.id, '--scope', 'out');
    run('worklogs', 'update', '--id', cliMeeting.id, '--item', 'WI-001');
    assert.equal(await store.retrySyncOrHydrate(), true);
    assert.equal(attr(cliMeeting.id).contractModuleId, 'MOD-001-02');
    assert.equal(attr(cliMeeting.id).contractScope, 'out');

    const detached = await compose('meeting:MTG-001', '__UNASSIGNED__', '桌面会议明确不归属');
    assert.equal(detached.attributionMode, 'unassigned');
    assert.equal(detached.contractScope, undefined);
    assert.equal(await store.flushPendingPersistence(), true);
    const cliDetached = run('worklogs', 'add', '--meeting', 'MTG-001', '--module', 'none', '--note', 'CLI 会议明确不归属').worklog;
    assert.equal(cliDetached.attributionMode, 'unassigned');
    assert.equal(cliDetached.contractScope, undefined);
    assert.equal(await store.retrySyncOrHydrate(), true);
    await edit(detached.id);
    await pick('[aria-label="编辑关联事项或会议"]', 'WI-001');
    assert.equal(root.querySelector('[aria-label="编辑所属合同功能模块"]').value, '__UNASSIGNED__');
    await save();
    assert.equal(getLog(detached.id).attributionMode, 'unassigned');
    assert.equal(attr(detached.id).contractModuleId, '');
    assert.equal(await store.flushPendingPersistence(), true);
    run('worklogs', 'update', '--id', cliDetached.id, '--item', 'WI-001');
    assert.equal(await store.retrySyncOrHydrate(), true);
    assert.equal(getLog(cliDetached.id).attributionMode, 'unassigned');
    assert.equal(attr(cliDetached.id).contractModuleId, '');
    await edit(detached.id);
    await pick('[aria-label="编辑合同范围"]', 'in');
    await save();
    assert.equal(getLog(detached.id).contractScope, 'in');
    await edit(detached.id);
    await pick('[aria-label="编辑合同范围"]', '__AUTO__');
    await save();
    assert.equal(getLog(detached.id).contractScope, undefined);
    assert.equal(attr(detached.id).contractScope, 'out');
    assert.equal(await store.flushPendingPersistence(), true);

    // Cross-project links are accepted only when the target names that
    // project; unchanged legacy mismatches may still have their note edited.
    const cross = store.addWorklog('P-003', 'WI-001', 1, '跨项目登记', today, 'U-ME', false);
    assert.ok(cross);
    assert.deepEqual(attr(cross.id), { projectId: 'P-003', contractId: '', contractModuleId: '', contractScope: 'out' });
    const crossMeeting = store.addWorklog('P-008', '', 1, '跨项目会议登记', today, 'U-ME', false,
      { meetingId: 'MTG-001', attributionMode: 'custom', contractId: 'CT-001', contractModuleId: 'MOD-001-01' });
    assert.equal(crossMeeting, null, '会议工时不能显式归入其他项目的合同模块');
    const autoCrossMeeting = store.addWorklog('P-008', '', 1, '跨项目会议自动归属', today, 'U-ME', false,
      { meetingId: 'MTG-001' });
    assert.ok(autoCrossMeeting);
    assert.equal(attr(autoCrossMeeting.id).contractId, '');
    const originalCrossMeeting = JSON.parse(JSON.stringify(autoCrossMeeting));
    assert.equal(store.updateWorklog(autoCrossMeeting.id, { note: '不能写入', attributionMode: 'custom',
      contractId: 'CT-001', contractModuleId: 'MOD-001-01' }), false);
    assert.deepEqual(JSON.parse(JSON.stringify(getLog(autoCrossMeeting.id))), originalCrossMeeting,
      '合同项目不匹配时不能部分更新说明');
    const desktopContractOnly = store.addWorklog('P-001', 'WI-003', 1, '桌面仅选合同', today, 'U-ME', false,
      { contractId: 'CT-001' });
    assert.ok(desktopContractOnly);
    assert.equal(desktopContractOnly.attributionMode, 'custom');
    assert.deepEqual(attr(desktopContractOnly.id), { projectId: 'P-001', contractId: 'CT-001', contractModuleId: '', contractScope: 'in' });
    assert.equal(store.addWorklog('P-002', 'WI-001', 1, '项目不匹配', today, 'U-ME', false), null);
    assert.equal(store.updateWorklog('WL-STALE', { note: '桌面修订历史说明' }), true);
    assert.equal(getLog('WL-STALE').projectId, 'P-002');
    const guiRebind = store.addWorklog('P-001', 'WI-001', 1, '桌面同次改绑及范围', today, 'U-ME', false,
      { attributionMode: 'custom', contractId: 'CT-001', contractModuleId: 'MOD-002' });
    assert.ok(guiRebind);
    assert.equal(store.updateWorklog(guiRebind.id, { itemId: 'WI-009', contractScope: 'out' }), true);
    assert.equal(attr(guiRebind.id).contractModuleId, 'MOD-004', '改绑与设置范围必须同时生效');
    assert.equal(attr(guiRebind.id).contractScope, 'out');
    assert.equal(await store.flushPendingPersistence(), true);
    assert.equal(run('worklogs', 'add', '--item', 'WI-001', '--project', 'P-003', '--note', 'CLI 跨项目登记').worklog.projectId, 'P-003');
    const cliContractOnly = run('worklogs', 'add', '--item', 'WI-003', '--project', 'P-001', '--contract', 'CT-001', '--note', 'CLI 仅选合同').worklog;
    assert.equal(cliContractOnly.attributionMode, 'custom');
    assert.equal(cliContractOnly.contractId, 'CT-001');
    assert.equal(cliContractOnly.contractModuleId, undefined);
    const cliAutoCrossMeeting = run('worklogs', 'add', '--meeting', 'MTG-001', '--project', 'P-008',
      '--note', 'CLI 跨项目会议自动归属').worklog;
    const invalidMeetingEdit = runRaw('worklogs', 'update', '--id', cliAutoCrossMeeting.id,
      '--contract', 'CT-001', '--module', 'MOD-001-01', '--note', 'CLI 不能写入');
    assert.notEqual(invalidMeetingEdit.status, 0);
    assert.equal(readWorkspaceFromDb(db).worklogs.find((entry) => entry.id === cliAutoCrossMeeting.id).note, 'CLI 跨项目会议自动归属');
    const cliRebind = run('worklogs', 'add', '--item', 'WI-001', '--module', 'MOD-002', '--note', 'CLI 同次改绑及范围').worklog;
    run('worklogs', 'update', '--id', cliRebind.id, '--item', 'WI-009', '--scope', 'out');
    const invalidMeetingContract = runRaw('worklogs', 'add', '--meeting', 'MTG-001', '--project', 'P-008', '--contract', 'CT-001',
      '--module', 'MOD-001-01', '--note', 'CLI 跨项目会议登记');
    assert.notEqual(invalidMeetingContract.status, 0);
    assert.match(invalidMeetingContract.stderr, /工作记录项目 P-008 与合同 CT-001 不一致/);
    const invalidProject = runRaw('worklogs', 'add', '--item', 'WI-001', '--project', 'P-002', '--note', 'CLI 项目不匹配');
    assert.notEqual(invalidProject.status, 0);
    assert.match(invalidProject.stderr, /所选项目与关联对象不匹配/);
    assert.equal(run('worklogs', 'update', '--id', 'WL-STALE', '--note', 'CLI 修订历史说明').worklog.projectId, 'P-002');
    assert.equal(await store.retrySyncOrHydrate(), true);
    assert.deepEqual(attr(cliContractOnly.id), { projectId: 'P-001', contractId: 'CT-001', contractModuleId: '', contractScope: 'in' });
    assert.equal(attr(cliRebind.id).contractModuleId, 'MOD-004');
    assert.equal(attr(cliRebind.id).contractScope, 'out');
    assert.equal(store.updateWorklog(cross.id, { contractId: 'CT-001' }), false,
      '不允许把 P-003 工作记录改到 P-001 的合同');

    // Both entry points reject an explicitly conflicting contract/module pair
    // before changing a note or creating a record.
    assert.equal(store.addWorklog('P-001', 'WI-001', 1, '错误合同模块', today, 'U-ME', false,
      { attributionMode: 'custom', contractId: 'CT-002', contractModuleId: 'MOD-001-01' }), null);
    const before = JSON.parse(JSON.stringify(getLog(gui.id)));
    assert.equal(store.updateWorklog(gui.id, { note: '不能写入', attributionMode: 'custom',
      contractId: 'CT-002', contractModuleId: 'MOD-001-01' }), false);
    assert.deepEqual(JSON.parse(JSON.stringify(getLog(gui.id))), before);
    const invalidContract = runRaw('worklogs', 'add', '--item', 'WI-001', '--contract', 'CT-002',
      '--module', 'MOD-001-01', '--note', 'CLI 错误合同模块');
    assert.notEqual(invalidContract.status, 0);
    assert.match(invalidContract.stderr, /功能模块 MOD-001-01 不属于合同 CT-002/);
    const invalidScope = runRaw('worklogs', 'update', '--id', cli.id, '--scope', 'invalid');
    assert.notEqual(invalidScope.status, 0);
    assert.match(invalidScope.stderr, /无效参数 --scope/);
    assert.equal(readWorkspaceFromDb(db).worklogs.find((entry) => entry.id === cli.id).contractScope, undefined);
    const help = spawnSync(process.execPath, [path.resolve('scripts/pmbook-cli.mjs'), '--help'],
      { cwd: process.cwd(), env, encoding: 'utf8', timeout: 45000 });
    assert.equal(help.status, 0, help.stderr);
    assert.match(help.stdout, /worklogs update[^\n]*--scope in\|out\|auto/);
    assert.equal(await store.flushPendingPersistence(), true);
    const analytics = run('analytics', 'summary', '--range', 'all');
    const rollup = store.computeScopedRollup(store.worklogs);
    for (const key of ['totalHours', 'plannedHours', 'inContractHours', 'outContractHours', 'unassignedModuleHours']) {
      assert.equal(analytics[key], Number(rollup[key].toFixed(1)), `${key}: 桌面与 CLI 统计一致`);
    }
    assert.deepEqual(JSON.parse(JSON.stringify(readWorkspaceFromDb(db).reportSnapshots)), originalReports,
      '共享解析调整不能修改已保存的报告');
    const report = await loadComponent('src/components/ReportStatistics.vue');
    app.unmount(); root.replaceChildren();
    app = vue.createApp(report); app.use(pinia); app.provide(vue.ssrContextKey, { modules: new Set() }); app.mount(root);
    await flush();
    await pick('[aria-label="汇报项目范围"]', '');
    const reportText = root.querySelector('pre.report-paper').textContent;
    assert.ok(reportText.includes(`合同内投入：**${rollup.inContractHours.toFixed(1)}h**`));
    assert.ok(reportText.includes(`合同外投入：**${rollup.outContractHours.toFixed(1)}h**`));
    assert.ok(reportText.includes(`未关联合同模块的工作：**${rollup.unassignedModuleHours.toFixed(1)}h**`));
    assert.equal(db.prepare('PRAGMA quick_check').get().quick_check, 'ok');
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
