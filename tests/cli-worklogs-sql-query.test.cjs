'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');
const { DatabaseSync } = require('node:sqlite');
const { WORKSPACE_SCHEMA } = require('../packages/sqlite/src/schema.cjs');
const { queryWorklogs, upsertWorklog } = require('../packages/sqlite/src/worklogs.cjs');
const { openDatabase, readWorkspaceFromDb, saveWorkspaceSafe, writeWorkspaceToDb } = require('../build/dist-electron/db.js');

function fixture() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pmbook-query-sql-'));
  const file = path.join(dir, 'workspace.db');
  const home = path.join(dir, 'home');
  fs.mkdirSync(home);
  const env = { ...process.env, HOME: home, USERPROFILE: home, APPDATA: path.join(home, 'appdata'),
    LOCALAPPDATA: path.join(home, 'local'), PMBOOK_HOME: path.join(home, '.pmbook'), PMBOOK_DATA: '', PMBOOK_DB: '',
    XDG_CONFIG_HOME: path.join(home, 'config'),
    XDG_DATA_HOME: path.join(home, 'data'), XDG_CACHE_HOME: path.join(home, 'cache'), NODE_NO_WARNINGS: '1' };
  const tracePath = path.join(dir, 'sql-trace.txt');
  const probe = path.join(dir, 'trace.cjs');
  fs.writeFileSync(probe, `const fs=require('node:fs');const sqlite=require('node:sqlite');const Original=sqlite.DatabaseSync;const p=Original.prototype.prepare,e=Original.prototype.exec;Original.prototype.prepare=function(q,...a){fs.appendFileSync(process.env.PMBOOK_TEST_SQL_TRACE,q+'\\n');return p.call(this,q,...a)};Original.prototype.exec=function(q,...a){fs.appendFileSync(process.env.PMBOOK_TEST_SQL_TRACE,q+'\\n');return e.call(this,q,...a)};sqlite.DatabaseSync=class extends Original{constructor(f,o){fs.appendFileSync(process.env.PMBOOK_TEST_SQL_TRACE,'OPEN '+JSON.stringify(o)+'\\n');super(f,o)}};require('node:module').syncBuiltinESMExports();`);
  function run(args, { json = true, trace = false, target = file } = {}) {
    if (trace) fs.writeFileSync(tracePath, '');
    const nodeArgs = [...(trace ? ['--require', probe] : []), path.resolve('scripts/pmbook-cli.mjs'),
      'worklogs', 'list', '--data', target, ...(json ? ['--json'] : []), ...args];
    const result = spawnSync(process.execPath, nodeArgs, { env: { ...env, PMBOOK_TEST_SQL_TRACE: tracePath }, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
    return { ...result, trace: trace ? fs.readFileSync(tracePath, 'utf8') : '' };
  }
  return { dir, file, env, run, close() { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 }); } };
}

function initRelational(file) {
  const db = new DatabaseSync(file);
  db.exec('PRAGMA journal_mode=WAL');
  db.exec(WORKSPACE_SCHEMA);
  const putMeta = db.prepare('INSERT OR REPLACE INTO meta(key,value) VALUES(?,?)');
  for (const [key, value] of [['initialized', '1'], ['workspace_uid', 'ws-query-test'], ['revision', '13'],
    ['ui_state', JSON.stringify({ hoursPerDay: 7.5 })]]) putMeta.run(key, value);
  return db;
}

function filterLikeCli(rows, flags) {
  let filtered = rows;
  if (flags.project) filtered = filtered.filter((l) => l.projectId === flags.project);
  if (flags.from) filtered = filtered.filter((l) => l.date >= flags.from);
  if (flags.to) filtered = filtered.filter((l) => l.date <= flags.to);
  return filtered;
}

function textLikeCli(rows, hpd) {
  const sum = rows.filter((l) => l.entryType !== 'planned' && l.entryType !== 'prefill')
    .reduce((s, l) => s + (typeof l.hours === 'number' ? l.hours : 0), 0);
  const planned = rows.filter((l) => l.entryType === 'planned' || l.entryType === 'prefill')
    .reduce((s, l) => s + (typeof l.hours === 'number' ? l.hours : 0), 0);
  const header = `工作记录（${rows.length} 条 · 实际 ${sum.toFixed(1)}h / ${(sum / hpd).toFixed(2)} 人天 · 计划 ${planned.toFixed(1)}h）`;
  return [header, ...rows.map((l) => `- ${l.id} [${l.date}] ${l.personId} ${l.hours === null ? '待补工时' : `${l.hours}h`} · ${l.note}`)].join('\n') + '\n';
}

