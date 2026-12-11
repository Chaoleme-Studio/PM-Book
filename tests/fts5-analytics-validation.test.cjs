'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { pathToFileURL } = require('node:url');
const { DatabaseSync } = require('node:sqlite');

const { WORKSPACE_SCHEMA } = require('../packages/sqlite/src/schema.cjs');
const { ensureWorkspaceSchema } = require('../packages/sqlite/src/migrations.cjs');
const { rebuildWorkspaceFts, searchWorkspaceFts } = require('../packages/sqlite/src/search-fts.cjs');
const { queryWorkspaceAnalytics } = require('../packages/sqlite/src/analytics-queries.cjs');
const { upsertProject } = require('../packages/sqlite/src/projects.cjs');
const { upsertPerson, readPeople } = require('../packages/sqlite/src/people.cjs');
const { upsertWorkItem, readWorkItems } = require('../packages/sqlite/src/work-items.cjs');
const { upsertMeeting } = require('../packages/sqlite/src/meetings.cjs');
const { upsertContract } = require('../packages/sqlite/src/relational-contracts.cjs');
const { upsertAncillary } = require('../packages/sqlite/src/relational-ancillary.cjs');
const { upsertWorklog, readWorklogs } = require('../packages/sqlite/src/worklogs.cjs');

const cli = path.resolve(__dirname, '../scripts/pmbook-cli.mjs');

function isolatedEnv(dir) {
  return {
    ...process.env,
    HOME: dir,
    USERPROFILE: dir,
    APPDATA: path.join(dir, 'appdata'),
    LOCALAPPDATA: path.join(dir, 'local'),
    XDG_CONFIG_HOME: path.join(dir, 'config'),
    XDG_DATA_HOME: path.join(dir, 'data'),
    XDG_CACHE_HOME: path.join(dir, 'cache'),
    TMPDIR: dir,
    PMBOOK_HOME: path.join(dir, '.pmbook'),
    PMBOOK_DATA: '',
    PMBOOK_DB: '',
    NODE_NO_WARNINGS: '1',
  };
}

test('@pmbook/core runtime validation schemas enforce valid payloads and raise SchemaValidationError', async () => {
  const {
    SchemaValidationError,
    ftsQueryInputSchema,
    analyticsQueryInputSchema,
    worklogSaveCommandSchema,
    noteSaveCommandSchema,
    deleteRecordCommandSchema,
  } = await import(pathToFileURL(path.resolve('packages/core/src/validation.ts')).href);

  const ftsOk = ftsQueryInputSchema.parse({ query: '  比价  ', projectId: 'P-001', limit: 20 });
  assert.deepEqual(ftsOk, { query: '比价', projectId: 'P-001', limit: 20 });
  assert.throws(() => ftsQueryInputSchema.parse({ query: '   ' }), (err) => {
    assert.ok(err instanceof SchemaValidationError);
    assert.match(err.message, /检索关键词/);
    return true;
  });

  const analyticsOk = analyticsQueryInputSchema.parse({ projectId: 'P-001', startDate: '2026-12-01', endDate: '2026-12-31' });
  assert.deepEqual(analyticsOk, { projectId: 'P-001', startDate: '2026-12-01', endDate: '2026-12-31' });
  const badDate = analyticsQueryInputSchema.safeParse({ startDate: '2026/12/01' });
  assert.equal(badDate.success, false);
  assert.ok(badDate.error instanceof SchemaValidationError);

  const wlOk = worklogSaveCommandSchema.parse({
    expectedWorkspaceUid: 'ws-1',
    expectedRevision: 3,
    worklog: { id: 'WL-001', date: '2026-12-10', personId: 'U-ME', projectId: 'P-001', itemId: 'WI-001', hours: 2.5, note: '实现' },
  });
  assert.equal(wlOk.worklog.hours, 2.5);
  assert.throws(
    () => worklogSaveCommandSchema.parse({
      expectedWorkspaceUid: 'ws-1',
      expectedRevision: 3,
      worklog: { id: 'WL-001', date: '2026-12-10', personId: 'U-ME', projectId: 'P-001', itemId: 'WI-001', hours: '30', note: '工时类型错误' },
    }),
    SchemaValidationError
  );

  const noteOk = noteSaveCommandSchema.parse({
    expectedWorkspaceUid: 'ws-1',
    expectedRevision: 1,
    note: { id: 'NOTE-1', title: '记录', projectId: '', contentHtml: '<p>正文</p>', pinned: false, createdAt: '2026-12-10', updatedAt: '2026-12-10' },
  });
  assert.equal(noteOk.note.pinned, false);
  assert.throws(() => deleteRecordCommandSchema.parse({ expectedWorkspaceUid: 'ws-1', expectedRevision: -1, id: 'NOTE-1' }), SchemaValidationError);
});

