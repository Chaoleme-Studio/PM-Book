const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { openDatabase, readWorkspaceFromDb, writeWorkspaceToDb, saveWorkspaceSafe, deleteWorkItemAtomic } = require('../build/dist-electron/db.js');

test('inspector deletes transactionally through Store and SQLite, preserving children and worklogs by default', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pmbook-delete-store-'));
  const dbPath = path.join(dir, 'workspace.db');
  const db = openDatabase(dbPath);
  const other = openDatabase(dbPath);
  const { Window } = await import('happy-dom');
  const browser = new Window({ url: 'http://localhost/' });
  const globals = ['window', 'document', 'Document', 'ShadowRoot', 'Node', 'Element', 'HTMLElement', 'SVGElement', 'Event', 'localStorage', 'getComputedStyle'];
  const previous = new Map(globals.map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const key of globals) Object.defineProperty(globalThis, key, { configurable: true, writable: true, value: key === 'window' ? browser : browser[key] });
  let server; let app; let store; let failSave = false; let request;
  browser.desktop = {
    loadWorkspace: async () => ({ data: readWorkspaceFromDb(db), storagePath: dbPath, sampleMode: false, backups: [] }),
    saveWorkspace: async (data, options) => failSave ? { ok: false, error: '模拟保存失败' } : { ok: true, ...saveWorkspaceSafe(db, data, options) },
    deleteWorkItem: async (options) => { request = options; return deleteWorkItemAtomic(db, options); },
    onExternalWorkspaceChange: () => () => {},
  };
  const waitUntil = async (predicate, reason) => {
    for (let i = 0; i < 100 && !predicate(); i += 1) await new Promise((resolve) => setTimeout(resolve, 10));
    assert.ok(predicate(), reason);
  };
  try {
    const { parse, compileScript, compileTemplate } = require('vue/compiler-sfc');
    const ts = require('typescript');
    const vue = await import('vue');
    const { createPinia, setActivePinia } = await import('pinia');
    const { createServer } = await import('vite');
    server = await createServer({ configFile: path.resolve('vite.config.ts'), cacheDir: path.join(dir, 'vite'), server: { middlewareMode: true, hmr: false, ws: false, watch: null }, appType: 'custom', logLevel: 'silent' });
    const loadComponent = async (file) => {
      const source = fs.readFileSync(path.resolve(file), 'utf8');
      const descriptor = parse(source).descriptor;
      const bindings = compileScript(descriptor, { id: file }).bindings;
      const compiled = compileTemplate({ source: descriptor.template.content, filename: file, id: file, compilerOptions: { mode: 'function', bindingMetadata: bindings } });
      assert.deepEqual(compiled.errors, []);
      const component = (await server.ssrLoadModule(`/${file}`)).default;
      component.render = new Function('Vue', ts.transpileModule(compiled.code, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText)(vue);
      return component;
    };
    for (const file of ['src/components/MentionEditor.vue', 'src/components/MentionText.vue', 'src/components/RecurringOccurrenceInput.vue', 'src/features/inspector/RecurringItemEditor.vue']) await loadComponent(file);
    const inspector = await loadComponent('src/components/InspectorPanel.vue');
    const { createSeedWorkspace } = await server.ssrLoadModule('/src/data/seed.ts');
    const { usePmBookStore } = await server.ssrLoadModule('/src/stores/pmbook.ts');
    const initial = createSeedWorkspace();
    initial.workspaceUid = 'ws-delete-store';
    writeWorkspaceToDb(db, initial);
    const pinia = createPinia();
    setActivePinia(pinia);
    store = usePmBookStore();
    assert.equal(await store.hydrate(), true);
    const projectId = store.projects[0].id;
    const root = store.createWorkItem({ title: '其他模块的上级', type: '需求', projectId, contractId: 'CT-001', contractModuleId: 'MOD-002', contractScope: 'in', openInInspector: false });
    const parent = store.createWorkItem({ title: '待删除需求', type: '需求', projectId, parentId: root.id, contractId: 'CT-001', contractModuleId: 'MOD-001', contractScope: 'out', openInInspector: false });
    const child = store.createWorkItem({ title: '保留子任务', type: '任务', projectId, parentId: parent.id, openInInspector: false });
    const independentChild = store.createWorkItem({ title: '不归属合同的子任务', type: '任务', projectId, parentId: parent.id, attributionMode: 'unassigned', openInInspector: false });
    const log = store.addWorklog(projectId, parent.id, 2, '需要保留的工作记录', '2028-01-05', 'U-ME', false);
    assert.ok(root && parent && child && independentChild && log);
    assert.equal(await store.flushPendingPersistence(), true);

    // A failed save prevents even presenting a destructive confirmation.
    store.createPerson({ name: '尚未保存人员' });
    failSave = true;
    assert.equal(await store.prepareWorkItemDeletion(parent.id), null);
    assert.ok(store.people.some((person) => person.name === '尚未保存人员'));
    assert.ok(readWorkspaceFromDb(db).workItems.some((item) => item.id === parent.id));
    failSave = false;
    assert.equal(await store.flushPendingPersistence(), true);

    // A concurrent writer after preview invalidates the confirmation without any partial delete.
    const preview = await store.prepareWorkItemDeletion(parent.id);
    assert.ok(preview);
    const beforeExternal = readWorkspaceFromDb(other);
    const external = structuredClone(beforeExternal);
    external.workItems.find((item) => item.id === parent.id).summary = '其他窗口刚刚更新';
    saveWorkspaceSafe(other, external, { baseRevision: beforeExternal.revision, baseSnapshot: beforeExternal, expectedWorkspaceUid: beforeExternal.workspaceUid });
    assert.equal(await store.deleteWorkItem(preview, { deleteChildren: false, deleteWorklogs: false }), false);
    assert.ok(store.workItems.some((item) => item.id === parent.id));
    assert.ok(readWorkspaceFromDb(db).workItems.some((item) => item.id === parent.id));
    assert.equal(await store.retrySyncOrHydrate(), true);
    assert.equal(store.workItems.find((item) => item.id === parent.id).summary, '其他窗口刚刚更新');

    store.openInspector('item', parent.id);
    const target = browser.document.createElement('div');
    browser.document.body.append(target);
    app = vue.createApp(inspector); app.use(pinia); app.provide(vue.ssrContextKey, { modules: new Set() }); app.mount(target); await vue.nextTick();
    const deleteButton = target.querySelector('[aria-label="删除需求"]');
    assert.ok(deleteButton);
    deleteButton.click();
    await waitUntil(() => browser.document.querySelector('[role="dialog"]'), '删除确认未打开');
    const dialog = browser.document.querySelector('[role="dialog"]');
    const choices = [...dialog.querySelectorAll('input[type="checkbox"]')];
    assert.equal(choices.length, 2);
    assert.ok(choices.every((choice) => !choice.checked), '子项和工时默认都保留');
    assert.match(dialog.textContent, /本地原文件及历史报告保留/);
    [...dialog.querySelectorAll('button')].find((button) => button.textContent.trim() === '确认删除').click();
    await waitUntil(() => !store.workItems.some((item) => item.id === parent.id), '删除结果未同步到内存');
    assert.equal(request.deleteChildren, false);
    assert.equal(request.deleteWorklogs, false);
    const retainedChild = store.workItems.find((item) => item.id === child.id);
    assert.equal(retainedChild.parentId, root.id);
    assert.equal(retainedChild.contractId, 'CT-001');
    assert.equal(retainedChild.contractModuleId, 'MOD-001');
    assert.equal(retainedChild.contractScope, 'out');
    assert.equal(store.workItems.find((item) => item.id === independentChild.id).attributionMode, 'unassigned');
    let savedLog = store.worklogs.find((entry) => entry.id === log.id);
    assert.equal(savedLog.itemId, '');
    assert.equal(savedLog.itemTitle, '待删除需求');
    assert.deepEqual(readWorkspaceFromDb(db).worklogs.find((entry) => entry.id === log.id), JSON.parse(JSON.stringify(savedLog)));

    assert.equal(store.updateWorklog(log.id, { itemId: child.id }), true);
    savedLog = store.worklogs.find((entry) => entry.id === log.id);
    assert.equal(savedLog.itemTitle, undefined, '变更关联后不能沿用旧事项标题');
    assert.equal(await store.flushPendingPersistence(), true);
    assert.equal(readWorkspaceFromDb(db).worklogs.find((entry) => entry.id === log.id).itemTitle, undefined);

    // A direct child can keep the same effective scope while a grandchild's
    // different module would otherwise fall back to its own default scope.
    const root2 = store.createWorkItem({ title: '模块根', type: '需求', projectId, contractId: 'CT-001', contractModuleId: 'MOD-001', openInInspector: false });
    const middle = store.createWorkItem({ title: '中间需求', type: '需求', projectId, parentId: root2.id, contractScope: 'in', openInInspector: false });
    const child2 = store.createWorkItem({ title: '继承需求', type: '需求', projectId, parentId: middle.id, openInInspector: false });
    const grandchild = store.createWorkItem({ title: '不同模块的后代', type: '任务', projectId, parentId: child2.id, contractId: 'CT-001', contractModuleId: 'MOD-005', openInInspector: false });
    const { resolveItemAttribution } = await server.ssrLoadModule('/packages/core/src/hierarchyRollup.ts');
    const effective = (id) => resolveItemAttribution(store.workItems.find((item) => item.id === id), new Map(store.workItems.map((item) => [item.id, item])), store.contracts);
    const before = effective(grandchild.id);
    assert.equal(before.contractScope, 'in');
    assert.equal(await store.flushPendingPersistence(), true);
    const secondPreview = await store.prepareWorkItemDeletion(middle.id);
    assert.equal(await store.deleteWorkItem(secondPreview, { deleteChildren: false, deleteWorklogs: false }), true);
    assert.deepEqual(effective(grandchild.id), before, '所有保留后代的有效归属必须与删除前一致');
    assert.equal(readWorkspaceFromDb(db).workItems.find((item) => item.id === grandchild.id).contractScope, 'in');

    const root3 = store.createWorkItem({ title: '有模块的祖先', type: '需求', projectId, contractId: 'CT-001', contractModuleId: 'MOD-001', openInInspector: false });
    const middle3 = store.createWorkItem({ title: '阻断继承', type: '需求', projectId, parentId: root3.id, attributionMode: 'unassigned', openInInspector: false });
    const child3 = store.createWorkItem({ title: '合同但无模块', type: '任务', projectId, parentId: middle3.id, contractId: 'CT-001', openInInspector: false });
    const before3 = effective(child3.id);
    assert.equal(before3.contractId, 'CT-001');
    assert.equal(before3.contractModuleId, '');
    assert.equal(await store.flushPendingPersistence(), true);
    const preview3 = await store.prepareWorkItemDeletion(middle3.id);
    assert.equal(await store.deleteWorkItem(preview3, { deleteChildren: false, deleteWorklogs: false }), true);
    assert.deepEqual(effective(child3.id), before3);
    store.updateWorkItem(child3.id, { title: '改标题', contractScope: 'out' });
    assert.equal(effective(child3.id).contractModuleId, '');
    assert.equal(effective(child3.id).contractScope, 'out');
    assert.equal(store.workItems.find((item) => item.id === child3.id).attributionBoundary, true);
    assert.equal(store.setWorkItemParent(child3.id, null), true);
    assert.equal(store.setWorkItemParent(child3.id, root3.id), true);
    assert.equal(effective(child3.id).contractModuleId, '');
    store.updateWorkItem(child3.id, { attributionMode: 'inherit', contractId: '', contractModuleId: '' });
    assert.equal(store.workItems.find((item) => item.id === child3.id).attributionBoundary, undefined);
    assert.equal(effective(child3.id).contractModuleId, 'MOD-001', '明确选择继承后应采用上级模块');
  } finally {
    app?.unmount();
    if (store) await store.flushPendingPersistence();
    if (server) await server.close();
    await browser.happyDOM.close();
    for (const [key, descriptor] of previous) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor); else delete globalThis[key];
    }
    other.close(); db.close(); fs.rmSync(dir, { recursive: true, force: true });
  }
});