test('CLI uses only config.json for the workspace directory and protects missing configured databases', () => {
  const f = fixture();
  try {
    fs.mkdirSync(f.env.PMBOOK_HOME, { recursive: true });
    const ignoredDir = path.join(f.dir, 'ignored');
    fs.writeFileSync(path.join(f.env.PMBOOK_HOME, 'settings.json'), JSON.stringify({ dbDir: ignoredDir }));
    const args = [path.resolve('scripts/pmbook-cli.mjs'), 'db', 'path', '--json'];
    const resolve = () => spawnSync(process.execPath, args, { env: f.env, encoding: 'utf8' });
    const defaults = resolve();
    assert.equal(defaults.status, 0, defaults.stderr);
    assert.equal(JSON.parse(defaults.stdout).dbPath, path.join(f.env.PMBOOK_HOME, 'pmbook.db'));

    const customDir = path.join(f.dir, 'custom');
    fs.mkdirSync(customDir);
    const customFile = path.join(customDir, 'pmbook.db');
    const db = initRelational(customFile);
    upsertWorklog(db, { id: 'WL-1', date: '2026-12-10', projectId: 'P-1', hours: 2, note: '配置目录' }, 0);
    db.close();
    fs.writeFileSync(path.join(f.env.PMBOOK_HOME, 'config.json'), JSON.stringify({ dbDir: customDir }));
    const configured = resolve();
    assert.equal(configured.status, 0, configured.stderr);
    assert.equal(JSON.parse(configured.stdout).dbPath, customFile);
    const list = spawnSync(process.execPath, [path.resolve('scripts/pmbook-cli.mjs'), 'worklogs', 'list', '--json'],
      { env: f.env, encoding: 'utf8' });
    assert.equal(list.status, 0, list.stderr);
    assert.equal(JSON.parse(list.stdout)[0].note, '配置目录');

    fs.unlinkSync(customFile);
    const missing = spawnSync(process.execPath, [path.resolve('scripts/pmbook-cli.mjs'), 'worklogs', 'list', '--json'],
      { env: f.env, encoding: 'utf8' });
    assert.equal(missing.status, 1);
    assert.match(missing.stderr, /自定义目录|配置目录/);
    assert.equal(fs.existsSync(customFile), false);
  } finally { f.close(); }
});

