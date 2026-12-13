'use strict';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

let harness;

before(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pmbook-searchable-select-'));
  const { Window } = await import('happy-dom');
  const browser = new Window({ url: 'http://localhost/' });
  const globals = [
    'window',
    'document',
    'Node',
    'Document',
    'ShadowRoot',
    'Element',
    'HTMLElement',
    'SVGElement',
    'Event',
    'KeyboardEvent',
    'MouseEvent',
    'FocusEvent',
    'localStorage',
    'getComputedStyle',
  ];
  const previous = new Map(globals.map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const key of globals) {
    Object.defineProperty(globalThis, key, {
      configurable: true,
      writable: true,
      value:
        key === 'window'
          ? browser
          : key === 'getComputedStyle'
            ? browser.getComputedStyle.bind(browser)
            : browser[key],
    });
  }
  const { parse, compileScript, compileTemplate } = require('vue/compiler-sfc');
  const typescript = require('typescript');
  const vue = await import('vue');
  const { createPinia, setActivePinia } = await import('pinia');
  const { createServer } = await import('vite');
  const server = await createServer({
    configFile: path.resolve('vite.config.ts'),
    cacheDir: path.join(dir, 'vite'),
    server: { middlewareMode: true },
    appType: 'custom',
    logLevel: 'silent',
  });

  async function loadComponent(file) {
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
      typescript.transpileModule(compiled.code, {
        compilerOptions: { target: typescript.ScriptTarget.ES2022 },
      }).outputText
    )(vue);
    return component;
  }

  harness = { dir, browser, previous, vue, createPinia, setActivePinia, server, loadComponent };
});

after(async () => {
  if (!harness) return;
  try {
    await harness.browser.happyDOM?.close?.();
  } catch {
    // ignore cleanup error
  }
  await harness.server?.close();
  for (const [key, descriptor] of harness.previous) {
    if (descriptor) Object.defineProperty(globalThis, key, descriptor);
    else delete globalThis[key];
  }
  fs.rmSync(harness.dir, { recursive: true, force: true });
});

async function withDomHarness(fn) {
  const mountedApps = [];
  const disposables = [];
  try {
    await fn({ ...harness, mountedApps, disposables });
  } finally {
    for (const app of mountedApps) {
      try {
        app.unmount();
      } catch {
        // ignore cleanup error
      }
    }
    for (const d of disposables) {
      try {
        await d();
      } catch {
        // ignore cleanup error
      }
    }
    harness.browser.document.body.innerHTML = '';
  }
}

