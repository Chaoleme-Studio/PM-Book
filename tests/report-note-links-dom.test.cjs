'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { openDatabase, readWorkspaceFromDb, saveWorkspaceSafe, writeWorkspaceToDb } = require('../build/dist-electron/db.js');

test('meeting notes link, create, switch and unlink without duplicating records', { timeout: 60000 }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pmbook-meeting-report-'));
  const { Window } = await import('happy-dom');
  const browser = new Window({ url: 'http://localhost/' });
  const globals = ['window', 'document', 'Document', 'ShadowRoot', 'Node', 'Element', 'HTMLElement', 'SVGElement', 'Event', 'DOMParser', 'localStorage', 'getComputedStyle'];
  const previous = new Map(globals.map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const key of globals) Object.defineProperty(globalThis, key, { configurable: true, writable: true,
    value: key === 'window' ? browser : key === 'getComputedStyle' ? browser.getComputedStyle.bind(browser) : browser[key] });
  let db, server, app, store;
  try {
    const vue = await import('vue');
    const { createPinia, setActivePinia } = await import('pinia');
    const { createServer } = await import('vite');
    const { parse, compileScript, compileTemplate } = require('vue/compiler-sfc');
    const typescript = require('typescript');
    server = await createServer({ configFile: path.resolve('vite.config.ts'), cacheDir: path.join(dir, 'vite'),
      server: { middlewareMode: true, hmr: false, ws: false, watch: null }, appType: 'custom', logLevel: 'silent' });
    async function loadComponent(file) {
      const descriptor = parse(fs.readFileSync(path.resolve(file), 'utf8')).descriptor;
      const compiled = compileTemplate({ source: descriptor.template.content, filename: file, id: file,
        compilerOptions: { mode: 'function', bindingMetadata: compileScript(descriptor, { id: file }).bindings } });
      assert.deepEqual(compiled.errors, []);
      const component = (await server.ssrLoadModule(`/${file}`)).default;
      component.render = new Function('Vue', typescript.transpileModule(compiled.code,
        { compilerOptions: { target: typescript.ScriptTarget.ES2022 } }).outputText)(vue);
      return component;
    }
    await loadComponent('src/components/MentionEditor.vue');
    await loadComponent('src/components/MentionText.vue');
    await loadComponent('src/features/meetings/MeetingChaptersPanel.vue');
    await loadComponent('src/features/reports/MeetingMinutesEditor.vue');
    await loadComponent('src/features/reports/NoteAssociations.vue');
    const NotesView = await loadComponent('src/views/NotesView.vue');
    const { usePmBookStore } = await server.ssrLoadModule('/src/stores/pmbook.ts');
    const { createSeedWorkspace } = await server.ssrLoadModule('/src/data/seed.ts');
    const data = createSeedWorkspace(); data.workspaceUid = 'shared-minutes-test';
    const dbPath = path.join(dir, 'workspace.db'); db = openDatabase(dbPath); writeWorkspaceToDb(db, data);
    browser.desktop = {
      loadWorkspace: async () => ({ data: readWorkspaceFromDb(db), storagePath: dbPath, backups: [] }),
      saveWorkspace: async (workspace, options) => ({ ok: true, ...saveWorkspaceSafe(db, workspace, options) }),
    };
    const pinia = createPinia(); setActivePinia(pinia); store = usePmBookStore();
    assert.equal(await store.hydrate(false), true);
    store.activeTab.projectId = null;
    const root = browser.document.createElement('div'); browser.document.body.append(root);
    const screen = vue.reactive({ meetingId: 'MTG-001' });
    app = vue.createApp({ render: () => vue.h(NotesView, { meetingId: screen.meetingId, embedded: true }) }); app.use(pinia);
    app.provide(vue.ssrContextKey, { modules: new Set() }); app.mount(root);
    const tick = async () => { await new Promise((resolve) => setImmediate(resolve)); await vue.nextTick(); };
    const waitFor = async (predicate, message) => {
      for (let i = 0; i < 500; i++) { await tick(); if (predicate()) return; await new Promise((resolve) => setTimeout(resolve, 10)); }
      assert.fail(message);
    };
    const button = (label) => [...root.querySelectorAll('button')].find((entry) => entry.textContent.trim() === label);
    await tick();
    const originalNotes = store.notes.length;
    assert.equal(root.querySelector('.view-header'), null, '会议内嵌不应重复显示整页标题');
    const options = root.querySelector('[aria-label="选择关联已有笔记"]');
    assert.ok(options);
    assert.equal((readWorkspaceFromDb(db).notes.find((entry) => entry.id === 'NOTE-002').linkedMeetingIds || []).includes('MTG-001'), false, '测试对象起初未关联会议');
    assert.ok([...options.options].some((option) => option.value === 'NOTE-002'), '未关联笔记应可被选择');
    options.value = 'NOTE-002'; options.dispatchEvent(new browser.Event('change', { bubbles: true })); await tick();
    button('关联已有').click(); await tick();
    await waitFor(() => readWorkspaceFromDb(db).notes.find((entry) => entry.id === 'NOTE-002').linkedMeetingIds?.includes('MTG-001'), '关联未落盘');
    assert.equal(store.notes.length, originalNotes, '关联已有笔记不能复制');
    assert.match(root.querySelector('.note-title-input').value, /多项目周度/);
    const links = root.querySelector('[aria-label="选择关联需求或任务"]');
    assert.ok(links);
    const itemId = store.workItems[0].id;
    links.value = itemId; links.dispatchEvent(new browser.Event('change', { bubbles: true })); await tick();
    button('关联需求或任务').click();
    await waitFor(() => readWorkspaceFromDb(db).notes.find((entry) => entry.id === 'NOTE-002').linkedItemIds?.includes(itemId), '事项关联未落盘');
    const meetingSelect = root.querySelector('[aria-label="选择关联会议"]');
    meetingSelect.value = 'MTG-002'; meetingSelect.dispatchEvent(new browser.Event('change', { bubbles: true })); await tick();
    button('关联会议').click();
    await waitFor(() => readWorkspaceFromDb(db).notes.find((entry) => entry.id === 'NOTE-002').linkedMeetingIds?.includes('MTG-002'), '第二会议关联未落盘');
    assert.equal(root.querySelector('[aria-label="删除当前笔记"]'), null, '会议内不显示删除共享正文的操作');
    root.querySelector('[aria-label="解除本会议关联"]').click(); await tick();
    assert.ok(store.confirmDialog, '会议内移出笔记前必须弹窗确认');
    assert.match(store.confirmDialog.message, /仅解除与本会议的关联/);
    store.closeConfirmDialog(); await tick();
    assert.ok(readWorkspaceFromDb(db).notes.find((entry) => entry.id === 'NOTE-002').linkedMeetingIds?.includes('MTG-001'), '取消移出不得解除关联');
    root.querySelector('[aria-label="解除本会议关联"]').click(); await tick();
    store.confirmActiveDialog();
    await waitFor(() => !readWorkspaceFromDb(db).notes.find((entry) => entry.id === 'NOTE-002').linkedMeetingIds?.includes('MTG-001'), '解除关联未落盘');
    const afterUnlink = readWorkspaceFromDb(db).notes.find((entry) => entry.id === 'NOTE-002');
    assert.ok(afterUnlink.linkedMeetingIds.includes('MTG-002'));
    assert.ok(afterUnlink.linkedItemIds.includes(itemId));
    assert.equal(readWorkspaceFromDb(db).notes.length, originalNotes, '解除会议关联不能删除笔记');
    screen.meetingId = 'MTG-002'; await tick();
    assert.match(root.textContent, /多项目周度/, '笔记仍可在另一关联会议中看到');
    screen.meetingId = 'MTG-003'; await tick();
    assert.equal(root.querySelectorAll('.note-list-item').length, 0, '切换会议不能沿用另一会议的笔记');
    assert.equal(root.querySelector('.note-title-input'), null);
    button('新建').click(); await tick();
    await waitFor(() => readWorkspaceFromDb(db).notes.some((entry) => entry.linkedMeetingIds?.includes('MTG-003')), '新建会议笔记未自动关联');
    assert.equal(readWorkspaceFromDb(db).notes.length, originalNotes + 1);
    const createdMeetingNote = readWorkspaceFromDb(db).notes.find((entry) => entry.linkedMeetingIds?.includes('MTG-003'));
    assert.equal(createdMeetingNote.noteScope, 'meeting', '会议内新建笔记应标记为 meeting 范围');

    // 自由笔记只显示自由笔记（含已关联会议的自由笔记 NOTE-002），不显示会议内新建的笔记；
    // 会议内新建笔记显示在工作报告中且可正常编辑保存。
    app.unmount();
    app = vue.createApp(NotesView); app.use(pinia);
    app.provide(vue.ssrContextKey, { modules: new Set() }); app.mount(root); await tick();
    const freeListTitles = [...root.querySelectorAll('.note-list-item')].map((entry) => entry.textContent);
    assert.equal(freeListTitles.some((txt) => txt.includes(createdMeetingNote.title)), false, '会议内新建笔记不应出现在自由笔记列表');
    const globalRow = [...root.querySelectorAll('.note-list-item')].find((entry) => entry.textContent.includes('多项目周度'));
    assert.ok(globalRow, '在自由笔记创建并随后关联会议的笔记仍应保留在自由笔记中');
    globalRow.click(); await tick();
    const deleteButton = () => root.querySelector('[aria-label="删除当前笔记"]');
    assert.ok(deleteButton()); deleteButton().click(); await tick();
    assert.match(store.confirmDialog.message, /1 个会议、1 个需求或任务/);
    store.closeConfirmDialog(); await tick();
    assert.ok(readWorkspaceFromDb(db).notes.find((entry) => entry.id === 'NOTE-002'));
    deleteButton().click(); await tick(); store.confirmActiveDialog();
    await waitFor(() => !readWorkspaceFromDb(db).notes.find((entry) => entry.id === 'NOTE-002'), '确认后笔记未删除');
    const afterDelete = readWorkspaceFromDb(db);
    assert.ok(afterDelete.meetings.find((entry) => entry.id === 'MTG-002'));
    assert.ok(afterDelete.workItems.find((entry) => entry.id === itemId));

    app.unmount();
    app = vue.createApp(NotesView, { reports: true }); app.use(pinia);
    app.provide(vue.ssrContextKey, { modules: new Set() }); app.mount(root); await tick();
    const meetingNoteRow = [...root.querySelectorAll('.note-list-item')].find((entry) => entry.textContent.includes(createdMeetingNote.title));
    assert.ok(meetingNoteRow, '会议内新建笔记应出现在工作报告列表中');
    assert.match(meetingNoteRow.textContent, /会议笔记/);
    meetingNoteRow.click(); await tick();
    const reportCanvas = root.querySelector('.note-rich-canvas');
    assert.ok(reportCanvas);
    reportCanvas.innerHTML = '<p>工作报告中编辑会议笔记</p>';
    reportCanvas.dispatchEvent(new browser.Event('input'));
    await waitFor(() => readWorkspaceFromDb(db).notes.find((entry) => entry.id === createdMeetingNote.id)?.contentHtml.includes('工作报告中编辑会议笔记'), '工作报告内编辑会议笔记必须落盘');
  } finally {
    app?.unmount(); if (store) await store.flushPendingPersistence(); store?.$dispose(); await server?.close(); db?.close();
    await browser.happyDOM.close();
    for (const [key, descriptor] of previous) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor); else delete globalThis[key];
    }
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 });
  }
});
