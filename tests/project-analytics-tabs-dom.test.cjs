const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

test('ProjectAnalyticsView renders 3 dimension tabs, computes budget burn/scope creep (excluding planned), and delivery completion/aging/contract stats', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pmbook-analytics-tabs-'));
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
    'HTMLSelectElement',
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

    // Stub PmChart so Highcharts does not require real browser layout metrics in Happy-DOM
    const chartComp = (await server.ssrLoadModule('/src/components/charts/PmChart.vue')).default;
    chartComp.render = (ctx) =>
      vue.h('div', { class: 'chart-fixture', 'data-empty': String(Boolean(ctx.$props.isEmpty)) });

    await loadComponent('src/features/analytics/AnalyticsBudgetTab.vue');
    await loadComponent('src/features/analytics/AnalyticsDeliveryTab.vue');
    const analyticsView = await loadComponent('src/views/ProjectAnalyticsView.vue');
    const { usePmBookStore } = await server.ssrLoadModule('/src/stores/pmbook.ts');
    const { createEmptyWorkspace } = await server.ssrLoadModule('/src/data/seed.ts');

    const pinia = createPinia();
    setActivePinia(pinia);
    store = usePmBookStore();
    const empty = createEmptyWorkspace();
    store.$patch({
      ...empty,
      hoursPerDay: 8,
      people: [
        { id: 'U-ME', name: '张经理', short: '张', title: 'PM', dept: '交付部', capacityHours: 40, tags: [] },
        { id: 'U-DEV', name: '李开发', short: '李', title: 'Dev', dept: '研发部', capacityHours: 40, tags: [] },
      ],
      projects: [
        {
          id: 'P-A',
          code: 'PA',
          name: 'Alpha 重点交付项目',
          client: '甲方A',
          myRole: 'PM',
          phase: '交付期',
          progress: 60,
          health: '关注',
          pinned: true,
          color: '#0F766E',
          rootPath: '',
          budgetDays: 10,
          usedDays: 0,
          nextMilestone: '',
          members: [],
        },
        {
          id: 'P-B',
          code: 'PB',
          name: 'Beta 采购集成项目',
          client: '甲方B',
          myRole: 'PM',
          phase: '验收期',
          progress: 90,
          health: '正常',
          pinned: false,
          color: '#4338CA',
          rootPath: '',
          budgetDays: 20,
          usedDays: 0,
          nextMilestone: '',
          members: [],
        },
      ],
      contracts: [
        {
          id: 'CT-A',
          projectId: 'P-A',
          direction: 'receivable',
          code: 'HT-A-001',
          version: 'V1.0',
          name: 'Alpha 研发交付主合同',
          vendor: '甲方A',
          totalAmount: 100000,
          paidAmount: 40000,
          signDate: '2026-01-10',
          modules: [
            { id: 'MOD-A-1', contractId: 'CT-A', parentId: null, code: '01', name: '核心交付模块', scope: 'in', sortOrder: 1 },
            { id: 'MOD-A-2', contractId: 'CT-A', parentId: null, code: '02', name: '合同外增值模块', scope: 'out', sortOrder: 2 },
          ],
          clauses: [],
          installments: [
            {
              id: 'INS-A-1',
              name: '首付款',
              amount: 40000,
              status: '已到账',
              conditions: [],
              applyMaterials: [],
              payments: [{ date: '2026-01-20', amount: 40000, channel: '银行转账', note: '' }],
              receipts: [],
            },
            {
              id: 'INS-A-2',
              name: '初验款',
              amount: 30000,
              status: '准备申请中',
              conditions: [],
              applyMaterials: [],
              payments: [],
              receipts: [],
            },
            {
              id: 'INS-A-3',
              name: '尾款',
              amount: 30000,
              status: '未触发',
              conditions: [],
              applyMaterials: [],
              payments: [],
              receipts: [],
            },
          ],
        },
        {
          id: 'CT-B',
          projectId: 'P-B',
          direction: 'payable',
          code: 'HT-B-002',
          version: 'V1.0',
          name: 'Beta 第三方采购付款合同',
          vendor: '供应商B',
          totalAmount: 50000,
          paidAmount: 50000,
          signDate: '2026-02-01',
          modules: [
            { id: 'MOD-B-1', contractId: 'CT-B', parentId: null, code: '01', name: '外采组件', scope: 'in', sortOrder: 1 },
          ],
          clauses: [],
          installments: [
            {
              id: 'INS-B-1',
              name: '全款',
              amount: 50000,
              status: '已结清',
              conditions: [],
              applyMaterials: [],
              payments: [{ date: '2026-03-01', amount: 50000, channel: '银行转账', note: '' }],
              receipts: [],
            },
          ],
        },
      ],
      workItems: [
        {
          id: 'WI-A-1',
          projectId: 'P-A',
          relatedProjectIds: [],
          type: '需求',
          title: '核心接口已完成',
          status: '已完成',
          priority: '高',
          ownerId: 'U-ME',
          raisedAt: '2026-05-01',
          raisedPrecision: 'day',
          plannedAt: '',
          lastMovedAt: '2026-06-19',
          completedAt: '2026-06-19',
          nextFollowUpAt: '',
          contractId: 'CT-A',
          contractModuleId: 'MOD-A-1',
          contractScope: 'in',
          contractRef: null,
          summary: '',
          sources: [],
          actions: [],
          activities: [],
          fileIds: [],
        },
        {
          id: 'WI-A-2',
          projectId: 'P-A',
          relatedProjectIds: [],
          type: '需求',
          title: '合同外定制报表开发',
          status: '进行中',
          priority: '高',
          ownerId: 'U-DEV',
          raisedAt: '2026-05-10',
          raisedPrecision: 'day',
          dueDate: '2026-06-10',
          plannedAt: '',
          lastMovedAt: '2026-06-18',
          nextFollowUpAt: '',
          contractId: 'CT-A',
          contractModuleId: 'MOD-A-2',
          contractScope: 'out',
          contractRef: null,
          summary: '',
          sources: [],
          actions: [],
          activities: [],
          fileIds: [],
        },
        {
          id: 'WI-A-3',
          projectId: 'P-A',
          relatedProjectIds: [],
          type: '任务',
          title: '待客户确认联调环境',
          status: '待反馈',
          priority: '中',
          ownerId: 'U-ME',
          raisedAt: '2026-05-15',
          raisedPrecision: 'day',
          dueDate: '2026-06-30',
          plannedAt: '',
          lastMovedAt: '2026-06-14',
          nextFollowUpAt: '',
          contractId: 'CT-A',
          contractModuleId: 'MOD-A-1',
          contractScope: 'in',
          contractRef: null,
          summary: '',
          sources: [],
          actions: [],
          activities: [],
          fileIds: [],
        },
        {
          id: 'WI-A-4',
          projectId: 'P-A',
          relatedProjectIds: [],
          type: '任务',
          title: '权限矩阵联调（轻度停滞）',
          status: '进行中',
          priority: '中',
          ownerId: 'U-DEV',
          raisedAt: '2026-05-20',
          raisedPrecision: 'day',
          plannedAt: '',
          lastMovedAt: '2026-06-10',
          nextFollowUpAt: '',
          contractId: 'CT-A',
          contractModuleId: 'MOD-A-1',
          contractScope: 'in',
          contractRef: null,
          summary: '',
          sources: [],
          actions: [],
          activities: [],
          fileIds: [],
        },
        {
          id: 'WI-A-5',
          projectId: 'P-A',
          relatedProjectIds: [],
          type: '任务',
          title: '遗留数据迁移阻塞项',
          status: '已阻塞',
          priority: '高',
          ownerId: 'U-ME',
          raisedAt: '2026-05-01',
          raisedPrecision: 'day',
          plannedAt: '',
          lastMovedAt: '2026-06-01',
          nextFollowUpAt: '',
          contractId: 'CT-A',
          contractModuleId: 'MOD-A-1',
          contractScope: 'in',
          contractRef: null,
          summary: '',
          sources: [],
          actions: [],
          activities: [],
          fileIds: [],
        },
        {
          id: 'WI-A-TERM',
          projectId: 'P-A',
          relatedProjectIds: [],
          type: '任务',
          title: '已取消需求（已终止应剔除）',
          status: '已终止',
          priority: '低',
          ownerId: 'U-ME',
          raisedAt: '2026-05-01',
          raisedPrecision: 'day',
          plannedAt: '',
          lastMovedAt: '2026-05-05',
          nextFollowUpAt: '',
          contractId: 'CT-A',
          contractModuleId: 'MOD-A-1',
          contractScope: 'in',
          contractRef: null,
          summary: '',
          sources: [],
          actions: [],
          activities: [],
          fileIds: [],
        },
        {
          id: 'WI-A-REC',
          projectId: 'P-A',
          relatedProjectIds: [],
          type: '任务',
          title: '每周例会巡检（周期模板应剔除）',
          status: '未开始',
          priority: '低',
          ownerId: 'U-ME',
          recurrence: { frequency: 'weekly', startDate: '2026-06-01' },
          raisedAt: '2026-06-01',
          raisedPrecision: 'day',
          plannedAt: '',
          lastMovedAt: '2026-06-01',
          nextFollowUpAt: '',
          contractId: 'CT-A',
          contractModuleId: 'MOD-A-1',
          contractScope: 'in',
          contractRef: null,
          summary: '',
          sources: [],
          actions: [],
          activities: [],
          fileIds: [],
        },
        {
          id: 'WI-B-1',
          projectId: 'P-B',
          relatedProjectIds: [],
          type: '需求',
          title: '组件交付验收完成',
          status: '已完成',
          priority: '中',
          ownerId: 'U-DEV',
          raisedAt: '2026-04-01',
          raisedPrecision: 'day',
          plannedAt: '',
          lastMovedAt: '2026-06-19',
          completedAt: '2026-06-19',
          nextFollowUpAt: '',
          contractId: 'CT-B',
          contractModuleId: 'MOD-B-1',
          contractScope: 'in',
          contractRef: null,
          summary: '',
          sources: [],
          actions: [],
          activities: [],
          fileIds: [],
        },
      ],
      worklogs: [
        { id: 'WL-A-1', date: '2026-05-15', personId: 'U-ME', projectId: 'P-A', itemId: 'WI-A-1', hours: 48, entryType: 'actual', note: '核心模块实际研发' },
        { id: 'WL-A-2', date: '2026-06-18', personId: 'U-DEV', projectId: 'P-A', itemId: 'WI-A-2', hours: 40, entryType: 'actual', note: '合同外定制报表实际投入' },
        { id: 'WL-A-PLAN', date: '2026-06-22', personId: 'U-ME', projectId: 'P-A', itemId: 'WI-A-1', hours: 24, entryType: 'planned', note: '未来计划工时，应排除' },
        { id: 'WL-A-PREFILL', date: '2026-06-23', personId: 'U-DEV', projectId: 'P-A', itemId: 'WI-A-2', hours: 16, entryType: 'prefill', note: '预填工时，应排除' },
        { id: 'WL-B-1', date: '2026-06-15', personId: 'U-DEV', projectId: 'P-B', itemId: 'WI-B-1', hours: 16, entryType: 'actual', note: 'Beta 合同内验收' },
        { id: 'WL-B-2', date: '2026-06-16', personId: 'U-ME', projectId: 'P-B', itemId: '', attributionMode: 'unassigned', contractScope: 'out', hours: 8, entryType: 'actual', note: 'Beta 未关联模块合同外支撑' },
      ],
    });
    store.currentDate = '2026-06-20';
    store.activeTab.projectId = null;

    const target = browser.document.createElement('div');
    browser.document.body.append(target);
    app = vue.createApp(analyticsView);
    app.use(pinia);
    app.provide(vue.ssrContextKey, { modules: new Set() });
    app.mount(target);

    const flush = async () => {
      await vue.nextTick();
      await vue.nextTick();
      await vue.nextTick();
    };
    await flush();

    // 1) Verify tablist renders all 3 tabs and Tab 1 is active by default
    const tabs = () => [...target.querySelectorAll('[role="tab"]')];
    assert.deepEqual(
      tabs().map((t) => t.textContent.trim()),
      ['工时与模块投入', '预算燃尽与范围蔓延', '交付闭环与卡点健康']
    );
    assert.equal(tabs()[0].getAttribute('aria-selected'), 'true');
    assert.ok(target.querySelector('#analytics-panel-workload'), 'Tab 1 panel should be active by default');
    assert.equal(target.querySelector('#analytics-panel-budget'), null);
    assert.equal(target.querySelector('#analytics-panel-delivery'), null);
    // Tab 1 preserves existing metrics & charts
    assert.match(target.textContent, /工时投入面积图/);
    assert.match(target.textContent, /按合同与多级功能模块统计/);

    // 2) Switch to Tab 2: 预算燃尽与范围蔓延
    tabs()[1].click();
    await flush();
    assert.equal(tabs()[1].getAttribute('aria-selected'), 'true');
    const budgetPanel = target.querySelector('#analytics-panel-budget');
    assert.ok(budgetPanel, 'Tab 2 panel should render');
    assert.equal(target.querySelector('#analytics-panel-workload'), null);

    // Check KPI numbers:
    // Total budget = 10 + 20 = 30 人天
    // Actual worklogs = 48 + 40 + 16 + 8 = 112h = 14.00 人天 (planned 24h + prefill 16h excluded!)
    // In-contract = 48 + 16 = 64h = 8.00 人天 (57.1%)
    // Out-of-contract = 40 + 8 = 48h = 6.00 人天 (42.9%)
    const budgetText = budgetPanel.textContent;
    assert.match(budgetText, /总预算人天[\s\S]*30\s*人天/);
    assert.match(budgetText, /累计实际投入[\s\S]*14\.00\s*人天/);
    assert.match(budgetText, /112\.0h/);
    assert.match(budgetText, /合同内交付投入[\s\S]*8\.00\s*人天/);
    assert.match(budgetText, /57\.1%/);
    assert.match(budgetText, /合同外范围蔓延[\s\S]*6\.00\s*人天/);
    assert.match(budgetText, /42\.9%/);
    assert.match(budgetText, /范围蔓延偏高/);

    // Verify Alpha project row flags overrun (11.00d > 10d -> 超支 1.00 人天, 已超预算, 合同外占比偏高)
    const alphaRow = [...budgetPanel.querySelectorAll('tbody tr')].find((tr) =>
      tr.textContent.includes('Alpha 重点交付项目')
    );
    assert.ok(alphaRow);
    assert.match(alphaRow.textContent, /超支\s*1\.00\s*人天/);
    assert.match(alphaRow.textContent, /110\.0%/);
    assert.match(alphaRow.textContent, /已超预算/);
    assert.match(alphaRow.textContent, /合同外占比偏高/);

    // Verify Out-of-Contract Top Consumers ranking lists WI-A-2 (40.0h / 5.00 d)
    assert.match(budgetText, /WI-A-2/);
    assert.match(budgetText, /合同外定制报表开发/);
    assert.match(budgetText, /40\.0h/);
    assert.match(budgetText, /5\.00\s*d/);

    // Filter Project Scope to P-A and verify deep per-contract & per-module burn breakdown renders
    const scopeSelect = target.querySelector('select[aria-label="筛选分析项目范围"]');
    assert.ok(scopeSelect);
    scopeSelect.value = 'P-A';
    scopeSelect.dispatchEvent(new browser.Event('change', { bubbles: true }));
    await flush();
    assert.match(budgetPanel.textContent, /单项目合同与功能模块燃尽拆解/);
    assert.match(budgetPanel.textContent, /Alpha 研发交付主合同/);
    assert.match(budgetPanel.textContent, /核心交付模块/);
    assert.match(budgetPanel.textContent, /6\.00\s*d/);
    assert.match(budgetPanel.textContent, /合同外增值模块/);
    assert.match(budgetPanel.textContent, /5\.00\s*d/);

    // Reset Project Scope back to ALL
    scopeSelect.value = '';
    scopeSelect.dispatchEvent(new browser.Event('change', { bubbles: true }));
    await flush();

    // 3) Switch to Tab 3: 交付闭环与卡点健康
    tabs()[2].click();
    await flush();
    assert.equal(tabs()[2].getAttribute('aria-selected'), 'true');
    const deliveryPanel = target.querySelector('#analytics-panel-delivery');
    assert.ok(deliveryPanel);

    const deliveryText = deliveryPanel.textContent;
    // Completion rate: 2 done (WI-A-1, WI-B-1) / 6 effective items (5 in P-A + 1 in P-B; excludes WI-A-TERM & WI-A-REC) = 33.3%
    assert.match(deliveryText, /事项总体完成率[\s\S]*2\s*\/\s*6[\s\S]*33\.3%/);
    assert.match(deliveryText, /已剔除终止\s*1\s*项\s*·\s*周期模板\s*1\s*项/);
    // Overdue: 1 (WI-A-2)
    assert.match(deliveryText, /已超期未闭环[\s\S]*1/);
    // Stalled >7d (2: WI-A-4 10d, WI-A-5 19d) + waiting feedback (1: WI-A-3) = 3
    assert.match(deliveryText, /停滞\s*>7天\s*2\s*项\s*·\s*待反馈\s*1\s*项/);
    // Contract fulfillment rate: Receivable 40.0% / Payable 100.0%
    assert.match(deliveryText, /收\s*40\.0%\s*\/\s*付\s*100\.0%/);

    // Module matrix: MOD-A-1 has 4 effective items (1 done -> 25.0%), 48h (6.00人天) -> flagged 高投入低完成
    const modA1Row = [...deliveryPanel.querySelectorAll('tbody tr')].find((tr) =>
      tr.textContent.includes('核心交付模块')
    );
    assert.ok(modA1Row);
    assert.match(modA1Row.textContent, /4\s*项/);
    assert.match(modA1Row.textContent, /25\.0%/);
    assert.match(modA1Row.textContent, /6\.00\s*人天/);
    assert.match(modA1Row.textContent, /高投入低完成/);

    // Aging buckets across 4 active non-recurring items: 1 each (25.0%)
    assert.match(deliveryText, /活跃推进 \(0–3 天\)[\s\S]*1\s*项[\s\S]*\(25\.0%\)/);
    assert.match(deliveryText, /常规跟进 \(4–7 天\)[\s\S]*1\s*项[\s\S]*\(25\.0%\)/);
    assert.match(deliveryText, /轻度停滞 \(8–14 天\)[\s\S]*1\s*项[\s\S]*\(25\.0%\)/);
    assert.match(deliveryText, /严重停滞 \(>14 天\)[\s\S]*1\s*项[\s\S]*\(25\.0%\)/);

    // Contract batch fulfillment summary
    assert.match(deliveryText, /合同款项批次履约概览/);
    assert.match(deliveryText, /收款合同[\s\S]*Alpha 研发交付主合同[\s\S]*¥100,000[\s\S]*¥40,000[\s\S]*¥60,000[\s\S]*40\.0%/);
    assert.match(deliveryText, /已结清\s*1[\s\S]*准备申请中\s*1[\s\S]*未触发\s*1/);
    assert.match(deliveryText, /付款合同[\s\S]*Beta 第三方采购付款合同[\s\S]*100\.0%/);

    // Keyboard navigation on tabs (ArrowRight wraps from Tab 3 back to Tab 1)
    tabs()[2].dispatchEvent(new browser.KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }));
    await flush();
    assert.equal(tabs()[0].getAttribute('aria-selected'), 'true');
    assert.ok(target.querySelector('#analytics-panel-workload'));
  } finally {
    try {
      app?.unmount();
    } catch {
      /* ignore unmount cleanup error */
    }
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
