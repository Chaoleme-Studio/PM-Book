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
const { readWorkItems, queryWorkItems } = require('../packages/sqlite/src/work-items.cjs');
const { openDatabase, readWorkspaceFromDb, saveWorkspaceSafe, writeWorkspaceToDb } = require('../build/dist-electron/db.js');

function fixture() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pmbook-items-query-'));
  const file = path.join(dir, 'workspace.db');
  const home = path.join(dir, 'home');
  fs.mkdirSync(home);
  const env = { ...process.env, HOME: home, USERPROFILE: home, APPDATA: path.join(home, 'appdata'),
    LOCALAPPDATA: path.join(home, 'local'), PMBOOK_HOME: path.join(home, '.pmbook'), PMBOOK_DATA: '', PMBOOK_DB: '',
    XDG_CONFIG_HOME: path.join(home, 'config'), XDG_DATA_HOME: path.join(home, 'data'),
    XDG_CACHE_HOME: path.join(home, 'cache'), TMPDIR: dir, NODE_NO_WARNINGS: '1' };
  const tracePath = path.join(dir, 'sql-trace.txt');
  const probe = path.join(dir, 'trace.cjs');
  fs.writeFileSync(probe, `const fs=require('node:fs');const sqlite=require('node:sqlite');const Original=sqlite.DatabaseSync;const p=Original.prototype.prepare,e=Original.prototype.exec;Original.prototype.prepare=function(q,...a){fs.appendFileSync(process.env.PMBOOK_TEST_SQL_TRACE,q+'\\n');return p.call(this,q,...a)};Original.prototype.exec=function(q,...a){fs.appendFileSync(process.env.PMBOOK_TEST_SQL_TRACE,q+'\\n');return e.call(this,q,...a)};sqlite.DatabaseSync=class extends Original{constructor(f,o){fs.appendFileSync(process.env.PMBOOK_TEST_SQL_TRACE,'OPEN '+JSON.stringify(o)+'\\n');super(f,o)}};require('node:module').syncBuiltinESMExports();`);
  function run(args, { json = true, trace = false, target = file } = {}) {
    if (trace) fs.writeFileSync(tracePath, '');
    const nodeArgs = [...(trace ? ['--require', probe] : []), path.resolve('scripts/pmbook-cli.mjs'),
      'items', 'list', '--data', target, ...(json ? ['--json'] : []), ...args];
    const result = spawnSync(process.execPath, nodeArgs, { env: { ...env, PMBOOK_TEST_SQL_TRACE: tracePath },
      encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, timeout: 120000 });
    return { ...result, trace: trace ? fs.readFileSync(tracePath, 'utf8') : '' };
  }
  return { dir, file, env, run, close() { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); } };
}
function initRelational(file) {
  const db = new DatabaseSync(file);
  db.exec('PRAGMA journal_mode=WAL');
  db.exec(WORKSPACE_SCHEMA);
  const put = db.prepare('INSERT OR REPLACE INTO meta(key,value) VALUES(?,?)');
  for (const [key, value] of [['initialized','1'], ['workspace_uid','ws-items-query'], ['revision','7'], ['ui_state','{}']]) put.run(key, value);
  return db;
}
const hash = (file) => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
function visible(rows, project) {
  return rows.filter((row) => !project || row.projectId === project || (row.relatedProjectIds || []).includes(project))
    .sort((a,b) => Number(Boolean(b.pinned)) - Number(Boolean(a.pinned)));
}
function textList(rows) {
  return [`事项台账（共 ${rows.length} 项）`, ...rows.map((item) =>
    `- ${item.id} [${item.recurrence ? '周期任务' : item.status}]${item.pinned ? ' [置顶]' : ''} ${item.title} (主责: ${item.ownerId})`)].join('\n') + '\n';
}

