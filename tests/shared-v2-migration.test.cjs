const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { spawnSync } = require('node:child_process');
const { openDatabase, readWorkspaceFromDb, writeWorkspaceToDb } = require('../build/dist-electron/db.js');

function isolatedEnv(dir) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('PMBOOK_')));
  for (const [key, name] of Object.entries({
    HOME: 'home', USERPROFILE: 'home', APPDATA: 'appdata', XDG_CONFIG_HOME: 'config',
    XDG_DATA_HOME: 'data', XDG_CACHE_HOME: 'cache', TMPDIR: 'tmp',
  })) {
    env[key] = path.join(dir, name);
    fs.mkdirSync(env[key], { recursive: true });
  }
  return env;
}

test('desktop and CLI share canonical v2 normalization and mention participant sync', async () => {
  const core = await import(pathToFileURL(path.resolve('packages/core/src/v2Migration.ts')).href);
  const item = {
    id: 'WI-001', type: '需求', dueDate: '2026-12-10',
    contractRef: { contractId: 'CT-001' }, customExtension: { nested: 7 },
  };
  const desktop = core.normalizeWorkItemV2(item);
  const cli = core.normalizeCliWorkItemV2(item);
  assert.deepEqual(cli, desktop);
  assert.equal(desktop.type, '需求');
  assert.equal('legacyType' in desktop, false);
  assert.equal(desktop.dueDate, '2026-12-10');
  assert.equal(desktop.contractId, 'CT-001');
  assert.deepEqual(desktop.customExtension, { nested: 7 });
  assert.equal(item.parentId, undefined, 'normalization must not mutate the original record');

  assert.throws(() => core.normalizeWorkItemV2({ type: '专项' }), /不支持的事项类型/);
  assert.equal(core.normalizeWorkItemV2({ type: '需求' }).type, '需求');
  assert.equal(core.normalizeWorkItemV2({ type: '任务', dueDate: '2026-12-10' }).dueDate, '2026-12-10');
  assert.equal(core.normalizeWorkItemV2({ type: '任务' }).dueDate, '');
  assert.equal(core.normalizeCliWorkItemV2({ type: '任务' }).type, '任务');
  assert.equal(core.normalizeWorkItemV2({ type: '任务', riskFlag: true }).riskFlag, true);
  assert.equal(core.normalizeCliWorkItemV2({ type: '任务', riskFlag: false }).riskFlag, false);

  const contract = { id: 'CT-001', extra: 'kept', modules: [{ id: 'MOD-001', code: ' 01 ', name: ' 功能 ', extra: 17 }] };
  const normalized = core.normalizeContractV2(contract);
  assert.equal(normalized.extra, 'kept');
  assert.deepEqual(normalized.modules[0], { ...contract.modules[0], contractId: 'CT-001', parentId: null, code: '01', name: '功能', scope: 'in' });
  assert.equal(contract.modules[0].code, ' 01 ');

  const people = [
    { id: 'U-01', name: '张三', short: '张' },
    { id: 'U-02', name: '张三', short: '张' },
    { id: 'U-03', name: '王华', short: '王' },
    { id: 'U-TMP-0123456789abcdef0123456789abcdef', name: '访客', short: '访' },
  ];
  const text = '请 @张三 @旧名(U-02) @王华 @访客(U-TMP-0123456789abcdef0123456789abcdef) @王华 核对';
  const expected = ['U-02', 'U-03', 'U-TMP-0123456789abcdef0123456789abcdef'];
  assert.deepEqual(core.extractMentionedPersonIds(text, people), expected);
  assert.deepEqual(core.extractCliMentionedPersonIds(text, people), expected);
  assert.deepEqual(core.extractMentionedPersonIds('@张三', people), [], 'ambiguous plain names are not assigned');
  const migrationInput = { id: 'WI-SYNC', title: '@旧名(U-02)', summary: '@王华 核对', activities: [], participantIds: ['U-01'] };
  const uiItem = structuredClone(migrationInput);
  const cliItem = structuredClone(migrationInput);
  const todos = [{ targetItemId: 'WI-SYNC', personId: 'U-03' }];
  assert.equal(core.syncItemMentionParticipants(uiItem, people, todos), true);
  assert.equal(core.syncItemMentionParticipants(cliItem, people, todos), true);
  assert.deepEqual(cliItem, uiItem);
  uiItem.participantIds = [];
  assert.equal(core.syncItemMentionParticipants(uiItem, people, todos), false);
  assert.deepEqual(uiItem.participantIds, [], 'the migration marker must preserve a later manual removal');
});

