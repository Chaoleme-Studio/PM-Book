'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { openDatabase, readWorkspaceFromDb, saveWorkspaceSafe, writeWorkspaceToDb } = require('../build/dist-electron/db.js');

test('settings storage tab remains open across actual workspace changes and failed switches', { timeout: 60000 }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pmbook-settings-switch-'));
  const { Window } = await import('happy-dom');
  const browser = new Window({ url: 'http://localhost/' });
  const globals = ['window', 'document', 'Document', 'ShadowRoot', 'Node', 'Element', 'HTMLElement', 'SVGElement', 'Event', 'localStorage', 'getComputedStyle'];
  const previous = new Map(globals.map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const key of globals) Object.defineProperty(globalThis, key, { configurable: true, writable: true,
    value: key === 'window' ? browser : key === 'getComputedStyle' ? browser.getComputedStyle.bind(browser) : browser[key] });
  let prodDb, sampleDb, server, app, store, rejectSample = false;
  const homeSwitches = [];
  try {
    const vue = await import('vue');
    const { createPinia, setActivePinia } = await import('pinia');
    const { createServer } = await import('vite');
    const { parse, compileScript, compileTemplate } = require('vue/compiler-sfc');
    const typescript = require('typescript');
    server = await createServer({ configFile: path.resolve('vite.config.ts'), cacheDir: path.join(dir, 'vite'),
      server: { middlewareMode: true, hmr: false, ws: false, watch: null }, appType: 'custom', logLevel: 'silent' });
    const componentFile = 'src/views/SettingsView.vue';
    const descriptor = parse(fs.readFileSync(path.resolve(componentFile), 'utf8')).descriptor;
    const compiled = compileTemplate({ source: descriptor.template.content, filename: componentFile, id: componentFile,
      compilerOptions: { mode: 'function', bindingMetadata: compileScript(descriptor, { id: componentFile }).bindings } });
    assert.deepEqual(compiled.errors, []);
    const SettingsView = (await server.ssrLoadModule('/src/views/SettingsView.vue')).default;
    SettingsView.render = new Function('Vue', typescript.transpileModule(compiled.code,
      { compilerOptions: { target: typescript.ScriptTarget.ES2022 } }).outputText)(vue);
    const { usePmBookStore } = await server.ssrLoadModule('/src/stores/pmbook.ts');
    const { createEmptyWorkspace } = await server.ssrLoadModule('/src/data/seed.ts');
    const prodPath = path.join(dir, 'prod.db'), samplePath = path.join(dir, 'sample.db');
    prodDb = openDatabase(prodPath); sampleDb = openDatabase(samplePath);
    const prod = createEmptyWorkspace();
    prod.workspaceUid = 'settings-prod';
    prod.hoursPerDay = 7;
    prod.tabs = [{ id: 'T-prod', route: 'settings', projectId: null, label: '设置', color: '#000000' }];
    prod.activeTabId = 'T-prod';
    const sample = createEmptyWorkspace();
    sample.workspaceUid = 'settings-sample';
    sample.hoursPerDay = 9;
    sample.tabs = [{ id: 'T-sample', route: 'cockpit', projectId: null, label: '指挥中心', color: '#000000' }];
    sample.activeTabId = 'T-sample';
    writeWorkspaceToDb(prodDb, prod); writeWorkspaceToDb(sampleDb, sample);
    browser.desktop = {
      loadWorkspace: async (options) => {
        if (options?.sampleMode && rejectSample) throw new Error('隔离库不可用');
        return { data: readWorkspaceFromDb(options?.sampleMode ? sampleDb : prodDb),
          storagePath: options?.sampleMode ? samplePath : prodPath, sampleMode: Boolean(options?.sampleMode), backups: [] };
      },
      saveWorkspace: async (data, options) => ({ ok: true, ...saveWorkspaceSafe(options?.sampleMode ? sampleDb : prodDb, data, options) }),
      getSettings: async () => ({}),
      getHomeDir: async () => dir,
      setSetting: async () => ({}),
      switchHome: async (mode) => { homeSwitches.push({ mode, savedHours: readWorkspaceFromDb(prodDb).hoursPerDay }); return false; },
    };
    const pinia = createPinia(); setActivePinia(pinia); store = usePmBookStore();
    assert.equal(await store.hydrate(false), true);
    const root = browser.document.createElement('div'); browser.document.body.append(root);
    const wrapper = vue.defineComponent({ setup: () => () => store.activeTab.route === 'settings'
      ? vue.h(SettingsView, { key: `${store.activeTab.id}-${store.activeTab.route}` })
      : vue.h('div', { id: 'other-page' }, store.activeTab.route) });
    app = vue.createApp(wrapper); app.use(pinia); app.provide(vue.ssrContextKey, { modules: new Set() }); app.mount(root);
    const waitFor = async (predicate, message) => {
      for (let i = 0; i < 500; i++) {
        await vue.nextTick();
        if (predicate()) return;
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      assert.fail(message);
    };
    const clickText = (label) => {
      const button = [...root.querySelectorAll('button')].find((entry) => entry.textContent.trim().includes(label));
      assert.ok(button, label); button.click();
    };
    clickText('数据存储与工作区');
    await waitFor(() => root.querySelector('#settings-panel-storage'), '未打开存储标签');
    store.setHoursPerDay(6);
    clickText('迁移完整数据目录');
    await waitFor(() => homeSwitches.length === 1 && !store.workspaceTransitionLabel, '完整数据目录迁移未执行');
    assert.deepEqual(homeSwitches[0], { mode: 'move', savedHours: 6 }, '目录切换前必须保存待写入的工作区');
    clickText('切换到已有数据目录');
    await waitFor(() => homeSwitches.length === 2 && !store.workspaceTransitionLabel, '已有数据目录切换未执行');
    assert.equal(homeSwitches[1].mode, 'use');
    store.setHoursPerDay(7);
    assert.equal(await store.flushPendingPersistence(), true);
    clickText('进入隔离示例工作区');
    await waitFor(() => store.isSampleMode && store.activeTab.route === 'settings' && root.querySelector('#settings-panel-storage'),
      '切入示例库后未回到设置的存储标签');
    assert.equal(store.activeWorkspaceNamespace, 'sample:settings-sample');
    assert.equal(readWorkspaceFromDb(prodDb).workspaceUid, 'settings-prod');
    assert.equal(store.hoursPerDay, 9);
    store.navigate('items');
    await waitFor(() => store.activeTab.route === 'items' && root.querySelector('#other-page'), '离开设置页未成功');
    store.navigate('settings');
    await waitFor(() => root.querySelector('#settings-panel-storage'), '返回设置页应保留存储标签');
    clickText('切回真实生产工作区');
    await waitFor(() => !store.isSampleMode && store.activeTab.route === 'settings' && root.querySelector('#settings-panel-storage'),
      '切回正式库后未回到设置的存储标签');
    assert.equal(store.activeWorkspaceNamespace, 'prod:settings-prod');
    assert.equal(readWorkspaceFromDb(sampleDb).workspaceUid, 'settings-sample');
    assert.equal(store.hoursPerDay, 7);
    assert.equal(readWorkspaceFromDb(prodDb).hoursPerDay, 7);
    assert.equal(readWorkspaceFromDb(sampleDb).hoursPerDay, 9);

    rejectSample = true;
    clickText('进入隔离示例工作区');
    await waitFor(() => !store.workspaceTransitionLabel && store.toasts.some((entry) => entry.level === 'error'), '读取失败未结束');
    assert.equal(store.isSampleMode, false);
    assert.ok(root.querySelector('#settings-panel-storage'), '切换失败应保留存储标签');
    assert.equal(await store.flushPendingPersistence(), false, '读取失败后应阻止落盘');
    assert.equal(readWorkspaceFromDb(prodDb).workspaceUid, 'settings-prod');
  } finally {
    app?.unmount(); if (store) await store.flushPendingPersistence(); store?.$dispose(); await server?.close();
    prodDb?.close(); sampleDb?.close(); await browser.happyDOM.close();
    for (const [key, descriptor] of previous) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor); else delete globalThis[key];
    }
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 });
  }
});
