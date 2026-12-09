const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

test('calendar empty state distinguishes fixed tasks on the selected day', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pmbook-calendar-empty-'));
  const { Window } = await import('happy-dom');
  const browser = new Window({ url: 'http://localhost/' });
  const globals = ['window', 'document', 'Document', 'ShadowRoot', 'Node', 'Element', 'HTMLElement', 'SVGElement', 'Event', 'localStorage', 'getComputedStyle'];
  const previous = new Map(globals.map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const key of globals) Object.defineProperty(globalThis, key, { configurable: true, writable: true, value: key === 'window' ? browser : browser[key] });
  let server; let app; let store;
  try {
    const { parse, compileScript, compileTemplate } = require('vue/compiler-sfc');
    const ts = require('typescript');
    const vue = await import('vue');
    const { createPinia, setActivePinia } = await import('pinia');
    const { createServer } = await import('vite');
    server = await createServer({ configFile: path.resolve('vite.config.ts'), cacheDir: path.join(dir, 'vite'), server: { middlewareMode: true }, appType: 'custom', logLevel: 'silent' });
    const load = async (file) => {
      const descriptor = parse(fs.readFileSync(path.resolve(file), 'utf8')).descriptor;
      const bindings = compileScript(descriptor, { id: file }).bindings;
      const compiled = compileTemplate({ source: descriptor.template.content, filename: file, id: file, compilerOptions: { mode: 'function', bindingMetadata: bindings } });
      assert.deepEqual(compiled.errors, []);
      const component = (await server.ssrLoadModule(`/${file}`)).default;
      component.render = new Function('Vue', ts.transpileModule(compiled.code, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText)(vue);
      return component;
    };
    for (const file of ['src/components/MentionEditor.vue', 'src/components/MentionText.vue', 'src/components/RecurringOccurrenceInput.vue', 'src/components/RecurringTaskModal.vue']) await load(file);
    const calendar = await load('src/views/CalendarView.vue');
    const { usePmBookStore } = await server.ssrLoadModule('/src/stores/pmbook.ts');
    const { createSeedWorkspace } = await server.ssrLoadModule('/src/data/seed.ts');
    const pinia = createPinia(); setActivePinia(pinia); store = usePmBookStore();
    store.$patch(createSeedWorkspace()); store.currentDate = '2028-02-25';
    store.workItems = []; store.worklogs = []; store.meetings = []; store.milestones = []; store.mentionTodos = [];
    const fixed = store.createRecurringTask({ title: '周五固定事项', projectId: 'P-001', ownerId: 'U-ME', frequency: 'weekly', startDate: '2028-02-25', showOnCalendar: false });
    const target = browser.document.createElement('div'); browser.document.body.append(target);
    app = vue.createApp(calendar); app.use(pinia); app.provide(vue.ssrContextKey, { modules: new Set() }); app.mount(target); await vue.nextTick();
    const emptyState = () => [...target.querySelectorAll('div')].find((entry) => !entry.children.length && entry.textContent.includes('可在上方直接补录'))?.textContent.replace(/\s+/g, ' ').trim();
    const panel = () => target.querySelector('[aria-label="本周固定事项"]');

    assert.match(panel().textContent, /周五固定事项/);
    assert.match(emptyState(), /2028-02-25 固定事项见上方，暂无其他排期、跟进或工时记录/);
    assert.equal([...target.querySelectorAll('.cal-span-bar')].some((entry) => entry.textContent.includes(fixed.title)), false, '关闭网格标记时仍提示固定事项');
    const liveItem = store.workItems.find((item) => item.id === fixed.id);
    liveItem.recurrence.showOnCalendar = true; await vue.nextTick();
    assert.match(emptyState(), /固定事项见上方，暂无其他排期、跟进或工时记录/);
    assert.equal([...target.querySelectorAll('.cal-span-bar')].some((entry) => entry.textContent.includes(fixed.title)), true, '开启网格标记时显示相同提示');

    const selected = target.querySelector('.cal-day-bg.selected');
    assert.ok(selected?.nextElementSibling);
    selected.nextElementSibling.click(); await vue.nextTick();
    assert.match(panel().textContent, /周五固定事项/, '同一周其他日期的固定事项仍在周面板');
    assert.match(emptyState(), /2028-02-26 暂无排期、跟进或工时记录/);
    assert.doesNotMatch(emptyState(), /固定事项见上方/);
    target.querySelector('.cal-day-bg.selected').previousElementSibling.click(); await vue.nextTick();
    assert.match(emptyState(), /固定事项见上方/);
    store.createWorkItem({ title: '已有普通排期', projectId: 'P-001', startDate: '2028-02-25', endDate: '2028-02-25', openInInspector: false });
    await vue.nextTick();
    assert.equal(emptyState(), undefined, '当天有其他记录时不显示空态');
  } finally {
    app?.unmount(); if (store) await store.flushPendingPersistence(); if (server) await server.close();
    await browser.happyDOM.close();
    for (const [key, descriptor] of previous) { if (descriptor) Object.defineProperty(globalThis, key, descriptor); else delete globalThis[key]; }
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