test('real SQLite data has matching desktop and CLI normalization and mention participants', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pmbook-shared-migration-'));
  const dbPath = path.join(dir, 'workspace.db');
  const env = isolatedEnv(dir);
  let db = openDatabase(dbPath);
  let server;
  try {
    const initial = {
      projects: [], files: [], signals: [], meetings: [], worklogs: [], reportSnapshots: [], notes: [], risks: [], milestones: [], mentionTodos: [],
      people: [{ id: 'U-ME', name: '我自己', short: '我' }, { id: 'U-02', name: '张三', short: '张' }, { id: 'U-03', name: '王华', short: '王' }],
      workItems: [{ id: 'WI-001', type: '需求', title: '历史事项', summary: '请 @旧名(U-02) 核实', status: '进行中', projectId: '', ownerId: 'U-ME', lastMovedAt: '', dueDate: '2026-12-10', riskNote: '保留理由' }],
      contracts: [{ id: 'CT-001', projectId: '', name: '合同', modules: [{ id: 'MOD-001', code: ' 01 ', name: ' 功能 ', scope: 'in', description: '保留合同说明' }] }],
      theme: 'light', tabs: [{ id: 'T-1', route: 'cockpit', projectId: null, label: '首页', color: '#000' }], activeTabId: 'T-1',
    };
    writeWorkspaceToDb(db, initial);
    const { createServer } = await import('vite');
    server = await createServer({ configFile: path.resolve('vite.config.ts'), cacheDir: path.join(dir, 'vite'), server: { middlewareMode: true, hmr: false, ws: false }, appType: 'custom', logLevel: 'silent' });
    const desktop = await server.ssrLoadModule('/src/utils/v2Migration.ts');
    const run = (...args) => {
      const result = spawnSync(process.execPath, ['scripts/pmbook-cli.mjs', ...args, '--data', dbPath, '--json'], { cwd: process.cwd(), env, encoding: 'utf8' });
      assert.equal(result.status, 0, result.stderr);
      return JSON.parse(result.stdout);
    };
    const snapshot = readWorkspaceFromDb(db);
    assert.deepEqual(run('items', 'list')[0], desktop.normalizeWorkItemV2(snapshot.workItems[0]));
    assert.deepEqual(run('contracts', 'list')[0], desktop.normalizeContractV2(snapshot.contracts[0]));
    const readRaw = require('../packages/sqlite/src/work-items.cjs').readWorkItems(db).find((item) => item.id === 'WI-001');
    assert.equal(readRaw.type, '需求', 'read-only normalization must not rewrite the row');
    assert.equal(readRaw.riskNote, '保留理由');

    const uiItem = desktop.normalizeWorkItemV2(snapshot.workItems[0]);
    desktop.syncItemMentionParticipants(uiItem, snapshot.people, []);
    run('items', 'progress', '--id', 'WI-001', '--text', '后续推进');
    const itemAfterCli = readWorkspaceFromDb(db).workItems.find((entry) => entry.id === 'WI-001');
    assert.deepEqual(itemAfterCli.participantIds, uiItem.participantIds);
    assert.deepEqual(itemAfterCli.participantIds, ['U-02']);
    const created = run('items', 'create', '--title', '多人协作', '--summary', '请 @旧名(U-02) @王华 核实').item;
    assert.deepEqual(created.participantIds, desktop.extractMentionedPersonIds(created.summary, snapshot.people));
    assert.deepEqual(created.participantIds, ['U-02', 'U-03']);
  } finally {
    if (server) await server.close();
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
