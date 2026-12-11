'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { openDatabase, writeWorkspaceToDb, readWorkspaceFromDb } = require('../build/dist-electron/db.js');
const { queryWorkspaceAnalytics } = require('../packages/sqlite/src/analytics-queries.cjs');
const { resolveWorklogAttribution } = require('../packages/core/src/hierarchyRollup.ts');

function workspace() {
  return {
    workspaceUid: 'analytics-selective', hoursPerDay: 8,
    projects: [{ id: 'P-1', name: '项目一', members: [] }, { id: 'P-2', name: '项目二', members: [] }],
    people: [{ id: 'U-1', name: '甲', tags: [] }, { id: 'U-2', name: '乙', tags: [] }],
    contracts: [
      { id: 'CT-1', projectId: 'P-1', name: '合同一', modules: [{ id: 'MOD-1', contractId: 'CT-1', parentId: null, code: '01', name: '模块一', scope: 'in' }], clauses: [], installments: [] },
      { id: 'CT-2', projectId: 'P-1', name: '合同二', modules: [{ id: 'MOD-2', contractId: 'CT-2', parentId: null, code: '02', name: '模块二', scope: 'out' }], clauses: [], installments: [] },
      { id: 'CT-UNRELATED', projectId: 'P-2', name: '不相关合同', modules: [{ id: 'MOD-UNRELATED', contractId: 'CT-UNRELATED', parentId: null, code: '03', name: '不相关模块', scope: 'in' }], clauses: [], installments: [] },
    ],
    workItems: [
      { id: 'WI-P', projectId: 'P-1', type: '需求', title: '父需求', status: '进行中', contractId: 'CT-1', contractModuleId: 'MOD-1' },
      { id: 'WI-CHILD', projectId: 'P-1', type: '任务', title: '继承', status: '进行中', parentId: 'WI-P' },
      { id: 'WI-OUT', projectId: 'P-1', type: '任务', title: '合同外', status: '进行中', parentId: 'WI-P', contractScope: 'out' },
      { id: 'WI-BOUND', projectId: 'P-1', type: '任务', title: '归属边界', status: '进行中', parentId: 'WI-P', attributionBoundary: true },
      { id: 'WI-CROSS', projectId: 'P-2', type: '任务', title: '跨项目', status: '进行中', parentId: 'WI-P' },
      { id: 'WI-UNRELATED', projectId: 'P-2', type: '任务', title: '不相关事项', status: '进行中', contractId: 'CT-UNRELATED', contractModuleId: 'MOD-UNRELATED' },
      { id: 'WI-ENDED', projectId: 'P-1', type: '任务', title: '已结束周期', status: '进行中', dueDate: '2020-01-01', recurrence: { frequency: 'weekly', startDate: '2025-01-01', until: '2025-02-01' } },
      { id: 'WI-ENDING', projectId: 'P-1', type: '任务', title: '当天结束周期', status: '进行中', recurrence: { frequency: 'weekly', startDate: '2025-01-01', until: '2026-12-10' } },
    ],
    worklogs: [
      { id: 'WL-1', date: '2026-12-10', personId: 'U-1', projectId: 'P-1', itemId: 'WI-CHILD', hours: 2, note: '继承合同内' },
      { id: 'WL-2', date: '2026-12-10', personId: 'U-1', projectId: 'P-1', itemId: 'WI-OUT', hours: 3, note: '任务显式合同外' },
      { id: 'WL-3', date: '2026-12-10', personId: 'U-2', projectId: 'P-1', itemId: 'WI-BOUND', hours: 5, note: '归属边界' },
      { id: 'WL-4', date: '2026-12-10', personId: 'U-1', projectId: 'P-2', itemId: 'WI-CROSS', hours: 7, note: '跨项目不继承' },
      { id: 'WL-5', date: '2026-12-10', personId: 'U-1', projectId: 'P-1', itemId: 'WI-CHILD', hours: 11, entryType: 'planned', note: '计划' },
      { id: 'WL-6', date: '2026-12-10', personId: 'U-1', projectId: 'P-1', itemId: 'WI-CHILD', hours: 4, attributionMode: 'unassigned', note: '手动未归属' },
      { id: 'WL-7', date: '2026-12-10', personId: 'U-1', projectId: 'P-1', itemId: 'WI-CHILD', hours: 6, attributionMode: 'custom', contractId: 'CT-2', contractModuleId: 'MOD-2', note: '手工选择' },
      { id: 'WL-8', date: '2026-12-11', personId: 'U-1', projectId: 'P-1', itemId: 'WI-CHILD', hours: 9, note: '不在日期内' },
    ],
    signals: [], meetings: [], files: [], reportSnapshots: [], notifications: [], notes: [], milestones: [], risks: [], };
}