test('filtered SQL repository and actual CLI match the desktop snapshot over 12,000 records', () => {
  const f = fixture();
  let db;
  try {
    db = initRelational(f.file);
    const insert = db.prepare(`INSERT INTO worklogs(id,date,person_id,project_id,item_id,hours,note,entry_type,sort_order)
      VALUES(?,?,?,?,?,?,?,?,?)`);
    db.exec('BEGIN');
    for (let i = 0; i < 12000; i++) {
      const date = `2026-12-${String((i * 7 % 28) + 1).padStart(2, '0')}`;
      insert.run(`WL-${i}`, date, i % 11 === 0 ? null : `U-${i % 9}`, i % 10 === 0 ? 'P-1' : 'P-2',
        `WI-${i % 37}`, i % 17 === 0 ? null : (i % 23) / 10, `工作记录 ${i}`, i % 9 === 0 ? 'planned' : i % 13 === 0 ? 'prefill' : 'actual', i % 19);
    }
    insert.run('WL-unicode-bmp', '\uE000', 'U-1', 'P-1', '', 1, 'BMP', 'actual', 0);
    insert.run('WL-unicode-supplement', '\u{10000}', 'U-1', 'P-1', '', 2, 'supplementary', 'actual', 0);
    insert.run('WL-no-date', null, null, 'P-1', '', null, '未指定日期', null, 0);
    db.exec('COMMIT');
    const desktop = readWorkspaceFromDb(db);
    assert.equal(desktop.workspaceUid, 'ws-query-test');
    assert.equal(desktop.worklogs.length, 12003);
    const hash = (file) => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
    const beforeRead = [hash(f.file), hash(`${f.file}-wal`)];
    const cases = [
      { flags: {}, args: [] },
      { flags: { project: 'P-1', from: '2026-12-05', to: '2026-12-20' }, args: ['--project', 'P-1', '--from', '2026-12-05', '--to', '2026-12-20'] },
      { flags: { from: '2026-12-25' }, args: ['--from', '2026-12-25'] },
      { flags: { project: 'P-1', from: '\u{10000}' }, args: ['--project', 'P-1', '--from', '\u{10000}'] },
      { flags: { project: 'P-1', from: '', to: '' }, args: ['--project', 'P-1', '--from', '', '--to', ''] },
      { flags: { project: 'P-1', from: 'not-a-date', to: 'zzz' }, args: ['--project', 'P-1', '--from', 'not-a-date', '--to', 'zzz'] },
      { flags: { project: 'p-1' }, args: ['--project', 'p-1'] },
      { flags: { project: "P-1' OR '1'='1" }, args: ['--project', "P-1' OR '1'='1"] },
      { flags: { from: '2026-12-20', to: '2026-12-05' }, args: ['--from', '2026-12-20', '--to', '2026-12-05'] },
      { flags: { project: 'NO-SUCH-PROJECT' }, args: ['--project', 'NO-SUCH-PROJECT'] },
    ];
    for (const { flags, args } of cases) {
      const expected = filterLikeCli(desktop.worklogs, flags);
      assert.deepEqual(queryWorklogs(db, flags), expected);
      const actual = f.run(args, { trace: true });
      assert.equal(actual.status, 0, actual.stderr);
      assert.deepEqual(JSON.parse(actual.stdout), expected);
      assert.match(actual.trace, /OPEN \{"readOnly":true\}/);
      assert.match(actual.trace, /key = 'workspace_uid'/);
      assert.doesNotMatch(actual.trace, /^\s*(?:INSERT|UPDATE|DELETE|CREATE|ALTER|DROP|REPLACE)\b/im);
      assert.doesNotMatch(actual.trace, /\bfrom\s+"?(projects|contracts|people|work_items|meetings|signals|files)"?/i,
        'a worklogs list must not hydrate unrelated business tables');
      if (flags.from === '2026-12-05') {
        assert.match(actual.trace, /from\s+"?worklogs"?\s+where[\s\S]*"?project_id"?/i);
        assert.match(actual.trace, /"?date"?\s*>=/i);
        assert.match(actual.trace, /"?date"?\s*<=/i);
      }
    }
    const expected = filterLikeCli(desktop.worklogs, cases[1].flags);
    const text = f.run(cases[1].args, { json: false });
    assert.equal(text.status, 0, text.stderr);
    assert.equal(text.stdout, textLikeCli(expected, 7.5));
    assert.deepEqual([hash(f.file), hash(`${f.file}-wal`)], beforeRead, 'list must not write SQLite or append WAL frames');
    const plan = db.prepare('EXPLAIN QUERY PLAN SELECT * FROM worklogs WHERE project_id=? AND date>=? AND date<=? ORDER BY sort_order,rowid')
      .all('P-1', '2026-12-05', '2026-12-20').map((row) => row.detail).join(' ');
    assert.match(plan, /idx_worklogs_project_date/);
  } finally { db?.close(); f.close(); }
});

