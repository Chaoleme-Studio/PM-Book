const { test } = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { openDatabase, readWorkspaceFromDb, writeWorkspaceToDb } = require('../build/dist-electron/db.js');

const cliScript = path.resolve(__dirname, '..', 'scripts', 'pmbook-cli.mjs');

function withWorkspace(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pmbook-stale-'));
  const dbPath = path.join(dir, 'pmbook.db');
  const run = (...args) => JSON.parse(execFileSync('node', [cliScript, ...args, '--data', dbPath, '--json'], { encoding: 'utf8' }));
  const read = () => {
    const db = openDatabase(dbPath);
    try { return readWorkspaceFromDb(db); } finally { db.close(); }
  };
  const change = (fn) => {
    const db = openDatabase(dbPath);
    try {
      const ws = readWorkspaceFromDb(db);
      fn(ws);
      writeWorkspaceToDb(db, ws);
    } finally { db.close(); }
  };
  const insertHistorical = (worklog) => {
    const db = openDatabase(dbPath);
    try {
      db.exec('BEGIN IMMEDIATE');
      try { require('../packages/sqlite/src/worklogs.cjs').upsertWorklog(db, worklog, 10000); db.exec('COMMIT'); }
      catch (error) { db.exec('ROLLBACK'); throw error; }
    } finally { db.close(); }
  };
  try { fn({ run, read, change, insertHistorical }); } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

test('CLI stale uses actual last movement, excludes unknown and completed items even at threshold zero', () => {
  withWorkspace(({ run, change }) => {
    const project = run('projects', 'create', '--name', '隔离项目').project;
    const unknown = run('items', 'create', '--project', project.id, '--title', '无推进记录').item;
    const old = run('items', 'create', '--project', project.id, '--title', '已知长期停滞').item;
    const completed = run('items', 'create', '--project', project.id, '--title', '已完成').item;
    change((ws) => {
      for (const item of ws.workItems) {
        item.raisedAt = '2000-01-01';
        item.raisedPrecision = 'day';
        item.lastMovedAt = item.id === unknown.id ? '' : '2000-01-01';
      }
      ws.workItems.find((i) => i.id === completed.id).status = '已完成';
    });
    const idsAt14 = run('items', 'stale', '--days', '14').map((i) => i.id);
    assert.deepEqual(idsAt14, [old.id]);
    const rowsAt0 = run('items', 'stale', '--days', '0');
    assert.deepEqual(rowsAt0.map((i) => i.id), [old.id]);
    assert.equal(typeof rowsAt0[0].staleDays, 'number');
  });
});

test('CLI preserves explicit opt-out across target changes, while legacy unbound and synced worklogs bind', () => {
  withWorkspace(({ run, read, change, insertHistorical }) => {
    const project = run('projects', 'create', '--name', '隔离项目').project;
    const a = run('items', 'create', '--project', project.id, '--title', '事项 A').item;
    const b = run('items', 'create', '--project', project.id, '--title', '事项 B').item;
    const meeting = run('meetings', 'create', '--project', project.id, '--title', '中间关联会议').meeting;
    change((ws) => {
      ws.worklogs.push({ id: 'WL-900', date: '2025-01-02', projectId: project.id, itemId: a.id, personId: 'U-ME', hours: 3, note: '明确不生成推进', syncToItemProgress: false });
    });
    run('worklogs', 'update', '--id', 'WL-900', '--meeting', meeting.id);
    assert.equal(read().worklogs.find((w) => w.id === 'WL-900').syncToItemProgress, false);
    run('worklogs', 'update', '--id', 'WL-900', '--item', b.id);
    assert.equal(read().workItems.find((i) => i.id === b.id).activities.some((x) => x.worklogId === 'WL-900'), false);

    const unbound = { id: 'WL-901', date: '2025-01-03', projectId: project.id, itemId: '', personId: 'U-ME', hours: null, note: '历史未关联但允许同步' };
    insertHistorical(unbound);
    run('worklogs', 'update', '--id', unbound.id, '--item', b.id);
    assert.equal(read().workItems.find((i) => i.id === b.id).activities.filter((x) => x.worklogId === unbound.id).length, 1);

    const synced = run('worklogs', 'add', '--project', project.id, '--item', a.id, '--date', '2025-01-04', '--note', '已同步').worklog;
    run('worklogs', 'update', '--id', synced.id, '--meeting', meeting.id);
    run('worklogs', 'update', '--id', synced.id, '--item', b.id);
    const ws = read();
    assert.equal(ws.workItems.find((i) => i.id === a.id).activities.some((x) => x.worklogId === synced.id), false);
    assert.equal(ws.workItems.find((i) => i.id === b.id).activities.filter((x) => x.worklogId === synced.id).length, 1);
  });
});

test('future and planned worklogs never mask staleness, while cross-day advances effective progress for actual worklogs', async () => {
  const { getEffectiveLastMovedAt, getEffectiveStaleDays } = await import('../packages/core/src/itemActivity.ts');

  withWorkspace(({ run, read, change }) => {
    const project = run('projects', 'create', '--name', '未来工时测试').project;
    const item = run('items', 'create', '--project', project.id, '--title', '长期停滞事项').item;
    change((ws) => {
      const target = ws.workItems.find((w) => w.id === item.id);
      target.raisedAt = '2026-09-01';
      target.lastMovedAt = '2026-10-01';
      target.activities = [{ id: 'ACT-0', date: '2026-10-01', actor: '我自己', kind: 'created', text: '创建' }];
    });

    // Log a future planned worklog in 2099 -> must NOT hide item from CLI stale list!
    run('worklogs', 'add', '--project', project.id, '--item', item.id, '--date', '2099-05-10', '--hours', '2', '--entry-type', 'planned', '--note', '远期计划');
    assert.equal(read().workItems.find((w) => w.id === item.id).lastMovedAt, '2026-10-01');
    assert.ok(run('items', 'stale', '--days', '14').some((w) => w.id === item.id), 'future planned worklog must not mask staleness');

    // Log a future untagged (scheduled) worklog -> still stale today, but automatically effective once asOfDate reaches that date
    run('worklogs', 'add', '--project', project.id, '--item', item.id, '--date', '2099-03-15', '--hours', '1.5', '--note', '排期执行');
    const ws = read();
    const savedItem = ws.workItems.find((w) => w.id === item.id);
    const wlMap = new Map(ws.worklogs.map((w) => [w.id, w]));

    assert.equal(getEffectiveLastMovedAt(savedItem, '2026-12-06', wlMap), '2026-10-01');
    assert.equal(getEffectiveStaleDays(savedItem, '2026-12-06', wlMap), 66);

    // Cross-day onto 2099-03-15: scheduled non-planned worklog automatically becomes effective progress
    assert.equal(getEffectiveLastMovedAt(savedItem, '2099-03-15', wlMap), '2099-03-15');
    assert.equal(getEffectiveStaleDays(savedItem, '2099-03-15', wlMap), 0);

    // Cross-day onto 2099-05-10: planned worklog STILL does not count as actual progress!
    assert.equal(getEffectiveLastMovedAt(savedItem, '2099-05-10', wlMap), '2099-03-15');
  });
});

test('frozen report snapshots preserve frozen project/person names and remap structured referenceIds on collision', async () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pmbook-linkage-'));
  const root = path.resolve(__dirname, '..');
  const { createServer } = await import('vite');
  const { saveWorkspaceSafe } = require('../build/dist-electron/db.js');
  const server = await createServer({
    root,
    configFile: false,
    cacheDir: path.join(tempDir, 'vite-cache'),
    server: { middlewareMode: true },
    resolve: { alias: { '@': path.join(root, 'src'), '@core': path.join(root, 'packages/core/src') } },
    logLevel: 'silent',
  });
  const saved = new Map();
  try {
    const { createPinia, setActivePinia } = await server.ssrLoadModule('pinia');
    const { usePmBookStore } = await server.ssrLoadModule('/src/stores/pmbook.ts');
    global.window = {};
    global.document = { documentElement: { setAttribute() {} } };
    global.localStorage = {
      getItem: (key) => saved.get(key) ?? null,
      setItem: (key, value) => saved.set(key, value),
      removeItem: (key) => saved.delete(key),
    };
    setActivePinia(createPinia());
    const store = usePmBookStore();
    await store.hydrate(true);

    // 1. Project rename syncs open tabs
    store.openInNewTab('items', 'P-001');
    store.updateProject('P-001', { name: '智慧城市二期改名版' });
    assert.ok(store.tabs.some((t) => t.projectId === 'P-001' && t.label.startsWith('智慧城市二期改名版 · ')));

    // 2. Contract clause bidirectional link + canonical exact match
    assert.equal(store.addContractClause('CT-001', { no: '第9.1条', title: '新增验收条款' }), true);
    assert.equal(store.addContractClause('CT-001', { no: '第9.1条', title: '重复编号应拒绝' }), false);
    const ct = store.contracts.find((c) => c.id === 'CT-001');
    const newClauseIdx = ct.clauses.findIndex((c) => c.no === '第9.1条');
    store.toggleContractClauseItem('CT-001', newClauseIdx, 'WI-002');
    assert.equal(store.workItems.find((w) => w.id === 'WI-002').contractRef?.clause, '第9.1条');
    store.setWorkItemContractRef('WI-002', null);
    assert.equal(ct.clauses[newClauseIdx].linkedItemIds.includes('WI-002'), false);

    // 3. Source linking & editing + openMeeting jump
    const srcCountBefore = store.workItems.find((w) => w.id === 'WI-002').sources.length;
    store.addWorkItemSource('WI-002', { type: '会议原文', refId: 'MTG-001', label: '专题会', quote: '原话摘录' });
    store.updateWorkItemSource('WI-002', srcCountBefore, { type: '会议原文', refId: 'MTG-001', label: '专题会(修订)', quote: '更新摘录' });
    assert.equal(store.workItems.find((w) => w.id === 'WI-002').sources[srcCountBefore].refId, 'MTG-001');
    assert.equal(store.openMeeting('MTG-001'), true);
    assert.equal(store.selectedMeetingId, 'MTG-001');

    // 4. Frozen weekly snapshot keeps frozen projectName & personName after project rename
    store.addWorklog('P-001', 'WI-001', 2, '冻结前记录', store.currentDate, 'U-ME', true);
    store.freezeWeeklySnapshot('P-001', store.currentDate, { milestoneIds: ['MS-001'], riskIds: ['RSK-001'] });
    const snap = store.reportSnapshots[0];
    assert.equal(snap.entries[0].projectName, '智慧城市二期改名版');
    assert.ok(snap.entries[0].personName);
    assert.ok(snap.referenceIds.projectIds.includes('P-001'));
    assert.ok(snap.referenceIds.itemIds.includes('WI-001'));
    assert.deepEqual(snap.referenceIds.milestoneIds, ['MS-001']);

    store.updateProject('P-001', { name: '智慧城市二期再次改名' });
    assert.equal(store.reportSnapshots[0].entries[0].projectName, '智慧城市二期改名版', 'frozen snapshot entry must keep historical projectName');

    // 4b. Contract edit syncs contractRef.version & deleteContract clears contractRef; file<->item link stays bidirectional
    store.updateContract('CT-001', { version: 'V3.0' });
    assert.equal(store.workItems.find((w) => w.id === 'WI-001').contractRef?.version, 'V3.0');
    store.toggleWorkItemFileLink('WI-002', 'F-001');
    assert.ok(store.workItems.find((w) => w.id === 'WI-002').fileIds.includes('F-001'));
    assert.ok(store.files.find((f) => f.id === 'F-001').linkedItems.includes('WI-002'));
    store.toggleWorkItemFileLink('WI-002', 'F-001');
    assert.equal(store.workItems.find((w) => w.id === 'WI-002').fileIds.includes('F-001'), false);
    assert.equal(store.files.find((f) => f.id === 'F-001').linkedItems.includes('WI-002'), false);

    // 4c. Worklog with empty projectId inherits item.projectId; setHoursPerDay updates project.usedDays; milestone revert clears completedDate
    const wlAutoProj = store.addWorklog('', 'WI-001', 4, '继承事项项目', store.currentDate, 'U-ME', false);
    assert.equal(wlAutoProj.projectId, 'P-001');
    store.setHoursPerDay(4);
    assert.equal(store.getProject('P-001').usedDays, Number((store.getProjectLoggedHours('P-001') / 4).toFixed(2)));
    const ms = store.createMilestone({ projectId: 'P-001', phase: '验收', title: '测试节点', targetDate: store.currentDate, status: '已完成' });
    store.updateMilestone(ms.id, { status: '已完成' });
    store.updateMilestone(ms.id, { completedDate: store.currentDate });
    assert.equal(ms.completedDate, store.currentDate);
    store.updateMilestone(ms.id, { status: '进行中' });
    assert.equal(ms.completedDate, undefined);

    // 4d. Person edit & deletePerson archives instead of hard-deleting when referenced in actions
    const member = store.createPerson({ name: '测试成员', dept: '研发部' });
    store.updatePerson(member.id, { name: '测试成员改名', capacityHours: 32 });
    assert.equal(store.getPerson(member.id).name, '测试成员改名');
    store.workItems.find((w) => w.id === 'WI-002').actions.push({ id: 'ACT-TEST', title: '待办', ownerId: member.id, done: false });
    store.deletePerson(member.id);
    assert.equal(store.people.find((p) => p.id === member.id)?.archived, true, 'person referenced in action must archive instead of hard-deleting');

    await store.flushPendingPersistence();

    // 5. Concurrent DB collision remaps structured referenceIds cleanly
    const dbPath = path.join(tempDir, 'snap-merge.db');
    const db = openDatabase(dbPath);
    try {
      const baseWs = {
        projects: [], people: [{ id: 'U-ME', name: '我自己' }], workItems: [], signals: [], meetings: [],
        files: [], contracts: [], worklogs: [], reportSnapshots: [], notifications: [], notes: [], milestones: [], risks: [],
        theme: 'light', tabs: [{ id: 'T-1', route: 'cockpit', projectId: null, label: '指挥中心', color: '#3B82F6' }],
        activeTabId: 'T-1', hoursPerDay: 8,
      };
      writeWorkspaceToDb(db, baseWs);
      const base = readWorkspaceFromDb(db);
      const cliWs = JSON.parse(JSON.stringify(base));
      cliWs.projects.push({ id: 'P-001', code: 'PRJ-001', name: 'CLI项目', archived: false, members: [] });
      writeWorkspaceToDb(db, cliWs);
      const deskWs = JSON.parse(JSON.stringify(base));
      deskWs.projects.push({ id: 'P-001', code: 'PRJ-001', name: '桌面项目', archived: false, members: [] });
      deskWs.reportSnapshots.push({
        id: 'SNAP-NEW', kind: 'weekly', period: '2026-W49', createdAt: '2026-12-06 10:00',
        totalHours: 2, totalDays: 0.25, hoursPerDay: 8, summary: '关于 P-001 的周报',
        markdown: '# P-001 周报',
        entries: [{ date: '2026-12-06', personId: 'U-ME', personName: '我自己', projectId: 'P-001', projectName: '桌面项目', itemId: '', hours: 2, note: '工作' }],
        referenceIds: { projectIds: ['P-001'], personIds: ['U-ME'], itemIds: [] },
      });
      saveWorkspaceSafe(db, deskWs, { baseRevision: base.revision, baseSnapshot: base });
      const finalWs = readWorkspaceFromDb(db);
      const deskProj = finalWs.projects.find((p) => p.name === '桌面项目');
      const mergedSnap = finalWs.reportSnapshots.find((s) => s.id === 'SNAP-NEW');
      assert.notEqual(deskProj.id, 'P-001');
      assert.deepEqual(mergedSnap.referenceIds.projectIds, [deskProj.id]);
      assert.equal(mergedSnap.entries[0].projectId, deskProj.id);
      assert.equal(mergedSnap.entries[0].projectName, '桌面项目');
      assert.equal(mergedSnap.markdown, '# P-001 周报', 'frozen prose must stay untouched');
      assert.equal(mergedSnap.referenceRemapWarning, true);
    } finally {
      db.close();
    }
  } finally {
    await server.close();
    delete global.window;
    delete global.document;
    delete global.localStorage;
    fs.rmSync(tempDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 25 });
  }
});
