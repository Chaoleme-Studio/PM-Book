const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

test('meeting detail tabs keep media, manual minutes, action items and independent drafts', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pmbook-meeting-tabs-'));
  const { Window } = await import('happy-dom');
  const browser = new Window({ url: 'http://localhost/' });
  const globals = ['window', 'document', 'Document', 'ShadowRoot', 'Node', 'Element', 'HTMLElement', 'SVGElement', 'Event', 'localStorage', 'getComputedStyle'];
  const previous = new Map(globals.map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const key of globals) Object.defineProperty(globalThis, key, { configurable: true, writable: true, value: key === 'window' ? browser : browser[key] });
  let server;
  let app;
  let store;
  try {
    const { parse, compileScript, compileTemplate } = require('vue/compiler-sfc');
    const ts = require('typescript');
    const vue = await import('vue');
    const { createPinia, setActivePinia } = await import('pinia');
    const { createServer } = await import('vite');
    server = await createServer({ configFile: path.resolve('vite.config.ts'), cacheDir: path.join(dir, 'vite'), server: { middlewareMode: true, hmr: false, ws: false, watch: null }, appType: 'custom', logLevel: 'silent' });
    const loadComponent = async (file) => {
      const descriptor = parse(fs.readFileSync(path.resolve(file), 'utf8')).descriptor;
      const bindings = compileScript(descriptor, { id: file }).bindings;
      const compiled = compileTemplate({ source: descriptor.template.content, filename: file, id: file, compilerOptions: { mode: 'function', bindingMetadata: bindings } });
      assert.deepEqual(compiled.errors, []);
      const component = (await server.ssrLoadModule(`/${file}`)).default;
      component.render = new Function('Vue', ts.transpileModule(compiled.code, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText)(vue);
      return component;
    };
    await loadComponent('src/components/MentionEditor.vue');
    await loadComponent('src/components/MentionText.vue');
    await loadComponent('src/features/meetings/MeetingChaptersPanel.vue');
    await loadComponent('src/features/reports/MeetingMinutesEditor.vue');
    await loadComponent('src/features/reports/NoteAssociations.vue');
    await loadComponent('src/views/NotesView.vue');
    const view = await loadComponent('src/views/MeetingsView.vue');
    const { usePmBookStore } = await server.ssrLoadModule('/src/stores/pmbook.ts');
    const drafts = await server.ssrLoadModule('/src/utils/drafts.ts');
    const { createEmptyWorkspace, createSeedWorkspace } = await server.ssrLoadModule('/src/data/seed.ts');
    const seedSample = createSeedWorkspace();
    for (const mtgId of ['MTG-001', 'MTG-002', 'MTG-003']) {
      const seededMeeting = seedSample.meetings.find((entry) => entry.id === mtgId);
      assert.ok(seededMeeting && Array.isArray(seededMeeting.chapters) && seededMeeting.chapters.length >= 2, `${mtgId} should include seeded chapters`);
      for (const ch of seededMeeting.chapters) {
        assert.ok(ch.id && ch.title && ch.timestamp && ch.summary);
      }
    }
    drafts.resetDraftCacheForTests();
    drafts.setActiveDraftNamespace('prod:meeting-tabs');
    const pinia = createPinia();
    setActivePinia(pinia);
    store = usePmBookStore();
    store.$patch(createEmptyWorkspace());
    const project = await store.createProject({ name: '会议测试项目' });
    const first = store.createMeeting({ title: '会议 A', projectId: project.id, date: '2028-01-01', summary: '会前准备', notes: '原有手工纪要' });
    first.mediaFiles.push({ id: 'MEDIA-1', name: '原始录音.mp3', kind: 'audio', path: path.join(dir, 'audio.mp3') });
    store.updateMeeting(first.id, {
      transcriptSnippet: '已有逐字稿',
      chapters: [{ id: 'CH-SEED', title: '既有议题一', timestamp: '00:00 - 10:00', summary: '对齐需求边界，请 @我自己 跟进。' }],
    });
    const meetingParticipant = store.createPerson({ name: '跟进成员' });
    store.addMeetingCandidate(first.id, 'U-ME', `跟进既有行动项 @${meetingParticipant.name}(${meetingParticipant.id})`);
    const second = store.createMeeting({ title: '会议 B', projectId: project.id, date: '2028-01-02', notes: '会议 B 内容' });
    store.selectedMeetingId = first.id;
    const target = browser.document.createElement('div');
    browser.document.body.append(target);
    app = vue.createApp(view);
    app.use(pinia);
    app.provide(vue.ssrContextKey, { modules: new Set() });
    app.mount(target);
    await vue.nextTick();

    const tabs = () => [...target.querySelectorAll('[role="tab"]')];
    const tab = (label) => tabs().find((node) => node.textContent.trim() === label);
    const clickTab = async (label) => { assert.ok(tab(label)); tab(label).click(); await vue.nextTick(); };
    const panel = (name) => target.querySelector(`#meeting-panel-${name}`);
    const input = async (element, value) => {
      assert.ok(element);
      element.value = value;
      element.setSelectionRange(value.length, value.length);
      element.dispatchEvent(new browser.Event('input', { bubbles: true }));
      await vue.nextTick();
    };
    const button = (text, parent = target) => [...parent.querySelectorAll('button')].find((entry) => entry.textContent.trim() === text);
    const meetingRow = (name) => [...target.querySelectorAll('.meeting-list-item')].find((entry) => entry.textContent.includes(name));
    assert.deepEqual(tabs().map((entry) => entry.textContent.trim()), ['转写', '会议纪要', '章节', '笔记']);
    assert.ok(panel('notes'));
    assert.equal(tab('会议纪要').getAttribute('aria-selected'), 'true');
    assert.match(panel('summary').textContent, /AI 自动生成暂未开放/);
    assert.match(panel('summary').textContent, /原有手工纪要/);
    assert.match(panel('summary').textContent, /跟进既有行动项/);
    assert.doesNotMatch(panel('summary').textContent, /历史 @待办/);
    assert.match(panel('summary').textContent, /跟进既有行动项/, '会议行动项仍然保留');
    assert.match(target.textContent, /会议摘要：会前准备/);
    button('编辑会议').click(); await vue.nextTick();
    await input(target.querySelector('[aria-label="编辑会议摘要"]'), '更新会前摘要');
    const metadataForm = target.querySelector('[aria-label="编辑会议摘要"]').closest('form');
    metadataForm.dispatchEvent(new browser.Event('submit', { bubbles: true, cancelable: true })); await vue.nextTick();
    assert.equal(store.meetings.find((meeting) => meeting.id === first.id).summary, '更新会前摘要');
    assert.deepEqual(store.meetings.find((meeting) => meeting.id === first.id).notesHtml, ['原有手工纪要']);
    await new Promise((resolve) => setImmediate(resolve)); await vue.nextTick();
    button('编辑会议').click(); await vue.nextTick();
    await input(target.querySelector('[aria-label="编辑会议摘要"]'), '受阻时保留的会议摘要');
    store.workspaceReadBlocked = true;
    target.querySelector('[aria-label="编辑会议摘要"]').closest('form').dispatchEvent(new browser.Event('submit', { bubbles: true, cancelable: true }));
    await vue.nextTick();
    assert.equal(target.querySelector('[aria-label="编辑会议摘要"]').value, '受阻时保留的会议摘要');
    assert.equal(drafts.loadFormDraft(`meeting-metadata:${first.id}`).summary, '受阻时保留的会议摘要');
    store.workspaceReadBlocked = false;
    meetingRow('会议 B').click(); await vue.nextTick();
    assert.ok(store.confirmDialog, '切换会议应保护未保存的会议资料');
    store.confirmActiveDialog(); await vue.nextTick();
    meetingRow('会议 A').click(); await vue.nextTick();
    button('编辑会议').click(); await vue.nextTick();
    assert.equal(target.querySelector('[aria-label="编辑会议摘要"]').value, '受阻时保留的会议摘要');
    target.querySelector('[aria-label="编辑会议摘要"]').closest('form').dispatchEvent(new browser.Event('submit', { bubbles: true, cancelable: true }));
    await new Promise((resolve) => setImmediate(resolve)); await vue.nextTick();
    assert.equal(store.meetings.find((meeting) => meeting.id === first.id).summary, '受阻时保留的会议摘要');
    button('编辑会议').click(); await vue.nextTick();
    await input(target.querySelector('[aria-label="编辑会议摘要"]'), '本地编辑摘要');
    store.updateMeeting(first.id, { summary: '外部更新摘要', location: '外部更新地点' });
    await vue.nextTick();
    target.querySelector('[aria-label="编辑会议摘要"]').closest('form').dispatchEvent(new browser.Event('submit', { bubbles: true, cancelable: true }));
    await vue.nextTick();
    assert.ok(store.confirmDialog, '同时修改会议摘要须确认覆盖');
    store.closeConfirmDialog();
    assert.equal(store.meetings.find((meeting) => meeting.id === first.id).summary, '外部更新摘要');
    assert.equal(target.querySelector('[aria-label="编辑会议摘要"]').value, '本地编辑摘要');
    target.querySelector('[aria-label="编辑会议摘要"]').closest('form').dispatchEvent(new browser.Event('submit', { bubbles: true, cancelable: true }));
    await vue.nextTick(); store.confirmActiveDialog();
    await new Promise((resolve) => setImmediate(resolve)); await vue.nextTick();
    assert.equal(store.meetings.find((meeting) => meeting.id === first.id).summary, '本地编辑摘要');
    assert.equal(store.meetings.find((meeting) => meeting.id === first.id).location, '外部更新地点', '未编辑的外部字段不能被覆盖');
    assert.equal(panel('transcript').style.display, 'none');
    const audio = target.querySelector('audio');
    assert.ok(audio && !audio.closest('[role="tabpanel"]'), '原始录音始终位于标签之外');
    assert.match(audio.getAttribute('src'), /^pmbook-media:\/\/local\?path=/);

    await clickTab('转写');
    const transcript = () => target.querySelector('[aria-label="会议逐字稿手工编辑与 AI 转写预留区"]');
    assert.equal(transcript().value, '已有逐字稿');

    // Real component input must coalesce large drafts without serializing or
    // sending the whole transcript once per key. Local staging still happens
    // synchronously when the view is exited or the flush barrier is used.
    await store.flushPendingPersistence();
    const localStorageBeforeSpy = globalThis.localStorage;
    let localTranscriptWrites = 0;
    let diskTranscriptWrites = 0;
    let failTranscriptDisk = false;
    const diskDrafts = new Map();
    Object.defineProperty(globalThis, 'localStorage', { configurable: true, writable: true, value: {
      getItem: (key) => localStorageBeforeSpy.getItem(key),
      setItem: (key, value) => {
        if (key.includes('meeting-transcript:')) localTranscriptWrites += 1;
        localStorageBeforeSpy.setItem(key, value);
      },
      removeItem: (key) => localStorageBeforeSpy.removeItem(key),
    } });
    browser.desktop = {
      saveDraftFile: async (key, payload) => {
        if (key.includes('meeting-transcript:')) diskTranscriptWrites += 1;
        if (failTranscriptDisk) return { ok: false };
        diskDrafts.set(key, payload);
        return { ok: true };
      },
      clearDraftFile: async (key) => { diskDrafts.delete(key); return { ok: true }; },
    };
    const bigDraftKey = `meeting-transcript:${first.id}`;
    const text30k = '会'.repeat(30000);
    await input(transcript(), text30k);
    for (let index = 0; index < 20; index += 1) {
      transcript().value = `${text30k}${'字'.repeat(index + 1)}`;
      transcript().setSelectionRange(transcript().value.length, transcript().value.length);
      transcript().dispatchEvent(new browser.InputEvent('input', { bubbles: true, inputType: 'insertText' }));
    }
    assert.equal(localTranscriptWrites, 0, '连续输入不应同步序列化每个大文本版本');
    assert.equal(diskTranscriptWrites, 0, '连续输入不应逐字发送磁盘 IPC');
    assert.equal(drafts.loadFormDraft(bigDraftKey).text, `${text30k}${'字'.repeat(20)}`);
    assert.equal(await drafts.flushPendingFormDraftSaves(), true);
    assert.equal(localTranscriptWrites, 1);
    assert.equal(diskTranscriptWrites, 1);

    const text150k = '转'.repeat(150000);
    transcript().value = text150k;
    transcript().setSelectionRange(text150k.length, text150k.length);
    transcript().dispatchEvent(new browser.InputEvent('input', { bubbles: true, inputType: 'insertFromPaste' }));
    assert.equal(localTranscriptWrites, 2, '粘贴完整逐字稿应立即保留本地草稿');
    await drafts.flushPendingFormDraftSaves();
    await input(transcript(), `${text150k}续`);
    browser.dispatchEvent(new browser.Event('pagehide'));
    assert.equal(localTranscriptWrites, 3, '关闭事件应同步保留最新本地草稿');
    assert.equal(await drafts.flushPendingFormDraftSaves(), true);
    assert.equal([...diskDrafts.values()].at(-1).text, `${text150k}续`);
    failTranscriptDisk = true;
    await input(transcript(), `${text150k}失败重试`);
    assert.equal(await drafts.flushPendingFormDraftSaves(), false);
    assert.equal(drafts.loadFormDraft(bigDraftKey).text, `${text150k}失败重试`);
    failTranscriptDisk = false;
    assert.equal(await drafts.flushPendingFormDraftSaves(), true);
    assert.equal([...diskDrafts.values()].at(-1).text, `${text150k}失败重试`);

    const mentionPerson = store.createPerson({ name: '长稿测试成员' });
    const mentioningText = `${text150k}\n@长稿测试成员`;
    await input(transcript(), mentioningText);
    assert.ok(target.querySelector('[role="listbox"]'), '长逐字稿尾部仍应提供 @ 搜索');
    transcript().dispatchEvent(new browser.CompositionEvent('compositionstart', { bubbles: true }));
    transcript().dispatchEvent(new browser.KeyboardEvent('keydown', { key: 'Enter', isComposing: true, bubbles: true, cancelable: true }));
    assert.equal(drafts.loadFormDraft(bigDraftKey).text, mentioningText, '输入法确认不能误选人员');
    transcript().dispatchEvent(new browser.CompositionEvent('compositionend', { bubbles: true }));
    transcript().dispatchEvent(new browser.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    await vue.nextTick();
    assert.ok(drafts.loadFormDraft(bigDraftKey).text.includes(`@长稿测试成员(${mentionPerson.id})`));
    assert.equal(await drafts.flushPendingFormDraftSaves(), true);
    Object.defineProperty(globalThis, 'localStorage', { configurable: true, writable: true, value: localStorageBeforeSpy });
    delete browser.desktop;

    await input(transcript(), '手工补充转写');
    await clickTab('章节');
    assert.equal(store.meetings.find((meeting) => meeting.id === first.id).transcriptSnippet, '手工补充转写');
    assert.match(panel('chapters').textContent, /共 1 个章节重点/);
    assert.match(panel('chapters').textContent, /既有议题一/);
    assert.match(panel('chapters').textContent, /00:00 - 10:00/);
    assert.match(panel('chapters').textContent, /对齐需求边界/);
    assert.equal(target.querySelector('audio'), audio, '切换标签不会重新挂载媒体');

    // Keyboard navigation includes the independent notes tab.
    tab('章节').dispatchEvent(new browser.KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }));
    await vue.nextTick();
    assert.equal(tab('笔记').getAttribute('aria-selected'), 'true');
    assert.ok(panel('notes').querySelector('[aria-label="笔记列表"]'));
    assert.ok(panel('notes').querySelector('[aria-label="选择关联已有笔记"]'));
    tab('笔记').dispatchEvent(new browser.KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }));
    await vue.nextTick();
    assert.equal(tab('转写').getAttribute('aria-selected'), 'true');
    tab('转写').dispatchEvent(new browser.KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }));
    await vue.nextTick();
    assert.equal(tab('会议纪要').getAttribute('aria-selected'), 'true');
    tab('会议纪要').dispatchEvent(new browser.KeyboardEvent('keydown', { key: 'End', bubbles: true, cancelable: true }));
    await vue.nextTick();
    assert.equal(tab('笔记').getAttribute('aria-selected'), 'true');
    tab('笔记').dispatchEvent(new browser.KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true, cancelable: true }));
    await vue.nextTick();
    assert.equal(tab('章节').getAttribute('aria-selected'), 'true');
    tab('章节').dispatchEvent(new browser.KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true, cancelable: true }));
    await vue.nextTick();
    assert.equal(tab('会议纪要').getAttribute('aria-selected'), 'true');
    tab('会议纪要').dispatchEvent(new browser.KeyboardEvent('keydown', { key: 'Home', bubbles: true, cancelable: true }));
    await vue.nextTick();
    assert.equal(tab('转写').getAttribute('aria-selected'), 'true');
    assert.equal(transcript().value, '手工补充转写');

    // Chapter highlights CRUD, reorder, and draft preservation across meeting switches
    await clickTab('章节');
    button('新增章节重点', panel('chapters')).click(); await vue.nextTick();
    const chapterTitleInput = () => panel('chapters').querySelector('[aria-label="章节标题"]');
    const chapterTimeInput = () => panel('chapters').querySelector('[aria-label="时间段 / 议题标签（可选）"]');
    const chapterSummaryInput = () => panel('chapters').querySelector('textarea[aria-label="章节重点内容"]');
    await input(chapterTitleInput(), '外部比价服务商评估');
    await input(chapterTimeInput(), '10:00 - 25:00');
    await input(chapterSummaryInput(), '补充两家服务商报价与同款命中率对比');
    panel('chapters').querySelector('form.meeting-chapter-form').dispatchEvent(new browser.Event('submit', { bubbles: true, cancelable: true }));
    await new Promise((resolve) => setImmediate(resolve)); await vue.nextTick();
    assert.equal(store.meetings.find((m) => m.id === first.id).chapters.length, 2);
    assert.match(panel('chapters').textContent, /共 2 个章节重点/);
    assert.match(panel('chapters').textContent, /外部比价服务商评估/);
    assert.match(panel('chapters').textContent, /10:00 - 25:00/);

    const chapterCards = () => [...panel('chapters').querySelectorAll('.meeting-chapter-card')];
    assert.equal(chapterCards().length, 2);
    button('上移', chapterCards()[1]).click(); await vue.nextTick();
    assert.deepEqual(store.meetings.find((m) => m.id === first.id).chapters.map((ch) => ch.title), ['外部比价服务商评估', '既有议题一']);
    button('下移', chapterCards()[0]).click(); await vue.nextTick();
    assert.deepEqual(store.meetings.find((m) => m.id === first.id).chapters.map((ch) => ch.title), ['既有议题一', '外部比价服务商评估']);

    button('编辑', chapterCards()[1]).click(); await vue.nextTick();
    await input(chapterTitleInput(), '外部比价服务商报价与命中率评估');
    await input(chapterSummaryInput(), '已补齐三家服务商报价，重点核验命中率');
    panel('chapters').querySelector('form.meeting-chapter-form').dispatchEvent(new browser.Event('submit', { bubbles: true, cancelable: true }));
    await new Promise((resolve) => setImmediate(resolve)); await vue.nextTick();
    assert.equal(store.meetings.find((m) => m.id === first.id).chapters[1].title, '外部比价服务商报价与命中率评估');
    assert.match(panel('chapters').textContent, /已补齐三家服务商报价，重点核验命中率/);

    button('删除', chapterCards()[0]).click(); await vue.nextTick();
    assert.deepEqual(store.meetings.find((m) => m.id === first.id).chapters.map((ch) => ch.title), ['外部比价服务商报价与命中率评估']);
    assert.match(panel('chapters').textContent, /共 1 个章节重点/);

    // An outside refresh may replace the whole meeting while a chapter form
    // is open. Only locally edited fields may overwrite the latest chapter.
    button('编辑', chapterCards()[0]).click(); await vue.nextTick();
    await input(chapterTitleInput(), '本地修改章节标题');
    store.meetings = store.meetings.map((meeting) => meeting.id !== first.id ? meeting : {
      ...meeting,
      chapters: meeting.chapters.map((chapter) => ({ ...chapter, timestamp: '外部时间', summary: '外部更新章节内容' })),
    });
    await vue.nextTick();
    assert.equal(chapterTitleInput().value, '本地修改章节标题');
    panel('chapters').querySelector('form.meeting-chapter-form').dispatchEvent(new browser.Event('submit', { bubbles: true, cancelable: true }));
    await new Promise((resolve) => setImmediate(resolve)); await vue.nextTick();
    assert.deepEqual(store.meetings.find((m) => m.id === first.id).chapters[0], {
      id: store.meetings.find((m) => m.id === first.id).chapters[0].id,
      title: '本地修改章节标题', timestamp: '外部时间', summary: '外部更新章节内容',
    });

    button('编辑', chapterCards()[0]).click(); await vue.nextTick();
    await input(chapterTitleInput(), '同字段本地修改');
    store.meetings = store.meetings.map((meeting) => meeting.id !== first.id ? meeting : {
      ...meeting, chapters: meeting.chapters.map((chapter) => ({ ...chapter, title: '同字段外部修改' })),
    });
    await vue.nextTick();
    const chapterForm = () => panel('chapters').querySelector('form.meeting-chapter-form');
    chapterForm().dispatchEvent(new browser.Event('submit', { bubbles: true, cancelable: true })); await vue.nextTick();
    assert.ok(store.confirmDialog, '同一字段发生并发更新时必须确认');
    assert.equal(store.meetings.find((m) => m.id === first.id).chapters[0].title, '同字段外部修改');
    store.closeConfirmDialog();
    chapterForm().dispatchEvent(new browser.Event('submit', { bubbles: true, cancelable: true })); await vue.nextTick();
    store.confirmActiveDialog();
    await new Promise((resolve) => setImmediate(resolve)); await vue.nextTick();
    assert.equal(store.meetings.find((m) => m.id === first.id).chapters[0].title, '同字段本地修改');
    assert.equal(store.meetings.find((m) => m.id === first.id).chapters[0].summary, '外部更新章节内容');

    // The original baseline must survive leaving and returning to a meeting.
    button('编辑', chapterCards()[0]).click(); await vue.nextTick();
    await input(chapterTitleInput(), '切会后恢复的本地标题');
    store.meetings = store.meetings.map((meeting) => meeting.id !== first.id ? meeting : {
      ...meeting, chapters: meeting.chapters.map((chapter) => ({ ...chapter, title: '切会前外部标题' })),
    });
    await vue.nextTick();
    meetingRow('会议 B').click(); await vue.nextTick();
    assert.ok(store.confirmDialog);
    store.confirmActiveDialog(); await vue.nextTick();
    meetingRow('会议 A').click(); await vue.nextTick();
    assert.equal(chapterTitleInput().value, '切会后恢复的本地标题');
    chapterForm().dispatchEvent(new browser.Event('submit', { bubbles: true, cancelable: true })); await vue.nextTick();
    assert.ok(store.confirmDialog, '恢复草稿后仍需识别并发修改');
    store.confirmActiveDialog();
    await new Promise((resolve) => setImmediate(resolve)); await vue.nextTick();
    assert.equal(store.meetings.find((m) => m.id === first.id).chapters[0].title, '切会后恢复的本地标题');

    // If the chapter was removed externally, saving must not silently recreate it.
    button('编辑', chapterCards()[0]).click(); await vue.nextTick();
    await input(chapterTitleInput(), '已删除章节的本地草稿');
    store.meetings = store.meetings.map((meeting) => meeting.id !== first.id ? meeting : { ...meeting, chapters: [] });
    await vue.nextTick();
    chapterForm().dispatchEvent(new browser.Event('submit', { bubbles: true, cancelable: true })); await vue.nextTick();
    assert.ok(store.confirmDialog);
    assert.equal(store.meetings.find((m) => m.id === first.id).chapters.length, 0);
    store.confirmActiveDialog();
    await new Promise((resolve) => setImmediate(resolve)); await vue.nextTick();
    assert.equal(store.meetings.find((m) => m.id === first.id).chapters[0].title, '已删除章节的本地草稿');

    // Unsaved chapter draft is protected when switching meetings and restored on return
    button('新增章节重点', panel('chapters')).click(); await vue.nextTick();
    await input(chapterTitleInput(), '切换会议前未保存的章节');
    await input(chapterSummaryInput(), '半途草稿内容');
    meetingRow('会议 B').click(); await vue.nextTick();
    assert.ok(store.confirmDialog, '切换会议应保护未保存的章节重点草稿');
    store.confirmActiveDialog(); await vue.nextTick();
    assert.equal(store.selectedMeetingId, second.id);
    assert.match(panel('chapters').textContent, /共 0 个章节重点/);
    meetingRow('会议 A').click(); await vue.nextTick();
    assert.equal(store.selectedMeetingId, first.id);
    assert.equal(chapterTitleInput().value, '切换会议前未保存的章节');
    assert.equal(chapterSummaryInput().value, '半途草稿内容');
    assert.match(panel('chapters').textContent, /已恢复上次未保存的章节草稿/);
    button('放弃草稿', panel('chapters')).click(); await vue.nextTick();
    button('取消', panel('chapters')).click(); await vue.nextTick();
    await clickTab('转写');

    // Another client updates the same meeting while this editor still has a
    // draft. Automatic blur/tab/meeting switches must never overwrite it.
    await store.flushPendingPersistence();
    await input(transcript(), '本地尚未提交的转写');
    store.updateMeeting(first.id, { transcriptSnippet: '外部更新的逐字稿' });
    await vue.nextTick();
    // A workspace refresh can also replace the entire meeting object rather
    // than mutate it in place; the edit baseline and draft must survive both.
    store.meetings = store.meetings.map((meeting) => meeting.id === first.id
      ? { ...meeting, transcriptSnippet: '外部更新的逐字稿（二版）' }
      : meeting);
    await vue.nextTick();
    await clickTab('章节');
    assert.equal(store.meetings.find((meeting) => meeting.id === first.id).transcriptSnippet, '外部更新的逐字稿（二版）');
    await clickTab('转写');
    assert.equal(transcript().value, '本地尚未提交的转写');
    assert.match(panel('transcript').textContent, /本地草稿已保留/);
    assert.match(panel('transcript').textContent, /外部更新的逐字稿（二版）/);
    button('保存逐字稿', panel('transcript')).click(); await vue.nextTick();
    assert.ok(store.confirmDialog, '覆盖已变化的转写须明确确认');
    store.closeConfirmDialog();
    assert.equal(store.meetings.find((meeting) => meeting.id === first.id).transcriptSnippet, '外部更新的逐字稿（二版）');
    button('保存逐字稿', panel('transcript')).click(); await vue.nextTick();
    store.confirmActiveDialog(); await vue.nextTick();
    assert.equal(store.meetings.find((meeting) => meeting.id === first.id).transcriptSnippet, '本地尚未提交的转写');

    await clickTab('会议纪要');
    button('编辑纪要', panel('summary')).click(); await vue.nextTick();
    const notesEditor = () => panel('summary').querySelector('textarea[placeholder*="每行一条会议纪要"]');
    await input(notesEditor(), '尚未保存的手工纪要');
    await clickTab('章节');
    await clickTab('会议纪要');
    assert.equal(notesEditor().value, '尚未保存的手工纪要', '切换标签不应丢失手工纪要草稿');
    meetingRow('会议 B').click(); await vue.nextTick();
    assert.ok(store.confirmDialog, '切换会议应保留既有未保存保护');
    store.confirmActiveDialog(); await vue.nextTick();
    assert.equal(store.selectedMeetingId, second.id);
    meetingRow('会议 A').click(); await vue.nextTick();
    assert.equal(store.selectedMeetingId, first.id);
    assert.equal(notesEditor().value, '尚未保存的手工纪要', '切换会议后可恢复手工纪要草稿');
    button('保存纪要', panel('summary')).click(); await vue.nextTick();
    assert.deepEqual(store.meetings.find((meeting) => meeting.id === first.id).notesHtml, ['尚未保存的手工纪要']);
    await new Promise((resolve) => setImmediate(resolve)); await vue.nextTick();

    // The report editor and meeting page share notesHtml. A local edit must
    // preserve exact whitespace and cannot silently overwrite an outside edit.
    button('编辑纪要', panel('summary')).click(); await vue.nextTick();
    const formattedNotes = `  @长稿测试成员(${mentionPerson.id})  \n\n  第二行  \n`;
    await input(notesEditor(), formattedNotes);
    store.updateMeeting(first.id, { notesHtml: ['外部编辑的会议纪要'] });
    await vue.nextTick();
    assert.match(panel('summary').textContent, /会议纪要已变化，本地草稿已保留/);
    button('保存纪要', panel('summary')).click(); await vue.nextTick();
    assert.ok(store.confirmDialog, '另一入口更改纪要后必须确认覆盖');
    assert.deepEqual(store.meetings.find((meeting) => meeting.id === first.id).notesHtml, ['外部编辑的会议纪要']);
    store.closeConfirmDialog();
    button('保存纪要', panel('summary')).click(); await vue.nextTick();
    store.confirmActiveDialog();
    await new Promise((resolve) => setImmediate(resolve)); await vue.nextTick();
    assert.deepEqual(store.meetings.find((meeting) => meeting.id === first.id).notesHtml, formattedNotes.split('\n'));

    drafts.saveFormDraft(`meeting-notes:${first.id}`, { text: '无基线的旧纪要草稿' });
    button('编辑纪要', panel('summary')).click(); await vue.nextTick();
    assert.equal(notesEditor().value, '无基线的旧纪要草稿');
    button('保存纪要', panel('summary')).click(); await vue.nextTick();
    assert.ok(store.confirmDialog, '旧草稿基线未知时不能假设可安全覆盖');
    store.closeConfirmDialog();
    button('放弃草稿还原原文', panel('summary')).click(); await vue.nextTick();
    button('取消', panel('summary')).click(); await vue.nextTick();

    button('编辑纪要', panel('summary')).click(); await vue.nextTick();
    await input(notesEditor(), '读取受阻时的纪要草稿');
    store.workspaceReadBlocked = true;
    button('保存纪要', panel('summary')).click(); await vue.nextTick();
    assert.equal(notesEditor().value, '读取受阻时的纪要草稿');
    assert.equal(drafts.loadFormDraft(`meeting-notes:${first.id}`).text, '读取受阻时的纪要草稿');
    store.workspaceReadBlocked = false;
    button('保存纪要', panel('summary')).click();
    await new Promise((resolve) => setImmediate(resolve)); await vue.nextTick();
    assert.deepEqual(store.meetings.find((meeting) => meeting.id === first.id).notesHtml, ['读取受阻时的纪要草稿']);

    await clickTab('转写');
    store.workspaceReadBlocked = true;
    await input(transcript(), '写入被阻止时保留的转写');
    await clickTab('会议纪要');
    meetingRow('会议 B').click(); await vue.nextTick();
    assert.equal(store.selectedMeetingId, second.id);
    meetingRow('会议 A').click(); await vue.nextTick();
    await clickTab('转写');
    assert.equal(transcript().value, '写入被阻止时保留的转写', '失败的持久化与会议切换不得丢弃转写');
    assert.equal(store.meetings.find((meeting) => meeting.id === first.id).transcriptSnippet, '本地尚未提交的转写');
    store.workspaceReadBlocked = false;
    button('保存逐字稿', panel('transcript')).click(); await vue.nextTick();
    assert.equal(store.meetings.find((meeting) => meeting.id === first.id).transcriptSnippet, '写入被阻止时保留的转写');

    await clickTab('会议纪要');
    button('确认生成任务', panel('summary')).click(); await vue.nextTick();
    const candidate = store.meetings.find((meeting) => meeting.id === first.id).candidates[0];
    assert.ok(candidate.confirmed && candidate.targetItemId);
    assert.equal(store.workItems.find((item) => item.id === candidate.targetItemId).projectId, project.id);
    const generatedId = candidate.targetItemId;
    const generatedItem = store.workItems.find((item) => item.id === generatedId);
    assert.ok(generatedItem.sources.some((source) => source.refId === first.id));
    assert.ok(generatedItem.participantIds.includes(meetingParticipant.id), '@ 的人员加入会议行动生成的同一任务');
    const savedLog = store.addWorklog(project.id, generatedId, 2, '会议行动处理', '2028-01-02', 'U-ME', false);
    assert.ok(savedLog);
    const meetingNotesBeforeDelete = [...store.meetings.find((meeting) => meeting.id === first.id).notesHtml];
    const { deleteWorkItemFromWorkspace } = require('../scripts/work-item-deletion.cjs');
    const deletedWorkspace = deleteWorkItemFromWorkspace({
      projects: store.projects, workItems: store.workItems, worklogs: store.worklogs, meetings: store.meetings,
      files: store.files, contracts: store.contracts, risks: store.risks,
      hoursPerDay: store.hoursPerDay,
    }, generatedId, { deleteChildren: false, deleteWorklogs: false }).data;
    store.$patch({ workItems: deletedWorkspace.workItems, worklogs: deletedWorkspace.worklogs,
      meetings: deletedWorkspace.meetings });
    await vue.nextTick();
    assert.ok(!store.workItems.some((item) => item.id === generatedId), '删除后不得自动重新生成');
    assert.deepEqual(store.meetings.find((meeting) => meeting.id === first.id).notesHtml, meetingNotesBeforeDelete);
    assert.equal(store.worklogs.find((entry) => entry.id === savedLog.id).itemTitle, generatedItem.title);
    assert.equal(store.worklogs.find((entry) => entry.id === savedLog.id).itemId, '');
    assert.match(panel('summary').textContent, /原关联事项已删除：跟进既有行动项/);
    assert.match(panel('summary').textContent, /跟进既有行动项/);

    // Drafts are retained when SQLite rejects a save and while a later edit is
    // made during a still-pending persistence request.
    await clickTab('转写');
    await store.flushPendingPersistence();
    const draftKey = `meeting-transcript:${first.id}`;
    browser.desktop = { saveWorkspace: async () => ({ ok: false, error: '模拟写入失败' }) };
    await input(transcript(), '保存失败后的转写草稿');
    transcript().dispatchEvent(new browser.Event('blur', { bubbles: true }));
    await new Promise((resolve) => setImmediate(resolve)); await vue.nextTick();
    assert.equal(drafts.loadFormDraft(draftKey).text, '保存失败后的转写草稿');
    assert.match(panel('transcript').textContent, /保存失败，草稿已保留/);
    browser.desktop.saveWorkspace = async () => ({ ok: true });
    button('保存逐字稿', panel('transcript')).click();
    await new Promise((resolve) => setImmediate(resolve)); await vue.nextTick();
    assert.equal(drafts.loadFormDraft(draftKey), null, '仅在持久化成功后清除对应草稿');

    let releaseSave;
    let signalSave;
    const saveEntered = new Promise((resolve) => { signalSave = resolve; });
    browser.desktop.saveWorkspace = async () => {
      signalSave();
      return new Promise((resolve) => { releaseSave = resolve; });
    };
    await input(transcript(), '正在写入的第一版');
    transcript().dispatchEvent(new browser.Event('blur', { bubbles: true }));
    await saveEntered;
    await input(transcript(), '写入期间继续编辑的第二版');
    releaseSave({ ok: true });
    await new Promise((resolve) => setImmediate(resolve)); await vue.nextTick();
    assert.equal(drafts.loadFormDraft(draftKey).text, '写入期间继续编辑的第二版');
    browser.desktop.saveWorkspace = async () => ({ ok: true });
    button('保存逐字稿', panel('transcript')).click();
    await new Promise((resolve) => setImmediate(resolve)); await vue.nextTick();
    assert.equal(drafts.loadFormDraft(draftKey), null);

    // A completed IPC response from another workspace must never clear the
    // origin workspace's only copy of the submitted transcript draft.
    let releaseWorkspaceSave;
    let signalWorkspaceSave;
    const workspaceSaveEntered = new Promise((resolve) => { signalWorkspaceSave = resolve; });
    browser.desktop.saveWorkspace = async () => {
      signalWorkspaceSave();
      return new Promise((resolve) => { releaseWorkspaceSave = resolve; });
    };
    await input(transcript(), '切换工作区时仍需保留的转写');
    transcript().dispatchEvent(new browser.Event('blur', { bubbles: true }));
    await workspaceSaveEntered;
    const originNamespace = drafts.getActiveDraftNamespace();
    drafts.setActiveDraftNamespace('prod:another-workspace');
    releaseWorkspaceSave({ ok: true });
    await new Promise((resolve) => setImmediate(resolve)); await vue.nextTick();
    drafts.setActiveDraftNamespace(originNamespace);
    assert.equal(drafts.loadFormDraft(draftKey).text, '切换工作区时仍需保留的转写');
    browser.desktop.saveWorkspace = async () => ({ ok: true });

    assert.equal(target.querySelector('[aria-label="保留的会议冲突草稿"]'), null);
    drafts.saveFormDraft(`meeting-draft-recovery:${first.id}`, [
      { id: 'REC-1', kind: 'meeting-transcript', originalItemId: 'MTG-OLD', payload: '保留的转写原文' },
      { id: 'REC-2', kind: 'meeting-notes', originalItemId: 'MTG-OLD-2', payload: { text: '保留的纪要原文' } },
    ]);
    meetingRow('会议 B').click(); await vue.nextTick();
    meetingRow('会议 A').click(); await vue.nextTick();
    const recovery = target.querySelector('[aria-label="保留的会议冲突草稿"]');
    assert.ok(recovery);
    assert.match(recovery.textContent, /保留的转写原文/);
    assert.match(recovery.textContent, /保留的纪要原文/);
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