test('read-only relational databases are queried without writing and legacy payload tables are rejected', () => {
  const f = fixture();
  try {
    const db = initRelational(f.file);
    db.prepare("UPDATE meta SET value = ? WHERE key = 'ui_state'").run('{"hoursPerDay":6}');
    const rows = [
      { id: 'WL-old-1', projectId: 'P-1', date: '2026-12-09', personId: 'U-1', hours: 3, note: '实际' },
      { id: 'WL-old-2', projectId: 'P-1', date: '2026-12-11', personId: 'U-2', hours: null, note: '计划', entryType: 'planned' },
      { id: 'WL-old-3', projectId: 'P-2', date: '2026-12-11', note: '缺省工时' },
    ];
    rows.forEach((row, i) => upsertWorklog(db, row, i));
    db.close();
    fs.chmodSync(f.file, 0o444);
    const hash = () => crypto.createHash('sha256').update(fs.readFileSync(f.file)).digest('hex');
    const before = hash();
    const flags = { project: 'P-1', from: '2026-12-10' };
    const result = f.run(['--project', 'P-1', '--from', '2026-12-10', '--workspace-uid', 'ignored-on-reads']);
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(JSON.parse(result.stdout), filterLikeCli(rows, flags));
    const text = f.run(['--project', 'P-1', '--from', '2026-12-10'], { json: false });
    assert.equal(text.status, 0, text.stderr);
    assert.equal(text.stdout, textLikeCli(filterLikeCli(rows, flags), 6));
    assert.equal(hash(), before);

    const legacyFile = path.join(f.dir, 'legacy.db');
    const legacy = new DatabaseSync(legacyFile);
    legacy.exec(`CREATE TABLE meta(key TEXT PRIMARY KEY,value TEXT NOT NULL);
      INSERT INTO meta VALUES('initialized','1'),('workspace_uid','ws-legacy');
      CREATE TABLE worklogs(id TEXT PRIMARY KEY,sort_order INTEGER,payload TEXT NOT NULL)`);
    legacy.prepare('INSERT INTO worklogs VALUES(?,?,?)').run('WL-1', 0, '{"id":"WL-1"}');
    legacy.close();
    const rejected = f.run([], { target: legacyFile });
    assert.equal(rejected.status, 1);
    assert.match(rejected.stderr, /payload/);

    const v1File = path.join(f.dir, 'schema-v1.db');
    const v1 = initRelational(v1File);
    v1.exec("DELETE FROM schema_migrations; INSERT INTO schema_migrations VALUES('workspace_schema_v1','2026-01-01')");
    v1.close();
    const v1Hash = crypto.createHash('sha256').update(fs.readFileSync(v1File)).digest('hex');
    const oldRead = f.run([], { target: v1File });
    assert.equal(oldRead.status, 1);
    assert.match(oldRead.stderr, /重建数据库/);
    const oldWrite = spawnSync(process.execPath, [path.resolve('scripts/pmbook-cli.mjs'), 'items', 'create', '--title', '测试', '--data', v1File],
      { env: f.env, encoding: 'utf8' });
    assert.equal(oldWrite.status, 1);
    assert.match(oldWrite.stderr, /重建数据库/);
    assert.equal(crypto.createHash('sha256').update(fs.readFileSync(v1File)).digest('hex'), v1Hash);
  } finally { try { fs.chmodSync(f.file, 0o644); } catch { /* file may not exist */ } f.close(); }
});

test('a relational WAL with uncheckpointed worklogs is read without changing its database or WAL', () => {
  const f = fixture();
  let db;
  try {
    db = initRelational(f.file);
    db.exec('PRAGMA wal_autocheckpoint=0;');
    const row = { id: 'WL-wal', date: '2026-12-10', projectId: 'P-1', hours: 2, note: '只在 WAL 中' };
    upsertWorklog(db, row, 0);
    const hash = (file) => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
    const before = [hash(f.file), hash(`${f.file}-wal`)];
    const result = f.run(['--project', 'P-1'], { trace: true });
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(JSON.parse(result.stdout), [row]);
    assert.match(result.trace, /OPEN \{"readOnly":true\}/);
    assert.deepEqual([hash(f.file), hash(`${f.file}-wal`)], before);
  } finally { db?.close(); f.close(); }
});

test('a pending directory migration is never completed by a read-only worklog list', () => {
  const f = fixture();
  try {
    const oldDir = process.platform === 'darwin'
      ? path.join(f.env.HOME, 'Library', 'Application Support', 'PM Book')
      : process.platform === 'win32' ? path.join(f.env.APPDATA, 'PM Book') : path.join(f.env.XDG_CONFIG_HOME, 'PM Book');
    fs.mkdirSync(oldDir, { recursive: true });
    const oldFile = path.join(oldDir, 'pmbook.db');
    const db = initRelational(oldFile);
    const row = { id: 'WL-1', date: '2026-12-10', projectId: 'P-1', personId: 'U-1', hours: 2, note: '旧记录' };
    upsertWorklog(db, row, 0);
    db.close();
    const hash = () => crypto.createHash('sha256').update(fs.readFileSync(oldFile)).digest('hex');
    const before = hash();
    const cmd = [path.resolve('scripts/pmbook-cli.mjs'), 'worklogs', 'list', '--json'];
    const result = spawnSync(process.execPath, cmd, { env: f.env, encoding: 'utf8' });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /未找到 SQLite 数据库/);
    assert.equal(fs.existsSync(f.env.PMBOOK_HOME), false, 'a legacy location must not be auto-discovered or copied');
    assert.equal(hash(), before);

    fs.mkdirSync(f.env.PMBOOK_HOME);
    const journal = path.join(f.env.PMBOOK_HOME, 'dir-migration-journal.json');
    fs.writeFileSync(journal, '{"unresolved":true}');
    const pending = spawnSync(process.execPath, cmd, { env: f.env, encoding: 'utf8' });
    assert.equal(pending.status, 1);
    assert.match(pending.stderr, /目录迁移尚未完成/);
    assert.equal(fs.readFileSync(journal, 'utf8'), '{"unresolved":true}');
    assert.equal(fs.existsSync(path.join(f.env.PMBOOK_HOME, 'pmbook.db')), false);
    assert.equal(hash(), before);
    const explicit = f.run([], { target: oldFile });
    assert.equal(explicit.status, 0, explicit.stderr);
    assert.deepEqual(JSON.parse(explicit.stdout), [row]);
  } finally { f.close(); }
});