test('filtered attribution uses the shared inheritance rule without loading unrelated details', () => {
  const db = openDatabase(':memory:');
  try {
    writeWorkspaceToDb(db, workspace());
    const data = readWorkspaceFromDb(db);
    const items = new Map(data.workItems.map((item) => [item.id, item]));
    const expected = new Map();
    for (const log of data.worklogs.filter((entry) => entry.projectId === 'P-1' && entry.personId === 'U-1' && entry.date === '2026-12-10')) {
      const scope = resolveWorklogAttribution(log, items, data.contracts).contractScope;
      const bucket = expected.get(scope) || { scope, actualHours: 0, worklogCount: 0 };
      if (log.entryType !== 'planned' && log.entryType !== 'prefill' && log.hours > 0) bucket.actualHours += log.hours;
      bucket.worklogCount++;
      expected.set(scope, bucket);
    }
    const statements = [];
    const prepare = db.prepare.bind(db);
    db.prepare = (statement) => { statements.push(statement); return prepare(statement); };
    const actual = queryWorkspaceAnalytics(db, { projectId: 'P-1', personId: 'U-1', startDate: '2026-12-10', endDate: '2026-12-10', asOf: '2026-12-10' });
    db.prepare = prepare;
    assert.deepEqual(actual.byContractScope, [...expected.values()].sort((a, b) => b.actualHours - a.actualHours || b.worklogCount - a.worklogCount || a.scope.localeCompare(b.scope)));
    assert.equal(actual.hoursSummary.totalActualHours, 15);
    assert.equal(actual.hoursSummary.totalPlannedHours, 11);
    assert.equal(actual.workspaceUid, data.workspaceUid);
    assert.equal(actual.revision, data.revision);
    assert.ok(statements.some((sql) => /from\s+"worklogs"[\s\S]*"person_id"[\s\S]*group by/i.test(sql)), 'person is filtered inside the grouped ORM query');
    assert.ok(!statements.some((sql) => /from\s+"?(work_item_activities|work_item_actions|contract_clauses|installment_payments)"?/i.test(sql)), 'unrelated item/contract detail tables are not loaded');
  } finally { db.close(); }
});

test('recurring series use the same inclusive end-day active rule for overall and per-project counts', () => {
  const db = openDatabase(':memory:');
  try {
    writeWorkspaceToDb(db, workspace());
    const onEndDay = queryWorkspaceAnalytics(db, { projectId: 'P-1', asOf: '2026-12-10' });
    const dayAfter = queryWorkspaceAnalytics(db, { projectId: 'P-1', asOf: '2026-12-11' });
    assert.equal(onEndDay.itemHealth.activeItems, 5);
    assert.equal(dayAfter.itemHealth.activeItems, 4);
    assert.equal(onEndDay.byProject[0].openItemCount, 5);
    assert.equal(dayAfter.byProject[0].openItemCount, 4);
    assert.equal(onEndDay.itemHealth.overdueCount, 0, 'a recurring series is not an overdue ordinary task');
  } finally { db.close(); }
});

test('CLI search and analytics only hydrate selected data and preserve Unicode search semantics', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pmbook-selective-cli-'));
  const file = path.join(dir, 'workspace.db');
  const db = openDatabase(file);
  try {
    const data = workspace();
    data.projects[0].name = 'İSTANBUL 项目';
    data.worklogs[0].note = 'İSTANBUL 沟通';
    data.notes = [{ id: 'NOTE-1', projectId: 'P-1', title: '稽核笔记', contentHtml: '<p>银联审计线索</p>', tags: [], pinned: false, createdAt: '2026-12-10', updatedAt: '2026-12-10' }];
    writeWorkspaceToDb(db, data);
    const trace = path.join(dir, 'trace.txt');
    const hook = path.join(dir, 'trace.cjs');
    fs.writeFileSync(hook, `const fs=require('node:fs');const sqlite=require('node:sqlite');const p=sqlite.DatabaseSync.prototype.prepare;sqlite.DatabaseSync.prototype.prepare=function(q,...a){fs.appendFileSync(process.env.PMBOOK_TEST_SQL_TRACE,q+'\\n');return p.call(this,q,...a)};require('node:module').syncBuiltinESMExports();`);
    const env = { ...process.env, HOME: dir, USERPROFILE: dir, APPDATA: path.join(dir, 'appdata'),
      XDG_CONFIG_HOME: path.join(dir, 'config'), PMBOOK_HOME: '', PMBOOK_DATA: '', PMBOOK_DB: '',
      PMBOOK_TEST_SQL_TRACE: trace, NODE_NO_WARNINGS: '1' };
    const run = (...args) => {
      fs.writeFileSync(trace, '');
      const result = spawnSync(process.execPath, ['--require', hook, path.resolve('scripts/pmbook-cli.mjs'), ...args, '--data', file, '--json'], { env, encoding: 'utf8' });
      assert.equal(result.status, 0, result.stderr);
      return { data: JSON.parse(result.stdout), sql: fs.readFileSync(trace, 'utf8') };
    };
    const search = run('search', 'i\u0307stanbul');
    assert.deepEqual(search.data.results.projects.map((row) => row.id), ['P-1']);
    assert.deepEqual(search.data.results.worklogs.map((row) => row.id), ['WL-1']);
    assert.doesNotMatch(search.sql, /from\s+"?(work_item_activities|meeting_candidates|contract_clauses|note_tags)"?\s*(?:order|$)/im);
    const indexed = run('search', '银联审计');
    assert.deepEqual(indexed.data.results.notes.map((row) => row.id), ['NOTE-1']);
    assert.doesNotMatch(indexed.sql, /select\s+\*\s+from\s+"?notes"?/i);
    const stats = run('analytics', 'summary', '--range', 'all', '--project', 'P-1', '--person', 'U-1');
    assert.equal(stats.data.totalHours, 24);
    assert.doesNotMatch(stats.sql, /from\s+"?(meetings|notes|files|signals|work_item_activities|contract_clauses)"?\s*(?:order|$)/im);
  } finally { db.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});
