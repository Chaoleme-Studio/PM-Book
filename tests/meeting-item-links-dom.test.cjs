'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { openDatabase, readWorkspaceFromDb, saveWorkspaceSafe, writeWorkspaceToDb } = require('../build/dist-electron/db.js');

test('meeting links work in both views and deleted targets remain historical', { timeout: 60000 }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pmbook-meeting-item-links-'));
  const { Window } = await import('happy-dom');
  const browser = new Window({ url: 'http://localhost/' });
  const keys = ['window', 'document', 'Document', 'ShadowRoot', 'Node', 'Element', 'HTMLElement', 'SVGElement', 'Event', 'localStorage', 'getComputedStyle'];
  const previous = new Map(keys.map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const key of keys) Object.defineProperty(globalThis, key, { configurable: true, writable: true,
    value: key === 'window' ? browser : key === 'getComputedStyle' ? browser.getComputedStyle.bind(browser) : browser[key] });
  let db, server, app, store;
  try {
    const vue = await import('vue');
    const { createPinia, setActivePinia } = await import('pinia');
    const { createServer } = await import('vite');
    const { parse, compileScript, compileTemplate } = require('vue/compiler-sfc');
    const ts = require('typescript');
    server = await createServer({ configFile: path.resolve('vite.config.ts'), cacheDir: path.join(dir, 'vite'),
      server: { middlewareMode: true, hmr: false, ws: false, watch: null }, appType: 'custom', logLevel: 'silent' });
    async function load(file) {
      const descriptor = parse(fs.readFileSync(path.resolve(file), 'utf8')).descriptor;
      const compiled = compileTemplate({ source: descriptor.template.content, filename: file, id: file,
        compilerOptions: { mode: 'function', bindingMetadata: compileScript(descriptor, { id: file }).bindings } });
      assert.deepEqual(compiled.errors, []);
      const component = (await server.ssrLoadModule(`/${file}`)).default;
      component.render = new Function('Vue', ts.transpileModule(compiled.code, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText)(vue);
      return component;
    }
    for (const file of ['src/components/MentionEditor.vue', 'src/components/MentionText.vue',
      'src/components/RecurringOccurrenceInput.vue', 'src/features/inspector/RecurringItemEditor.vue',
      'src/features/meetings/MeetingChaptersPanel.vue', 'src/features/reports/MeetingMinutesEditor.vue',
      'src/features/reports/NoteAssociations.vue', 'src/views/NotesView.vue']) await load(file);
    const MeetingsView = await load('src/views/MeetingsView.vue');
    const InspectorPanel = await load('src/components/InspectorPanel.vue');
    const { usePmBookStore } = await server.ssrLoadModule('/src/stores/pmbook.ts');
    const { createSeedWorkspace } = await server.ssrLoadModule('/src/data/seed.ts');
    const initial = createSeedWorkspace();
    Object.assign(initial, { workspaceUid: 'meeting-item-links', workItems: [], meetings: [], worklogs: [],
      notes: [], files: [], contracts: [], risks: [], milestones: [], reportSnapshots: [], signals: [] });
    const dbPath = path.join(dir, 'workspace.db'); db = openDatabase(dbPath); writeWorkspaceToDb(db, initial);
    browser.desktop = {
      loadWorkspace: async () => ({ data: readWorkspaceFromDb(db), storagePath: dbPath, backups: [] }),
      saveWorkspace: async (workspace, options) => ({ ok: true, ...saveWorkspaceSafe(db, workspace, options) }),
    };
    const pinia = createPinia(); setActivePinia(pinia); store = usePmBookStore();
    assert.equal(await store.hydrate(false), true);
    const projectId = store.projects[0].id;
    const requirement = store.createWorkItem({ title: '商品标准化需求', type: '需求', projectId });
    const task = store.createWorkItem({ title: '数据核实任务', type: '任务', projectId, parentId: requirement.id });
    const first = store.createMeeting({ projectId, title: '商品调研会议', date: '2026-12-01' });
    store.createMeeting({ projectId, title: '其他会议', date: '2026-12-02' });
    await store.flushPendingPersistence();
    store.selectedMeetingId = first.id;
    const root = browser.document.createElement('div'); browser.document.body.append(root);
    const tick = async () => { await new Promise((resolve) => setImmediate(resolve)); await vue.nextTick(); };
    const mount = async (component) => { app?.unmount(); app = vue.createApp(component); app.use(pinia);
      app.provide(vue.ssrContextKey, { modules: new Set() }); app.mount(root); await tick(); };
    const button = (text) => [...root.querySelectorAll('button')].find((entry) => entry.textContent.trim() === text);
    const select = async (label, value) => { const el = root.querySelector(`[aria-label="${label}"]`); assert.ok(el, label);
      el.value = value; el.dispatchEvent(new browser.Event('change', { bubbles: true })); await tick(); };
    await mount(MeetingsView);
    await select('选择关联需求或任务', task.id);
    assert.ok(button('关联')); button('关联').click(); await tick();
    assert.ok(store.workItems.find((entry) => entry.id === task.id).sources.some((entry) => entry.type === '会议关联' && entry.refId === first.id));
    assert.match(root.textContent, /手工关联/);
    await store.flushPendingPersistence();
    assert.ok(readWorkspaceFromDb(db).workItems.find((entry) => entry.id === task.id).sources
      .some((entry) => entry.type === '会议关联' && entry.refId === first.id), 'manual link must survive a SQLite read');

    store.addMeetingCandidate(first.id, 'U-ME', '待删除的未确认行动项');
    await tick();
    const pending = store.meetings.find((entry) => entry.id === first.id).candidates[0];
    const deleteActionButton = () => root.querySelector('[aria-label="删除行动项"]');
    assert.ok(deleteActionButton(), '未确认行动项应有删除入口');
    deleteActionButton().click(); await tick();
    assert.match(store.confirmDialog.message, /任务和已记录的推进会保留/);
    store.closeConfirmDialog();
    assert.ok(first.candidates.some((entry) => entry.id === pending.id), '取消确认不能删除行动项');
    deleteActionButton().click(); await tick();
    store.updateMeetingCandidate(first.id, pending.id, { text: '其他来源更新后的行动项' });
    store.confirmActiveDialog(); await tick();
    assert.ok(first.candidates.some((entry) => entry.id === pending.id), '确认期间发生变更时不能删除新内容');
    deleteActionButton().click(); await tick();
    store.confirmActiveDialog(); await tick();
    assert.equal(first.candidates.some((entry) => entry.id === pending.id), false);
    assert.equal(await store.flushPendingPersistence(), true);
    assert.equal(readWorkspaceFromDb(db).meetings.find((entry) => entry.id === first.id).candidates.length, 0,
      '删除未确认行动项必须写入数据库');

    store.addMeetingCandidate(first.id, 'U-ME', '跟进数据核实', task.id, projectId);
    const candidate = store.meetings.find((entry) => entry.id === first.id).candidates[0];
    store.confirmMeetingCandidate(first.id, candidate.id, projectId); await tick();
    assert.equal(store.workItems.find((entry) => entry.id === task.id).activities.filter((entry) => entry.kind === 'meeting').length, 1);
    assert.match(root.textContent, /手工关联、会议来源、会议行动/);
    button('解除手工关联').click(); await tick();
    const updatedTask = store.workItems.find((entry) => entry.id === task.id);
    assert.ok(!updatedTask.sources.some((entry) => entry.type === '会议关联'));
    assert.ok(updatedTask.sources.some((entry) => entry.type === '会议原文'));
    assert.equal(updatedTask.activities.filter((entry) => entry.kind === 'meeting').length, 1, 'unlink must not delete action progress');
    assert.match(root.textContent, /会议来源、会议行动/);

    await select('按需求或任务筛选会议', requirement.id);
    assert.match(root.textContent, /商品调研会议/);
    assert.doesNotMatch(root.textContent, /其他会议/);
    const childrenToggle = [...root.querySelectorAll('label')].find((el) => el.textContent.includes('包含子项')).querySelector('input');
    childrenToggle.click(); await tick();
    assert.match(root.textContent, /暂无关联会议/);
    childrenToggle.click(); await tick();

    store.openInspector('item', requirement.id); await mount(InspectorPanel);
    assert.match(root.textContent, /关联会议（1 场）/);
    const inspectorToggle = [...root.querySelectorAll('label')].find((el) => el.textContent.includes('包含子需求和任务')).querySelector('input');
    inspectorToggle.click(); await tick();
    assert.match(root.textContent, /关联会议（0 场）/);
    inspectorToggle.click(); await tick();
    await store.flushPendingPersistence();
    const persisted = readWorkspaceFromDb(db);
    assert.ok(persisted.workItems.find((entry) => entry.id === task.id).sources.some((entry) => entry.type === '会议原文'));
    assert.ok(!persisted.workItems.find((entry) => entry.id === task.id).sources.some((entry) => entry.type === '会议关联'));
    assert.equal(persisted.workItems.find((entry) => entry.id === task.id).activities.filter((entry) => entry.kind === 'meeting').length, 1);

    const { deleteWorkItemFromWorkspace } = require('../scripts/work-item-deletion.cjs');
    const next = deleteWorkItemFromWorkspace(persisted, task.id, { deleteChildren: false, deleteWorklogs: false }).data;
    store.$patch({ workItems: next.workItems, meetings: next.meetings });
    const deleted = store.meetings.find((entry) => entry.id === first.id).candidates[0];
    assert.equal(deleted.deletedTargetItemTitle, task.title);
    assert.equal(store.isMeetingCandidateUnresolved(deleted), false);
    store.confirmMeetingCandidate(first.id, deleted.id, projectId);
    assert.equal(store.workItems.some((entry) => entry.id === task.id), false, 'deleted action must not recreate automatically');
    store.selectedMeetingId = first.id;
    await mount(MeetingsView);
    assert.match(root.textContent, /原关联事项已删除/);
    assert.ok(button('重新处理'));
    button('重新处理').click(); await tick();
    store.updateMeetingCandidate(first.id, deleted.id, { text: '重新核实数据' });
    assert.equal(deleted.targetItemId, '', 'opening and editing a deleted action cannot silently attach a task');
    store.confirmMeetingCandidate(first.id, deleted.id, projectId);
    assert.ok(deleted.confirmed && deleted.targetItemId);
    assert.equal(deleted.deletedTargetItemTitle, undefined);
    const replacementId = deleted.targetItemId;
    await tick();
    assert.ok(deleteActionButton(), '已生成任务的行动项仍应有删除入口');
    deleteActionButton().click(); await tick();
    assert.match(store.confirmDialog.message, /需求、任务和已记录的推进会保留/);
    store.confirmActiveDialog(); await tick();
    assert.equal(await store.flushPendingPersistence(), true);
    const afterCandidateRemoval = readWorkspaceFromDb(db);
    assert.equal(afterCandidateRemoval.meetings.find((entry) => entry.id === first.id).candidates.length, 0);
    assert.ok(afterCandidateRemoval.workItems.some((entry) => entry.id === replacementId),
      '删除会议行动项不能连带删除已生成任务');
    store.deleteMeeting(first.id);
    assert.ok(store.workItems.some((entry) => entry.id === replacementId), 'deleting meeting keeps the generated task');
    store.openInspector('item', replacementId); await mount(InspectorPanel);
    assert.match(root.textContent, /会议已删除/, 'meeting source keeps its historical label');
  } finally {
    app?.unmount(); if (store) await store.flushPendingPersistence(); store?.$dispose(); await server?.close();
    await browser.happyDOM.close(); db?.close();
    for (const [key, descriptor] of previous) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor); else delete globalThis[key];
    }
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 });
  }
});
