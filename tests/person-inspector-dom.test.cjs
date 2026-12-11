'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

test('person inspector reacts to people, memberships, task states, worklogs and navigation', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pmbook-person-inspector-'));
  const { Window } = await import('happy-dom');
  const browser = new Window({ url: 'http://localhost/' });
  const globals = ['window', 'document', 'Document', 'Node', 'Element', 'HTMLElement', 'HTMLInputElement',
    'HTMLSelectElement', 'ShadowRoot', 'SVGElement', 'Event', 'localStorage', 'getComputedStyle', 'DOMParser', 'Range'];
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
    server = await createServer({ configFile: path.resolve('vite.config.ts'), cacheDir: path.join(dir, 'vite'),
      server: { middlewareMode: true }, appType: 'custom', logLevel: 'silent' });
    const loadComponent = async (filename) => {
      const descriptor = parse(fs.readFileSync(path.resolve(filename), 'utf8')).descriptor;
      const bindings = compileScript(descriptor, { id: filename }).bindings;
      const template = compileTemplate({ source: descriptor.template.content, filename, id: filename,
        compilerOptions: { mode: 'function', bindingMetadata: bindings } });
      assert.deepEqual(template.errors, []);
      const component = (await server.ssrLoadModule(`/${filename}`)).default;
      const code = typescript.transpileModule(template.code, { compilerOptions: { target: typescript.ScriptTarget.ES2022 } }).outputText;
      component.render = new Function('Vue', code)(vue);
      return component;
    };
    for (const file of ['src/components/MentionEditor.vue', 'src/components/MentionText.vue', 'src/components/RecurringOccurrenceInput.vue', 'src/features/inspector/RecurringItemEditor.vue']) {
      await loadComponent(file);
    }
    const inspector = await loadComponent('src/components/InspectorPanel.vue');
    const { usePmBookStore } = await server.ssrLoadModule('/src/stores/pmbook.ts');
    const pinia = createPinia();
    setActivePinia(pinia);
    store = usePmBookStore();
    const person = (id, name, extra = {}) => ({ id, name, short: name[0], title: '产品经理', dept: '产品部', capacityHours: 40, tags: ['设计'], ...extra });
    const project = (id, name, members) => ({ id, code: id, name, rootPath: '', client: '', myRole: '', phase: '', progress: 0,
      health: '正常', pinned: false, color: '#333', budgetDays: null, usedDays: 0, nextMilestone: '', members });
    const work = (id, ownerId, overrides = {}) => ({ id, projectId: 'P-1', relatedProjectIds: [], type: '任务', title: id,
      status: '进行中', priority: '中', ownerId, participantIds: [], assignments: [], actions: [], raisedAt: '2026-01-01',
      raisedPrecision: 'day', plannedAt: '', lastMovedAt: '2026-01-01', nextFollowUpAt: '', contractRef: null,
      summary: '', sources: [], activities: [], fileIds: [], ...overrides });
    store.$patch({
      currentDate: '2026-12-10',
      people: [person('U-A', '林嘉', { phone: '12345', email: 'a@example.com', company: '测试公司' }),
        person('U-B', '周明', { email: 'b@example.com' }), person('U-T', '临时访客', { temporary: true })],
      projects: [project('P-1', '项目一', [{ personId: 'U-A', role: '负责人', since: '2026-01-01' },
        { personId: 'U-B', role: '成员', since: '2026-01-02' }]),
      project('P-2', '项目二', [{ personId: 'U-B', role: '负责人', since: '2026-02-01' }])],
      workItems: [
        work('WI-OWNER', 'U-A'),
        work('WI-PARTICIPANT', 'U-B', { participantIds: ['U-A'], status: '已完成' }),
        work('WI-ASSIGN', 'U-B', { assignments: [{ id: 'A-1', personId: 'U-A', task: '处理', status: '进行中' }] }),
        work('WI-DONE-ACTION', 'U-B', { actions: [{ id: 'A-2', ownerId: 'U-A', title: '已完成清单', done: true }] }),
        work('WI-RECUR-ACTIVE', 'U-A', { status: '已完成', recurrence: { frequency: 'weekly', startDate: '2026-01-01', until: '2027-01-01' } }),
        work('WI-RECUR-ENDED', 'U-A', { recurrence: { frequency: 'weekly', startDate: '2026-01-01', until: '2026-06-01' } }),
      ],
      worklogs: [
        { id: 'WL-1', date: '2026-12-08', personId: 'U-A', projectId: 'P-1', itemId: 'WI-OWNER', hours: 2.5, note: '本周实际' },
        { id: 'WL-2', date: '2026-12-09', personId: 'U-A', projectId: 'P-1', itemId: 'WI-OWNER', hours: 5, note: '本周计划', entryType: 'planned' },
        { id: 'WL-3', date: '2026-12-01', personId: 'U-A', projectId: 'P-1', itemId: 'WI-OWNER', hours: 4, note: '历史实际' },
        { id: 'WL-4', date: '2026-12-10', personId: 'U-A', projectId: 'P-1', itemId: 'WI-OWNER', hours: null, note: '待补工时' },
        { id: 'WL-5', date: '2026-12-10', personId: 'U-B', projectId: 'P-2', itemId: 'WI-ASSIGN', hours: 6, note: '乙工作' },
      ],
      mentionTodos: [
        { id: 'MTD-1', personId: 'U-A', projectId: 'P-1', sourceKind: 'meeting', sourceRefId: 'M-1',
          targetItemId: 'WI-OWNER', text: '@林嘉 一起确认', status: 'pending', createdAt: '2026-12-10' },
        { id: 'MTD-2', personId: 'U-A', projectId: 'P-1', sourceKind: 'activity', sourceRefId: 'A-1',
          text: '已完成事项', status: 'done', createdAt: '2026-12-09' },
      ],
    });
    store.openInspector('person', 'U-A');
    const target = browser.document.createElement('div');
    browser.document.body.append(target);
    app = vue.createApp(inspector);
    app.use(pinia);
    app.provide(vue.ssrContextKey, { modules: new Set() });
    app.mount(target);
    await vue.nextTick();

    const contents = () => target.textContent.replace(/\s+/g, ' ');
    assert.match(contents(), /林嘉.*产品经理.*产品部.*40h/);
    assert.match(contents(), /单位：测试公司.*电话：12345.*邮箱：a@example.com/);
    assert.match(contents(), /参与项目数\s*1 个项目/);
    assert.match(contents(), /本周已登记工时\s*2\.5h \(0\.31人天\).*计划\/预填 5\.0h.*累计 6\.5h/);
    assert.match(contents(), /活跃 3 \/ 共 6/);
    assert.match(contents(), /历史 @待办清单 \(待处理 1 \/ 共 2\)/);
    assert.match(contents(), /待补工时/);

    const pending = target.querySelector('.insp-todo-check');
    pending.checked = true;
    pending.dispatchEvent(new browser.Event('change', { bubbles: true }));
    await vue.nextTick();
    assert.equal(store.mentionTodos[0].status, 'done');
    assert.match(contents(), /待处理 0 \/ 共 2/);

    store.worklogs.push({ id: 'WL-6', date: '2026-12-10', personId: 'U-A', projectId: 'P-1', itemId: 'WI-OWNER', hours: 1.5, note: '实时补充' });
    store.projects[1].members.push({ personId: 'U-A', role: '协作', since: '2026-12-10' });
    store.workItems.find((item) => item.id === 'WI-OWNER').status = '已完成';
    await vue.nextTick();
    assert.match(contents(), /参与项目数\s*2 个项目/);
    assert.match(contents(), /本周已登记工时\s*4\.0h \(0\.50人天\).*累计 8\.0h/);
    assert.match(contents(), /活跃 2 \/ 共 6/);

    store.openInspector('person', 'U-B');
    await vue.nextTick();
    assert.match(contents(), /周明/);
    assert.match(contents(), /邮箱：b@example.com/);
    assert.doesNotMatch(contents(), /电话：12345/);
    assert.match(contents(), /本周已登记工时\s*6\.0h/);
    assert.match(contents(), /暂无名下历史 @待办记录/);

    store.openInspector('person', 'U-A');
    await vue.nextTick();
    [...target.querySelectorAll('.source-row')].find((row) => row.textContent.includes('项目二')).click();
    await vue.nextTick();
    assert.equal(store.inspector, null);
    assert.equal(store.tabs.find((tab) => tab.id === store.activeTabId).projectId, 'P-2');
    store.openInspector('person', 'U-A');
    await vue.nextTick();
    [...target.querySelectorAll('.source-row')].find((row) => row.textContent.includes('WI-ASSIGN')).click();
    await vue.nextTick();
    assert.equal(store.inspector?.type, 'item');
    assert.equal(store.inspector?.id, 'WI-ASSIGN');

    store.openInspector('person', 'U-T');
    await vue.nextTick();
    [...target.querySelectorAll('button')].find((button) => button.textContent.includes('加入共享人员池')).click();
    await vue.nextTick();
    assert.equal(store.people.find((entry) => entry.id === 'U-T').temporary, false);
    assert.doesNotMatch(contents(), /加入共享人员池/);
    target.querySelector('[aria-label="关闭详情面板"]').click();
    await vue.nextTick();
    assert.equal(store.inspector, null);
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
