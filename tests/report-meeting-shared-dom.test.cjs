'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { openDatabase, readWorkspaceFromDb, saveWorkspaceSafe, writeWorkspaceToDb } = require('../build/dist-electron/db.js');

test('report center edits the actual meeting minutes and detects external changes', { timeout: 60000 }, async () => {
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
    const MeetingsView = await loadComponent('src/views/MeetingsView.vue');
    const { usePmBookStore } = await server.ssrLoadModule('/src/stores/pmbook.ts');
    const { createSeedWorkspace } = await server.ssrLoadModule('/src/data/seed.ts');
    const data = createSeedWorkspace(); data.workspaceUid = 'shared-minutes-test';
    data.meetings.find((entry) => entry.id === 'MTG-001').relatedProjectIds = ['P-002'];
    const dbPath = path.join(dir, 'workspace.db'); db = openDatabase(dbPath); writeWorkspaceToDb(db, data);
    const cli = (...args) => {
      const result = spawnSync(process.execPath, [path.resolve('scripts/pmbook-cli.mjs'), ...args, '--data', dbPath, '--json'], {
        encoding: 'utf8', timeout: 30000,
        env: { ...process.env, HOME: dir, USERPROFILE: dir, PMBOOK_HOME: '', PMBOOK_DATA: '', PMBOOK_DB: '',
          APPDATA: path.join(dir, 'appdata'), LOCALAPPDATA: path.join(dir, 'local'),
          XDG_CONFIG_HOME: path.join(dir, 'config'), XDG_DATA_HOME: path.join(dir, 'data'), TMPDIR: dir },
      });
      assert.equal(result.status, 0, result.stderr);
      return JSON.parse(result.stdout);
    };
    const cliPerson = data.people.find((entry) => entry.id === 'U-01');
    const cliMinutes = `  CLI 纪要 @${cliPerson.name}(${cliPerson.id})  \n\n  末行空格  \n`;
    cli('meetings', 'update', '--id', 'MTG-001', '--note', cliMinutes);
    assert.deepEqual(readWorkspaceFromDb(db).meetings.find((entry) => entry.id === 'MTG-001').notesHtml, cliMinutes.split('\n'));
    browser.desktop = {
      loadWorkspace: async () => ({ data: readWorkspaceFromDb(db), storagePath: dbPath, backups: [] }),
      saveWorkspace: async (workspace, options) => ({ ok: true, ...saveWorkspaceSafe(db, workspace, options) }),
    };
    const pinia = createPinia(); setActivePinia(pinia); store = usePmBookStore();
    assert.equal(await store.hydrate(false), true);
    store.activeTab.projectId = null;
    const root = browser.document.createElement('div'); browser.document.body.append(root);
    app = vue.createApp(NotesView, { reports: true }); app.use(pinia);
    app.provide(vue.ssrContextKey, { modules: new Set() }); app.mount(root);
    const tick = async () => { await new Promise((resolve) => setImmediate(resolve)); await vue.nextTick(); };
    const waitFor = async (predicate, message) => {
      for (let i = 0; i < 500; i++) { await tick(); if (predicate()) return; await new Promise((resolve) => setTimeout(resolve, 10)); }
      assert.fail(message);
    };
    const button = (label) => [...root.querySelectorAll('button')].find((entry) => entry.textContent.trim() === label);
    await tick();
    const kind = root.querySelector('[aria-label="按类型筛选报告"]');
    kind.value = 'meeting'; kind.dispatchEvent(new browser.Event('change', { bubbles: true })); await tick();
    const meeting = store.meetings.find((entry) => entry.id === 'MTG-001');
    const projectFilter = root.querySelector('[aria-label="按项目筛选报告"]');
    projectFilter.value = 'P-002'; projectFilter.dispatchEvent(new browser.Event('change', { bubbles: true })); await tick();
    assert.ok([...root.querySelectorAll('.note-list-item')].some((entry) => entry.textContent.includes(meeting.title)), '关联项目应显示会议纪要');
    projectFilter.value = 'P-003'; projectFilter.dispatchEvent(new browser.Event('change', { bubbles: true })); await tick();
    assert.equal([...root.querySelectorAll('.note-list-item')].some((entry) => entry.textContent.includes(meeting.title)), false, '无关联的项目不应显示');
    projectFilter.value = '__NONE__'; projectFilter.dispatchEvent(new browser.Event('change', { bubbles: true })); await tick();
    assert.equal([...root.querySelectorAll('.note-list-item')].some((entry) => entry.textContent.includes(meeting.title)), false, '有主项目的会议不能算未归属');
    projectFilter.value = ''; projectFilter.dispatchEvent(new browser.Event('change', { bubbles: true })); await tick();
    const row = [...root.querySelectorAll('.note-list-item')].find((entry) => entry.textContent.includes(meeting.title));
    assert.ok(row); row.click(); await tick();
    const input = () => root.querySelector('[aria-label="会议纪要正文"]');
    assert.ok(input());
    assert.equal(input().value, cliMinutes.replace(`(${cliPerson.id})`, ''), '编辑器显示人员姓名并保留 CLI 的空行和空格');
    const drafts = await server.ssrLoadModule('/src/utils/drafts.ts');
    const originalMinutes = input().value;
    const originalLocalStorage = globalThis.localStorage;
    let localDraftWrites = 0;
    Object.defineProperty(globalThis, 'localStorage', { configurable: true, writable: true, value: {
      getItem: (key) => originalLocalStorage.getItem(key),
      setItem: (key, value) => { if (key.includes('meeting-notes:')) localDraftWrites++; originalLocalStorage.setItem(key, value); },
      removeItem: (key) => originalLocalStorage.removeItem(key),
    } });
    const longMinutes = '会'.repeat(50000);
    for (let index = 1; index <= 20; index++) {
      input().value = `${longMinutes}${'字'.repeat(index)}`;
      input().setSelectionRange(input().value.length, input().value.length);
      input().dispatchEvent(new browser.InputEvent('input', { bubbles: true, inputType: 'insertText' }));
    }
    assert.equal(localDraftWrites, 0, '连续输入纪要不能逐字写入 5 万字草稿');
    const person = store.activePeople.find((entry) => entry.id === 'U-01');
    input().value = `${longMinutes}\n@${person.name}`;
    input().setSelectionRange(input().value.length, input().value.length);
    input().dispatchEvent(new browser.InputEvent('input', { bubbles: true, inputType: 'insertText' })); await tick();
    assert.ok(root.querySelector('[role="listbox"]'), '报告纪要支持 @ 搜索');
    const personOption = [...root.querySelectorAll('[role="option"]')].find((option) => option.textContent.includes(person.name));
    assert.ok(personOption); personOption.click(); await tick();
    assert.ok(drafts.loadFormDraft(`meeting-notes:${meeting.id}`).text.includes(`@${person.name}(${person.id})`), '存储人员稳定身份');
    assert.equal(await drafts.flushPendingFormDraftSaves(), true);
    Object.defineProperty(globalThis, 'localStorage', { configurable: true, writable: true, value: originalLocalStorage });
    input().value = originalMinutes; input().setSelectionRange(originalMinutes.length, originalMinutes.length);
    input().dispatchEvent(new browser.Event('input', { bubbles: true })); await tick();
    const reportCount = store.reportSnapshots.length;
    const text = '  第一行 @林嘉  \n\n<需要保留>& "双引号"\n末尾空格  \n';
    input().value = text; input().dispatchEvent(new browser.Event('input', { bubbles: true })); await tick();
    button('保存纪要').click();
    await waitFor(() => readWorkspaceFromDb(db).meetings.find((entry) => entry.id === meeting.id).notesHtml.join('\n') === text, '纪要未写入 SQLite');
    assert.deepEqual(readWorkspaceFromDb(db).meetings.find((entry) => entry.id === meeting.id).notesHtml, text.split('\n'));
    assert.equal(store.reportSnapshots.length, reportCount, '会议纪要不应复制为报告');

    input().value = '本地草稿\n\n'; input().dispatchEvent(new browser.Event('input', { bubbles: true })); await tick();
    const external = openDatabase(dbPath);
    try {
      const base = readWorkspaceFromDb(external), changed = structuredClone(base);
      const target = changed.meetings.find((entry) => entry.id === meeting.id);
      target.notesHtml = ['外部新纪要']; target.location = '外部更新地点';
      saveWorkspaceSafe(external, changed, { baseRevision: base.revision, baseSnapshot: base, expectedWorkspaceUid: base.workspaceUid });
    } finally { external.close(); }
    assert.equal(await store.hydrate(false, { autoRefresh: true }), true); await tick();
    assert.equal(input().value, '本地草稿\n\n');
    assert.match(root.textContent, /会议纪要已被其他来源修改/);
    button('保存纪要').click(); await tick();
    assert.ok(store.confirmDialog); store.closeConfirmDialog(); await tick();
    assert.deepEqual(readWorkspaceFromDb(db).meetings.find((entry) => entry.id === meeting.id).notesHtml, ['外部新纪要']);
    button('保存纪要').click(); await tick(); store.confirmActiveDialog();
    await waitFor(() => readWorkspaceFromDb(db).meetings.find((entry) => entry.id === meeting.id).notesHtml.join('\n') === '本地草稿\n\n', '确认后未保存');
    assert.equal(readWorkspaceFromDb(db).meetings.find((entry) => entry.id === meeting.id).location, '外部更新地点');
    assert.equal(store.reportSnapshots.length, reportCount);

    // The meeting screen edits the same SQLite record, then report center reads it back.
    app.unmount();
    store.selectedMeetingId = meeting.id;
    app = vue.createApp(MeetingsView); app.use(pinia);
    app.provide(vue.ssrContextKey, { modules: new Set() }); app.mount(root); await tick();
    assert.match(root.textContent, /本地草稿/);
    button('编辑纪要').click(); await tick();
    const meetingEditor = root.querySelector('[placeholder="每行一条会议纪要，支持输入 @姓名..."]');
    assert.ok(meetingEditor, '会议页纪要编辑器应可见');
    const fromMeeting = '会议页写入\n\n  第二行含空格  \n';
    meetingEditor.value = fromMeeting; meetingEditor.setSelectionRange(fromMeeting.length, fromMeeting.length);
    meetingEditor.dispatchEvent(new browser.Event('input', { bubbles: true })); await tick();
    button('保存纪要').click();
    await waitFor(() => readWorkspaceFromDb(db).meetings.find((entry) => entry.id === meeting.id).notesHtml.join('\n') === fromMeeting, '会议页未写入 SQLite');
    app.unmount();
    app = vue.createApp(NotesView, { reports: true }); app.use(pinia);
    app.provide(vue.ssrContextKey, { modules: new Set() }); app.mount(root); await tick();
    const filter = root.querySelector('[aria-label="按类型筛选报告"]');
    filter.value = 'meeting'; filter.dispatchEvent(new browser.Event('change', { bubbles: true })); await tick();
    const selectedRow = [...root.querySelectorAll('.note-list-item')].find((entry) => entry.textContent.includes(meeting.title));
    selectedRow.click(); await tick();
    assert.equal(root.querySelector('[aria-label="会议纪要正文"]').value, fromMeeting);
    assert.equal(store.reportSnapshots.length, reportCount);
    const cliRevision = `  CLI 再次修改 @${cliPerson.name}(${cliPerson.id})  \n\n  保留末尾  \n`;
    cli('meetings', 'update', '--id', meeting.id, '--note', cliRevision);
    assert.equal(await store.hydrate(false, { autoRefresh: true }), true); await tick();
    assert.equal(root.querySelector('[aria-label="会议纪要正文"]').value, cliRevision.replace(`(${cliPerson.id})`, ''));
    assert.deepEqual(readWorkspaceFromDb(db).meetings.find((entry) => entry.id === meeting.id).notesHtml, cliRevision.split('\n'));
  } finally {
    app?.unmount(); if (store) await store.flushPendingPersistence(); store?.$dispose(); await server?.close(); db?.close();
    await browser.happyDOM.close();
    for (const [key, descriptor] of previous) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor); else delete globalThis[key];
    }
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 });
  }
});
