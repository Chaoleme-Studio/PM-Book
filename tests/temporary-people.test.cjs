const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

test('temporary people commit with their source, remain scoped and keep stable IDs', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pmbook-temporary-people-'));
  const { Window } = await import('happy-dom');
  const browser = new Window({ url: 'http://localhost/' });
  const globals = ['window', 'document', 'Document', 'Node', 'Element', 'HTMLElement', 'HTMLInputElement', 'HTMLSelectElement', 'ShadowRoot', 'SVGElement', 'Event', 'localStorage', 'getComputedStyle', 'DOMParser', 'Range'];
  const previous = new Map(globals.map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const key of globals) {
    const value = key === 'window' ? browser : key === 'getComputedStyle' ? browser.getComputedStyle.bind(browser) : browser[key];
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  }
  let server;
  let app;
  let store;
  try {
    const { parse, compileScript, compileTemplate } = require('vue/compiler-sfc');
    const typescript = require('typescript');
    const vue = await import('vue');
    const { createPinia, setActivePinia } = await import('pinia');
    const { createServer } = await import('vite');
    server = await createServer({ configFile: path.resolve('vite.config.ts'), cacheDir: path.join(dir, 'vite'), server: { middlewareMode: true }, appType: 'custom', logLevel: 'silent' });
    const loadClientComponent = async (filename) => {
      const descriptor = parse(fs.readFileSync(path.resolve(filename), 'utf8')).descriptor;
      const bindings = compileScript(descriptor, { id: 'temporary-people' }).bindings;
      const template = compileTemplate({ source: descriptor.template.content, filename, id: 'temporary-people', compilerOptions: { mode: 'function', bindingMetadata: bindings } });
      assert.deepEqual(template.errors, []);
      const component = (await server.ssrLoadModule(`/${filename}`)).default;
      const code = typescript.transpileModule(template.code, { compilerOptions: { target: typescript.ScriptTarget.ES2022 } }).outputText;
      component.render = new Function('Vue', code)(vue);
      return component;
    };
    const { usePmBookStore } = await server.ssrLoadModule('/src/stores/pmbook.ts');
    const { createTemporaryMentionPerson, mentionToken } = await server.ssrLoadModule('/src/utils/mentions.ts');
    const pinia = createPinia();
    setActivePinia(pinia);
    store = usePmBookStore();
    const known = store.createPerson({ name: '陈明', phone: '12345', email: 'c@example.com', company: '测试公司', notes: '仅示例' });
    assert.equal(known.phone, '12345');
    assert.equal(known.email, 'c@example.com');
    assert.equal(known.company, '测试公司');
    assert.equal(known.notes, '仅示例');
    const personCount = store.people.length;
    const editor = await loadClientComponent('src/components/MentionEditor.vue');
    const raw = vue.ref('');
    const target = browser.document.createElement('div');
    browser.document.body.append(target);
    app = vue.createApp({ render: () => vue.h(editor, { modelValue: raw.value, 'onUpdate:modelValue': (value) => { raw.value = value; } }) });
    app.use(pinia);
    app.provide(vue.ssrContextKey, { modules: new Set() });
    app.mount(target);
    await vue.nextTick();
    const input = target.querySelector('textarea');
    input.value = '请 @陈明 ';
    input.setSelectionRange(input.value.length, input.value.length);
    input.dispatchEvent(new browser.Event('input', { bubbles: true }));
    await vue.nextTick();
    assert.match(raw.value, /@陈明\(U-TMP-[a-f0-9]{32}\)/);
    assert.equal(store.people.length, personCount, 'editing or cancelling does not create a person');
    const item = store.createWorkItem({ title: '事项', type: '任务', summary: raw.value, openInInspector: false });
    const tempId = /\((U-TMP-[a-f0-9]{32})\)/.exec(raw.value)[1];
    assert.ok(item.participantIds.includes(tempId));
    assert.ok(!item.participantIds.includes(known.id), 'same-name stranger must not bind the existing person');
    assert.equal(store.people.find((person) => person.id === tempId).temporary, true);
    assert.ok(!store.activePeople.some((person) => person.id === tempId));
    const unmatched = store.createWorkItem({ title: '正文示例', summary: '请 @陈明后续工作', openInInspector: false });
    assert.ok(!unmatched.participantIds.includes(known.id), 'a prefix without a delimiter is not a mention');
    store.addWorkItemActivity(item.id, raw.value);
    assert.equal(item.participantIds.filter((id) => id === tempId).length, 1);

    const edit = async (text) => {
      raw.value = '';
      await vue.nextTick();
      input.value = text;
      input.setSelectionRange(text.length, text.length);
      input.dispatchEvent(new browser.Event('input', { bubbles: true }));
      await vue.nextTick();
    };
    const key = async (name, options = {}) => {
      input.dispatchEvent(new browser.KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true, ...options }));
      await vue.nextTick();
    };
    await edit('@陈明');
    await key('Enter');
    assert.match(raw.value, new RegExp(`\\(${known.id}\\)`), 'Enter chooses the unique exact existing name');
    const secondKnown = store.createPerson({ name: '陈明', dept: '另一团队' });
    await edit('@陈明');
    await key('Enter');
    assert.equal(raw.value, '@陈明', 'same-name matches require a choice');
    await key('ArrowDown');
    await key('Enter');
    assert.ok(raw.value.includes(`(${known.id})`) || raw.value.includes(`(${secondKnown.id})`));
    await edit('@新访客');
    input.dispatchEvent(new browser.CompositionEvent('compositionstart', { bubbles: true }));
    await key('Enter', { isComposing: true });
    assert.equal(raw.value, '@新访客', 'IME confirmation must not select or create a mention');
    input.dispatchEvent(new browser.CompositionEvent('compositionend', { bubbles: true }));
    await key('Enter');
    assert.match(raw.value, /@新访客\(U-TMP-[a-f0-9]{32}\)/);
    assert.ok(!store.people.some((person) => person.name === '新访客'), 'unsubmitted editor remains draft only');

    const first = createTemporaryMentionPerson('访客甲');
    const second = createTemporaryMentionPerson('访客乙');
    const a = mentionToken(first);
    const b = mentionToken(second);
    const meeting = store.createMeeting({ projectId: '', title: '交流会', notes: `请 ${a} 审核方案，${b} 验证数据` });
    assert.ok(store.people.some((person) => person.id === first.id));
    store.addMeetingCandidate(meeting.id, 'U-ME', `请 ${a} 审核方案`);
    store.addMeetingCandidate(meeting.id, 'U-ME', `${b} 验证数据`);
    store.confirmMeetingCandidate(meeting.id, meeting.candidates[0].id);
    store.confirmMeetingCandidate(meeting.id, meeting.candidates[1].id);
    const firstItem = store.workItems.find((entry) => entry.id === meeting.candidates[0].targetItemId);
    const secondItem = store.workItems.find((entry) => entry.id === meeting.candidates[1].targetItemId);
    assert.ok(firstItem.participantIds.includes(first.id) && !firstItem.participantIds.includes(second.id));
    assert.ok(secondItem.participantIds.includes(second.id) && !secondItem.participantIds.includes(first.id));
    assert.ok(store.addTemporaryMeetingAttendee(meeting.id, '陈明'));
    assert.ok(store.addTemporaryMeetingAttendee(meeting.id, '陈明'));
    const attendees = meeting.attendees.slice(-2);
    assert.notEqual(attendees[0], attendees[1], 'same-name attendees are distinct people');
    assert.ok(attendees.every((id) => !store.activePeople.some((person) => person.id === id)));

    const notePerson = createTemporaryMentionPerson('笔记访客');
    const note = store.createNote({ title: '笔记', contentHtml: `<p>请 <span class="pm-mention" data-person-id="${notePerson.id}" contenteditable="false">@笔记访客</span> 协调</p>` });
    const noteItem = store.convertNoteTextToWorkItem(note.id, `请 ${mentionToken(notePerson)} 协调`);
    assert.ok(noteItem.participantIds.includes(notePerson.id));
    assert.equal('mentionTodos' in store, false);

    const { openDatabase, writeWorkspaceToDb, readWorkspaceFromDb } = require('../build/dist-electron/db.js');
    const dbPath = path.join(dir, 'isolated.db');
    let db = openDatabase(dbPath);
    writeWorkspaceToDb(db, JSON.parse(JSON.stringify(store.$state)));
    db.close();
    db = openDatabase(dbPath);
    const reloaded = readWorkspaceFromDb(db);
    db.close();
    assert.equal(reloaded.people.find((person) => person.id === tempId).name, '陈明');
    assert.ok(reloaded.workItems.find((entry) => entry.id === item.id).participantIds.includes(tempId));
    assert.ok(reloaded.meetings.find((entry) => entry.id === meeting.id).attendees.includes(attendees[0]));
    const cli = spawnSync(process.execPath, ['scripts/pmbook-cli.mjs', 'people', 'list', '--data', dbPath, '--all', '--json'], { cwd: process.cwd(), env: process.env, encoding: 'utf8' });
    assert.equal(cli.status, 0, cli.stderr);
    const shared = JSON.parse(cli.stdout);
    assert.ok(shared.some((person) => person.id === known.id));
    assert.ok(!shared.some((person) => person.id === tempId), 'CLI shared pool excludes temporary people');

    app.unmount();
    app = undefined;
    store.worklogs.push(
      { id: 'WL-901', date: store.currentDate, personId: known.id, projectId: '', itemId: item.id, hours: 2, note: '实际' },
      { id: 'WL-902', date: store.currentDate, personId: known.id, projectId: '', itemId: item.id, hours: 5, note: '计划', entryType: 'planned' },
    );
    store.openInspector('person', known.id);
    await loadClientComponent('src/components/MentionText.vue');
    await loadClientComponent('src/components/RecurringOccurrenceInput.vue');
    await loadClientComponent('src/features/inspector/RecurringItemEditor.vue');
    const inspector = await loadClientComponent('src/components/InspectorPanel.vue');
    app = vue.createApp(inspector);
    app.use(pinia);
    app.provide(vue.ssrContextKey, { modules: new Set() });
    app.mount(target);
    await vue.nextTick();
    assert.match(target.textContent, /本周已登记工时\s*2\.0h/);
    assert.match(target.textContent, /计划\/预填\s*5\.0h/);
    for (const value of ['12345', 'c@example.com', '测试公司', '仅示例']) assert.ok(target.textContent.includes(value));

    app.unmount();
    app = undefined;
    const liveNote = store.createNote({ title: '富文本临时提及' });
    store.selectedNoteId = liveNote.id;
    await loadClientComponent('src/features/reports/NoteAssociations.vue');
    const notesView = await loadClientComponent('src/views/NotesView.vue');
    app = vue.createApp(notesView);
    app.use(pinia);
    app.provide(vue.ssrContextKey, { modules: new Set() });
    app.mount(target);
    await vue.nextTick();
    assert.ok(target.querySelector('.note-associations'), 'note associations should mount with the client template');
    const canvas = target.querySelector('.note-rich-canvas');
    assert.ok(canvas);
    canvas.textContent = '请 @富文访客';
    const selection = browser.getSelection();
    const range = browser.document.createRange();
    range.setStart(canvas.firstChild, canvas.firstChild.textContent.length);
    range.collapse(true);
    if (typeof range.getBoundingClientRect !== 'function') range.getBoundingClientRect = () => ({ left: 10, bottom: 10 });
    selection.removeAllRanges();
    selection.addRange(range);
    canvas.dispatchEvent(new browser.Event('input', { bubbles: true }));
    await vue.nextTick();
    assert.ok(!store.people.some((person) => person.name === '富文访客'), 'unresolved rich text is not a person');
    canvas.dispatchEvent(new browser.KeyboardEvent('keydown', { key: ' ', bubbles: true, cancelable: true }));
    await vue.nextTick();
    const richTemp = store.people.find((person) => person.name === '富文访客');
    assert.ok(richTemp?.temporary, 'completed rich-text mention is saved with the note');
    assert.match(liveNote.contentHtml, new RegExp(`data-person-id="${richTemp.id}"`));
    const promotedRich = store.convertNoteTextToWorkItem(liveNote.id, `请 @富文访客(${richTemp.id}) 协调`);
    assert.ok(promotedRich.participantIds.includes(richTemp.id));
    store.updatePerson(tempId, { temporary: false });
    assert.ok(store.activePeople.some((person) => person.id === tempId), 'explicit promotion exposes the same identity in the shared pool');
  } finally {
    app?.unmount();
    if (store) await store.flushPendingPersistence();
    if (server) await server.close();
    await browser.happyDOM.close();
    for (const [key, descriptor] of previous) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete globalThis[key];
    }
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
