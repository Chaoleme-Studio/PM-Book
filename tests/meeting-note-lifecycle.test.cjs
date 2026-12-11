'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { openDatabase, readWorkspaceFromDb, saveWorkspaceSafe, upsertNoteAtomic, writeWorkspaceToDb,
  ProtectedWorkspaceConflictError } = require('../build/dist-electron/db.js');

test('meeting note long drafts survive tab, meeting, workspace, conflict, failure and remount', { timeout: 90000 }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pmbook-meeting-note-lifecycle-'));
  const { Window } = await import('happy-dom');
  const browser = new Window({ url: 'http://localhost/' });
  const globals = ['window', 'document', 'Document', 'ShadowRoot', 'Node', 'Element', 'HTMLElement', 'SVGElement', 'Event', 'DOMParser', 'localStorage', 'getComputedStyle'];
  const previous = new Map(globals.map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const key of globals) Object.defineProperty(globalThis, key, { configurable: true, writable: true,
    value: key === 'window' ? browser : key === 'getComputedStyle' ? browser.getComputedStyle.bind(browser) : browser[key] });
  let db, sampleDb, server, app, store;
  try {
    const vue = await import('vue');
    const { createPinia, setActivePinia } = await import('pinia');
    const { createServer } = await import('vite');
    const { parse, compileScript, compileTemplate } = require('vue/compiler-sfc');
    const ts = require('typescript');
    server = await createServer({ configFile: path.resolve('vite.config.ts'), cacheDir: path.join(dir, 'vite'),
      server: { middlewareMode: true, hmr: false, ws: false, watch: null }, appType: 'custom', logLevel: 'silent' });
    async function loadComponent(file) {
      const descriptor = parse(fs.readFileSync(path.resolve(file), 'utf8')).descriptor;
      const compiled = compileTemplate({ source: descriptor.template.content, filename: file, id: file,
        compilerOptions: { mode: 'function', bindingMetadata: compileScript(descriptor, { id: file }).bindings } });
      assert.deepEqual(compiled.errors, []);
      const component = (await server.ssrLoadModule(`/${file}`)).default;
      component.render = new Function('Vue', ts.transpileModule(compiled.code,
        { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText)(vue);
      return component;
    }
    for (const file of ['src/components/MentionEditor.vue', 'src/components/MentionText.vue',
      'src/features/meetings/MeetingChaptersPanel.vue', 'src/features/reports/MeetingMinutesEditor.vue',
      'src/features/reports/NoteAssociations.vue', 'src/views/NotesView.vue']) await loadComponent(file);
    const MeetingsView = await loadComponent('src/views/MeetingsView.vue');
    const { usePmBookStore } = await server.ssrLoadModule('/src/stores/pmbook.ts');
    const { createSeedWorkspace } = await server.ssrLoadModule('/src/data/seed.ts');
    const drafts = await server.ssrLoadModule('/src/utils/drafts.ts');
    const data = createSeedWorkspace(); data.workspaceUid = 'meeting-note-prod';
    const noteA = data.notes.find((note) => note.id === 'NOTE-001');
    const noteB = data.notes.find((note) => note.id === 'NOTE-002');
    noteA.contentHtml = '<p>正式会议 A 笔记</p>'; noteA.linkedMeetingIds = ['MTG-001'];
    noteB.contentHtml = '<p>正式会议 B 笔记</p>'; noteB.linkedMeetingIds = ['MTG-002'];
    const dbPath = path.join(dir, 'workspace.db'); db = openDatabase(dbPath); writeWorkspaceToDb(db, data);
    const samplePath = path.join(dir, 'sample.db'); sampleDb = openDatabase(samplePath);
    const sample = createSeedWorkspace(); sample.workspaceUid = 'meeting-note-sample';
    const sampleNote = sample.notes.find((note) => note.id === 'NOTE-001');
    sampleNote.linkedMeetingIds = ['MTG-001']; sampleNote.contentHtml = '<p>示例库同 ID 笔记</p>';
    writeWorkspaceToDb(sampleDb, sample);
    let failSave = false;
    let directNoteCalls = 0;
    browser.desktop = {
      loadWorkspace: async ({ sampleMode } = {}) => ({ data: readWorkspaceFromDb(sampleMode ? sampleDb : db), storagePath: sampleMode ? samplePath : dbPath, backups: [] }),
      saveWorkspace: async (workspace, options) => failSave ? { ok: false, error: '模拟写入失败' } : ({ ok: true, ...saveWorkspaceSafe(options?.sampleMode ? sampleDb : db, workspace, options) }),
      saveNoteRecord: async (request) => {
        directNoteCalls++;
        if (failSave) throw new Error('模拟笔记单条写入失败');
        return upsertNoteAtomic(request.sampleMode ? sampleDb : db, request);
      },
    };
    const root = browser.document.createElement('div'); browser.document.body.append(root);
    const tick = async () => { await new Promise((resolve) => setImmediate(resolve)); await vue.nextTick(); };
    const waitFor = async (predicate, message) => {
      for (let i = 0; i < 700; i++) { await tick(); if (predicate()) return; await new Promise((resolve) => setTimeout(resolve, 10)); }
      assert.fail(message);
    };
    async function mount() {
      const pinia = createPinia(); setActivePinia(pinia); store = usePmBookStore();
      assert.equal(await store.hydrate(false), true);
      store.activeTab.projectId = null; store.selectedMeetingId = 'MTG-001';
      app = vue.createApp(MeetingsView); app.use(pinia); app.provide(vue.ssrContextKey, { modules: new Set() }); app.mount(root);
      await tick();
    }
    const tab = (label) => [...root.querySelectorAll('.meeting-detail-tab')].find((entry) => entry.textContent.trim() === label);
    const clickTab = async (label) => { assert.ok(tab(label)); tab(label).click(); await tick(); };
    const canvas = () => root.querySelector('#meeting-panel-notes [contenteditable="true"]');
    const clickMeeting = async (id) => {
      const title = store.meetings.find((meeting) => meeting.id === id).title;
      const row = [...root.querySelectorAll('.meeting-list-item')].find((entry) => entry.textContent.includes(title));
      assert.ok(row, `缺少会议 ${id}`); row.click(); await tick();
    };
    const typeText = (text) => {
      assert.ok(canvas(), '会议笔记编辑器未打开');
      canvas().textContent = text;
      canvas().dispatchEvent(new browser.Event('input', { bubbles: true }));
    };
    const persisted = () => readWorkspaceFromDb(db).notes.find((note) => note.id === 'NOTE-001').contentHtml;
    await mount(); await clickTab('转写');
    const transcript = () => root.querySelector('#meeting-panel-transcript textarea');
    assert.ok(transcript(), '会议转写编辑器未打开');
    const transcriptText = `${'转写'.repeat(16000)}最后一次输入`;
    transcript().value = transcriptText;
    transcript().dispatchEvent(new browser.Event('input', { bubbles: true }));
    await clickMeeting('MTG-002');
    await waitFor(() => readWorkspaceFromDb(db).meetings.find((meeting) => meeting.id === 'MTG-001').transcriptSnippet === transcriptText,
      '切换会议丢掉最后一次转写输入');
    await clickMeeting('MTG-001');
    await waitFor(() => transcript()?.value === transcriptText, '切回会议未恢复转写');
    await clickTab('笔记');
    await waitFor(() => canvas() && canvas().textContent.includes('正式会议 A'), '会议 A 笔记未加载');
    const longText = '长笔记'.repeat(17000);
    for (let i = 1; i <= 20; i++) typeText(`${longText}${'尾'.repeat(i)}`);
    const tabText = `${longText}${'尾'.repeat(20)}`;
    await clickTab('章节');
    await waitFor(() => persisted().includes(tabText), '切换标签丢掉最后一次输入');
    await clickTab('笔记');
    await waitFor(() => canvas()?.textContent === tabText, '切回笔记未恢复最新内容');
    assert.ok(directNoteCalls > 0, '应覆盖桌面的笔记单条保存路径');

    const meetingText = `${tabText}切换会议之前`;
    typeText(meetingText);
    await clickMeeting('MTG-002');
    await waitFor(() => canvas()?.textContent.includes('正式会议 B'), '切换会议笔记未隔离');
    await waitFor(() => persisted().includes(meetingText), '切换会议丢掉最后一次输入');
    await clickMeeting('MTG-001');
    await waitFor(() => canvas()?.textContent === meetingText, '切回会议未显示最新笔记');

    const pendingWorkspace = `${meetingText}切换工作区之前`;
    typeText(pendingWorkspace);
    await store.enterSampleWorkspace(); await tick();
    assert.equal(store.isSampleMode, true);
    await clickTab('笔记');
    await waitFor(() => canvas()?.textContent === '示例库同 ID 笔记', '同 ID 的示例笔记串用了正式草稿');
    assert.equal(readWorkspaceFromDb(sampleDb).notes.find((note) => note.id === 'NOTE-001').contentHtml, '<p>示例库同 ID 笔记</p>');
    await store.exitSampleWorkspace(); await tick();
    await clickTab('笔记');
    await waitFor(() => canvas()?.textContent === pendingWorkspace, '返回正式库未恢复工作区切换前内容');
    canvas().dispatchEvent(new browser.Event('blur', { bubbles: true }));
    await waitFor(() => persisted().includes(pendingWorkspace), '工作区切换后的草稿未保存');

    const localConflict = `${pendingWorkspace}本地未完成修改`;
    typeText(localConflict);
    const external = openDatabase(dbPath);
    try {
      const base = readWorkspaceFromDb(external), changed = structuredClone(base);
      changed.notes.find((note) => note.id === 'NOTE-001').contentHtml = '<p>外部最新内容</p>';
      saveWorkspaceSafe(external, changed, { baseRevision: base.revision, baseSnapshot: base, expectedWorkspaceUid: base.workspaceUid });
    } finally { external.close(); }
    assert.equal(await store.hydrate(false, { autoRefresh: true }), true); await tick();
    await waitFor(() => root.textContent.includes('本地草稿已保留'), '同字段冲突没有提示');
    assert.equal(canvas().textContent, localConflict);
    await clickTab('章节');
    assert.match(persisted(), /外部最新内容/, '离开时不得覆盖外部变更');
    await clickTab('笔记');
    await waitFor(() => canvas()?.textContent === localConflict, '冲突草稿在切换后丢失');
    const discard = [...root.querySelectorAll('button')].find((button) => button.textContent.includes('放弃草稿并加载外部版本'));
    assert.ok(discard); discard.click(); await tick();
    await waitFor(() => canvas()?.textContent === '外部最新内容', '放弃草稿后未显示外部内容');

    failSave = true;
    const failedText = `${longText}失败后最后一次输入`;
    typeText(failedText);
    browser.dispatchEvent(new browser.Event('pagehide'));
    await waitFor(() => store.saveError, '未观察到持久化失败');
    assert.equal(drafts.loadFormDraft('note-content:NOTE-001')?.text, failedText, '失败后草稿应保留');
    app.unmount(); app = null;
    // Drain any unmount-triggered retries while the simulated disk failure is still active.
    assert.equal(await store.flushPendingPersistence(), false);
    await new Promise((resolve) => setTimeout(resolve, 30));
    store.$dispose(); store = null;
    await mount(); await clickTab('笔记');
    await waitFor(() => canvas()?.textContent === failedText, '重新挂载未恢复最后一次输入');
    failSave = false;
    canvas().dispatchEvent(new browser.Event('blur', { bubbles: true }));
    await waitFor(() => persisted().includes(failedText), '恢复后未保存到 SQLite');

    // Keep the old component's save in flight while a freshly mounted editor
    // writes a newer draft for the very same note. The old acknowledgement must
    // never clear that newer draft, even if it arrives before the newer save.
    let releaseOld, releaseNew, markOldEntered, markNewEntered;
    const oldGate = new Promise((resolve) => { releaseOld = resolve; });
    const newGate = new Promise((resolve) => { releaseNew = resolve; });
    const oldEntered = new Promise((resolve) => { markOldEntered = resolve; });
    const newEntered = new Promise((resolve) => { markNewEntered = resolve; });
    let saveCalls = 0;
    async function gatedSave(operation) {
      const call = ++saveCalls;
      if (call === 1) { markOldEntered(); await oldGate; }
      else { markNewEntered(); await newGate; }
      return operation();
    }
    browser.desktop.saveWorkspace = async (workspace, options) => {
      try {
        return await gatedSave(() => ({ ok: true, ...saveWorkspaceSafe(options?.sampleMode ? sampleDb : db, workspace, options) }));
      } catch (error) {
        // Match the real workspace:save IPC: protected-field conflicts are
        // returned to the renderer so the user can review and retry them.
        if (error instanceof ProtectedWorkspaceConflictError) {
          return { ok: false, error: error.message, protectedConflicts: error.protectedConflicts };
        }
        throw error;
      }
    };
    browser.desktop.saveNoteRecord = async (request) => gatedSave(() =>
      upsertNoteAtomic(request.sampleMode ? sampleDb : db, request));
    const oldInput = `${failedText}旧编辑器在途`;
    typeText(oldInput);
    browser.dispatchEvent(new browser.Event('pagehide'));
    await oldEntered;
    app.unmount(); app = null;
    store.$dispose(); store = null;
    await mount(); await clickTab('笔记');
    await waitFor(() => canvas()?.textContent === oldInput, '新界面未恢复在途的旧草稿');
    const newerInput = `${oldInput}新界面继续输入`;
    typeText(newerInput);
    canvas().dispatchEvent(new browser.Event('blur', { bubbles: true }));
    await newEntered;
    releaseOld();
    await waitFor(() => persisted().includes(oldInput), '旧写入未提交');
    await tick();
    assert.equal(drafts.loadFormDraft('note-content:NOTE-001')?.text, newerInput, '旧保存回执不得清除更新的草稿');
    assert.equal(canvas()?.textContent, newerInput);
    releaseNew();
    await waitFor(() => store.protectedSaveConflicts.some((entry) => entry.collection === 'notes' && entry.field === 'contentHtml'),
      '同一正文的并发修改应提示冲突');
    const conflict = store.protectedSaveConflicts.find((entry) => entry.collection === 'notes' && entry.field === 'contentHtml');
    assert.ok(conflict.currentValue.includes(oldInput), '冲突中的数据库版本应是旧编辑器已提交的正文');
    assert.ok(conflict.desktopValue.includes(newerInput), '冲突中的本地版本应是新编辑器的最新正文');
    assert.ok(persisted().includes(oldInput), '未确认前应保留已提交的旧版本');
    assert.equal(canvas()?.textContent, newerInput, '冲突时新界面的输入应继续可见');
    assert.equal(drafts.loadFormDraft('note-content:NOTE-001')?.text, newerInput, '冲突时新草稿应保留');
    store.showProtectedSaveConflicts();
    assert.ok(store.confirmDialog, '应提供处理正文冲突的确认入口');
    store.closeConfirmDialog();
    assert.ok(store.protectedSaveConflicts.length, '取消处理后仍能重新查看冲突');
    assert.equal(drafts.loadFormDraft('note-content:NOTE-001')?.text, newerInput, '取消处理不能清除草稿');
    store.showProtectedSaveConflicts();
    assert.ok(store.confirmDialog, '取消后应允许重新处理冲突');
    store.confirmActiveDialog();
    await waitFor(() => persisted().includes(newerInput), '确认后新界面的输入未保存到 SQLite');
    assert.equal(canvas()?.textContent, newerInput, '确认后编辑器应保持最新内容');
  } finally {
    app?.unmount(); if (store) await store.flushPendingPersistence(); store?.$dispose(); await server?.close(); db?.close(); sampleDb?.close();
    await browser.happyDOM.close();
    for (const [key, descriptor] of previous) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor); else delete globalThis[key];
    }
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 });
  }
});
