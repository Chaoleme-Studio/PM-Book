const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

test('clicking single or recurring meetings in ItemsView opens MeetingInspector without jumping away and logs worklogs', { timeout: 60000 }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pmbook-meeting-inspector-'));
  const { Window } = await import('happy-dom');
  const browser = new Window({ url: 'http://localhost/' });
  const globals = [
    'window', 'document', 'Document', 'ShadowRoot', 'Node', 'Element',
    'HTMLElement', 'HTMLSelectElement', 'SVGElement', 'Event', 'DOMParser', 'localStorage', 'getComputedStyle',
  ];
  const previous = new Map(globals.map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const key of globals) {
    Object.defineProperty(globalThis, key, {
      configurable: true,
      writable: true,
      value: key === 'window' ? browser : key === 'getComputedStyle' ? browser.getComputedStyle.bind(browser) : browser[key],
    });
  }
  let server;
  let app;
  let store;
  let db;
  try {
    const { parse, compileScript, compileTemplate } = require('vue/compiler-sfc');
    const ts = require('typescript');
    const vue = await import('vue');
    const { createPinia, setActivePinia } = await import('pinia');
    const { createServer } = await import('vite');
    const { openDatabase, readWorkspaceFromDb, saveWorkspaceSafe, writeWorkspaceToDb } = require('../build/dist-electron/db.js');
    server = await createServer({
      configFile: path.resolve('vite.config.ts'),
      cacheDir: path.join(dir, 'vite'),
      server: { middlewareMode: true },
      appType: 'custom',
      logLevel: 'silent',
    });
    const loadComponent = async (file) => {
      const descriptor = parse(fs.readFileSync(path.resolve(file), 'utf8')).descriptor;
      const bindings = compileScript(descriptor, { id: file }).bindings;
      const compiled = compileTemplate({
        source: descriptor.template.content,
        filename: file,
        id: file,
        compilerOptions: { mode: 'function', bindingMetadata: bindings },
      });
      assert.deepEqual(compiled.errors, []);
      const component = (await server.ssrLoadModule(`/${file}`)).default;
      component.render = new Function(
        'Vue',
        ts.transpileModule(compiled.code, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText
      )(vue);
      return component;
    };
    for (const file of [
      'src/components/MentionEditor.vue',
      'src/components/MentionText.vue',
      'src/components/RecurringOccurrenceInput.vue',
      'src/components/RecurringTaskModal.vue',
      'src/features/inspector/RecurringItemEditor.vue',
    ]) {
      await loadComponent(file);
    }
    const ItemsView = await loadComponent('src/views/ItemsView.vue');
    const InspectorPanel = await loadComponent('src/components/InspectorPanel.vue');
    const { usePmBookStore } = await server.ssrLoadModule('/src/stores/pmbook.ts');
    const { createSeedWorkspace } = await server.ssrLoadModule('/src/data/seed.ts');

    const data = createSeedWorkspace();
    data.workspaceUid = 'meeting-inspector-test';
    data.currentDate = '2028-02-25';
    data.workItems = [];
    data.worklogs = [];
    data.notes = [];
    data.reportSnapshots = [];
    data.risks = [];
    data.milestones = [];
    data.signals = [];
    data.files = [];
    data.contracts = [
      {
        id: 'CT-TEST',
        name: '智慧城市合同',
        code: 'HT-001',
        version: 'V1',
        direction: '收款',
        vendor: '测试客户',
        projectId: 'P-001',
        totalAmount: 100,
        paidAmount: 0,
        signDate: '2028-01-01',
        modules: [
          {
            id: 'MOD-TEST',
            contractId: 'CT-TEST',
            parentId: null,
            code: 'M01',
            name: '需求评审模块',
            scope: 'in',
            description: '覆盖周会沟通',
          },
        ],
        clauses: [],
        installments: [],
      },
    ];
    data.meetings = [
      {
        id: 'MTG-SINGLE',
        projectId: 'P-001',
        relatedProjectIds: [],
        title: '单次架构评审会',
        summary: '讨论架构方案',
        date: '2028-02-25 14:00',
        location: '3号会议室',
        attendees: ['U-ME'],
        mediaFiles: [],
        transcriptSnippet: '不应该出现的转写内容',
        notesHtml: ['不应该出现的会议纪要正文'],
        candidates: [{ id: 'CAND-1', text: '不应该出现的待办', ownerId: 'U-ME', confirmed: false }],
      },
      {
        id: 'MTG-WEEKLY',
        projectId: 'P-001',
        relatedProjectIds: [],
        title: '项目每周例会',
        summary: '每周同步进展',
        date: '2028-02-18 10:00',
        location: '线上会议',
        attendees: ['U-ME'],
        mediaFiles: [],
        transcriptSnippet: '',
        notesHtml: ['周期会议正文'],
        candidates: [{ id: 'CAND-2', text: '周期会议待办', ownerId: 'U-ME', confirmed: false }],
        recurrence: { frequency: 'weekly', holidayPolicy: 'next_workday', exceptions: {} },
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
    store.currentDate = '2028-02-25';
    store.navigate('items', 'P-001');

    const root = browser.document.createElement('div');
    browser.document.body.append(root);
    app = vue.createApp({ render: () => vue.h('div', [vue.h(ItemsView), vue.h(InspectorPanel)]) });
    app.use(pinia);
    app.provide(vue.ssrContextKey, { modules: new Set() });
    app.mount(root);
    const tick = async () => {
      await new Promise((resolve) => setImmediate(resolve));
      await vue.nextTick();
    };
    await tick();

    const row = (id) => [...root.querySelectorAll('.dense-table tbody tr')].find((tr) => tr.querySelector('td')?.textContent.includes(id));
    const input = async (el, val) => {
      assert.ok(el);
      el.value = val;
      el.dispatchEvent(new browser.Event('input', { bubbles: true }));
      await tick();
    };

    // 1. Clicking single meeting row opens right Inspector without leaving 'items'
    row('MTG-SINGLE').click();
    await tick();
    assert.equal(store.activeTab.route, 'items');
    assert.deepEqual(store.inspector, { type: 'meeting', id: 'MTG-SINGLE', tab: 'overview' });
    const inspector = root.querySelector('[aria-label="详情检查器"]');
    assert.ok(inspector);
    assert.match(inspector.textContent, /单次架构评审会/);
    assert.doesNotMatch(inspector.textContent, /不应该出现的待办|不应该出现的会议纪要正文|不应该出现的转写内容/);

    // Log 1.5h worklog from Inspector
    await input(inspector.querySelector('[aria-label="会议投入工时"]'), '1.5');
    const noteEditor = inspector.querySelector('[aria-label="会议工时说明"] textarea, textarea[aria-label="会议工时说明"]')
      || inspector.querySelector('.progress-composer textarea');
    await input(noteEditor, '参与方案评审');
    const submitBtn = [...inspector.querySelectorAll('button')].find((b) => b.textContent.includes('记入会议工时'));
    submitBtn.click();
    await tick();
    const singleWl = store.worklogs.find((wl) => wl.meetingId === 'MTG-SINGLE');
    assert.ok(singleWl);
    assert.equal(singleWl.hours, 1.5);
    assert.match(row('MTG-SINGLE').textContent, /1\.5h/);

    // Switch to time tab in Inspector
    const timeTab = [...inspector.querySelectorAll('.insp-tab')].find((b) => b.textContent.includes('工时(1.5h)'));
    assert.ok(timeTab);
    timeTab.click();
    await tick();
    assert.match(inspector.textContent, /参与方案评审/);

    // Click jump link in Inspector header -> navigates to MeetingsView
    const jumpBtn = [...inspector.querySelectorAll('button')].find((b) => b.textContent.includes('前往会议与纪要'));
    assert.ok(jumpBtn);
    jumpBtn.click();
    await tick();
    assert.equal(store.activeTab.route, 'meetings');
    assert.equal(store.selectedMeetingId, 'MTG-SINGLE');

    // 2. Recurring meeting row in ItemsView opens Inspector with occurrence selector & optional contract
    store.navigate('items', 'P-001');
    await tick();
    root.querySelector('[aria-label="周期事项"]').click();
    await tick();
    row('MTG-WEEKLY').click();
    await tick();
    assert.equal(store.activeTab.route, 'items');
    assert.deepEqual(store.inspector, { type: 'meeting', id: 'MTG-WEEKLY', tab: 'overview' });
    const insp2 = root.querySelector('[aria-label="详情检查器"]');
    assert.doesNotMatch(insp2.textContent, /周期会议待办|周期会议正文/);
    const occSelect = insp2.querySelector('[aria-label="会议场次日期"]');
    assert.ok(occSelect);
    assert.ok(occSelect.value, 'recurring meeting worklog defaults to a valid occurrence date');

    // Select contract module MOD-TEST
    const modTrigger = insp2.querySelector('.searchable-select__trigger');
    assert.ok(modTrigger);
    modTrigger.click();
    await tick();
    const modOption = [...browser.document.body.querySelectorAll('[role="option"], button')]
      .find((el) => el.textContent.includes('需求评审模块'));
    assert.ok(modOption);
    modOption.click();
    await tick();

    await input(insp2.querySelector('[aria-label="会议投入工时"]'), '2');
    const noteEditor2 = insp2.querySelector('.progress-composer textarea');
    await input(noteEditor2, '例会对齐需求');
    const submitBtn2 = [...insp2.querySelectorAll('button')].find((b) => b.textContent.includes('记入会议工时'));
    submitBtn2.click();
    await tick();

    const seriesWl = store.worklogs.find((wl) => wl.meetingId === 'MTG-WEEKLY');
    assert.ok(seriesWl);
    assert.equal(seriesWl.hours, 2);
    assert.equal(seriesWl.contractId, 'CT-TEST');
    assert.equal(seriesWl.contractModuleId, 'MOD-TEST');
    assert.ok(seriesWl.meetingOccurrenceDate);
    assert.match(row('MTG-WEEKLY').textContent, /2\.0h/);

    // 3. Also verify audited fixes: converting a parent 需求 to 任务 via updateWorkItem now works,
    //    and updateWorklog honors holidayPolicy shift on recurring meetings
    const req = store.createWorkItem({ title: '父需求', type: '需求', projectId: 'P-001', openInInspector: false });
    store.createWorkItem({ title: '子任务', type: '任务', projectId: 'P-001', parentId: req.id, openInInspector: false });
    store.updateWorkItem(req.id, { type: '任务' });
    assert.equal(store.workItems.find((w) => w.id === req.id).type, '任务');

    const holidaySeries = store.createMeeting({
      title: '元旦顺延周会',
      projectId: 'P-001',
      date: '2026-01-01',
      recurrence: { frequency: 'weekly', holidayPolicy: 'next_workday' },
    });
    const wlShift = store.addWorklog('P-001', '', 1, '临时工时', '2026-01-05', 'U-ME', false, { meetingId: 'MTG-SINGLE' });
    assert.ok(wlShift);
    // 2026-01-01 is New Year's Day (Thu); next_workday moves it to 2026-01-04 (Sun, workday in 2026 holiday calendar) or next workday
    const movedOk = store.updateWorklog(wlShift.id, { meetingId: holidaySeries.id, meetingOccurrenceDate: '2026-01-01' });
    assert.equal(movedOk, true);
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