test('workspace_fts FTS5 indexes and queries WI-001 and Chinese 比价 across items, meetings, notes, and contracts', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pmbook-fts5-test-'));
  const dbPath = path.join(dir, 'workspace.db');
  const db = new DatabaseSync(dbPath);
  try {
    db.exec(WORKSPACE_SCHEMA);
    db.exec("INSERT INTO meta VALUES('initialized','1'),('workspace_uid','ws-fts'),('revision','1')");
    upsertProject(db, { id: 'P-001', name: '采购平台', members: [] }, 0);
    upsertProject(db, { id: 'P-002', name: '财务平台', members: [] }, 1);

    db.exec('BEGIN IMMEDIATE');
    upsertWorkItem(db, { id: 'WI-001', projectId: 'P-001', type: '需求', title: '供应商比价流程', summary: '支持多轮比价评审', status: '进行中', ownerId: 'U-ME' }, 0);
    upsertMeeting(db, { id: 'MTG-001', projectId: 'P-001', title: '招标比价专题会', summary: '对齐比价评分标准', date: '2026-12-10', location: '会议室', notesHtml: ['<p>明确比价口径</p>'] }, 0);
    upsertContract(db, { id: 'CT-001', projectId: 'P-002', direction: 'payable', code: 'HT-BJ-01', name: '比价系统采购合同', vendor: '某科技公司' }, 0);
    db.exec('COMMIT');
    upsertAncillary(db, 'notes', { id: 'NOTE-001', projectId: 'P-001', title: '架构笔记', tags: ['比价', '采购'], contentHtml: '<p>记录比价算法要点</p>', pinned: false, createdAt: '2026-12-10', updatedAt: '2026-12-10' }, 0);

    const rebuilt = rebuildWorkspaceFts(db);
    assert.equal(rebuilt.indexedCount, 4);

    const idHits = searchWorkspaceFts(db, 'WI-001');
    assert.equal(idHits.length, 1);
    assert.equal(idHits[0].entityType, 'work_item');
    assert.equal(idHits[0].entityId, 'WI-001');

    const cnHitsAll = searchWorkspaceFts(db, '比价');
    assert.deepEqual(
      new Set(cnHitsAll.map((h) => `${h.entityType}:${h.entityId}`)),
      new Set(['work_item:WI-001', 'meeting:MTG-001', 'note:NOTE-001', 'contract:CT-001'])
    );

    const cnHitsP1 = searchWorkspaceFts(db, '比价', { projectId: 'P-001' });
    assert.deepEqual(
      new Set(cnHitsP1.map((h) => `${h.entityType}:${h.entityId}`)),
      new Set(['work_item:WI-001', 'meeting:MTG-001', 'note:NOTE-001'])
    );

    // CLI writes keep workspace_fts synced automatically and CLI search uses FTS5
    const env = isolatedEnv(dir);
    const createdNote = spawnSync(process.execPath, [cli, 'notes', 'create', '--project', 'P-001', '--title', '比价补充纪要', '--content', 'CLI 同步 FTS 索引', '--data', dbPath, '--json'], { encoding: 'utf8', env });
    assert.equal(createdNote.status, 0, createdNote.stderr);

    const cliSearch = spawnSync(process.execPath, [cli, 'search', '比价', '--project', 'P-001', '--data', dbPath, '--json'], { encoding: 'utf8', env });
    assert.equal(cliSearch.status, 0, cliSearch.stderr);
    const searchOut = JSON.parse(cliSearch.stdout);
    assert.equal(searchOut.results.workItems.some((w) => w.id === 'WI-001'), true);
    assert.equal(searchOut.results.meetings.some((m) => m.id === 'MTG-001'), true);
    assert.equal(searchOut.results.notes.length, 2);
    assert.equal(searchOut.results.contracts.length, 0);
  } finally {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('queryWorkspaceAnalytics SQL GROUP BY excludes planned/prefill hours and matches CLI analytics summary --project', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pmbook-analytics-sql-'));
  const dbPath = path.join(dir, 'workspace.db');
  const db = new DatabaseSync(dbPath);
  try {
    db.exec(WORKSPACE_SCHEMA);
    db.exec("INSERT INTO meta VALUES('initialized','1'),('workspace_uid','ws-analytics'),('revision','1')");
    upsertPerson(db, { id: 'U-ME', name: '张经理', tags: [] }, 0);
    upsertPerson(db, { id: 'U-DEV', name: '李研发', tags: [] }, 1);
    upsertProject(db, { id: 'P-001', name: '核心项目', budgetDays: 20, members: [] }, 0);
    upsertProject(db, { id: 'P-002', name: '协同项目', budgetDays: 10, members: [] }, 1);

    db.exec('BEGIN IMMEDIATE');
    upsertWorkItem(db, { id: 'WI-001', projectId: 'P-001', type: '任务', title: '进行中事项', status: '进行中', ownerId: 'U-ME', dueDate: '2020-01-01' }, 0);
    upsertWorkItem(db, { id: 'WI-002', projectId: 'P-001', type: '任务', title: '已完成事项', status: '已完成', ownerId: 'U-DEV' }, 1);
    upsertWorkItem(db, { id: 'WI-003', projectId: 'P-002', type: '任务', title: '待反馈事项', status: '待反馈', ownerId: 'U-ME' }, 2);
    db.exec('COMMIT');

    upsertWorklog(db, { id: 'WL-1', date: '2026-12-10', personId: 'U-ME', projectId: 'P-001', itemId: 'WI-001', hours: 4, workCategory: '开发实现', contractScope: 'in', note: '实际1' }, 0);
    upsertWorklog(db, { id: 'WL-2', date: '2026-12-11', personId: 'U-DEV', projectId: 'P-001', itemId: 'WI-001', hours: 6, workCategory: '开发实现', contractScope: 'out', note: '实际2' }, 1);
    upsertWorklog(db, { id: 'WL-3', date: '2026-12-11', personId: 'U-ME', projectId: 'P-001', itemId: 'WI-001', hours: 8, workCategory: '测试验收', entryType: 'planned', note: '计划工时' }, 2);
    upsertWorklog(db, { id: 'WL-4', date: '2026-12-11', personId: 'U-ME', projectId: 'P-001', itemId: 'WI-001', hours: 5, workCategory: '测试验收', entryType: 'prefill', note: '预填工时' }, 3);
    upsertWorklog(db, { id: 'WL-5', date: '2026-12-12', personId: 'U-ME', projectId: 'P-002', itemId: 'WI-003', hours: 3, workCategory: '需求沟通', note: '项目二实际' }, 4);

    const all = queryWorkspaceAnalytics(db);
    assert.equal(all.hoursSummary.totalActualHours, 13);
    assert.equal(all.hoursSummary.totalPlannedHours, 13);
    assert.equal(all.hoursSummary.worklogCount, 5);
    assert.deepEqual(all.byProject.map((p) => [p.projectId, p.actualHours, p.plannedHours, p.openItemCount, p.doneItemCount]), [
      ['P-001', 10, 13, 1, 1],
      ['P-002', 3, 0, 1, 0],
    ]);
    assert.deepEqual(all.byPerson.map((p) => [p.personId, p.personName, p.actualHours, p.plannedHours]), [
      ['U-ME', '张经理', 7, 13],
      ['U-DEV', '李研发', 6, 0],
    ]);
    assert.equal(all.byWorkCategory.find((c) => c.category === '开发实现').actualHours, 10);
    assert.equal(all.byWorkCategory.find((c) => c.category === '测试验收').actualHours, 0);
    assert.equal(all.itemHealth.overdueCount, 1);
    assert.equal(all.itemHealth.waitingFeedbackItems, 1);

    const p1Only = queryWorkspaceAnalytics(db, { projectId: 'P-001', startDate: '2026-12-10', endDate: '2026-12-11' });
    assert.equal(p1Only.hoursSummary.totalActualHours, 10);
    assert.equal(p1Only.hoursSummary.totalPlannedHours, 13);

    const env = isolatedEnv(dir);
    const cliRes = spawnSync(process.execPath, [cli, 'analytics', 'summary', '--project', 'P-001', '--range', 'all', '--data', dbPath, '--json'], { encoding: 'utf8', env });
    assert.equal(cliRes.status, 0, cliRes.stderr);
    const summary = JSON.parse(cliRes.stdout);
    assert.equal(summary.projectFilter, 'P-001');
    assert.equal(summary.totalHours, 10);
    assert.equal(summary.plannedHours, 13);
    assert.equal(summary.itemHealth.totalItems, 2);
  } finally {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('legacy payload databases are explicitly rejected across schema migration, repositories, and CLI', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pmbook-legacy-payload-reject-'));
  const dbPath = path.join(dir, 'legacy.db');
  const db = new DatabaseSync(dbPath);
  try {
    db.exec(`
      CREATE TABLE meta(key TEXT PRIMARY KEY, value TEXT NOT NULL);
      INSERT INTO meta VALUES('initialized','1'),('workspace_uid','ws-old');
      CREATE TABLE people(id TEXT PRIMARY KEY, name TEXT NOT NULL, sort_order INTEGER NOT NULL, payload TEXT NOT NULL);
      CREATE TABLE work_items(id TEXT PRIMARY KEY, sort_order INTEGER NOT NULL, payload TEXT NOT NULL);
      CREATE TABLE worklogs(id TEXT PRIMARY KEY, sort_order INTEGER NOT NULL, payload TEXT NOT NULL);
    `);
    assert.throws(() => ensureWorkspaceSchema(db), /不支持旧版 payload/);
    assert.throws(() => readPeople(db), /payload/);
    assert.throws(() => readWorkItems(db), /payload/);
    assert.throws(() => readWorklogs(db), /payload/);
  } finally {
    db.close();
  }

  const env = isolatedEnv(dir);
  for (const args of [['items', 'list'], ['worklogs', 'list'], ['projects', 'create', '--name', 'Blocked']]) {
    const res = spawnSync(process.execPath, [cli, ...args, '--data', dbPath, '--json'], { encoding: 'utf8', env });
    assert.notEqual(res.status, 0, `${args.join(' ')} must reject legacy payload DB`);
    assert.match(res.stderr, /payload/);
  }
  fs.rmSync(dir, { recursive: true, force: true });
});
