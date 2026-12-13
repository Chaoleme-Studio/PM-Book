const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

async function mountComponent(file, setupStore) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pmbook-files-workbench-'));
  const { Window } = await import('happy-dom');
  const browser = new Window({ url: 'http://localhost/' });
  const globals = ['window', 'document', 'Document', 'ShadowRoot', 'Node', 'Element', 'HTMLElement', 'SVGElement', 'Event', 'localStorage', 'getComputedStyle'];
  const previous = new Map(globals.map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const key of globals) {
    Object.defineProperty(globalThis, key, {
      configurable: true,
      writable: true,
      value: key === 'window' ? browser : key === 'getComputedStyle' ? browser.getComputedStyle.bind(browser) : browser[key],
    });
  }

  let server, app, store;
  try {
    const { parse, compileScript, compileTemplate } = require('vue/compiler-sfc');
    const ts = require('typescript');
    const vue = await import('vue');
    const { createPinia, setActivePinia } = await import('pinia');
    const { createServer } = await import('vite');

    server = await createServer({
      configFile: path.resolve('vite.config.ts'),
      cacheDir: path.join(dir, 'vite'),
      server: { middlewareMode: true },
      appType: 'custom',
      logLevel: 'silent',
    });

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

    const { usePmBookStore } = await server.ssrLoadModule('/src/stores/pmbook.ts');
    const { createSeedWorkspace } = await server.ssrLoadModule('/src/data/seed.ts');

    const pinia = createPinia();
    setActivePinia(pinia);
    store = usePmBookStore();
    store.$patch(createSeedWorkspace());
    store.activeTab.route = 'files';
    store.activeTab.projectId = 'P-001';
    if (setupStore) setupStore(store);

    const target = browser.document.createElement('div');
    browser.document.body.append(target);
    app = vue.createApp(component);
    app.use(pinia);
    app.provide(vue.ssrContextKey, { modules: new Set() });
    app.mount(target);
    await vue.nextTick();

    return {
      target,
      store,
      vue,
      browser,
      cleanup: async () => {
        app?.unmount();
        if (store) await store.flushPendingPersistence();
        if (server) await server.close();
        await browser.happyDOM.close();
        for (const [key, descriptor] of previous) {
          if (descriptor) Object.defineProperty(globalThis, key, descriptor);
          else delete globalThis[key];
        }
        fs.rmSync(dir, { recursive: true, force: true });
      },
    };
  } catch (err) {
    app?.unmount();
    if (store) await store.flushPendingPersistence();
    if (server) await server.close();
    await browser.happyDOM.close();
    for (const [key, descriptor] of previous) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete globalThis[key];
    }
    fs.rmSync(dir, { recursive: true, force: true });
    throw err;
  }
}

test('only the unfiled folder is marked as staging', async () => {
  const ctx = await mountComponent('src/views/FilesView.vue', (store) => {
    store.files.push({ ...store.files[0], id: 'F-custom-folder', projectId: 'P-001',
      folder: '01-项目资料', relativePath: '01-项目资料/材料.txt', name: '材料.txt' });
  });
  try {
    const labels = [...ctx.target.querySelectorAll('.folder-label-text')];
    const custom = labels.find((label) => label.textContent.includes('01-项目资料'));
    const staging = labels.find((label) => label.textContent.includes('99-未归档'));
    assert.ok(custom && staging);
    assert.doesNotMatch(custom.textContent, /暂存/);
    assert.match(staging.textContent, /暂存/);
  } finally {
    await ctx.cleanup();
  }
});

