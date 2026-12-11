const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

test('quick capture retry locates a remapped signal by its persisted relational token', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pmbook-capture-guard-'));
  const { Window } = await import('happy-dom');
  const browser = new Window({ url: 'http://localhost/' });
  const globals = ['window', 'document', 'Node', 'Element', 'HTMLElement', 'SVGElement', 'Event', 'localStorage', 'getComputedStyle'];
  const previous = new Map(globals.map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const key of globals) Object.defineProperty(globalThis, key, { configurable: true, writable: true,
    value: key === 'window' ? browser : key === 'getComputedStyle' ? browser.getComputedStyle.bind(browser) : browser[key] });
  let server, app, store;
  try {
    const { parse, compileScript, compileTemplate } = require('vue/compiler-sfc');
    const ts = require('typescript');
    const vue = await import('vue');
    const { createPinia, setActivePinia } = await import('pinia');
    const { createServer } = await import('vite');
    server = await createServer({ configFile: path.resolve('vite.config.ts'), cacheDir: path.join(dir, 'vite'), server: { middlewareMode: true, hmr: false, ws: false }, appType: 'custom', logLevel: 'silent' });
    async function load(file) {
      const descriptor = parse(fs.readFileSync(path.resolve(`.${file}`), 'utf8')).descriptor;
      const bindings = compileScript(descriptor, { id: file }).bindings;
      const compiled = compileTemplate({ source: descriptor.template.content, filename: file, id: file, compilerOptions: { mode: 'function', bindingMetadata: bindings } });
      assert.deepEqual(compiled.errors, []);
      const component = (await server.ssrLoadModule(file)).default;
      component.render = new Function('Vue', ts.transpileModule(compiled.code, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText)(vue);
      return component;
    }
    await load('/src/components/MentionEditor.vue');
    const component = await load('/src/components/QuickCaptureModal.vue');
    const { usePmBookStore } = await server.ssrLoadModule('/src/stores/pmbook.ts');
    const { createSeedWorkspace } = await server.ssrLoadModule('/src/data/seed.ts');
    const drafts = await server.ssrLoadModule('/src/utils/drafts.ts');
    drafts.resetDraftCacheForTests();
    drafts.setActiveDraftNamespace('prod:capture-guard');
    const pinia = createPinia();
    setActivePinia(pinia);
    store = usePmBookStore();
    store.$patch(createSeedWorkspace());
    const target = browser.document.createElement('div');
    browser.document.body.append(target);
    app = vue.createApp(component);
    app.use(pinia);
    app.provide(vue.ssrContextKey, { modules: new Set() });
    app.mount(target);
    const tick = async () => { await new Promise((resolve) => setImmediate(resolve)); await vue.nextTick(); };
    const open = async () => { store.quickCaptureOpen = true; await vue.nextTick(); await vue.nextTick(); };
    const chooseTask = async () => {
      const select = target.querySelector('[aria-label="选择录入类型"]');
      select.value = '任务'; select.dispatchEvent(new browser.Event('change', { bubbles: true })); await vue.nextTick();
    };
    const input = async (text) => {
      const el = target.querySelector('textarea');
      el.value = text; el.setSelectionRange(text.length, text.length);
      el.dispatchEvent(new browser.Event('input', { bubbles: true })); await vue.nextTick();
    };
    const chooseLi = async () => {
      const person = [...target.querySelectorAll('[role="listbox"] [role="option"]')].find((option) => option.textContent.includes('李薇'));
      assert.ok(person); person.click(); await tick();
    };
    const submit = () => [...target.querySelectorAll('button')].find((button) => button.textContent.trim() === '创建任务').click();

    await open(); await chooseTask(); await input('计划标题\n第一段说明\n第二段说明');
    const before = store.workItems.length;
    store.workspaceReadBlocked = true;
    submit(); await tick();
    assert.equal(store.workItems.length, before);
    assert.equal(target.querySelector('textarea').value, '计划标题\n第一段说明\n第二段说明');
    assert.ok(drafts.loadFormDraft('quick-capture'));
    store.workspaceReadBlocked = false;
    browser.desktop = { saveWorkspace: async () => ({ ok: false, error: '模拟失败' }) };
    submit(); await tick();
    assert.equal(store.workItems.length, before + 1);
    assert.equal(store.workItems[0].title, '计划标题');
    assert.equal(store.workItems[0].summary, '第一段说明\n第二段说明');
    assert.equal(store.workItems[0].sources[0].quote, '计划标题\n第一段说明\n第二段说明');
    assert.equal(target.querySelector('textarea').value, '计划标题\n第一段说明\n第二段说明');
    await input('修改后的标题 @李薇'); await chooseLi();
    await input('修改后的标题 @李薇\n修改后的摘要');
    browser.desktop.saveWorkspace = async () => ({ ok: true });
    submit(); await tick(); await tick();
    assert.equal(store.workItems.length, before + 1, 'editing before retry must update the existing item, not create another');
    assert.equal(store.workItems[0].title, '修改后的标题 @李薇');
    assert.equal(store.workItems[0].summary, '修改后的摘要');
    assert.deepEqual(store.workItems[0].participantIds, ['U-01']);
    assert.equal(store.workItems[0].sources[0].quote, '修改后的标题 @李薇(U-01)\n修改后的摘要');
    assert.equal(store.quickCaptureOpen, false);
    assert.equal(drafts.loadFormDraft('quick-capture'), null);

    await open(); await input('需要入箱的速记');
    const signalsBefore = store.signals.length;
    browser.desktop.saveWorkspace = async () => ({ ok: false, error: '模拟入箱失败' });
    const submitSignal = () => [...target.querySelectorAll('button')].find((button) => button.textContent.trim() === '存入收件箱').click();
    submitSignal(); await tick();
    assert.equal(store.signals.length, signalsBefore + 1);
    // Model a concurrent ID remap followed by a genuine SQLite reload. The
    // component's pending.recordId is now stale, so only the persisted token
    // can locate the existing signal and prevent a duplicate on retry.
    const { DatabaseSync } = require('node:sqlite');
    const { ancillaryCreateDDL, upsertAncillary, readAncillary } = require('../packages/sqlite/src/relational-ancillary.cjs');
    const signalDb = new DatabaseSync(':memory:');
    try {
      signalDb.exec(ancillaryCreateDDL.signals);
      const pendingSignal = { ...store.signals[0], id: 'SIG-remapped-after-merge' };
      assert.ok(pendingSignal.__quickCaptureToken);
      upsertAncillary(signalDb, 'signals', pendingSignal, 0);
      const [reloaded] = readAncillary(signalDb, 'signals');
      assert.equal(reloaded.__quickCaptureToken, pendingSignal.__quickCaptureToken);
      store.signals.splice(0, 1, reloaded);
    } finally { signalDb.close(); }
    assert.equal(target.querySelector('textarea').value, '需要入箱的速记');
    assert.ok(drafts.loadFormDraft('quick-capture'));
    await input('补充修订的入箱速记 @李薇');
    await chooseLi();
    browser.desktop.saveWorkspace = async () => ({ ok: true });
    submitSignal(); await tick(); await tick();
    assert.equal(store.signals.length, signalsBefore + 1, 'editing inbox capture before retry must not duplicate the signal');
    assert.equal(store.signals[0].raw, '补充修订的入箱速记 @李薇(U-01)');
    assert.deepEqual(store.signals[0].mentions, ['U-01']);
    assert.equal(store.quickCaptureOpen, false);

    await open(); await input('先入箱后转直接任务');
    const countBeforeFlip = store.signals.length;
    const itemsBeforeFlip = store.workItems.length;
    browser.desktop.saveWorkspace = async () => ({ ok: false, error: '模拟失败2' });
    submitSignal(); await tick();
    assert.equal(store.signals.length, countBeforeFlip + 1);
    await chooseTask();
    await input('改为直接创建的任务\n附带摘要');
    browser.desktop.saveWorkspace = async () => ({ ok: true });
    submit(); await tick(); await tick();
    assert.equal(store.signals.length, countBeforeFlip, 'abandoned pending signal should be removed when switching to direct task');
    assert.equal(store.workItems.length, itemsBeforeFlip + 1);
    assert.equal(store.workItems[0].title, '改为直接创建的任务');
    assert.equal(store.workItems[0].summary, '附带摘要');

    await open(); await chooseTask(); await input('正在保存的标题\n原摘要');
    let releaseSave, signalSave;
    const saveEntered = new Promise((resolve) => { signalSave = resolve; });
    browser.desktop.saveWorkspace = async () => { signalSave(); return new Promise((resolve) => { releaseSave = resolve; }); };
    submit(); await saveEntered;
    await input('保存期间继续编辑的新标题\n新摘要');
    releaseSave({ ok: true }); await tick(); await tick();
    assert.equal(store.quickCaptureOpen, true, 'a completed old save must not close a newer draft');
    assert.equal(target.querySelector('textarea').value, '保存期间继续编辑的新标题\n新摘要');
    assert.equal(drafts.loadFormDraft('quick-capture').rawText, '保存期间继续编辑的新标题\n新摘要');
    browser.desktop.saveWorkspace = async () => ({ ok: true });
    submit(); await tick(); await tick();
    assert.equal(store.workItems[0].title, '保存期间继续编辑的新标题');

    store.addSignal('单行标题', '', []);
    let item = store.convertSignalToWorkItem(store.signals[0].id);
    assert.equal(item.title, '单行标题'); assert.equal(item.summary, '');
    store.addSignal('收件箱标题\n后续背景', '', []);
    item = store.convertSignalToWorkItem(store.signals[0].id);
    assert.equal(item.title, '收件箱标题'); assert.equal(item.summary, '后续背景');
    assert.equal(item.sources[0].quote, '收件箱标题\n后续背景');

    await open(); await chooseTask(); await input('请 @李薇');
    assert.ok(target.querySelector('[role="listbox"]'));
    const shiftEnter = new browser.KeyboardEvent('keydown', { key: 'Enter', shiftKey: true, bubbles: true, cancelable: true });
    target.querySelector('textarea').dispatchEvent(shiftEnter);
    assert.equal(shiftEnter.defaultPrevented, false, 'Shift+Enter must insert a newline even with the mention picker open');

    // A failed quick-capture save can remain in memory while another view
    // creates a risk linked to it. Switching capture mode must not delete it.
    await chooseTask(); await input('保存失败但已有关联的任务');
    browser.desktop.saveWorkspace = async () => ({ ok: false, error: '模拟失败3' });
    submit(); await tick();
    const linkedItem = store.workItems[0];
    const linkedRisk = store.createRisk({ projectId: 'P-001', title: '关联风险', linkedItemId: linkedItem.id });
    const signalCountBeforeBlockedSwitch = store.signals.length;
    const modeSelect = target.querySelector('[aria-label="选择录入类型"]');
    modeSelect.value = 'signal';
    modeSelect.dispatchEvent(new browser.Event('change', { bubbles: true }));
    await vue.nextTick();
    submitSignal(); await tick();
    assert.ok(store.workItems.some((entry) => entry.id === linkedItem.id), 'linked task must survive mode switch');
    assert.equal(linkedRisk.linkedItemId, linkedItem.id);
    assert.equal(store.signals.length, signalCountBeforeBlockedSwitch, 'the blocked switch must not create a second record');
    assert.equal(target.querySelector('textarea').value, '保存失败但已有关联的任务');
    assert.ok(store.toasts.some((toast) => toast.message?.includes('已关联其他记录')));
    browser.desktop.saveWorkspace = async () => ({ ok: true });

    // Every other independently stored reference must also prevent silently
    // discarding an otherwise pending item. After removing it, discard works.
    const referenceCases = [
      (id) => {
        const other = store.workItems.find((entry) => entry.id !== id);
        const previous = other.linkedItemIds;
        other.linkedItemIds = [...(previous ?? []), id];
        return () => { other.linkedItemIds = previous; };
      },
      (id) => {
        const clauses = store.contracts[0].clauses;
        clauses.push({ no: 'test', title: '临时条款', linkedItemIds: [id] });
        return () => { clauses.pop(); };
      },
      (id) => {
        const candidates = store.meetings[0].candidates;
        candidates.push({ id: 'temporary-candidate', parentId: id, targetItemId: '', ownerId: '', text: '', mode: 'new', confirmed: false });
        return () => { candidates.pop(); };
      },
      (id) => {
        const item = store.workItems.find((entry) => entry.id === id);
        item.activities.push({ kind: 'progress', date: '2026-12-10', actor: 'U-ME', text: '新增的推进' });
        return () => { item.activities.pop(); };
      },
    ];
    for (const attach of referenceCases) {
      const item = store.createWorkItem({ title: '待丢弃测试', projectId: 'P-001', openInInspector: false });
      const detach = attach(item.id);
      assert.equal(store.discardPendingQuickCapture('item', item.id), false);
      assert.ok(store.workItems.some((entry) => entry.id === item.id));
      detach();
      assert.equal(store.discardPendingQuickCapture('item', item.id), true);
    }

    const signal = store.addSignal('已被引用的信息', 'P-001', []);
    const referencingItem = store.createWorkItem({ title: '引用速记', openInInspector: false });
    referencingItem.sources.push({ type: '手工记录', refId: signal.id, label: '', quote: '' });
    assert.equal(store.discardPendingQuickCapture('signal', signal.id), false);
    assert.ok(store.signals.some((entry) => entry.id === signal.id));
    referencingItem.sources.pop();
    assert.equal(store.discardPendingQuickCapture('signal', signal.id), true);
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
