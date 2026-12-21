'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { openDatabase, readWorkspaceFromDb, saveWorkspaceSafe, writeWorkspaceToDb } = require('../build/dist-electron/db.js');

async function withHappyDom(run) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pmbook-progress-notes-dom-'));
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
  const dbPath = path.join(dir, 'workspace.db');
  const db = openDatabase(dbPath);
  browser.desktop = {
    loadWorkspace: async () => ({ data: readWorkspaceFromDb(db), storagePath: dbPath, sampleMode: false, backups: [] }),
    saveWorkspace: async (data, options) => ({ ok: true, ...saveWorkspaceSafe(db, data, options) }),
    onExternalWorkspaceChange: () => () => {},
  };
  let server, app, store;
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

    const { usePmBookStore } = await server.ssrLoadModule('/src/stores/pmbook.ts');
    const { createSeedWorkspace } = await server.ssrLoadModule('/src/data/seed.ts');
    const data = createSeedWorkspace();
    data.workspaceUid = 'progress-date-notes-dom';
    data.currentDate = '2026-12-15';
    data.workItems = [{ ...data.workItems[0], id: 'WI-001', title: '补录测试任务', activities: [], recurrence: undefined }];
    data.worklogs = [];
    data.meetings = [];
    data.notes = [
      { id: 'NOTE-001', projectId: 'P-001', title: '测试笔记', contentHtml: '<p>初始内容</p>', tags: [], pinned: false, updatedAt: '2026-12-15 10:00' },
    ];
    data.reportSnapshots = [];
    writeWorkspaceToDb(db, data);

    const pinia = createPinia();
    setActivePinia(pinia);
    store = usePmBookStore();
    assert.equal(await store.hydrate(), true);
    await store.flushPendingPersistence();

    const mountComponent = async (comp, props = {}) => {
      const target = browser.document.createElement('div');
      browser.document.body.append(target);
      app = vue.createApp(comp, props);
      app.use(pinia);
      app.provide(vue.ssrContextKey, { modules: new Set() });
      app.mount(target);
      await vue.nextTick();
      return target;
    };

    await run({ browser, vue, store, loadComponent, mountComponent });
  } finally {
    app?.unmount();
    if (store) await store.flushPendingPersistence();
    store?.$dispose();
    await server?.close();
    await browser.happyDOM.close();
    db.close();
    for (const [key, desc] of previous) {
      if (desc) Object.defineProperty(globalThis, key, desc);
      else delete globalThis[key];
    }
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
}

test('InspectorPanel optional progress date normalizes and validates on blur/submit without interrupting typing', { timeout: 60000 }, async () => {
  await withHappyDom(async ({ browser, vue, store, loadComponent, mountComponent }) => {
    for (const dep of [
      'src/components/MentionEditor.vue',
      'src/components/MentionText.vue',
      'src/components/RecurringOccurrenceInput.vue',
      'src/features/inspector/RecurringItemEditor.vue',
    ]) {
      await loadComponent(dep);
    }
    const InspectorPanel = await loadComponent('src/components/InspectorPanel.vue');
    store.openInspector('item', 'WI-001');
    const root = await mountComponent(InspectorPanel);

    const dateInput = root.querySelector('input.insp-date-input');
    const progressInput = root.querySelector('[placeholder^="记录最新推进情况"]');
    const hoursInput = root.querySelector('input.insp-hours-input');
    const submitBtn = root.querySelector('button.insp-submit-btn');
    assert.ok(dateInput && progressInput && hoursInput && submitBtn);
    assert.equal(dateInput.value, '2026-12-15');

    // Mid-typing partial string must not rewrite or error synchronously
    dateInput.value = '2026/12';
    dateInput.dispatchEvent(new browser.Event('input'));
    await vue.nextTick();
    assert.equal(dateInput.value, '2026/12');
    assert.equal(root.querySelector('.insp-date-error'), null);

    // Complete sloppy date normalizes cleanly on blur
    dateInput.value = '2026/12/4';
    dateInput.dispatchEvent(new browser.Event('input'));
    dateInput.dispatchEvent(new browser.Event('blur'));
    await vue.nextTick();
    assert.equal(dateInput.value, '2026-12-04');
    assert.equal(root.querySelector('.insp-date-error'), null);

    // Invalid calendar date (Feb 30) blocks submission and retains input
    dateInput.value = '2026-02-30';
    dateInput.dispatchEvent(new browser.Event('input'));
    dateInput.dispatchEvent(new browser.Event('blur'));
    await vue.nextTick();
    assert.ok(root.querySelector('.insp-date-error'));
    assert.equal(dateInput.value, '2026-02-30');

    progressInput.value = '不应提交的记录';
    progressInput.dispatchEvent(new browser.Event('input'));
    await vue.nextTick();
    submitBtn.click();
    await vue.nextTick();
    assert.equal(store.workItems.find((w) => w.id === 'WI-001').activities.length, 0);

    // Future date blocks submission
    dateInput.value = '2026-12-16';
    dateInput.dispatchEvent(new browser.Event('input'));
    dateInput.dispatchEvent(new browser.Event('blur'));
    await vue.nextTick();
    assert.ok(root.querySelector('.insp-date-error')?.textContent.includes('不能晚于'));
    submitBtn.click();
    await vue.nextTick();
    assert.equal(store.workItems.find((w) => w.id === 'WI-001').activities.length, 0);

    // Valid backfill date + hours saves both activity and worklog on 2026-12-14, then resets to today
    dateInput.value = '20261214';
    dateInput.dispatchEvent(new browser.Event('input'));
    dateInput.dispatchEvent(new browser.Event('blur'));
    await vue.nextTick();
    assert.equal(dateInput.value, '2026-12-14');

    hoursInput.value = '2';
    hoursInput.dispatchEvent(new browser.Event('input'));
    progressInput.value = '补录昨日推进';
    progressInput.dispatchEvent(new browser.Event('input'));
    await vue.nextTick();
    submitBtn.click();
    await vue.nextTick();

    const item = store.workItems.find((w) => w.id === 'WI-001');
    assert.equal(item.activities.length, 1);
    assert.equal(item.activities[0].date, '2026-12-14');
    assert.equal(store.worklogs.length, 1);
    assert.equal(store.worklogs[0].date, '2026-12-14');
    assert.equal(dateInput.value, '2026-12-15');
  });
});

