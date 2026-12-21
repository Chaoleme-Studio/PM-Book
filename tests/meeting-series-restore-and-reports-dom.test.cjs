'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { openDatabase, readWorkspaceFromDb, saveWorkspaceSafe, writeWorkspaceToDb } = require('../build/dist-electron/db.js');

test('stopped recurring meeting series can be restored and empty meetings do not clutter work reports', { timeout: 60000 }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pmbook-series-restore-'));
  const { Window } = await import('happy-dom');
  const browser = new Window({ url: 'http://localhost/' });
  const globals = ['window', 'document', 'Document', 'ShadowRoot', 'Node', 'Element', 'HTMLElement', 'HTMLSelectElement', 'SVGElement', 'Event', 'DOMParser', 'localStorage', 'getComputedStyle'];
  const previous = new Map(globals.map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const key of globals) {
    Object.defineProperty(globalThis, key, {
      configurable: true,
      writable: true,
      value: key === 'window' ? browser : key === 'getComputedStyle' ? browser.getComputedStyle.bind(browser) : browser[key],
    });
  }
  let db, server, app, store;
  try {
    const vue = await import('vue');
    const { createPinia, setActivePinia } = await import('pinia');
    const { createServer } = await import('vite');
    const { parse, compileScript, compileTemplate } = require('vue/compiler-sfc');
    const typescript = require('typescript');
    server = await createServer({
      configFile: path.resolve('vite.config.ts'),
      cacheDir: path.join(dir, 'vite'),
      server: { middlewareMode: true, hmr: false, ws: false, watch: null },
      appType: 'custom',
      logLevel: 'silent',
    });
    async function loadComponent(file) {
      const descriptor = parse(fs.readFileSync(path.resolve(file), 'utf8')).descriptor;
      const compiled = compileTemplate({
        source: descriptor.template.content,
        filename: file,
        id: file,
        compilerOptions: { mode: 'function', bindingMetadata: compileScript(descriptor, { id: file }).bindings },
      });
      assert.deepEqual(compiled.errors, []);
      const component = (await server.ssrLoadModule(`/${file}`)).default;
      component.render = new Function('Vue', typescript.transpileModule(compiled.code, {
        compilerOptions: { target: typescript.ScriptTarget.ES2022 },
      }).outputText)(vue);
      return component;
    }

    for (const dep of [
      'src/components/MentionEditor.vue',
      'src/components/MentionText.vue',
      'src/features/meetings/MeetingChaptersPanel.vue',
      'src/features/reports/MeetingMinutesEditor.vue',
      'src/features/reports/NoteAssociations.vue',
      'src/components/ReportStatistics.vue',
    ]) {
      await loadComponent(dep);
    }
    const MeetingsView = await loadComponent('src/views/MeetingsView.vue');
    await loadComponent('src/views/NotesView.vue');
    const ReportsView = await loadComponent('src/views/ReportsView.vue');

    const { usePmBookStore } = await server.ssrLoadModule('/src/stores/pmbook.ts');
    const { createSeedWorkspace } = await server.ssrLoadModule('/src/data/seed.ts');
    const data = createSeedWorkspace();
    data.workspaceUid = 'series-restore-test';
    data.reportSnapshots = [];
    data.notes = [];
    data.worklogs = [];
    data.meetings = [
      {
        id: 'MTG-SERIES',
        projectId: 'P-001',
        relatedProjectIds: [],
        title: '项目周例会',
        date: '2026-12-07 09:30',
        location: '1号会议室',
        attendees: ['U-ME'],
        mediaFiles: [],
        notesHtml: [],
        candidates: [],
        recurrence: { frequency: 'weekly', exceptions: {} },
      },
      {
        id: 'MTG-WITH-MINUTES',
        projectId: 'P-001',
        relatedProjectIds: [],
        title: '有纪要的专题会',
        date: '2026-12-10 14:00',
        location: '2号会议室',
        attendees: ['U-ME'],
        mediaFiles: [],
        notesHtml: ['第一条真实会议纪要'],
        candidates: [],
      },
    ];
    const dbPath = path.join(dir, 'workspace.db');
    db = openDatabase(dbPath);
    writeWorkspaceToDb(db, data);
    browser.desktop = {
      loadWorkspace: async () => ({ data: readWorkspaceFromDb(db), storagePath: dbPath, backups: [] }),
      saveWorkspace: async (workspace, options) => ({ ok: true, ...saveWorkspaceSafe(db, workspace, options) }),
    };

    const pinia = createPinia();
    setActivePinia(pinia);
    store = usePmBookStore();
    assert.equal(await store.hydrate(false), true);
    store.activeTab.projectId = null;

    const root = browser.document.createElement('div');
    browser.document.body.append(root);
    const tick = async () => { await new Promise((resolve) => setImmediate(resolve)); await vue.nextTick(); };

    // 1. Recurring meeting series stop + restore in MeetingsView
    store.selectedMeetingId = 'MTG-SERIES';
    app = vue.createApp(MeetingsView);
    app.use(pinia);
    app.provide(vue.ssrContextKey, { modules: new Set() });
    app.mount(root);
    await tick();

    const deleteBtn = root.querySelector('[aria-label="删除当前会议"]');
    assert.ok(deleteBtn);
    deleteBtn.click();
    await tick();
    assert.ok(store.confirmDialog);
    assert.equal(store.confirmDialog.title, '停止周期会议系列');
    store.confirmActiveDialog();
    await tick();
    assert.equal(store.meetings.find((m) => m.id === 'MTG-SERIES').cancelledSeries, true);
    assert.match(root.textContent, /系列已停止，历史已保留/);

    const listRestoreBtn = [...root.querySelectorAll('.meeting-list-item button')].find((b) => b.textContent.trim() === '恢复系列');
    assert.ok(listRestoreBtn, 'stopped recurring meeting list row must offer inline 恢复系列 button');
    const restoreBtn = [...root.querySelectorAll('button')].find((b) => b.textContent.trim() === '恢复周期系列');
    assert.ok(restoreBtn, 'stopped recurring meeting must offer restore button');
    listRestoreBtn.click();
    await tick();
    assert.equal(store.meetings.find((m) => m.id === 'MTG-SERIES').cancelledSeries, false);
    assert.doesNotMatch(root.textContent, /系列已停止，历史已保留/);

    // 1b. Cancelling via calendar marks an occurrence cancelled, while the single 删除会议 button
    //     in MeetingsView directly deletes the occurrence (whether cancelled, empty, or filled).
    store.openMeetingOccurrence('MTG-SERIES', '2026-12-21', '2026-12-21');
    assert.equal(store.actOnMeetingOccurrence('cancel'), true);
    await tick();
    const emptyOccId = 'MTG-SERIES@2026-12-21';
    store.openMeeting(emptyOccId);
    await tick();
    assert.equal(store.selectedMeetingId, emptyOccId);
    assert.equal(store.meetings.find((m) => m.id === emptyOccId).cancelledOccurrence, true);
    assert.equal(store.meetings.find((m) => m.id === 'MTG-SERIES').recurrence.exceptions['2026-12-21'], null);
    assert.match(root.textContent, /已取消，本次记录已保留/);
    assert.equal(root.querySelector('[aria-label="彻底删除本次记录"]'), null, 'no redundant permanent delete button');
    assert.equal([...root.querySelectorAll('.meeting-list-item button')].find((b) => b.textContent.trim() === '删除记录'), undefined);

    const occDeleteBtn = root.querySelector('[aria-label="删除当前会议"]');
    assert.ok(occDeleteBtn, 'cancelled occurrence must still show single 删除会议 button');
    occDeleteBtn.click();
    await tick();
    assert.ok(store.confirmDialog);
    assert.equal(store.confirmDialog.title, '确认删除会议');
    assert.match(store.confirmDialog.message, /空白场次记录/);
    store.confirmActiveDialog();
    await tick();
    assert.equal(store.meetings.some((m) => m.id === emptyOccId), false);
    assert.equal('2026-12-21' in (store.meetings.find((m) => m.id === 'MTG-SERIES').recurrence.exceptions || {}), false);

    // Deleting a non-empty occurrence warns about existing content and preserves worklogs
    store.openMeetingOccurrence('MTG-SERIES', '2026-12-28', '2026-12-28');
    assert.equal(store.actOnMeetingOccurrence('record'), true);
    await tick();
    const filledOccId = 'MTG-SERIES@2026-12-28';
    const filledOcc = store.meetings.find((m) => m.id === filledOccId);
    filledOcc.notesHtml = ['本次周例会记录了联调进展'];
    store.worklogs.push({
      id: 'WL-PERM-OCC',
      projectId: 'P-001',
      ownerId: 'U-ME',
      date: '2026-12-28',
      durationHours: 1,
      meetingId: filledOccId,
      content: '参加周例会',
      tags: ['例会'],
      createdAt: '2026-12-28T10:00:00Z',
    });
    await tick();
    root.querySelector('[aria-label="删除当前会议"]').click();
    await tick();
    assert.ok(store.confirmDialog);
    assert.equal(store.confirmDialog.title, '确认删除会议（含已录入内容）');
    assert.match(store.confirmDialog.message, /已包含纪要、待办、工时/);
    store.confirmActiveDialog();
    await tick();
    assert.equal(store.meetings.some((m) => m.id === filledOccId), false);
    assert.equal('2026-12-28' in (store.meetings.find((m) => m.id === 'MTG-SERIES').recurrence.exceptions || {}), false);
    const preservedWorklog = store.worklogs.find((wl) => wl.id === 'WL-PERM-OCC');
    assert.ok(preservedWorklog);
    assert.equal(preservedWorklog.meetingTitle, '项目周例会');

    // 2. Work reports hides blank meetings and preserves H1/H2/H3 toolbar on reopening report
    app.unmount();
    app = vue.createApp(ReportsView);
    app.use(pinia);
    app.provide(vue.ssrContextKey, { modules: new Set() });
    app.mount(root);
    await tick();

    const listText = [...root.querySelectorAll('.note-list-item')].map((el) => el.textContent).join('\n');
    assert.doesNotMatch(listText, /项目周例会/, 'blank meeting without minutes must not appear in reports');
    assert.match(listText, /有纪要的专题会/, 'meeting with written minutes still appears in reports');

    // Clearing a meeting-minutes report entry removes it from 工作报告 after confirmation
    const clearMeetingReportBtn = root.querySelector('.note-list-item [aria-label="清空会议纪要"]');
    assert.ok(clearMeetingReportBtn, 'meeting minutes report entry must offer clear/remove button');
    clearMeetingReportBtn.click();
    await tick();
    assert.ok(store.confirmDialog);
    store.confirmActiveDialog();
    await tick();
    const afterClearListText = [...root.querySelectorAll('.note-list-item')].map((el) => el.textContent).join('\n');
    assert.doesNotMatch(afterClearListText, /有纪要的专题会/, 'cleared meeting minutes must be removed from work reports');
    assert.deepEqual(store.meetings.find((m) => m.id === 'MTG-WITH-MINUTES').notesHtml, []);

    const newReportBtn = root.querySelector('button[title="新建报告"]');
    assert.ok(newReportBtn);
    newReportBtn.click();
    await tick();
    const createdReportId = store.reportSnapshots[0].id;
    assert.ok(root.querySelector('[aria-label="一级标题"]'), 'H1 button visible after creating report');

    // Re-mounting ReportsView later preserves selected report & H1/H2/H3 toolbar
    app.unmount();
    app = vue.createApp(ReportsView);
    app.use(pinia);
    app.provide(vue.ssrContextKey, { modules: new Set() });
    app.mount(root);
    await tick();
    assert.equal(store.selectedReportId, createdReportId);
    assert.ok(root.querySelector('[aria-label="一级标题"]'), 'H1 button stays available when reopening report');
    assert.ok(root.querySelector('[aria-label="二级标题"]'));
    assert.ok(root.querySelector('[aria-label="三级标题"]'));
  } finally {
    app?.unmount();
    if (store) await store.flushPendingPersistence();
    store?.$dispose();
    await server?.close();
    db?.close();
    await browser.happyDOM.close();
    for (const [key, descriptor] of previous) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete globalThis[key];
    }
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 });
  }
});
