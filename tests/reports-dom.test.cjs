const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

test('report editor edits legacy snapshots, sanitizes rich text, and preserves focused local edits on external refresh', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pmbook-reports-dom-'));
  const { Window } = await import('happy-dom');
  const browser = new Window({ url: 'http://localhost/' });
  const globals = ['window', 'document', 'Document', 'ShadowRoot', 'Node', 'Element', 'HTMLElement', 'HTMLSelectElement', 'SVGElement', 'Event', 'DOMParser', 'localStorage', 'getComputedStyle'];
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
    server = await createServer({ configFile: path.resolve('vite.config.ts'), cacheDir: path.join(dir, 'vite'), server: { middlewareMode: true, hmr: false, ws: false, watch: null }, appType: 'custom', logLevel: 'silent' });
    const file = '/src/views/NotesView.vue';
    const descriptor = parse(fs.readFileSync(path.resolve(`.${file}`), 'utf8')).descriptor;
    const bindings = compileScript(descriptor, { id: 'reports-dom-test' }).bindings;
    const compiled = compileTemplate({ source: descriptor.template.content, filename: file, id: 'reports-dom-test', compilerOptions: { mode: 'function', bindingMetadata: bindings } });
    assert.deepEqual(compiled.errors, []);
    const component = (await server.ssrLoadModule(file)).default;
    const code = typescript.transpileModule(compiled.code, { compilerOptions: { target: typescript.ScriptTarget.ES2022 } }).outputText;
    component.render = new Function('Vue', code)(vue);
    const { usePmBookStore } = await server.ssrLoadModule('/src/stores/pmbook.ts');
    const { createSeedWorkspace } = await server.ssrLoadModule('/src/data/seed.ts');
    const pinia = createPinia();
    setActivePinia(pinia);
    store = usePmBookStore();
    store.$patch(createSeedWorkspace());
    // This fixture isolates legacy report behavior; meeting projections have dedicated tests.
    store.meetings = [];
    store.activeTab.projectId = null;
    const original = { id: 'SNAP-OLD', kind: 'weekly', period: '历史周报', createdAt: '2025-01-01T00:00:00.000Z', summary: '摘要', totalHours: 2, totalDays: 0.25, markdown: '# 冻结原文', entries: [{ date: '2025-01-01', personId: 'U-ME', projectId: '', itemId: 'WI-001', hours: 2, note: '工作来源' }], referenceIds: { projectIds: [], personIds: ['U-ME'], itemIds: ['WI-001'] } };
    store.reportSnapshots = [original];
    const target = browser.document.createElement('div');
    browser.document.body.append(target);
    app = vue.createApp(component, { reports: true });
    app.use(pinia);
    app.provide(vue.ssrContextKey, { modules: new Set() });
    app.mount(target);
    const flush = async () => { await vue.nextTick(); await vue.nextTick(); await vue.nextTick(); };
    await flush();
    const canvas = () => target.querySelector('.note-rich-canvas');
    assert.ok(canvas());
    assert.match(canvas().textContent, /冻结原文/);
    const timestamp = new Date(original.createdAt);
    const pad = (n) => String(n).padStart(2, '0');
    const displayed = `${timestamp.getFullYear()}-${pad(timestamp.getMonth() + 1)}-${pad(timestamp.getDate())} ${pad(timestamp.getHours())}:${pad(timestamp.getMinutes())}`;
    assert.ok(target.textContent.includes(displayed));
    assert.equal(store.reportSnapshots[0].createdAt, original.createdAt, '显示格式不能改变保存的 ISO 时间');
    assert.ok(target.querySelector('select[aria-label="报告归属项目"]'));
    assert.ok(target.querySelector('[aria-label="置顶报告"]'));
    assert.doesNotMatch(canvas().dataset.placeholder, /转为需求/);
    assert.match(target.textContent, /工作来源/);
    assert.equal(target.querySelector('[aria-label="删除报告"]'), null, '旧快照不可删除');
    assert.ok(target.querySelector('details'));
    const kind = target.querySelector('select[aria-label="报告类型"]');
    kind.value = 'daily';
    kind.dispatchEvent(new browser.Event('change', { bubbles: true }));
    await flush();
    assert.equal(store.reportSnapshots[0].reportKind, 'daily');
    canvas().innerHTML = '<p>修改正文 <a href="/project/file.pdf">资料</a><script>bad()</script></p>';
    canvas().dispatchEvent(new browser.Event('input', { bubbles: true }));
    await flush();
    assert.match(store.reportSnapshots[0].reportContentHtml, /href="\/project\/file.pdf"/);
    assert.doesNotMatch(store.reportSnapshots[0].reportContentHtml, /script|bad\(\)/);
    assert.equal(store.reportSnapshots[0].markdown, '# 冻结原文');
    assert.deepEqual(store.reportSnapshots[0].referenceIds.itemIds, ['WI-001']);

    canvas().focus();
    store.updateReport('SNAP-OLD', { contentHtml: '<p>外部正文</p>' });
    await flush();
    assert.match(target.textContent, /已被外部修改/);
    canvas().innerHTML = '<p>我的未保存编辑</p>';
    canvas().dispatchEvent(new browser.Event('input', { bubbles: true }));
    await flush();
    assert.equal(store.reportSnapshots.find((r) => r.id === 'SNAP-OLD').reportContentHtml, '<p>外部正文</p>');
    const localCopy = store.reportSnapshots.find((r) => r.reportTitle?.includes('本地编辑冲突副本'));
    assert.ok(localCopy);
    assert.equal(localCopy.reportContentHtml, '<p>我的未保存编辑</p>');
    assert.equal(localCopy.markdown, '# 冻结原文');
    assert.equal(target.querySelectorAll('.note-list-item').length, 2);

    const summaryOnly = { id: 'SNAP-SUMMARY', kind: 'monthly', period: '仅摘要旧报告', createdAt: '2024-01-01', summary: '需要保留的历史摘要', totalHours: 0, totalDays: 0 };
    store.reportSnapshots.push(summaryOnly);
    await flush();
    const summaryRow = [...target.querySelectorAll('.note-list-item')].find((element) => element.textContent.includes('仅摘要旧报告'));
    assert.ok(summaryRow);
    summaryRow.click();
    await flush();
    assert.match(canvas().textContent, /需要保留的历史摘要/);
    canvas().innerHTML = '<p>修改后的正文</p>';
    canvas().dispatchEvent(new browser.Event('input', { bubbles: true }));
    await flush();
    assert.match(target.querySelector('details').textContent, /需要保留的历史摘要/);
    assert.equal(store.reportSnapshots.find((entry) => entry.id === 'SNAP-SUMMARY').summary, '需要保留的历史摘要');
    canvas().innerHTML = '<p>请 <span class="pm-mention" data-person-id="U-01">@旧名(U-01)</span> 核对</p>';
    canvas().dispatchEvent(new browser.Event('input', { bubbles: true }));
    await flush();
    store.updatePerson('U-01', { name: '李薇新名' });
    await flush();
    assert.match(canvas().textContent, /@李薇新名/);
    assert.doesNotMatch(canvas().textContent, /U-01/);
    assert.equal(canvas().querySelector('.pm-mention').dataset.personId, 'U-01');

    app.unmount();
    store.meetings = [
      { id: 'MTG-001', title: '项目周期例会', date: '2025-01-01 09:00', recurrence: { frequency: 'weekly', exceptions: { '2025-01-08': '2025-01-10' } } },
      { id: 'MTG-002', title: '单次会议', date: '2025-02-09 09:00' },
    ];
    store.worklogs = [
      { id: 'WL-MEETING-1', date: store.currentDate, personId: 'U-ME', projectId: '', itemId: '', meetingId: 'MTG-001', meetingTitle: '早期名称', meetingOccurrenceDate: '2025-01-01', hours: 2, note: '会议实际 @旧名(U-01)', entryType: 'actual' },
      { id: 'WL-MEETING-2', date: store.currentDate, personId: 'U-ME', projectId: '', itemId: '', meetingId: 'MTG-001', meetingTitle: '早期名称', meetingOccurrenceDate: '2025-01-08', hours: 4, note: '会议计划', entryType: 'planned' },
      { id: 'WL-MEETING-3', date: store.currentDate, personId: 'U-ME', projectId: '', itemId: '', meetingId: 'MTG-002', hours: null, note: '单次待补', entryType: 'actual' },
    ];
    const statsFile = '/src/components/ReportStatistics.vue';
    const statsDescriptor = parse(fs.readFileSync(path.resolve(`.${statsFile}`), 'utf8')).descriptor;
    const statsBindings = compileScript(statsDescriptor, { id: 'report-stats-dom-test' }).bindings;
    const statsCompiled = compileTemplate({ source: statsDescriptor.template.content, filename: statsFile, id: 'report-stats-dom-test', compilerOptions: { mode: 'function', bindingMetadata: statsBindings } });
    assert.deepEqual(statsCompiled.errors, []);
    const stats = (await server.ssrLoadModule(statsFile)).default;
    const statsCode = typescript.transpileModule(statsCompiled.code, { compilerOptions: { target: typescript.ScriptTarget.ES2022 } }).outputText;
    stats.render = new Function('Vue', statsCode)(vue);
    let createdId = '';
    app = vue.createApp(stats, { onCreated: (id) => { createdId = id; } });
    app.use(pinia);
    app.provide(vue.ssrContextKey, { modules: new Set() });
    app.mount(target);
    await flush();
    assert.match(target.textContent, /实际已投入 \*\*2\.0h\*\*/);
    assert.match(target.textContent, /计划\/预填 4\.0h/);
    assert.match(target.textContent, /会议·项目周期例会·MTG-001·场次 2025-01-01/);
    assert.match(target.textContent, /会议·项目周期例会·MTG-001·场次 2025-01-10（原场次 2025-01-08）/);
    let csvBlob;
    const previousCreate = URL.createObjectURL;
    const previousRevoke = URL.revokeObjectURL;
    const previousClick = browser.HTMLAnchorElement.prototype.click;
    try {
      URL.createObjectURL = (blob) => { csvBlob = blob; return 'blob:report-test'; };
      URL.revokeObjectURL = () => {};
      browser.HTMLAnchorElement.prototype.click = () => {};
      const exportCsv = [...target.querySelectorAll('button')].find((button) => button.textContent.includes('导出 Excel CSV'));
      assert.ok(exportCsv);
      exportCsv.click();
      assert.ok(csvBlob);
      const csv = await csvBlob.text();
      assert.match(csv, /场次 2025-01-10/);
      assert.match(csv, /@李薇新名/);
      assert.doesNotMatch(csv, /U-01/);
      assert.match(csv, /原场次键/);
      assert.match(csv, /2025-01-08/);
    } finally {
      URL.createObjectURL = previousCreate;
      URL.revokeObjectURL = previousRevoke;
      browser.HTMLAnchorElement.prototype.click = previousClick;
    }
    const saveStats = [...target.querySelectorAll('button')].find((button) => button.textContent.includes('保存为可编辑报告'));
    assert.ok(saveStats);
    saveStats.click();
    await flush();
    const saved = store.reportSnapshots.find((report) => report.id === createdId);
    assert.ok(saved);
    assert.equal(saved.totalHours, 2);
    assert.equal(saved.entries.find((entry) => entry.worklogId === 'WL-MEETING-1').meetingOccurrenceDate, '2025-01-01');
    assert.equal(saved.entries.find((entry) => entry.worklogId === 'WL-MEETING-2').meetingOccurrenceDate, '2025-01-08');
    assert.equal(saved.entries.find((entry) => entry.worklogId === 'WL-MEETING-2').meetingActualDate, '2025-01-10');
    assert.equal(saved.entries.find((entry) => entry.worklogId === 'WL-MEETING-2').meetingId, 'MTG-001');
    assert.equal(saved.entries.find((entry) => entry.worklogId === 'WL-MEETING-2').meetingTitle, '项目周期例会');
    assert.equal(saved.entries.find((entry) => entry.worklogId === 'WL-MEETING-2').entryType, 'planned');
    store.deleteMeeting('MTG-002');
    assert.equal(store.meetings.some((meeting) => meeting.id === 'MTG-002'), false);
    store.deleteMeeting('MTG-001');
    assert.equal(store.meetings[0].cancelledSeries, true);
    store.meetings = []; // A restored/imported report must also work without its former meeting objects.
    app.unmount();
    app = vue.createApp(component, { reports: true, selectedReportId: createdId });
    app.use(pinia);
    app.provide(vue.ssrContextKey, { modules: new Set() });
    app.mount(target);
    await flush();
    assert.match(target.textContent, /项目周期例会/);
    assert.match(target.textContent, /场次 2025-01-01/);
    assert.match(target.textContent, /场次 2025-01-10（原场次 2025-01-08）/);
    assert.match(target.textContent, /单次会议/);
    assert.match(target.textContent, /场次 2025-02-09/);
    store.reportSnapshots.push({ id: 'SNAP-LEGACY-MEETING', kind: 'weekly', period: '旧会议快照', createdAt: '2023-01-01', summary: '旧明细', totalHours: 1, totalDays: 0.125, entries: [{ date: '2023-01-01', personId: 'U-ME', projectId: '', itemId: '', meetingTitle: '旧会议', meetingOccurrenceDate: '2023-01-05', hours: 1, note: '旧来源' }] });
    await flush();
    const oldMeeting = [...target.querySelectorAll('.note-list-item')].find((element) => element.textContent.includes('旧会议快照'));
    assert.ok(oldMeeting);
    oldMeeting.click();
    await flush();
    assert.match(target.querySelector('details').textContent, /原场次 2023-01-05/);
  } finally {
    try { app?.unmount(); } catch { /* preserve an earlier mount error */ }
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