test('file checks persist current results and ignore paths changed during the asynchronous scan', async () => {
  const ctx = await mountComponent('src/views/FilesView.vue', (store) => {
    const moved = store.files.find((file) => file.id === 'F-002');
    const restored = store.files.find((file) => file.id === 'F-003');
    moved.absolutePath = '/isolated-test/old.txt';
    moved.status = 'ok';
    restored.absolutePath = '/isolated-test/restored.txt';
    restored.status = 'missing';
  });
  try {
    const { target, store, vue, browser } = ctx;
    const moved = store.files.find((file) => file.id === 'F-002');
    const restored = store.files.find((file) => file.id === 'F-003');
    let releaseCheck;
    let saved;
    browser.desktop = {
      checkPathsExist: async () => new Promise((resolve) => { releaseCheck = resolve; }),
      saveWorkspace: async (data) => { saved = JSON.parse(JSON.stringify(data)); return { ok: true }; },
    };
    const button = [...target.querySelectorAll('button')].find((entry) => entry.textContent.includes('检测失联文件'));
    assert.ok(button);
    button.click();
    await vue.nextTick();
    assert.equal(typeof releaseCheck, 'function');
    moved.absolutePath = '/isolated-test/new.txt';
    releaseCheck({ '/isolated-test/old.txt': false, '/isolated-test/restored.txt': true });
    await new Promise((resolve) => setImmediate(resolve));
    await vue.nextTick();
    assert.equal(moved.status, 'ok', 'stale result for the old path must not mark the new path missing');
    assert.equal(restored.status, 'ok');
    assert.ok(store.toasts.some((entry) => entry.message.includes('1 份路径已变化')));
    assert.equal(await store.flushPendingPersistence(), true);
    assert.equal(saved.files.find((file) => file.id === 'F-003').status, 'ok', 'restored status must be saved');

    browser.desktop.checkPathsExist = async () => ({
      '/isolated-test/new.txt': false,
      '/isolated-test/restored.txt': true,
    });
    button.click();
    await new Promise((resolve) => setImmediate(resolve));
    await vue.nextTick();
    assert.equal(moved.status, 'missing');
    assert.equal(await store.flushPendingPersistence(), true);
    assert.equal(saved.files.find((file) => file.id === 'F-002').status, 'missing', 'missing status must be saved');

    // Simulate a restart by reloading the snapshot sent through the desktop bridge.
    moved.status = 'ok';
    browser.desktop.loadWorkspace = async () => ({ data: saved, storagePath: '/isolated-test/db', backups: [] });
    assert.equal(await store.hydrate(false), true);
    assert.equal(store.files.find((file) => file.id === 'F-002').status, 'missing');
    assert.equal(store.files.find((file) => file.id === 'F-003').status, 'ok');

    // A late result from one workspace cannot alter an identically keyed file
    // after switching to a different workspace.
    assert.equal(await store.flushPendingPersistence(), true);
    browser.desktop.checkPathsExist = async () => new Promise((resolve) => { releaseCheck = resolve; });
    const pendingCheck = store.checkProjectFilePaths('P-001');
    const sample = JSON.parse(JSON.stringify(saved));
    sample.workspaceUid = 'isolated-sample-uid';
    sample.files.find((file) => file.id === 'F-002').status = 'ok';
    browser.desktop.loadWorkspace = async () => ({ data: sample, storagePath: '/isolated-test/sample-db', backups: [] });
    await store.enterSampleWorkspace();
    assert.equal(store.isSampleMode, true);
    releaseCheck({ '/isolated-test/new.txt': false, '/isolated-test/restored.txt': true });
    assert.equal(await pendingCheck, null);
    assert.equal(store.files.find((file) => file.id === 'F-002').status, 'ok');
  } finally {
    await ctx.cleanup();
  }
});