test('indexed item query preserves multi-project links, full children, stable ordering and output for thousands of rows', { timeout: 180000 }, async () => {
  const f = fixture(); let db;
  try {
    db = initRelational(f.file);
    const item = db.prepare(`INSERT INTO work_items(id,project_id,type,title,status,owner_id,pinned,parent_id,sort_order,
      recurrence_frequency,recurrence_start_date,recurrence_show_on_calendar,due_date,end_date)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);
    const related = db.prepare('INSERT INTO work_item_related_projects(item_id,position,project_id) VALUES(?,?,?)');
    const action = db.prepare('INSERT INTO work_item_actions(item_id,position,action_id,title,done) VALUES(?,?,?,?,?)');
    const activity = db.prepare('INSERT INTO work_item_activities(item_id,position,activity_id,date,actor,kind,text) VALUES(?,?,?,?,?,?,?)');
    const attachment = db.prepare('INSERT INTO work_item_activity_attachments(item_id,activity_position,position,file_id) VALUES(?,?,?,?)');
    const mention = db.prepare('INSERT INTO work_item_activity_mentions(item_id,activity_position,position,person_id) VALUES(?,?,?,?)');
    db.exec('BEGIN');
    for (let i=0;i<6000;i++) {
      const id=`WI-${String(i).padStart(5,'0')}`;
      const recurring=i%31===0;
      item.run(id,i%4===0?'P-1':'P-2',i%11===0?'需求':'任务',`任务 ${i}`,'进行中','U-ME',i%3===0?1:0,i%17===0?'WI-parent':null,i%9,
        recurring?'weekly':null,recurring?'2026-12-01':null,recurring?1:null,i%13===0?null:'2026-12-30',i%13===1?'2026-12-31':null);
      if(i%4===1){related.run(id,0,'P-1');if(i%8===1)related.run(id,1,'P-1');}
      if(i===3)related.run(id,0,'P-unique');
      action.run(id,0,`A-${i}`,`行动 ${i}`,i%2);
      activity.run(id,0,`ACT-${i}`,'2026-12-01','U-ME','progress',`推进 ${i}`);
      attachment.run(id,0,0,`F-${i}`);mention.run(id,0,0,'U-1');
    }
    db.exec('COMMIT');
    const { normalizeWorkItem } = await import('../packages/core/src/workspaceNormalization.ts');
    const original = readWorkItems(db).map(normalizeWorkItem);
    assert.equal(original.length,6000);
    const before=[hash(f.file),hash(`${f.file}-wal`)];
    for (const project of ['P-1','P-unique','P-2','',"P-1' OR '1'='1",'p-1']) {
      const expected=visible(original,project);
      const result=f.run(['--project',project],{trace:true});
      assert.equal(result.status,0,result.stderr);
      assert.deepEqual(JSON.parse(result.stdout),expected);
      assert.match(result.trace,/OPEN \{"readOnly":true\}/);
      assert.doesNotMatch(result.trace,/^\s*(?:INSERT|UPDATE|DELETE|CREATE|ALTER|DROP|REPLACE)\b/im);
      assert.doesNotMatch(result.trace,/\bfrom\s+"?(projects|contracts|people|meetings|signals|files|worklogs)"?/i);
      const expectedRepository=original.filter((row)=>!project || row.projectId===project || (row.relatedProjectIds || []).includes(project));
      assert.deepEqual(queryWorkItems(db,{project}).map(normalizeWorkItem),expectedRepository);
      const selects=result.trace.split('\n').filter((line)=>/^select /i.test(line));
      assert.ok(selects.length < 25, `query count is independent of ${expected.length} matches`);
      assert.ok(selects.every((line)=>(line.match(/\?/g)||[]).length < 10),'no item-count-sized parameter list');
      if(project==='P-1')assert.match(result.trace,/work_item_related_projects[\s\S]*project_id/i);
    }
    const expected=visible(original,'P-1');
    const text=f.run(['--project','P-1'],{json:false});
    assert.equal(text.status,0,text.stderr);assert.equal(text.stdout,textList(expected));
    assert.match(text.stdout,/\[周期任务\]/);
    assert.deepEqual([hash(f.file),hash(`${f.file}-wal`)],before);
    const plan=db.prepare(`EXPLAIN QUERY PLAN SELECT id FROM work_items WHERE project_id=? OR id IN
      (SELECT item_id FROM work_item_related_projects WHERE project_id=?)`).all('P-1','P-1').map((row)=>row.detail).join(' ');
    assert.match(plan,/idx_work_items_project_status/);assert.match(plan,/idx_work_item_related_project/);
  } finally {db?.close();f.close();}
});

test('relational WAL items are read without mutating WAL and legacy payload tables are rejected', async () => {
  const f=fixture();let db;
  try {
    db=initRelational(f.file);
    db.exec('PRAGMA wal_autocheckpoint=0');
    const {upsertWorkItem}=require('../packages/sqlite/src/work-items.cjs');
    const rows=[{id:'WI-1',projectId:'P-1',title:'未刷盘事项',type:'需求',status:'进行中',ownerId:'U-ME',relatedProjectIds:['P-2'],parentId:'WI-parent'},
      {id:'WI-2',projectId:'P-2',title:'未刷盘子项',type:'任务',status:'未开始',ownerId:'U-ME',pinned:true}];
    db.exec('BEGIN IMMEDIATE');
    rows.forEach((row,i)=>upsertWorkItem(db,row,i));
    db.exec('COMMIT');
    const before=[hash(f.file),hash(`${f.file}-wal`)];
    const {normalizeWorkItem}=await import('../packages/core/src/workspaceNormalization.ts');
    const result=f.run(['--project','P-2'],{trace:true});
    assert.equal(result.status,0,result.stderr);
    assert.deepEqual(JSON.parse(result.stdout),visible(rows.map(normalizeWorkItem),'P-2'));
    assert.match(result.trace,/OPEN \{"readOnly":true\}/);
    assert.deepEqual([hash(f.file),hash(`${f.file}-wal`)],before);

    const legacyFile=path.join(f.dir,'legacy.db');
    const legacy=new DatabaseSync(legacyFile);
    legacy.exec(`CREATE TABLE meta(key TEXT PRIMARY KEY,value TEXT NOT NULL);
      INSERT INTO meta VALUES('initialized','1'),('workspace_uid','ws-old');
      CREATE TABLE work_items(id TEXT PRIMARY KEY,sort_order INTEGER,payload TEXT NOT NULL)`);
    legacy.prepare('INSERT INTO work_items VALUES(?,?,?)').run('WI-1',0,'{"id":"WI-1"}');
    legacy.close();
    const rejected=f.run(['--project','P-1'],{target:legacyFile});
    assert.equal(rejected.status,1);
    assert.match(rejected.stderr,/payload/);
  }finally{db?.close();f.close();}
});

test('AppData is not auto-discovered and pending migration stays read-only', () => {
  const f=fixture();let db;
  try {
    const oldDir=process.platform==='darwin' ? path.join(f.env.HOME,'Library','Application Support','PM Book')
      : process.platform==='win32' ? path.join(f.env.APPDATA,'PM Book') : path.join(f.env.XDG_CONFIG_HOME,'PM Book');
    fs.mkdirSync(oldDir,{recursive:true});const oldFile=path.join(oldDir,'pmbook.db');db=initRelational(oldFile);
    const {upsertWorkItem}=require('../packages/sqlite/src/work-items.cjs');
    const item={id:'WI-1',projectId:'P-1',title:'旧位置',type:'任务',status:'未开始',ownerId:'U-ME',relatedProjectIds:['P-2']};
    db.exec('BEGIN IMMEDIATE');upsertWorkItem(db,item,0);db.exec('COMMIT');db.close();db=null;
    const before=hash(oldFile),args=[path.resolve('scripts/pmbook-cli.mjs'),'items','list','--project','P-2','--json'];
    let result=spawnSync(process.execPath,args,{env:f.env,encoding:'utf8'});assert.equal(result.status,1);
    assert.match(result.stderr,/未找到 SQLite 数据库/);
    assert.equal(fs.existsSync(f.env.PMBOOK_HOME),false);assert.equal(hash(oldFile),before);
    const explicit=spawnSync(process.execPath,[...args,'--data',oldFile],{env:f.env,encoding:'utf8'});
    assert.equal(explicit.status,0,explicit.stderr);
    assert.equal(JSON.parse(explicit.stdout)[0].id,item.id);
    fs.mkdirSync(f.env.PMBOOK_HOME);const journal=path.join(f.env.PMBOOK_HOME,'dir-migration-journal.json');fs.writeFileSync(journal,'{"unresolved":true}');
    result=spawnSync(process.execPath,args,{env:f.env,encoding:'utf8'});assert.equal(result.status,1);assert.match(result.stderr,/目录迁移尚未完成/);
    assert.equal(fs.readFileSync(journal,'utf8'),'{"unresolved":true}');assert.equal(fs.existsSync(path.join(f.env.PMBOOK_HOME,'pmbook.db')),false);assert.equal(hash(oldFile),before);
  }finally{db?.close();f.close();}
});

test('item list reads UID, scalar values and nested relations from one SQLite snapshot', () => {
  const f=fixture();let db;
  try {
    db=initRelational(f.file);
    db.exec(`INSERT INTO work_items(id,project_id,type,title,status,owner_id,sort_order) VALUES('WI-1','P-1','任务','旧标题','进行中','U-ME',0);
      INSERT INTO work_item_actions(item_id,position,action_id,title,done) VALUES('WI-1',0,'A-1','旧行动',0)`);
    const capturedUid=path.join(f.dir,'uid.txt');
    const writer=`const {DatabaseSync}=require('node:sqlite');const d=new DatabaseSync(process.env.PMBOOK_TEST_DB);d.exec("BEGIN IMMEDIATE; UPDATE meta SET value='ws-new' WHERE key='workspace_uid'; UPDATE work_items SET title='新标题' WHERE id='WI-1'; UPDATE work_item_actions SET title='新行动' WHERE item_id='WI-1'; COMMIT");d.close();`;
    const probe=path.join(f.dir,'snapshot-probe.cjs');
    fs.writeFileSync(probe,`const fs=require('node:fs'),cp=require('node:child_process'),{DatabaseSync}=require('node:sqlite');
      const memory=new DatabaseSync(':memory:'),proto=Object.getPrototypeOf(memory.prepare('SELECT 1'));memory.close();
      const queries=new WeakMap(),prepare=DatabaseSync.prototype.prepare,all=proto.all;let committed=false;
      DatabaseSync.prototype.prepare=function(q,...args){const s=prepare.call(this,q,...args);queries.set(s,q);
        if(q==="SELECT value FROM meta WHERE key = 'workspace_uid'")return{get(...v){const result=s.get(...v);fs.writeFileSync(process.env.PMBOOK_TEST_UID,result?.value||'');return result}};return s};
      proto.all=function(...args){const rows=all.apply(this,args),q=queries.get(this)||'';
        if(!committed&&/^select "id",/i.test(q)&&/from "work_items"/i.test(q)){committed=true;
          const run=cp.spawnSync(process.execPath,['-e',process.env.PMBOOK_TEST_WRITER],{env:process.env,encoding:'utf8'});if(run.status!==0)throw Error(run.stderr)}return rows};`);
    const result=spawnSync(process.execPath,['--require',probe,path.resolve('scripts/pmbook-cli.mjs'),'items','list','--data',f.file,'--project','P-1','--json'],
      {env:{...f.env,PMBOOK_TEST_DB:f.file,PMBOOK_TEST_WRITER:writer,PMBOOK_TEST_UID:capturedUid},encoding:'utf8'});
    assert.equal(result.status,0,result.stderr);const rows=JSON.parse(result.stdout);
    assert.equal(fs.readFileSync(capturedUid,'utf8'),'ws-items-query');assert.equal(rows[0].title,'旧标题');assert.equal(rows[0].actions[0].title,'旧行动');
    assert.equal(db.prepare("SELECT title FROM work_items WHERE id='WI-1'").get().title,'新标题');
  } finally {db?.close();f.close();}
});

test('missing, corrupt, uninitialized and broken selected relations retain safe failure behavior', () => {
  const f=fixture();let db;
  try {
    let result=f.run([],{target:path.join(f.dir,'missing.db')});assert.equal(result.status,1);assert.match(result.stderr,/未找到 SQLite 数据库/);
    const json=path.join(f.dir,'wrong.json');fs.writeFileSync(json,'{}');result=f.run([],{target:json});assert.equal(result.status,1);assert.match(result.stderr,/不支持将 JSON 文件/);
    const wrong=path.join(f.dir,'wrong.db');fs.writeFileSync(wrong,'not a database');result=f.run([],{target:wrong});assert.equal(result.status,1);assert.match(result.stderr,/数据库文件不是 SQLite 格式/);
    const corrupt=path.join(f.dir,'corrupt.db');fs.writeFileSync(corrupt,Buffer.concat([Buffer.from('SQLite format 3\0'),Buffer.alloc(96,0xff)]));
    const corruptBefore=hash(corrupt);result=f.run([],{target:corrupt});assert.equal(result.status,1);assert.equal(hash(corrupt),corruptBefore);
    const empty=path.join(f.dir,'empty.db');db=new DatabaseSync(empty);db.close();db=null;
    const emptyBefore=hash(empty);result=f.run([],{target:empty});assert.equal(result.status,1);assert.match(result.stderr,/数据库尚未初始化/);assert.equal(hash(empty),emptyBefore);
    const fresh=path.join(f.dir,'fresh.db');db=new DatabaseSync(fresh);db.exec(WORKSPACE_SCHEMA);db.close();db=null;
    const freshBefore=hash(fresh);result=f.run([],{target:fresh});assert.equal(result.status,0,result.stderr);assert.deepEqual(JSON.parse(result.stdout),[]);assert.equal(hash(fresh),freshBefore);
    db=initRelational(f.file);
    db.exec(`INSERT INTO work_items(id,project_id,type,title,sort_order) VALUES('WI-1','P-1','任务','坏关系',0);
      INSERT INTO work_item_actions(item_id,position,action_id,title,done) VALUES('WI-1',1,'A-1','缺少位置零',0)`);
    result=f.run(['--project','P-1']);assert.equal(result.status,1);assert.match(result.stderr,/顺序损坏/);
    db.exec(`DELETE FROM work_item_actions; PRAGMA foreign_keys=OFF;
      INSERT INTO work_item_related_projects(item_id,position,project_id) VALUES('WI-missing',0,'P-1')`);
    result=f.run(['--project','P-1']);assert.equal(result.status,1);assert.match(result.stderr,/relatedProjectIds.*无父记录/);
    result=f.run(['--project','P-elsewhere']);assert.equal(result.status,0,result.stderr);assert.deepEqual(JSON.parse(result.stdout),[]);
  }finally{db?.close();f.close();}
});

test('unrelated malformed report snapshot data is not read or changed by the relational item list', () => {
  const f=fixture();let db;
  try {
    db=initRelational(f.file);
    db.exec(`INSERT INTO work_items(id,project_id,type,title,sort_order) VALUES('WI-1','P-1','任务','可读事项',0);
      INSERT INTO report_snapshots(id,sort_order,entries_json) VALUES('REPORT-broken',0,'{bad-json')`);
    const {readAncillary}=require('../packages/sqlite/src/relational-ancillary.cjs');
    assert.throws(()=>readAncillary(db,'report_snapshots'),SyntaxError);
    const before=[hash(f.file),hash(`${f.file}-wal`)];
    const result=f.run(['--project','P-1']);assert.equal(result.status,0,result.stderr);
    assert.equal(JSON.parse(result.stdout)[0].id,'WI-1');
    assert.deepEqual([hash(f.file),hash(`${f.file}-wal`)],before);
  }finally{db?.close();f.close();}
});

test('a real Pinia write is visible to CLI for related project and parent hierarchy', { timeout: 120000 }, async () => {
  const f=fixture();let db,server,store;
  const {Window}=await import('happy-dom');const browser=new Window({url:'http://localhost/'});
  const globals=['window','document','Document','Node','Element','HTMLElement','ShadowRoot','SVGElement','Event','localStorage','getComputedStyle'];
  const previous=new Map(globals.map((key)=>[key,Object.getOwnPropertyDescriptor(globalThis,key)]));
  for(const key of globals)Object.defineProperty(globalThis,key,{configurable:true,writable:true,value:key==='window'?browser:key==='getComputedStyle'?browser.getComputedStyle.bind(browser):browser[key]});
  try {
    db=openDatabase(f.file);
    browser.desktop={loadWorkspace:async()=>({data:readWorkspaceFromDb(db),storagePath:f.file,sampleMode:false,backups:[]}),
      saveWorkspace:async(data,options)=>({ok:true,...saveWorkspaceSafe(db,data,options)}),onExternalWorkspaceChange:()=>()=>{}};
    const {createServer}=await import('vite'),{createPinia,setActivePinia}=await import('pinia');
    server=await createServer({configFile:path.resolve('vite.config.ts'),cacheDir:path.join(f.dir,'vite'),server:{middlewareMode:true,hmr:false,ws:false,watch:null},appType:'custom',logLevel:'silent'});
    const {createSeedWorkspace}=await server.ssrLoadModule('/src/data/seed.ts');
    const {usePmBookStore}=await server.ssrLoadModule('/src/stores/pmbook.ts');
    const initial=createSeedWorkspace();initial.workspaceUid='ws-items-gui';writeWorkspaceToDb(db,initial);
    setActivePinia(createPinia());store=usePmBookStore();assert.equal(await store.hydrate(),true);
    const parent=store.createWorkItem({projectId:'P-001',type:'需求',title:'GUI 父需求',openInInspector:false});
    const child=store.createWorkItem({projectId:'P-001',relatedProjectIds:['P-002'],parentId:parent.id,type:'任务',title:'GUI 子任务',summary:'跨项目背景',openInInspector:false});
    assert.ok(parent && child);assert.equal(store.addWorkItemActivity(child.id,'关联推进'),true);
    assert.equal(await store.flushPendingPersistence(),true);
    const gui=readWorkspaceFromDb(db).workItems.find((item)=>item.id===child.id);
    const result=f.run(['--project','P-002']);assert.equal(result.status,0,result.stderr);
    const listed=JSON.parse(result.stdout).find((item)=>item.id===child.id);assert.ok(listed);
    assert.equal(listed.parentId,parent.id);assert.equal(listed.projectId,'P-001');assert.ok(listed.relatedProjectIds.includes('P-002'));
    assert.equal(listed.summary,'跨项目背景');assert.deepEqual(listed.activities,gui.activities);
  }finally{
    if(store){await store.flushPendingPersistence();store.$dispose();}await server?.close();await browser.happyDOM.close();db?.close();
    for(const [key,descriptor] of previous){if(descriptor)Object.defineProperty(globalThis,key,descriptor);else delete globalThis[key]}
    f.close();
  }
});