test('SearchableSelect supports 1200+ options, multi-term search, keyboard navigation, clear, and actionMode', async () => {
  await withDomHarness(async ({ browser, vue, server, mountedApps }) => {
    const SearchableSelect = (await server.ssrLoadModule('/src/components/SearchableSelect.ts')).default;
    const options = Array.from({ length: 1200 }, (_, idx) => {
      const num = String(idx + 1).padStart(4, '0');
      return {
        value: `REQ-${num}`,
        label: `[需求] REQ-${num} · ${idx + 1 === 1150 ? '核心结算清分规则优化' : `常规业务需求项 ${num}`}`,
        keywords: idx + 1 === 1150 ? '高优先级 结算' : '日常',
      };
    });

    const selected = vue.ref('');
    const actionFired = [];

    const Wrapper = vue.defineComponent({
      setup() {
        return () =>
          vue.h('div', [
            vue.h(SearchableSelect, {
              modelValue: selected.value,
              'onUpdate:modelValue': (v) => {
                selected.value = v;
              },
              ariaLabel: '海量需求选择',
              placeholder: '请选择需求',
              searchPlaceholder: '搜索编号或关键词',
              emptyOption: { value: '', label: '未关联' },
              maxVisible: 100,
              options,
            }),
            vue.h(SearchableSelect, {
              actionMode: true,
              ariaLabel: '快捷动作选择',
              emptyOption: { value: '', label: '+ 快速关联...' },
              options: options.slice(0, 5),
              onSelect: (v) => actionFired.push(v),
            }),
          ]);
      },
    });

    const target = browser.document.createElement('div');
    browser.document.body.append(target);
    const app = vue.createApp(Wrapper);
    mountedApps.push(app);
    app.mount(target);
    await vue.nextTick();

    const findTrigger = (root, label) => {
      const sel = root.querySelector(`select[aria-label="${label}"]`);
      return sel ? sel.closest('.searchable-select')?.querySelector('button.searchable-select__trigger') ?? null : null;
    };

    const trigger = findTrigger(target, '海量需求选择');
    assert.ok(trigger, 'trigger button should exist');
    trigger.click();
    await vue.nextTick();

    const searchInput = browser.document.body.querySelector('.searchable-select__search');
    assert.ok(searchInput, 'teleported search input should open');
    const popoverEl = browser.document.body.querySelector('.searchable-select__popover');
    assert.ok(popoverEl && parseInt(popoverEl.style.width, 10) >= 420, 'popover min width should default to >= 420px');

    const initialOptions = browser.document.body.querySelectorAll('.searchable-select__option');
    assert.equal(initialOptions.length, 100, 'initial visible options should be bounded to maxVisible=100');
    const hint = browser.document.body.querySelector('.searchable-select__truncated');
    assert.ok(hint && hint.textContent.includes('1101'), 'should show truncation hint');

    // Escape closes menu without altering selected value
    searchInput.dispatchEvent(new browser.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await vue.nextTick();
    assert.equal(browser.document.body.querySelector('.searchable-select__popover'), null);
    assert.equal(selected.value, '');

    // Reopen and search across index > 100 with multiple space-separated keywords
    trigger.click();
    await vue.nextTick();
    const reopenedInput = browser.document.body.querySelector('.searchable-select__search');
    reopenedInput.value = '1150 结算';
    reopenedInput.dispatchEvent(new browser.Event('input', { bubbles: true }));
    await vue.nextTick();

    const matched = [...browser.document.body.querySelectorAll('.searchable-select__option')];
    assert.equal(matched.length, 1);
    assert.ok(matched[0].textContent.includes('REQ-1150'));

    reopenedInput.dispatchEvent(new browser.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await vue.nextTick();
    assert.equal(selected.value, 'REQ-1150');
    assert.ok(trigger.textContent.includes('核心结算清分规则优化'));

    // Clear button restores emptyOption (must be a sibling button, not nested inside trigger)
    const clearBtn = target.querySelector('.searchable-select__clear');
    assert.ok(clearBtn && clearBtn.tagName === 'BUTTON', 'clear button should be a valid sibling <button>');
    clearBtn.click();
    await vue.nextTick();
    assert.equal(selected.value, '');

    // Opening actionMode must close any existing popover and NOT list emptyOption (+ 快速关联...) inside options
    trigger.click();
    await vue.nextTick();
    const actionTrigger = findTrigger(target, '快捷动作选择');
    assert.ok(actionTrigger);
    actionTrigger.click();
    await vue.nextTick();
    assert.equal(browser.document.body.querySelectorAll('.searchable-select__popover').length, 1, 'only one popover may be open at a time');
    const actionOptions = [...browser.document.body.querySelectorAll('.searchable-select__option')];
    assert.equal(actionOptions.length, 5, 'actionMode should not inject emptyOption into listbox');
    assert.equal(actionOptions.some((o) => o.textContent.includes('+ 快速关联')), false);
    const actionOption = actionOptions.find((o) => o.textContent.includes('REQ-0001'));
    assert.ok(actionOption);
    actionOption.click();
    await vue.nextTick();
    assert.deepEqual(actionFired, ['REQ-0001']);
    assert.equal(actionTrigger.textContent.trim(), '+ 快速关联...');
  });
});

test('ContractModulesTreePanel tree search & drawer picker find 1000+ requirements; Worklogs & Meetings list search filter cleanly', async () => {
  await withDomHarness(async ({ browser, vue, createPinia, setActivePinia, server, loadComponent, mountedApps, disposables }) => {
    await loadComponent('src/components/MentionEditor.vue');
    await loadComponent('src/components/MentionText.vue');
    await loadComponent('src/components/RecurringOccurrenceInput.vue');
    await loadComponent('src/components/RecurringTaskModal.vue');
    await loadComponent('src/features/meetings/MeetingChaptersPanel.vue');
    await loadComponent('src/features/reports/MeetingMinutesEditor.vue');
    await loadComponent('src/features/reports/NoteAssociations.vue');
    await loadComponent('src/views/NotesView.vue');

    const ContractPanel = await loadComponent('src/features/contracts/ContractModulesTreePanel.vue');
    const WorklogsView = await loadComponent('src/views/WorklogsView.vue');
    const MeetingsView = await loadComponent('src/views/MeetingsView.vue');
    const FilesView = await loadComponent('src/views/FilesView.vue');
    const InboxView = await loadComponent('src/views/InboxView.vue');

    const { usePmBookStore } = await server.ssrLoadModule('/src/stores/pmbook.ts');
    const { createSeedWorkspace } = await server.ssrLoadModule('/src/data/seed.ts');

    const pinia = createPinia();
    setActivePinia(pinia);
    const store = usePmBookStore();
    disposables.push(async () => {
      await store.flushPendingPersistence();
      store.$dispose();
    });
    const seed = createSeedWorkspace();
    const ct = seed.contracts[0];
    const baseProjId = ct.projectId;
    for (let i = 1; i <= 1050; i += 1) {
      seed.workItems.push({
        id: `WI-BULK-${i}`,
        type: '需求',
        title: i === 1042 ? '智慧交通对账接口联调' : `批量需求条目 ${i}`,
        projectId: baseProjId,
        relatedProjectIds: [],
        ownerId: 'U-ME',
        status: '待评估',
        priority: '中',
        createdAt: seed.currentDate,
        fileIds: [],
        sources: [],
        activities: [],
      });
    }
    ct.modules = [
      {
        id: 'MOD-P',
        contractId: ct.id,
        parentId: null,
        code: '01',
        codeSource: 'explicit',
        name: '交易中心底座',
        scope: 'in',
        description: '',
        sortOrder: 1,
      },
      {
        id: 'MOD-C',
        contractId: ct.id,
        parentId: 'MOD-P',
        code: '01.01',
        codeSource: 'explicit',
        name: '交通协同调度引擎',
        scope: 'in',
        description: '',
        sortOrder: 2,
      },
      {
        id: 'MOD-OTHER',
        contractId: ct.id,
        parentId: null,
        code: '02',
        codeSource: 'explicit',
        name: '供应商资质中心',
        scope: 'in',
        description: '',
        sortOrder: 3,
      },
    ];
    store.$patch(seed);
    browser.desktop = { saveWorkspace: async () => ({ ok: true }) };

    // 1. ContractModulesTreePanel: search bar preserves parent MOD-P when matching child MOD-C, and drawer finds WI-BULK-1042
    const target1 = browser.document.createElement('div');
    browser.document.body.append(target1);
    const app1 = vue.createApp(ContractPanel, { contract: store.contracts[0] });
    mountedApps.push(app1);
    app1.use(pinia);
    app1.provide(vue.ssrContextKey, { modules: new Set() });
    app1.mount(target1);
    await vue.nextTick();

    const modSearch = target1.querySelector('input[aria-label="筛选合同功能模块"]');
    assert.ok(modSearch);
    modSearch.value = '交通协同';
    modSearch.dispatchEvent(new browser.Event('input', { bubbles: true }));
    await vue.nextTick();
    const visibleModuleRows = [...target1.querySelectorAll('tbody tr.module-row')].map((r) => r.textContent);
    assert.equal(visibleModuleRows.length, 2, 'should show child MOD-C plus its ancestor MOD-P');
    assert.ok(visibleModuleRows[0].includes('交易中心底座'));
    assert.ok(visibleModuleRows[1].includes('交通协同调度引擎'));

    // Open drawer for MOD-C: direct inline search + list appears without a 2nd popup layer, and 1 click links WI-BULK-1042
    const detailBtns = [...target1.querySelectorAll('button.module-link-toggle')];
    detailBtns[1].click();
    await vue.nextTick();

    const drawerSearch = target1.querySelector('input[aria-label="搜索待关联的需求或任务"]');
    assert.ok(drawerSearch, 'drawer should show inline search directly without second popup layer');
    drawerSearch.value = '1042 对账';
    drawerSearch.dispatchEvent(new browser.Event('input', { bubbles: true }));
    await vue.nextTick();
    const foundRow = [...target1.querySelectorAll('.module-inline-linker__row')].find((o) =>
      o.textContent.includes('WI-BULK-1042')
    );
    assert.ok(foundRow, 'should locate item beyond index 1000 directly inside drawer');
    foundRow.click();
    await vue.nextTick();
    assert.equal(store.workItems.find((w) => w.id === 'WI-BULK-1042').contractModuleId, 'MOD-C');

    // Non-matching module tree search shows clear-search state instead of "暂无功能模块"
    modSearch.value = '___NON_MATCHING_MODULE___';
    modSearch.dispatchEvent(new browser.Event('input', { bubbles: true }));
    await vue.nextTick();
    assert.ok(target1.textContent.includes('没有匹配「___NON_MATCHING_MODULE___」的功能模块'));

    // 2. WorklogsView history search input
    const target2 = browser.document.createElement('div');
    browser.document.body.append(target2);
    const app2 = vue.createApp(WorklogsView);
    mountedApps.push(app2);
    app2.use(pinia);
    app2.provide(vue.ssrContextKey, { modules: new Set() });
    app2.mount(target2);
    await vue.nextTick();

    const wlSearch = target2.querySelector('input[aria-label="搜索工时流水"]');
    assert.ok(wlSearch, 'WorklogsView should render history search input');
    assert.ok(target2.querySelector('select[aria-label="关联事项或会议"]')?.closest('.searchable-select')?.querySelector('button.searchable-select__trigger'), 'WorklogsView should use SearchableSelect');
    wlSearch.value = '___NON_MATCHING_WORKLOG___';
    wlSearch.dispatchEvent(new browser.Event('input', { bubbles: true }));
    await vue.nextTick();
    assert.equal(target2.querySelectorAll('tbody tr.worklog-table-row').length, 0);
    assert.ok(target2.textContent.includes('已按条件筛选'));

    // 3. MeetingsView left meeting list search input stays mounted when query has 0 hits
    const target3 = browser.document.createElement('div');
    browser.document.body.append(target3);
    const app3 = vue.createApp(MeetingsView);
    mountedApps.push(app3);
    app3.use(pinia);
    app3.provide(vue.ssrContextKey, { modules: new Set() });
    app3.mount(target3);
    await vue.nextTick();

    const mtgSearch = target3.querySelector('input[aria-label="搜索会议列表"]');
    assert.ok(mtgSearch, 'MeetingsView should render meeting list search input');
    assert.ok(target3.querySelector('select[aria-label="选择关联需求或任务"]')?.closest('.searchable-select')?.querySelector('button.searchable-select__trigger'), 'MeetingsView should use SearchableSelect');
    mtgSearch.value = '___NON_MATCHING_MEETING___';
    mtgSearch.dispatchEvent(new browser.Event('input', { bubbles: true }));
    await vue.nextTick();
    assert.equal(target3.querySelectorAll('.meeting-list-item').length, 0);
    assert.ok(target3.querySelector('.meeting-list-empty'), 'empty search hint should show inside meeting-list-card');
    assert.ok(target3.querySelector('input[aria-label="搜索会议列表"]'), 'search input should stay accessible');

    // 4. FilesView quick-link links item once (no double-toggle unlink!)
    if (store.files.length === 0) {
      store.files.push({
        id: 'FILE-TEST-1',
        name: '验收材料.docx',
        projectId: baseProjId,
        folder: '02 合同',
        status: 'ok',
        addedAt: seed.currentDate,
      });
    }
    const testFile = store.files[0];
    const target4 = browser.document.createElement('div');
    browser.document.body.append(target4);
    const app4 = vue.createApp(FilesView);
    mountedApps.push(app4);
    app4.use(pinia);
    app4.provide(vue.ssrContextKey, { modules: new Set() });
    app4.mount(target4);
    await vue.nextTick();

    const linkBtn = target4.querySelector('button.btn-link-item');
    assert.ok(linkBtn, 'FilesView should render + 关联事项 button');
    linkBtn.click();
    await vue.nextTick();
    const fileSelectEl = target4.querySelector('select[aria-label="选择要关联的需求或任务"]');
    const fileTrigger = fileSelectEl?.closest('.searchable-select')?.querySelector('button.searchable-select__trigger');
    assert.ok(fileTrigger, 'FilesView should open inline SearchableSelect picker');
    fileTrigger.click();
    await vue.nextTick();
    const fileSearch = browser.document.body.querySelector('.searchable-select__search');
    fileSearch.value = '1042 对账';
    fileSearch.dispatchEvent(new browser.Event('input', { bubbles: true }));
    await vue.nextTick();
    const fileOpt = [...browser.document.body.querySelectorAll('.searchable-select__option')].find((o) =>
      o.textContent.includes('WI-BULK-1042')
    );
    assert.ok(fileOpt);
    fileOpt.click();
    await vue.nextTick();
    assert.ok(
      (store.workItems.find((w) => w.id === 'WI-BULK-1042').fileIds ?? []).includes(testFile.id),
      'FilesView quick link must link once without double-toggling'
    );

    // 5. InboxView renders 2x2 action grid and inline search-and-merge list matching ContractModulesTreePanel
    if (store.signals.length === 0) {
      store.signals.push({
        id: 'SIG-TEST-1',
        raw: '补充智慧交通对账接口细节',
        sourceHint: '手工快录',
        createdAt: `${seed.currentDate} 10:00`,
        projectId: baseProjId,
      });
    }
    const targetSig = store.signals[0];
    const target5 = browser.document.createElement('div');
    browser.document.body.append(target5);
    const app5 = vue.createApp(InboxView);
    mountedApps.push(app5);
    app5.use(pinia);
    app5.provide(vue.ssrContextKey, { modules: new Set() });
    app5.mount(target5);
    await vue.nextTick();

    const grid = target5.querySelector('.signal-actions-grid');
    assert.ok(grid, 'InboxView should render 2x2 action grid');
    assert.equal(grid.querySelectorAll('button').length, 4, 'InboxView action grid should hold all 4 action buttons');
    const mergeBtn = [...grid.querySelectorAll('button')].find((b) => b.textContent.includes('并入已有'));
    assert.ok(mergeBtn);
    mergeBtn.click();
    await vue.nextTick();

    const mergeSearchInput = target5.querySelector('input[aria-label="搜索目标需求与任务"]');
    assert.ok(mergeSearchInput, 'InboxView merge box should expose inline search input directly');
    mergeSearchInput.value = '1042 对账';
    mergeSearchInput.dispatchEvent(new browser.Event('input', { bubbles: true }));
    await vue.nextTick();
    const mergeRow = [...target5.querySelectorAll('.signal-merge-list__row')].find((r) =>
      r.textContent.includes('WI-BULK-1042')
    );
    assert.ok(mergeRow, 'InboxView merge list should find item beyond index 1000');
    mergeRow.click();
    await vue.nextTick();
    assert.equal(store.signals.some((s) => s.id === targetSig.id), false, 'merged signal should leave inbox list');
    assert.ok(
      store.workItems.find((w) => w.id === 'WI-BULK-1042').activities.some((a) => a.text.includes(targetSig.raw)),
      'merged signal content should be appended to target item activities'
    );
  });
});