test('worklog rows, UID and workday length use one SQLite read snapshot', () => {
  const f = fixture();
  try {
    const db = initRelational(f.file);
    db.prepare('INSERT INTO worklogs(id,date,person_id,project_id,item_id,hours,note,sort_order) VALUES(?,?,?,?,?,?,?,?)')
      .run('WL-1','2026-12-10','U-1','P-1','',3,'旧快照',0);
    db.close();
    const capturedUid = path.join(f.dir, 'captured-uid.txt');
    const writer = `const {DatabaseSync}=require('node:sqlite');const d=new DatabaseSync(process.env.PMBOOK_TEST_DB);d.exec('PRAGMA busy_timeout=5000;BEGIN IMMEDIATE');const s=d.prepare('UPDATE meta SET value=? WHERE key=?');s.run('ws-new','workspace_uid');s.run(JSON.stringify({hoursPerDay:4}),'ui_state');d.prepare('UPDATE worklogs SET hours=?,note=? WHERE id=?').run(6,'new','WL-1');d.exec('COMMIT');d.close();`;
    const probe = path.join(f.dir, 'snapshot-probe.cjs');
    fs.writeFileSync(probe, `const fs=require('node:fs'),cp=require('node:child_process'),{DatabaseSync}=require('node:sqlite');const p=DatabaseSync.prototype.prepare;DatabaseSync.prototype.prepare=function(q,...args){const s=p.call(this,q,...args);if(q==="SELECT value FROM meta WHERE key = 'initialized'")return{get(...v){const result=s.get(...v);const run=cp.spawnSync(process.execPath,['-e',process.env.PMBOOK_TEST_WRITER],{env:process.env,encoding:'utf8'});if(run.status!==0)throw Error(run.stderr);return result}};if(q==="SELECT value FROM meta WHERE key = 'workspace_uid'")return{get(...v){const result=s.get(...v);fs.writeFileSync(process.env.PMBOOK_TEST_UID,result?.value||'');return result}};return s};`);
    const args = ['--require',probe,path.resolve('scripts/pmbook-cli.mjs'),'worklogs','list','--data',f.file];
    const result = spawnSync(process.execPath, args, {env:{...f.env, PMBOOK_TEST_DB:f.file, PMBOOK_TEST_WRITER:writer, PMBOOK_TEST_UID:capturedUid},encoding:'utf8'});
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /实际 3\.0h \/ 0\.40 人天/);
    assert.match(result.stdout, /旧快照/);
    assert.equal(fs.readFileSync(capturedUid,'utf8'), 'ws-query-test');
    const after = new DatabaseSync(f.file,{readOnly:true});
    try {
      assert.equal(after.prepare("SELECT value FROM meta WHERE key='workspace_uid'").get().value,'ws-new');
      assert.equal(after.prepare("SELECT hours FROM worklogs WHERE id='WL-1'").get().hours,6);
    } finally { after.close(); }
  } finally { f.close(); }
});

test('missing, non-SQLite and uninitialized databases are rejected on read', () => {
  const f = fixture();
  try {
    let result = f.run([], { target:path.join(f.dir, 'missing.db') });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /未找到 SQLite 数据库/);
    const jsonPath = path.join(f.dir, 'invalid.json');
    fs.writeFileSync(jsonPath, '{}');
    result = f.run([], { target:jsonPath });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /不支持将 JSON 文件/);
    const wrong = path.join(f.dir, 'invalid.db');
    fs.writeFileSync(wrong, 'not a database');
    result = f.run([], { target:wrong });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /数据库文件不是 SQLite 格式/);
    const db = new DatabaseSync(f.file); db.close();
    result = f.run([]);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /重建数据库|尚未初始化/);
    const initialized = initRelational(path.join(f.dir, 'initialized.db'));
    initialized.prepare("UPDATE meta SET value=? WHERE key='ui_state'").run('not-json');
    initialized.close();
    result = f.run([], {target:path.join(f.dir, 'initialized.db'), json:false});
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /实际 0\.0h \/ 0\.00 人天/);
    const broken = new DatabaseSync(path.join(f.dir, 'initialized.db'));
    broken.prepare("UPDATE meta SET value=? WHERE key='ui_state'").run('null');
    broken.close();
    result = f.run([], {target:path.join(f.dir, 'initialized.db')});
    assert.equal(result.status, 1);
    assert.match(result.stderr, /Cannot read properties of null \(reading 'theme'\)/);
  } finally { f.close(); }
});