test('NotesView short edits do not flash transient "正在暂存" status label before flush', { timeout: 60000 }, async () => {
  await withHappyDom(async ({ browser, vue, store, loadComponent, mountComponent }) => {
    for (const dep of [
      'src/components/MentionEditor.vue',
      'src/components/MentionText.vue',
      'src/features/meetings/MeetingChaptersPanel.vue',
      'src/features/reports/MeetingMinutesEditor.vue',
      'src/features/reports/NoteAssociations.vue',
    ]) {
      await loadComponent(dep);
    }
    const NotesView = await loadComponent('src/views/NotesView.vue');
    store.selectedNoteId = 'NOTE-001';
    const root = await mountComponent(NotesView);
    const canvas = root.querySelector('.note-rich-canvas');
    const statusEl = root.querySelector('.note-meta-status');
    assert.ok(canvas && statusEl);

    const seenStatuses = [];
    const observer = new browser.MutationObserver(() => {
      seenStatuses.push(statusEl.textContent?.trim());
    });
    observer.observe(statusEl, { characterData: true, childList: true, subtree: true });

    canvas.innerHTML = '<p>短内容编辑测试</p>';
    canvas.dispatchEvent(new browser.Event('input'));
    await vue.nextTick();
    await store.flushPendingPersistence();
    await new Promise((resolve) => setTimeout(resolve, 20));
    await vue.nextTick();
    observer.disconnect();

    assert.equal(seenStatuses.includes('正在暂存'), false, `unexpected staging flash: ${JSON.stringify(seenStatuses)}`);
    assert.match(statusEl.textContent, /^已保存/);
  });
});

test('ItemsView keeps newly parented tasks visible instead of auto-collapsing the parent (task-under-task allowed)', { timeout: 60000 }, async () => {
  await withHappyDom(async ({ vue, store, loadComponent, mountComponent }) => {
    for (const dep of ['src/components/MentionText.vue']) {
      await loadComponent(dep);
    }
    const ItemsView = await loadComponent('src/views/ItemsView.vue');
    const parentTask = store.createWorkItem({ title: '年度总结任务父级', type: '任务', openInInspector: false });
    const childTask = store.createWorkItem({ title: '待挂载子任务', type: '任务', openInInspector: false });
    assert.ok(parentTask && childTask);
    const root = await mountComponent(ItemsView);
    assert.match(root.textContent, /待挂载子任务/);

    // Assigning childTask under parentTask must succeed (even when parent is 任务) and keep childTask visible
    assert.equal(store.setWorkItemParent(childTask.id, parentTask.id), true);
    await vue.nextTick();
    assert.equal(store.workItems.find((w) => w.id === childTask.id)?.parentId, parentTask.id);
    assert.match(root.textContent, /待挂载子任务/, 'child task must stay visible after parent assignment instead of vanishing under auto-collapsed parent');

    // Meeting rows must apply .cell-owner-col and .owner-attendees wrapping instead of unconstrained nowrap
    store.createMeeting({
      title: '多人评审会',
      date: '2026-12-15 10:00',
      attendees: ['U-ME', 'U-01', 'U-02', 'U-03', 'U-04'],
    });
    await vue.nextTick();
    assert.ok(root.querySelector('th.col-owner'), 'owner header must use bounded .col-owner class');
    assert.ok(root.querySelector('.single-meeting-row td.cell-owner-col .owner-attendees'), 'meeting attendees cell must use wrapping .cell-owner-col/.owner-attendees');
  });
});
