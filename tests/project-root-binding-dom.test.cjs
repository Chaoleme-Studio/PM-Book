const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

test('project root binding waits for media relocation before scanning or initializing', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pmbook-root-binding-'));
  const { Window } = await import('happy-dom');
  const browser = new Window({ url: 'http://localhost/' });
  const globals = ['window', 'document', 'Document', 'ShadowRoot', 'Node', 'Element', 'HTMLElement', 'SVGElement', 'Event', 'localStorage', 'getComputedStyle'];
  const previous = new Map(globals.map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const key of globals) Object.defineProperty(globalThis, key, {
    configurable: true, writable: true,
    value: key === 'window' ? browser : key === 'getComputedStyle' ? browser.getComputedStyle.bind(browser) : browser[key],
  });

  let server;
  const apps = [];
  const stores = [];
  try {
    const { parse, compileScript, compileTemplate } = require('vue/compiler-sfc');
    const ts = require('typescript');
    const vue = await import('vue');
    const { createPinia, setActivePinia } = await import('pinia');
    const { createServer } = await import('vite');
    server = await createServer({
      configFile: path.resolve('vite.config.ts'), cacheDir: path.join(dir, 'vite'),
      server: { middlewareMode: true, hmr: false, ws: false, watch: null }, appType: 'custom', logLevel: 'silent',
    });
    const { usePmBookStore } = await server.ssrLoadModule('/src/stores/pmbook.ts');
    const { createEmptyWorkspace, createSeedWorkspace } = await server.ssrLoadModule('/src/data/seed.ts');
    const components = new Map();
    async function component(file) {
      if (components.has(file)) return components.get(file);
      const descriptor = parse(fs.readFileSync(path.resolve(file), 'utf8')).descriptor;
      const bindings = compileScript(descriptor, { id: file }).bindings;
      const compiled = compileTemplate({ source: descriptor.template.content, filename: file, id: file,
        compilerOptions: { mode: 'function', bindingMetadata: bindings } });
      assert.deepEqual(compiled.errors, []);
      const result = (await server.ssrLoadModule(`/${file}`)).default;
      result.render = new Function('Vue', ts.transpileModule(compiled.code, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText)(vue);
      components.set(file, result);
      return result;
    }
    const settle = async () => { await new Promise((resolve) => setTimeout(resolve, 30)); await vue.nextTick(); };
    async function mount(file) {
      const pinia = createPinia();
      setActivePinia(pinia);
      const store = usePmBookStore();
      stores.push(store);
      store.$patch(createSeedWorkspace());
      const project = store.projects[0];
      project.rootPath = '';
      store.activeTab.projectId = project.id;
      const target = browser.document.createElement('div');
      browser.document.body.append(target);
      const app = vue.createApp(await component(file));
      apps.push(app);
      app.use(pinia);
      app.provide(vue.ssrContextKey, { modules: new Set() });
      app.mount(target);
      await vue.nextTick();
      return { store, project, target };
    }
    const scanResult = { ok: true, added: 0, missing: 0, truncated: false, truncationReasons: [] };
    const moveResult = { newRootPath: '/selected', matchedExact: [], unresolved: [], truncated: false, truncationReasons: [] };
    browser.desktop = { selectDirectory: async () => '/selected', batchRelocate: async () => moveResult, scanDirectory: async () => ({}) };

    const isolation = await mount('src/views/ProjectsView.vue');
    isolation.project.rootPath = '/project-parent/first';
    browser.desktop.getSettings = async () => ({ projectBaseDir: '/project-parent' });
    const originalCount = isolation.store.projects.length;
    assert.equal(await isolation.store.createProject({ name: '不能绑定上级目录', rootPath: '/project-parent' }), null);
    assert.equal(await isolation.store.createProject({ name: '不能嵌套已有目录', rootPath: '/project-parent/first/child' }), null);
    assert.equal(isolation.store.projects.length, originalCount);
    assert.ok(isolation.store.toasts.some((entry) => entry.message.includes('独立项目文件夹')));
    assert.ok(isolation.store.toasts.some((entry) => entry.message.includes('目录重叠')));
    delete browser.desktop.getSettings;

    for (const file of ['src/views/ProjectsView.vue', 'src/views/FilesView.vue']) {
      const { store, project, target } = await mount(file);
      let fail = true;
      const moves = [];
      let scans = 0;
      let bypasses = 0;
      store.updateProjectRootPath = () => { bypasses += 1; };
      store.relocateProjectRoot = async (id, root) => {
        moves.push({ id, root });
        if (fail) return null;
        project.rootPath = root;
        return moveResult;
      };
      store.syncProjectFilesFromDisk = async () => { scans += 1; return scanResult; };
      const button = file.includes('ProjectsView')
        ? target.querySelector('button[title="绑定本地项目文件夹并自动扫描"]')
        : [...target.querySelectorAll('button')].find((entry) => entry.textContent.includes('绑定/重定位根目录'));
      assert.ok(button, `${file} should expose root binding`);
      button.click();
      await settle();
      assert.deepEqual(moves, [{ id: project.id, root: '/selected' }]);
      assert.equal(project.rootPath, '', `${file} must not commit a failed binding`);
      assert.equal(scans, 0, `${file} must not scan or report success after relocation failure`);
      assert.equal(bypasses, 0, `${file} must not bypass media relocation`);
      fail = false;
      button.click();
      await settle();
      assert.equal(moves.length, 2);
      assert.equal(project.rootPath, '/selected');
      assert.equal(scans, 1, `${file} scans only after successful relocation`);
      assert.equal(bypasses, 0);
    }

    const { store, target } = await mount('src/components/NewProjectModal.vue');
    store.newProjectModalOpen = true;
    await vue.nextTick();
    await vue.nextTick();
    let created;
    let inits = 0;
    let moves = 0;
    let failMove = true;
    store.workspaceConfig.defaultAutoInitFolders = true;
    store.createProject = async () => {
      created = { ...store.projects[0], id: 'P-NEW', name: '新项目', rootPath: '/old' };
      store.projects.push(created);
      return created;
    };
    store.initFoldersForProject = async () => {
      inits += 1;
      if (inits === 1) throw new Error('模拟初始化失败');
      return { created: ['目录'] };
    };
    store.syncProjectFilesFromDisk = async () => scanResult;
    store.updateProjectRootPath = () => { throw new Error('must not bypass media relocation'); };
    store.relocateProjectRoot = async (_id, root) => {
      moves += 1;
      if (failMove) return null;
      created.rootPath = root;
      return moveResult;
    };
    const setInput = (selector, value) => {
      const input = target.querySelector(selector);
      assert.ok(input, selector);
      input.value = value;
      input.dispatchEvent(new browser.Event('input', { bubbles: true }));
    };
    setInput('#np-name', '新项目');
    setInput('#np-root-path', '/old');
    await vue.nextTick();
    const initSwitch = target.querySelector('[role="switch"]');
    if (initSwitch.getAttribute('aria-checked') !== 'true') initSwitch.click();
    target.querySelector('form').dispatchEvent(new browser.Event('submit', { bubbles: true, cancelable: true }));
    await settle();
    assert.equal(inits, 1);
    assert.match(target.textContent, /模拟初始化失败/);
    setInput('#np-root-path', '/new');
    await vue.nextTick();
    const retry = () => [...target.querySelectorAll('button')].find((entry) => entry.textContent.includes('重试初始化目录'));
    retry().click();
    await settle();
    assert.equal(moves, 1);
    assert.equal(inits, 1, 'failed media relocation must not initialize the new directory');
    assert.match(target.textContent, /项目目录处理尚未完成/);
    assert.equal(store.newProjectModalOpen, true);
    failMove = false;
    retry().click();
    await settle();
    assert.equal(moves, 2);
    assert.equal(inits, 2);
    assert.equal(created.rootPath, '/new');
    assert.equal(store.newProjectModalOpen, false);

    const failedSave = await mount('src/components/NewProjectModal.vue');
    failedSave.store.newProjectModalOpen = true;
    await vue.nextTick();
    await vue.nextTick();
    let savesSucceed = false;
    let createdCount = 0;
    let unexpectedInitializations = 0;
    failedSave.store.createProject = async () => {
      createdCount += 1;
      return { ...failedSave.project, id: 'P-PENDING', name: '待保存项目', rootPath: '' };
    };
    failedSave.store.flushPendingPersistence = async () => savesSucceed;
    failedSave.store.initFoldersForProject = async () => { unexpectedInitializations += 1; return { created: [] }; };
    const nameInput = failedSave.target.querySelector('#np-name');
    nameInput.value = '待保存项目';
    nameInput.dispatchEvent(new browser.Event('input', { bubbles: true }));
    failedSave.target.querySelector('form').dispatchEvent(new browser.Event('submit', { bubbles: true, cancelable: true }));
    await settle();
    assert.equal(createdCount, 1);
    assert.equal(failedSave.store.newProjectModalOpen, true);
    assert.equal(nameInput.value, '待保存项目', 'failed saves preserve the form');
    assert.match(failedSave.target.textContent, /项目等待保存/);
    assert.doesNotMatch(failedSave.target.textContent, /项目已保存/);
    assert.equal(unexpectedInitializations, 0);
    savesSucceed = true;
    const retrySave = [...failedSave.target.querySelectorAll('button')].find((entry) => entry.textContent.includes('重试保存项目'));
    assert.ok(retrySave, 'a project without a root directory must still be retryable');
    retrySave.click();
    await settle();
    assert.equal(createdCount, 1, 'retry must not create a duplicate project');
    assert.equal(failedSave.store.newProjectModalOpen, false);
    assert.equal(unexpectedInitializations, 0);

    let persisted = { ...createEmptyWorkspace(), workspaceUid: 'project-save-test', revision: 0 };
    let allowSave = false;
    browser.desktop = {
      loadWorkspace: async () => ({ data: JSON.parse(JSON.stringify(persisted)), sampleMode: false, storagePath: dir, backups: [] }),
      saveWorkspace: async (workspace) => {
        if (!allowSave) return { ok: false, error: '模拟磁盘保存失败' };
        persisted = { ...JSON.parse(JSON.stringify(workspace)), revision: persisted.revision + 1 };
        return { ok: true, revision: persisted.revision, workspaceUid: persisted.workspaceUid };
      },
    };
    const real = await mount('src/components/NewProjectModal.vue');
    assert.equal(await real.store.hydrate(false), true);
    real.store.newProjectModalOpen = true;
    await vue.nextTick();
    await vue.nextTick();
    const realName = real.target.querySelector('#np-name');
    realName.value = '实际保存项目';
    realName.dispatchEvent(new browser.Event('input', { bubbles: true }));
    real.target.querySelector('form').dispatchEvent(new browser.Event('submit', { bubbles: true, cancelable: true }));
    await settle();
    assert.equal(real.store.newProjectModalOpen, true);
    assert.equal(realName.value, '实际保存项目');
    assert.match(real.target.textContent, /项目等待保存/);
    assert.equal(persisted.projects.length, 0);
    assert.equal(real.store.projects.filter((entry) => entry.name === '实际保存项目').length, 1);
    assert.equal(real.store.toasts.some((entry) => entry.level === 'success' && entry.message.includes('实际保存项目')), false,
      'a failed database write must not produce a success toast');
    real.target.querySelector('[aria-label="关闭新建项目窗口"]').click();
    await settle();
    assert.equal(real.store.newProjectModalOpen, false, 'the pending form may be closed');
    const drafts = await server.ssrLoadModule('/src/utils/drafts.ts');
    const originalNamespace = real.store.activeWorkspaceNamespace;
    drafts.setActiveDraftNamespace('sample:other-workspace');
    real.store.activeWorkspaceNamespace = 'sample:other-workspace';
    real.store.newProjectModalOpen = true;
    await settle();
    assert.equal(real.target.querySelector('#np-name').value, '', 'a different workspace must not inherit the pending project');
    assert.doesNotMatch(real.target.textContent, /项目等待保存/);
    real.store.newProjectModalOpen = false;
    await settle();
    drafts.setActiveDraftNamespace(originalNamespace);
    real.store.activeWorkspaceNamespace = originalNamespace;
    real.store.newProjectModalOpen = true;
    await settle();
    assert.equal(real.target.querySelector('#np-name').value, '实际保存项目');
    assert.match(real.target.textContent, /项目等待保存/);
    allowSave = true;
    const realRetry = [...real.target.querySelectorAll('button')].find((entry) => entry.textContent.includes('重试保存项目'));
    assert.ok(realRetry);
    realRetry.click();
    await settle();
    assert.equal(real.store.newProjectModalOpen, false);
    assert.equal(persisted.projects.filter((entry) => entry.name === '实际保存项目').length, 1);
    assert.equal(real.store.projects.filter((entry) => entry.name === '实际保存项目').length, 1);

    // Total directory (projectBaseDir) auto-creates a dedicated subfolder in FilesView and scans on root switch
    const { store: filesStore, project: filesProject, target: filesTarget } = await mount('src/views/FilesView.vue');
    filesProject.code = 'PRJ-003';
    filesProject.name = '老王的个人事项';
    filesProject.rootPath = '';
    const ensuredCalls = [];
    let filesScanCount = 0;
    const filesMoveCalls = [];
    browser.desktop = {
      platform: 'win32',
      getSettings: async () => ({ projectBaseDir: 'D:\\TotalProjects' }),
      selectDirectory: async () => 'D:\\TotalProjects',
      ensureProjectSubdir: async (parentDir, folderName) => {
        ensuredCalls.push({ parentDir, folderName });
        return `${parentDir}\\${folderName}`;
      },
      batchRelocate: async (newRoot) => ({
        newRootPath: newRoot,
        matchedExact: [],
        unresolved: [],
        truncated: false,
        truncationReasons: [],
      }),
      scanDirectory: async () => ({}),
    };
    filesStore.relocateProjectRoot = async (id, root) => {
      filesMoveCalls.push({ id, root });
      filesProject.rootPath = root;
      return { newRootPath: root, matchedExact: [], unresolved: [], truncated: false, truncationReasons: [] };
    };
    filesStore.syncProjectFilesFromDisk = async () => {
      filesScanCount += 1;
      return scanResult;
    };
    await filesTarget.querySelector('button[aria-label="切换资料库所属项目"]')?.dispatchEvent(new browser.Event('change'));
    await settle();
    const bindBtn = [...filesTarget.querySelectorAll('button')].find((entry) => entry.textContent.includes('绑定/重定位根目录'));
    assert.ok(bindBtn);
    bindBtn.click();
    await settle();
    assert.deepEqual(ensuredCalls, [{ parentDir: 'D:\\TotalProjects', folderName: 'PRJ-003 老王的个人事项' }]);
    assert.deepEqual(filesMoveCalls, [{ id: filesProject.id, root: 'D:\\TotalProjects\\PRJ-003 老王的个人事项' }]);
    assert.equal(filesScanCount, 1);

    // Switching an already-bound project to another directory also rescans the new folder
    browser.desktop.selectDirectory = async () => 'D:\\AnotherProjectFolder';
    const switchBtn = [...filesTarget.querySelectorAll('button')].find((entry) => entry.textContent.includes('更换 / 重定位根目录'));
    assert.ok(switchBtn);
    switchBtn.click();
    await settle();
    assert.equal(filesProject.rootPath, 'D:\\AnotherProjectFolder');
    assert.equal(filesScanCount, 2, 'switching from an existing folder must scan the new folder');
  } finally {
    for (const app of apps.reverse()) app.unmount();
    for (const store of stores) store.$dispose();
    await server?.close();
    await browser.happyDOM.close();
    for (const [key, descriptor] of previous) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor); else delete globalThis[key];
    }
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});