test('an unavailable configured workspace remains an error without fallback or creation', () => {
  const f = fixture();
  try {
    fs.mkdirSync(f.env.PMBOOK_HOME);
    const missing = path.join(f.dir, 'not-mounted');
    const config = path.join(f.env.PMBOOK_HOME, 'config.json');
    const original = JSON.stringify({dbDir:missing});
    fs.writeFileSync(config, original);
    const cmd = [path.resolve('scripts/pmbook-cli.mjs'),'worklogs','list','--json'];
    const result = spawnSync(process.execPath, cmd, {env:f.env,encoding:'utf8'});
    assert.equal(result.status, 1);
    assert.match(result.stderr, /自定义数据库目录当前不可访问/);
    assert.equal(fs.existsSync(missing),false);
    assert.equal(fs.existsSync(path.join(f.env.PMBOOK_HOME,'pmbook.db')),false);
    assert.equal(fs.readFileSync(config,'utf8'),original);
  } finally { f.close(); }
});

test('actual Pinia worklog registration persists to SQLite and matches the filtered CLI', async () => {
  const f = fixture();
  const { Window } = await import('happy-dom');
  const browser = new Window({url:'http://localhost/'});
  const globals = ['window','document','Node','Element','HTMLElement','SVGElement','Event','localStorage'];
  const previous = new Map(globals.map((key) => [key,Object.getOwnPropertyDescriptor(globalThis,key)]));
  for (const key of globals) Object.defineProperty(globalThis,key,{configurable:true,writable:true,value:key === 'window' ? browser : browser[key]});
  let db,server,store;
  try {
    const { createServer } = await import('vite');
    const { createPinia,setActivePinia } = await import('pinia');
    server = await createServer({configFile:path.resolve('vite.config.ts'),cacheDir:path.join(f.dir,'vite'),server:{middlewareMode:true,hmr:false,ws:false},appType:'custom',logLevel:'silent'});
    const { createSeedWorkspace } = await server.ssrLoadModule('/src/data/seed.ts');
    const { usePmBookStore } = await server.ssrLoadModule('/src/stores/pmbook.ts');
    const seed = JSON.parse(JSON.stringify(createSeedWorkspace()));
    seed.workspaceUid = 'ws-pinia-query';
    seed.worklogs = [];
    db = openDatabase(f.file);
    writeWorkspaceToDb(db,seed);
    browser.desktop = {loadWorkspace:async()=>({data:readWorkspaceFromDb(db),storagePath:f.file,backups:[]}),
      saveWorkspace:async(data,opts)=>({ok:true,...saveWorkspaceSafe(db,data,opts)})};
    setActivePinia(createPinia());
    store = usePmBookStore();
    assert.equal(await store.hydrate(false),true);
    const item = store.workItems.find((entry) => entry.projectId && !entry.recurrence);
    assert.ok(item);
    assert.ok(store.addWorklog(item.projectId,item.id,2.5,'真实 Pinia 实际工时','2026-12-12','U-ME',false,{entryType:'actual'}));
    assert.ok(store.addWorklog(item.projectId,item.id,4,'真实 Pinia 计划工时','2026-12-13','U-ME',false,{entryType:'planned'}));
    assert.equal(await store.flushPendingPersistence(),true,store.saveError);
    const expected = filterLikeCli(readWorkspaceFromDb(db).worklogs,{project:item.projectId,from:'2026-12-12',to:'2026-12-13'});
    const actual = f.run(['--project',item.projectId,'--from','2026-12-12','--to','2026-12-13']);
    assert.equal(actual.status,0,actual.stderr);
    assert.deepEqual(JSON.parse(actual.stdout),expected);
    assert.equal(expected.length,2);
  } finally {
    if (store) await store.flushPendingPersistence();
    if (server) await server.close();
    db?.close();
    await browser.happyDOM.close();
    for (const [key,descriptor] of previous) {
      if (descriptor) Object.defineProperty(globalThis,key,descriptor);
      else delete globalThis[key];
    }
    f.close();
  }
});