test('file check survives a SQLite close and reopen', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pmbook-file-status-sqlite-'));
  const dbPath = path.join(dir, 'workspace.db');
  const { openDatabase, readWorkspaceFromDb, writeWorkspaceToDb, saveWorkspaceSafe } = require('../build/dist-electron/db.js');
  let db = openDatabase(dbPath);
  const ctx = await mountComponent('src/views/FilesView.vue');
  try {
    const { target, store, vue, browser } = ctx;
    const initial = JSON.parse(JSON.stringify(store.$state));
    initial.workspaceUid = 'isolated-file-status';
    const initialFile = initial.files.find((file) => file.id === 'F-002');
    initialFile.absolutePath = '/isolated-test/not-present.txt';
    initialFile.status = 'ok';
    writeWorkspaceToDb(db, initial);
    browser.desktop = {
      loadWorkspace: async () => ({ data: readWorkspaceFromDb(db), storagePath: dbPath, backups: [] }),
      saveWorkspace: async (data, options) => ({ ok: true, ...saveWorkspaceSafe(db, data, options) }),
      checkPathsExist: async () => ({ '/isolated-test/not-present.txt': false }),
    };
    assert.equal(await store.hydrate(false), true);
    const button = [...target.querySelectorAll('button')].find((entry) => entry.textContent.includes('检测失联文件'));
    button.click();
    await new Promise((resolve) => setImmediate(resolve));
    await vue.nextTick();
    assert.equal(await store.flushPendingPersistence(), true, store.saveError);
    assert.equal(readWorkspaceFromDb(db).files.find((file) => file.id === 'F-002').status, 'missing');
    db.close();
    db = openDatabase(dbPath);
    assert.equal(readWorkspaceFromDb(db).files.find((file) => file.id === 'F-002').status, 'missing');
  } finally {
    await ctx.cleanup();
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('FilesView renders 2-pane workbench without 17-item checklist UI and shows full business attribution & filtering', async () => {
  const ctx = await mountComponent('src/views/FilesView.vue', (store) => {
    // Also add an explicit installment attachment match on CT-001 INS-2 to verify contract installment attribution
    const ct = store.contracts.find((c) => c.id === 'CT-001');
    ct.attachments = [
      {
        id: 'CATT-TEST-1',
        name: '城市大脑二期技术开发合同_V2.1_盖章版.pdf',
        category: '合同扫描件',
        path: '02 合同材料/城市大脑二期技术开发合同_V2.1_盖章版.pdf',
        verified: true,
      },
    ];
    ct.installments[1].attachments = [{ id: 'BATT-TEST-1', name: '13_试运行计划与保障方案_已审批.docx', category: '发票', path: '04 工作记录/试运行与初验交付/13_试运行计划与保障方案_已审批.docx', verified: false }];
  });

  try {
    const { target, store, vue, browser } = ctx;
    const text = target.textContent || '';

    // 1) Zero 17-item / acceptance checklist UI remains
    assert.equal(/17\s*项/.test(text), false, 'must not contain 17 项 UI');
    assert.equal(/17\s*类.*验收/.test(text), false, 'must not contain 17 类验收 UI');
    assert.equal(text.includes('验收齐套'), false, 'must not contain 验收齐套 UI');
    assert.equal(/验收\s*#/.test(text), false, 'must not contain 验收# badges');
    assert.equal(target.querySelector('.opus-pane-right'), null, '3rd checklist column must be removed');

    // Also verify CockpitView and InspectorPanel templates have no 17-item / acceptance badge UI
    const cockpitTpl = fs.readFileSync(path.resolve('src/views/CockpitView.vue'), 'utf8');
    const inspectorTpl = fs.readFileSync(path.resolve('src/components/InspectorPanel.vue'), 'utf8');
    assert.equal(/17\s*[项类]/.test(cockpitTpl), false, 'CockpitView must not mention 17 项验收资料');
    assert.equal(inspectorTpl.includes('activeFile.acceptanceCode'), false, 'InspectorPanel must not render acceptanceCode badge');

    // 2) 2-pane layout renders Smart Business Views + 6-stage standard folder tree
    assert.ok(target.querySelector('.workbench-layout'), '2-pane workbench layout must render');
    for (const label of [
      '全部项目资料',
      '待归档暂存',
      '游离未关联文件',
      '事项与推进产出',
      '合同与收付款材料',
      '会议录音与纪要资料',
      '路径失联待修复',
    ]) {
      assert.ok(text.includes(label), `Smart View "${label}" must be rendered`);
    }

    for (const folder of [
      '00 需求对接',
      '01 采购流程及文件',
      '02 合同材料',
      '03 人员管理',
      '04 工作记录',
      '05 会议纪要',
    ]) {
      assert.ok(target.querySelector(`[aria-label="筛选目录 ${folder}"]`), `Standard folder "${folder}" must be in tree`);
    }

    // 3) Seeded files show business attribution across WorkItems, Meetings, Contracts, and unlinked staging files
    const rows = () =>
      [...target.querySelectorAll('tbody tr')].filter(
        (tr) => !tr.classList.contains('move-drawer-row') && !tr.querySelector('.table-empty-cell')
      );
    assert.equal(rows().length, 12, 'P-001 should initially show all 12 seeded files');

    const rowFor = (namePart) => rows().find((tr) => (tr.textContent || '').includes(namePart));

    // WorkItem attribution (WI-001)
    const wiRow = rowFor('外部数据接入_服务商需求与报价对比_v2.xlsx');
    assert.ok(wiRow, 'F-004 row must exist');
    assert.match(wiRow.textContent, /WI-001/);

    // Meeting attribution (MTG-001 for 外部感知数据专题会_录音.m4a)
    const mtgRow = rowFor('外部感知数据专题会_录音.m4a');
    assert.ok(mtgRow, 'F-006 row must exist');
    assert.match(mtgRow.textContent, /WI-001/);
    assert.match(mtgRow.textContent, /会议资料\s*·\s*外部感知数据与初验推进专题会/);

    // Contract attribution (02 合同材料 + CT-001 contract & installment match)
    const contractRow = rowFor('城市大脑二期技术开发合同_V2.1_盖章版.pdf');
    assert.ok(contractRow, 'F-008 row must exist');
    assert.match(contractRow.textContent, /合同主件/);

    const installmentRow = rowFor('13_试运行计划与保障方案_已审批.docx');
    assert.ok(installmentRow, 'F-010 row must exist');
    assert.match(installmentRow.textContent, /第二期.*付款|发票凭证/);

    // Unlinked staging file (F-011 in 99-未归档)
    const stagingRow = rowFor('智通数联_补充报价单_微信接收.pdf');
    assert.ok(stagingRow, 'F-011 row must exist');
    assert.match(stagingRow.textContent, /未关联业务对象/);
    assert.match(stagingRow.textContent, /归档移动/);

    // Clicking pills triggers store actions
    const mtgBtn = [...mtgRow.querySelectorAll('button')].find((b) => (b.textContent || '').includes('会议资料'));
    assert.ok(mtgBtn, 'Meeting pill button must be clickable');
    mtgBtn.click();
    await vue.nextTick();
    assert.equal(store.selectedMeetingId, 'MTG-001');
    assert.equal(store.activeTab.route, 'meetings');
    store.activeTab.route = 'files';
    store.activeTab.projectId = 'P-001';
    await vue.nextTick();

    const ctBtn = [...contractRow.querySelectorAll('button')].find((b) => (b.textContent || '').includes('合同主件'));
    assert.ok(ctBtn, 'Contract pill button must be clickable');
    ctBtn.click();
    await vue.nextTick();
    assert.equal(store.selectedContractId, 'CT-001');
    assert.equal(store.activeTab.route, 'contracts');
    store.activeTab.route = 'files';
    store.activeTab.projectId = 'P-001';
    await vue.nextTick();

    // 4) Clicking Smart Views filters rows accurately
    const clickSmartView = async (labelPrefix) => {
      const btn = [...target.querySelectorAll('.smart-view-btn')].find((b) => (b.textContent || '').includes(labelPrefix));
      assert.ok(btn, `Smart view button "${labelPrefix}" must exist`);
      btn.click();
      await vue.nextTick();
    };

    await clickSmartView('待归档暂存');
    assert.equal(rows().length, 2, 'staging view should show F-011 and F-012');
    assert.ok(rowFor('智通数联_补充报价单_微信接收.pdf'));
    assert.ok(rowFor('临时_二期付款开票信息核对截图.png'));

    await clickSmartView('游离未关联文件');
    assert.equal(rows().length, 2, 'unlinked view should show F-011 and F-012');

    await clickSmartView('合同与收付款材料');
    assert.equal(rows().length, 2, 'contracts view should show 02 合同材料 file and installment-matched file');
    assert.ok(rowFor('城市大脑二期技术开发合同_V2.1_盖章版.pdf'));
    assert.ok(rowFor('13_试运行计划与保障方案_已审批.docx'));

    await clickSmartView('会议录音与纪要资料');
    assert.equal(rows().length, 1, 'meetings view should show F-006');
    assert.ok(rowFor('外部感知数据专题会_录音.m4a'));

    await clickSmartView('路径失联待修复');
    assert.equal(rows().length, 2, 'missing view should show F-003 and F-012');
    assert.ok(rowFor('09_城市大脑二期_软件测试报告_初稿.docx'));
    assert.ok(rowFor('临时_二期付款开票信息核对截图.png'));

    await clickSmartView('全部项目资料');
    assert.equal(rows().length, 12);

    // Search by meeting title / contract name / workitem ID
    const searchInput = target.querySelector('[aria-label="搜索项目资料"]');
    assert.ok(searchInput);
    searchInput.value = '外部感知数据与初验推进专题会';
    searchInput.dispatchEvent(new browser.Event('input', { bubbles: true }));
    await vue.nextTick();
    assert.equal(rows().length, 1, 'searching by meeting title should find F-006');
    assert.ok(rowFor('外部感知数据专题会_录音.m4a'));

    searchInput.value = '城市大脑综合治理平台二期研发与集成技术服务合同';
    searchInput.dispatchEvent(new browser.Event('input', { bubbles: true }));
    await vue.nextTick();
    assert.equal(rows().length, 2, 'searching by contract name should find contract-linked files');

    const clearSearchBtn = target.querySelector('[aria-label="清空搜索"]');
    assert.ok(clearSearchBtn, 'clear search button must appear when searchQuery is non-empty');
    clearSearchBtn.click();
    await vue.nextTick();
    assert.equal(rows().length, 12, 'clearing search should restore all 12 files');

    // Clicking physical folder resets smart view cleanly so user never gets stuck in double filter
    await clickSmartView('路径失联待修复');
    assert.equal(rows().length, 2);
    const folderBtn = target.querySelector('[aria-label="筛选目录 00 需求对接"]');
    assert.ok(folderBtn);
    folderBtn.click();
    await vue.nextTick();
    assert.equal(rows().length, 1, 'clicking folder 00 需求对接 after missing view must reset smart view and show F-002');
    assert.ok(rowFor('03_需求规格说明书_V2.4_基线版.docx'));
  } finally {
    await ctx.cleanup();
  }
});
