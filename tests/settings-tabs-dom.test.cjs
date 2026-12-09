const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

async function flushUi(vue, ticks = 3) {
  for (let i = 0; i < ticks; i++) {
    await vue.nextTick();
    await new Promise((r) => setTimeout(r, 0));
  }
}

test('SettingsView 4-tab architecture: navigation, keyboard roving, tab contents, reset confirmClear, and smart storage auto-tab', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pmbook-settings-tabs-'));
  const { Window } = await import('happy-dom');
  const browser = new Window({ url: 'http://localhost/' });
  const globals = [
    'window',
    'document',
    'Document',
    'ShadowRoot',
    'Node',
    'Element',
    'HTMLElement',
    'SVGElement',
    'Event',
    'KeyboardEvent',
    'localStorage',
    'getComputedStyle',
  ];
  const previous = new Map(globals.map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const key of globals) {
    const value =
      key === 'window'
        ? browser
        : key === 'getComputedStyle'
          ? browser.getComputedStyle.bind(browser)
          : browser[key];
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  }

  let server;
  let app;
  let store;
  try {
    const { parse, compileScript, compileTemplate } = require('vue/compiler-sfc');
    const ts = require('typescript');
    const vue = await import('vue');
    const { createPinia, setActivePinia } = await import('pinia');
    const { createServer } = await import('vite');

    let desktopSettings = {
      showDock: true,
      showTray: true,
      showTaskbar: true,
      closeToTray: true,
    };
    const settingCalls = [];
    const updateCalls = [];
    const externalUrls = [];
    const revealedPaths = [];

    browser.desktop = {
      platform: 'darwin',
      getAppVersion: async () => '1.4.2',
      getSettings: async () => ({ ...desktopSettings }),
      setSetting: async (key, value) => {
        desktopSettings = { ...desktopSettings, [key]: value };
        settingCalls.push([key, value]);
        return { ...desktopSettings };
      },
      listBackups: async () => [
        {
          name: 'pmbook-2026-12-09.db',
          filePath: '/Users/demo/.pmbook/backups/pmbook-2026-12-09.db',
          createdAt: '2026-12-09T09:15:00Z',
          sizeBytes: 204800,
        },
      ],
      revealLocalPath: async (target) => {
        revealedPaths.push(target);
      },
      exportDatabaseBackup: async () => ({ ok: true }),
      migrateDbDir: async () => ({ ok: true }),
      checkForUpdates: async (opts) => {
        updateCalls.push(opts);
        return {
          ok: true,
          hasUpdate: true,
          currentVersion: '1.4.2',
          tag: 'v1.5.0',
          prerelease: Boolean(opts?.includePrerelease),
          manifestValidated: true,
          publishedAt: '2026-12-08T10:00:00Z',
          assetName: 'PmBook-1.5.0.dmg',
          sha256: 'abc123def4567890sha256',
          releaseUrl: 'https://github.com/example/pmbook/releases/tag/v1.5.0',
          downloadUrl: 'https://github.com/example/pmbook/releases/download/v1.5.0/PmBook-1.5.0.dmg',
          notes: '新增 4-Tab 设置中心',
        };
      },
      openExternalUrl: async (url) => {
        externalUrls.push(url);
      },
    };

    server = await createServer({
      configFile: path.resolve('vite.config.ts'),
      cacheDir: path.join(dir, 'vite'),
      server: { middlewareMode: true },
      appType: 'custom',
      logLevel: 'silent',
    });

    const sourcePath = path.resolve('src/views/SettingsView.vue');
    const sourceRaw = fs.readFileSync(sourcePath, 'utf8');
    const descriptor = parse(sourceRaw).descriptor;
    assert.equal(
      /\sstyle\s*=/.test(descriptor.template.content),
      false,
      'SettingsView.vue template must not contain static style="..." attributes'
    );

    const bindings = compileScript(descriptor, { id: 'src/views/SettingsView.vue' }).bindings;
    const compiled = compileTemplate({
      source: descriptor.template.content,
      filename: 'src/views/SettingsView.vue',
      id: 'src/views/SettingsView.vue',
      compilerOptions: { mode: 'function', bindingMetadata: bindings },
    });
    assert.deepEqual(compiled.errors, []);

    const SettingsView = (await server.ssrLoadModule('/src/views/SettingsView.vue')).default;
    SettingsView.render = new Function(
      'Vue',
      ts.transpileModule(compiled.code, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText
    )(vue);

    const { usePmBookStore } = await server.ssrLoadModule('/src/stores/pmbook.ts');
    const { createEmptyWorkspace } = await server.ssrLoadModule('/src/data/seed.ts');

    const pinia = createPinia();
    setActivePinia(pinia);
    store = usePmBookStore();
    const empty = createEmptyWorkspace();
    store.$patch({
      ...empty,
      theme: 'light',
      hoursPerDay: 8,
      storagePath: '/Users/demo/.pmbook/pmbook.db',
      projects: [
        {
          id: 'P-1',
          code: 'P1',
          name: '测试项目甲',
          client: '客户甲',
          myRole: 'PM',
          phase: '交付期',
          progress: 50,
          health: '正常',
          pinned: false,
          color: '#3b5bdb',
          rootPath: '',
          budgetDays: 10,
          usedDays: 0,
          nextMilestone: '',
          members: [],
        },
        {
          id: 'P-2',
          code: 'P2',
          name: '已归档项目乙',
          client: '客户乙',
          myRole: 'PM',
          phase: '结项归档',
          progress: 100,
          health: '正常',
          pinned: false,
          archived: true,
          color: '#0d9488',
          rootPath: '',
          budgetDays: 5,
          usedDays: 0,
          nextMilestone: '',
          members: [],
        },
      ],
      workItems: [
        {
          id: 'WI-1',
          projectId: 'P-1',
          relatedProjectIds: [],
          type: '需求',
          title: '待办需求 1',
          status: '进行中',
          priority: '中',
          ownerId: '',
          raisedAt: '2026-12-01',
          raisedPrecision: 'day',
          plannedAt: '',
          lastMovedAt: '2026-12-02',
          nextFollowUpAt: '',
          contractRef: null,
          summary: '',
          sources: [],
          actions: [],
          activities: [],
          fileIds: [],
        },
      ],
      contracts: [
        {
          id: 'CT-1',
          projectId: 'P-1',
          direction: 'receivable',
          code: 'HT-001',
          version: 'V1.0',
          name: '测试合同',
          vendor: '客户甲',
          totalAmount: 10000,
          paidAmount: 0,
          signDate: '2026-12-01',
          modules: [],
          clauses: [],
          installments: [],
        },
      ],
      meetings: [
        {
          id: 'MT-1',
          projectId: 'P-1',
          title: '周例会',
          date: '2026-12-05',
          time: '10:00',
          summary: '',
          attendees: [],
          decisions: [],
          actionItems: [],
          fileIds: [],
        },
      ],
      worklogs: [
        {
          id: 'WL-1',
          projectId: 'P-1',
          itemId: 'WI-1',
          personId: '',
          date: '2026-12-06',
          hours: 4,
          category: '研发实现',
          note: '',
        },
      ],
    });

    const mountPoint = browser.document.createElement('div');
    browser.document.body.appendChild(mountPoint);
    app = vue.createApp(SettingsView);
    app.provide(vue.ssrContextKey, { modules: new Set() });
    app.use(pinia);
    app.mount(mountPoint);
    await flushUi(vue, 4);

    // 1. Renders 4 tabs with '通用与桌面' active by default + keyboard roving
    const tabs = Array.from(mountPoint.querySelectorAll('[role="tab"]'));
    assert.equal(tabs.length, 4);
    assert.deepEqual(
      tabs.map((el) => el.textContent.trim()),
      ['通用与桌面', '工时与业务规范', '数据存储与工作区', '关于与版本更新']
    );
    assert.equal(tabs[0].getAttribute('aria-selected'), 'true');
    assert.ok(mountPoint.querySelector('#settings-panel-general'), 'Default active panel is general');

    // ArrowRight -> standards
    tabs[0].dispatchEvent(new browser.KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    await flushUi(vue);
    assert.equal(tabs[1].getAttribute('aria-selected'), 'true');
    assert.ok(mountPoint.querySelector('#settings-panel-standards'));

    // End -> about
    tabs[1].dispatchEvent(new browser.KeyboardEvent('keydown', { key: 'End', bubbles: true }));
    await flushUi(vue);
    assert.equal(tabs[3].getAttribute('aria-selected'), 'true');
    assert.ok(mountPoint.querySelector('#settings-panel-about'));

    // Home -> general
    tabs[3].dispatchEvent(new browser.KeyboardEvent('keydown', { key: 'Home', bubbles: true }));
    await flushUi(vue);
    assert.equal(tabs[0].getAttribute('aria-selected'), 'true');
    assert.ok(mountPoint.querySelector('#settings-panel-general'));

    // 2. Tab 1: 通用与桌面 -> theme switch & desktop IPC switches
    const themeSwitch = mountPoint.querySelector('button[role="switch"][aria-label="切换深色外观主题"]');
    assert.ok(themeSwitch);
    assert.equal(store.theme, 'light');
    themeSwitch.click();
    await flushUi(vue);
    assert.equal(store.theme, 'dark');

    // Clicking the light theme visual option card switches back to light
    const lightThemeCard = Array.from(mountPoint.querySelectorAll('.theme-option-card')).find((el) =>
      el.textContent.includes('Precision Light')
    );
    assert.ok(lightThemeCard);
    lightThemeCard.click();
    await flushUi(vue);
    assert.equal(store.theme, 'light');

    const dockSwitch = mountPoint.querySelector('button[role="switch"][aria-label="在 macOS Dock 中显示图标"]');
    const traySwitch = mountPoint.querySelector('button[role="switch"][aria-label="显示顶部状态栏或系统托盘图标"]');
    const closeToTraySwitch = mountPoint.querySelector('button[role="switch"][aria-label="关闭窗口时收起到托盘"]');
    assert.ok(dockSwitch && traySwitch && closeToTraySwitch);

    dockSwitch.click();
    await flushUi(vue);
    closeToTraySwitch.click();
    await flushUi(vue);
    traySwitch.click();
    await flushUi(vue);
    assert.deepEqual(settingCalls, [
      ['showDock', false],
      ['closeToTray', false],
      ['showTray', false],
    ]);

    // 3. Tab 2: 工时与业务规范
    tabs[1].click();
    await flushUi(vue);
    assert.ok(mountPoint.querySelector('#settings-panel-standards'));

    const hoursInput = mountPoint.querySelector('input[aria-label="每日标准工时（小时）"]');
    assert.ok(hoursInput);
    hoursInput.value = '7.5';
    hoursInput.dispatchEvent(new Event('input', { bubbles: true }));
    hoursInput.dispatchEvent(new Event('change', { bubbles: true }));
    await flushUi(vue);
    assert.equal(store.hoursPerDay, 7.5);

    const weeklyInput = mountPoint.querySelector('input[aria-label="每周目标工时（小时）"]');
    assert.ok(weeklyInput);
    weeklyInput.value = '42';
    weeklyInput.dispatchEvent(new Event('input', { bubbles: true }));
    weeklyInput.dispatchEvent(new Event('change', { bubbles: true }));
    await flushUi(vue);
    assert.equal(store.workspaceConfig.weeklyTargetHours, 42);

    // Add & remove folder template
    const initialFolderCount = store.workspaceConfig.folderTemplates.length;
    const folderInput = mountPoint.querySelector('input[aria-label="新增目录模板"]');
    folderInput.value = '99-验收归档';
    folderInput.dispatchEvent(new Event('input', { bubbles: true }));
    await flushUi(vue);
    folderInput.closest('form').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    await flushUi(vue);
    assert.equal(store.workspaceConfig.folderTemplates.length, initialFolderCount + 1);
    assert.ok(store.workspaceConfig.folderTemplates.includes('99-验收归档'));

    const removeFolderBtns = mountPoint.querySelectorAll('button[aria-label="移除该目录模板"]');
    removeFolderBtns[removeFolderBtns.length - 1].click();
    await flushUi(vue);
    assert.equal(store.workspaceConfig.folderTemplates.length, initialFolderCount);
    assert.equal(store.workspaceConfig.folderTemplates.includes('99-验收归档'), false);

    // Add & remove role preset
    const initialRoleCount = store.workspaceConfig.rolePresets.length;
    const roleInput = mountPoint.querySelector('input[aria-label="新增项目角色预设"]');
    roleInput.value = '安全合规官';
    roleInput.dispatchEvent(new Event('input', { bubbles: true }));
    await flushUi(vue);
    roleInput.closest('form').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    await flushUi(vue);
    assert.equal(store.workspaceConfig.rolePresets.length, initialRoleCount + 1);
    assert.ok(store.workspaceConfig.rolePresets.includes('安全合规官'));

    const removeRoleBtns = mountPoint.querySelectorAll('button[aria-label="移除该角色预设"]');
    removeRoleBtns[removeRoleBtns.length - 1].click();
    await flushUi(vue);
    assert.equal(store.workspaceConfig.rolePresets.length, initialRoleCount);

    // Add & remove work category
    const initialCatCount = store.workspaceConfig.workCategories.length;
    const catInput = mountPoint.querySelector('input[aria-label="新增工作类别"]');
    catInput.value = '商务投标';
    catInput.dispatchEvent(new Event('input', { bubbles: true }));
    await flushUi(vue);
    catInput.closest('form').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    await flushUi(vue);
    assert.equal(store.workspaceConfig.workCategories.length, initialCatCount + 1);
    assert.ok(store.workspaceConfig.workCategories.includes('商务投标'));

    const removeCatBtns = mountPoint.querySelectorAll('button[aria-label="移除该工作类别"]');
    removeCatBtns[removeCatBtns.length - 1].click();
    await flushUi(vue);
    assert.equal(store.workspaceConfig.workCategories.length, initialCatCount);

    // 4. Tab 3: 数据存储与工作区
    // Clicking the header workspace env pill jumps straight to storage tab!
    const envPill = mountPoint.querySelector('.workspace-env-pill');
    assert.ok(envPill);
    envPill.click();
    await flushUi(vue);
    assert.equal(tabs[2].getAttribute('aria-selected'), 'true');
    const storagePanel = mountPoint.querySelector('#settings-panel-storage');
    assert.ok(storagePanel);
    assert.ok(storagePanel.textContent.includes('/Users/demo/.pmbook/pmbook.db'));
    assert.ok(storagePanel.textContent.includes('pmbook-2026-12-09.db'));

    // Toggle sample workspace
    const enterSampleBtn = Array.from(storagePanel.querySelectorAll('button')).find((b) =>
      b.textContent.includes('进入隔离示例工作区')
    );
    assert.ok(enterSampleBtn);
    enterSampleBtn.click();
    await flushUi(vue, 4);
    assert.equal(store.isSampleMode, true);
    assert.ok(storagePanel.textContent.includes('示例隔离工作区'));

    const exitSampleBtn = Array.from(storagePanel.querySelectorAll('button')).find((b) =>
      b.textContent.includes('切回真实生产工作区')
    );
    assert.ok(exitSampleBtn);
    exitSampleBtn.click();
    await flushUi(vue, 4);
    assert.equal(store.isSampleMode, false);

    // 2-step clear confirmation resets when switching tabs!
    const getClearBtn = () =>
      Array.from(mountPoint.querySelectorAll('#settings-panel-storage button')).find(
        (b) => b.textContent.includes('备份并清空当前工作区') || b.textContent.includes('再次点击确认清空')
      );
    getClearBtn().click();
    await flushUi(vue);
    assert.ok(getClearBtn().textContent.includes('再次点击确认清空'));

    // Switch away to general and back to storage -> confirmClear must reset to idle
    tabs[0].click();
    await flushUi(vue);
    tabs[2].click();
    await flushUi(vue);
    assert.ok(getClearBtn().textContent.includes('备份并清空当前工作区'));

    // Perform full 2-step clear
    getClearBtn().click();
    await flushUi(vue);
    assert.ok(getClearBtn().textContent.includes('再次点击确认清空'));
    getClearBtn().click();
    await flushUi(vue, 4);
    assert.equal(store.projects.length, 0);
    assert.ok(getClearBtn().textContent.includes('备份并清空当前工作区'));

    // 5. Tab 4: 关于与版本更新
    // Re-populate counts to verify live workspace stats binding
    store.$patch({
      projects: empty.projects.concat([
        {
          id: 'P-LIVE',
          code: 'PL',
          name: '概览项目',
          client: '客户',
          myRole: 'PM',
          phase: '交付期',
          progress: 20,
          health: '正常',
          pinned: false,
          color: '#3b5bdb',
          rootPath: '',
          budgetDays: 10,
          usedDays: 0,
          nextMilestone: '',
          members: [],
        },
      ]),
    });
    tabs[3].click();
    await flushUi(vue);
    const aboutPanel = mountPoint.querySelector('#settings-panel-about');
    assert.ok(aboutPanel);
    assert.ok(aboutPanel.textContent.includes('v1.4.2'));
    assert.ok(aboutPanel.textContent.includes('活跃项目'));
    assert.ok(aboutPanel.textContent.includes('归档项目'));
    assert.ok(aboutPanel.textContent.includes('需求与任务'));
    assert.ok(aboutPanel.textContent.includes('合同'));
    assert.ok(aboutPanel.textContent.includes('会议记录'));
    assert.ok(aboutPanel.textContent.includes('工时记录'));

    const checkUpdateBtn = Array.from(aboutPanel.querySelectorAll('button')).find((b) =>
      b.textContent.includes('检查更新')
    );
    assert.ok(checkUpdateBtn);
    checkUpdateBtn.click();
    await flushUi(vue, 4);
    assert.equal(updateCalls.length, 1);
    assert.ok(aboutPanel.textContent.includes('v1.5.0'));
    assert.ok(aboutPanel.textContent.includes('abc123def4567890sha256'));

    // 6. Smart auto-tab on mount when saveError indicates missing custom database directory
    app.unmount();
    const mountPoint2 = browser.document.createElement('div');
    browser.document.body.appendChild(mountPoint2);
    store.$patch({ saveError: '自定义数据库目录不可用' });
    app = vue.createApp(SettingsView);
    app.provide(vue.ssrContextKey, { modules: new Set() });
    app.use(pinia);
    app.mount(mountPoint2);
    await flushUi(vue, 4);
    const tabs2 = Array.from(mountPoint2.querySelectorAll('[role="tab"]'));
    assert.equal(tabs2[2].getAttribute('aria-selected'), 'true', 'Auto-opens storage tab when custom DB error is present');
    assert.ok(mountPoint2.querySelector('#settings-panel-storage'));
  } finally {
    app?.unmount();
    if (store?.flushPendingPersistence) {
      await store.flushPendingPersistence();
    }
    if (server) {
      await server.close();
    }
    await browser.happyDOM.close();
    for (const [key, desc] of previous) {
      if (desc) Object.defineProperty(globalThis, key, desc);
      else delete globalThis[key];
    }
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
