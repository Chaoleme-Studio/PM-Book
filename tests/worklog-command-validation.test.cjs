'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { openDatabase, writeWorkspaceToDb, readWorkspaceFromDb, upsertWorklogAtomic, saveWorkspaceSafe,
  queryWorkspaceAnalyticsSummary } = require('../build/dist-electron/db.js');

function fixture() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pmbook-worklog-validation-'));
  const file = path.join(dir, 'workspace.db');
  const db = openDatabase(file);
  const data = { workspaceUid:'ws-validation', hoursPerDay:8,
    projects:[{id:'P-1',name:'项目甲',members:[]},{id:'P-2',name:'项目乙',members:[]}],
    people:[{id:'U-ME',name:'我',tags:[]},{id:'U-2',name:'乙',tags:[]},{id:'U-off',name:'停用',archived:true,tags:[]}],
    workItems:[{id:'WI-1',projectId:'P-1',title:'需求',type:'需求',status:'进行中',ownerId:'U-ME',relatedProjectIds:['P-2'],activities:[]},
      {id:'WI-FREE',projectId:'',title:'独立任务',type:'任务',status:'未开始',ownerId:'U-ME',activities:[]},
      {id:'WI-R',projectId:'P-1',title:'周期任务',type:'任务',status:'未开始',ownerId:'U-ME',
        recurrence:{frequency:'weekly',startDate:'2026-12-10'},recurringCompletions:[],activities:[]}],
    meetings:[{id:'MTG-1',projectId:'P-1',title:'例会',date:'2026-12-10',relatedProjectIds:['P-2'],
      recurrence:{frequency:'weekly',exceptions:{'2026-12-17':'2026-12-18','2026-12-24':null}},candidates:[]}],
    contracts:[], worklogs:[], signals:[], files:[], reportSnapshots:[], notifications:[], notes:[], milestones:[], risks:[] };
  writeWorkspaceToDb(db, data);
  const env = { ...process.env, HOME:dir, USERPROFILE:dir, PMBOOK_HOME:path.join(dir,'.pmbook'),
    APPDATA:path.join(dir,'appdata'), XDG_CONFIG_HOME:path.join(dir,'config'), NODE_NO_WARNINGS:'1' };
  delete env.PMBOOK_DATA; delete env.PMBOOK_DB;
  return { dir,file,db,env, run:(...args)=>spawnSync(process.execPath,[path.resolve('scripts/pmbook-cli.mjs'),...args,'--data',file,'--json'],{env,encoding:'utf8'}),
    save(worklog) { const snap=readWorkspaceFromDb(db); return upsertWorklogAtomic(db,{expectedWorkspaceUid:snap.workspaceUid,expectedRevision:snap.revision,worklog}); },
    close(){db.close();fs.rmSync(dir,{recursive:true,force:true})} };
}
function log(overrides={}) { return {id:'WL-1',date:'2030-01-01',personId:'U-ME',projectId:'P-1',itemId:'WI-1',hours:1,note:'做工作',...overrides}; }

test('IPC and full snapshot reject new invalid dates and missing references atomically', () => {
  const f=fixture();
  try {
    const cases=[
      [{date:'2026-02-31'},/有效日期/], [{personId:'U-GHOST'},/人员/], [{personId:'U-off'},/人员/],
      [{projectId:'P-GHOST'},/项目/], [{itemId:'WI-GHOST'},/已有需求/],
      [{itemId:'',meetingId:'MTG-GHOST'},/已有需求/], [{projectId:'P-2',itemId:'WI-FREE'},/不匹配/],
      [{contractId:'CT-GHOST'},/合同不存在/], [{attributionMode:'custom',contractModuleId:'MOD-GHOST'},/模块不存在/],
      [{contractModuleId:'MOD-GHOST'},/缺少明确归属方式/],
      [{hours:0},/工时/], [{hours:30},/工时/], [{note:'  '},/工作内容/],
    ];
    for(const [patch,error] of cases) {
      const before=readWorkspaceFromDb(f.db);
      assert.throws(()=>f.save(log(patch)),error,JSON.stringify(patch));
      const candidate=structuredClone(before);candidate.worklogs.push(log(patch));
      assert.throws(()=>saveWorkspaceSafe(f.db,candidate,{baseRevision:before.revision,baseSnapshot:before,expectedWorkspaceUid:before.workspaceUid}),error,JSON.stringify(patch));
      const after=readWorkspaceFromDb(f.db);
      assert.equal(after.revision,before.revision);assert.equal(after.worklogs.length,0);
    }
    f.save(log({projectId:'',itemId:'WI-FREE',hours:null}));
    assert.equal(readWorkspaceFromDb(f.db).worklogs[0].date,'2030-01-01');
    assert.throws(()=>f.save(log({projectId:'',itemId:'WI-FREE',hours:30})),/工时/);
    assert.equal(readWorkspaceFromDb(f.db).worklogs[0].hours,null);
  } finally {f.close()}
});

test('CLI rejects new missing references but accepts related project and future hours', () => {
  const f=fixture();
  try {
    for(const args of [
      ['--item','WI-1','--person','U-GHOST'], ['--item','WI-1','--person','U-off'],
      ['--item','WI-1','--person','U-ME','--project','P-GHOST']
    ]) {
      const result=f.run('worklogs','add','--note','测试','--date','2030-01-01','--hours','2',...args);
      assert.notEqual(result.status,0,result.stdout);
      assert.equal(readWorkspaceFromDb(f.db).worklogs.length,0);
    }
    const result=f.run('worklogs','add','--note','未来登记','--date','2030-01-01','--hours','2','--item','WI-1','--person','U-ME','--project','P-2');
    assert.equal(result.status,0,result.stderr);
    assert.equal(JSON.parse(result.stdout).worklog.projectId,'P-2');
  } finally {f.close()}
});

test('worklog transaction validates task and meeting occurrences without disallowing future dates', () => {
  const f=fixture();
  try {
    assert.throws(()=>f.save(log({itemId:'WI-R'})),/周期任务/);
    assert.throws(()=>f.save(log({itemId:'WI-R',recurringOccurrenceDate:'2026-12-11'})),/周期任务日期无效/);
    f.save(log({id:'WL-1',itemId:'WI-R',recurringOccurrenceDate:'2026-12-17'}));
    assert.throws(()=>f.save(log({id:'WL-2',itemId:'',meetingId:'MTG-1'})),/周期会议/);
    assert.throws(()=>f.save(log({id:'WL-2',itemId:'',meetingId:'MTG-1',meetingOccurrenceDate:'2026-12-24'})),/场次无效/);
    f.save(log({id:'WL-2',itemId:'',meetingId:'MTG-1',meetingOccurrenceDate:'2026-12-17'}));
    assert.equal(readWorkspaceFromDb(f.db).worklogs.length,2);
  } finally {f.close()}
});

test('historical references remain editable, but invalid hours must be corrected before saving', () => {
  const f=fixture();
  try {
    const { upsertWorklog }=require('../packages/sqlite/src/worklogs.cjs');
    const old=log({id:'WL-old',personId:'U-GHOST',projectId:'P-GHOST',itemId:'WI-GHOST',hours:25.5});
    f.db.exec('BEGIN IMMEDIATE');upsertWorklog(f.db,old,0);f.db.exec('COMMIT');
    assert.throws(()=>f.save({...old,note:'修改记录'}),/工时/);
    f.save({...old,hours:1,note:'修改记录'});
    const saved=readWorkspaceFromDb(f.db).worklogs.find((x)=>x.id===old.id);
    assert.equal(saved.personId,'U-GHOST');assert.equal(saved.projectId,'P-GHOST');assert.equal(saved.itemId,'WI-GHOST');assert.equal(saved.hours,1);
    const changed=f.run('worklogs','update','--id',old.id,'--note','CLI 修改历史');
    assert.equal(changed.status,0,changed.stderr);
    assert.equal(readWorkspaceFromDb(f.db).worklogs.find((x)=>x.id===old.id).itemId,'WI-GHOST');
    assert.throws(()=>f.save({...saved,itemId:'WI-OTHER'}),/已有需求/);
  } finally {f.close()}
});

test('person filter passes through real preload bridge to validated SQLite query', async () => {
  const f=fixture();
  const Module=require('node:module');
  const originalLoad=Module._load;const oldMainFrame=process.isMainFrame;
  try {
    f.save(log({id:'WL-1',hours:2}));
    f.save(log({id:'WL-2',personId:'U-2',hours:6}));
    let desktop; const calls=[];
    Module._load=function(request,...args) {
      if(request==='electron')return {
        contextBridge:{exposeInMainWorld:(name,api)=>{if(name==='desktop')desktop=api}},
        ipcRenderer:{invoke:(channel,options)=>{calls.push({channel,options});return queryWorkspaceAnalyticsSummary(f.db,options)}},
        webUtils:{getPathForFile:()=>''},
      };
      return originalLoad.call(this,request,...args);
    };
    process.isMainFrame=true;
    const preloadPath=require.resolve('../build/dist-electron/preload.js');delete require.cache[preloadPath];require(preloadPath);
    const result=await desktop.getAnalyticsSummary({personId:'U-ME',sampleMode:false});
    assert.equal(calls[0].channel,'workspace:analytics-summary');assert.equal(calls[0].options.personId,'U-ME');
    assert.equal(result.hoursSummary.totalActualHours,2);
    assert.deepEqual(result.byPerson.map((x)=>x.personId),['U-ME']);
  } finally {Module._load=originalLoad;process.isMainFrame=oldMainFrame;f.close()}
});

function makeSchemaIncomplete(db, retired = false) {
  db.exec('DROP TABLE workspace_fts');
  if (retired) db.prepare("INSERT INTO meta(key,value) VALUES('migrated_to_db_path',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value")
    .run('/tmp/pmbook-retired-different-target/pmbook.db');
}

test('CLI checks retirement before opening an incomplete database', () => {
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'pmbook-retired-schema-'));
  const file=path.join(dir,'retired.db');
  const { DatabaseSync }=require('node:sqlite');
  let db=new DatabaseSync(file);
  try {
    require('../packages/sqlite/src/migrations.cjs').ensureWorkspaceSchema(db);
    makeSchemaIncomplete(db,true);
    const journalBefore=db.prepare('PRAGMA journal_mode').get().journal_mode;
    const bytesBefore=fs.readFileSync(file);
    db.close();db=null;
    const env={...process.env,HOME:dir,USERPROFILE:dir,PMBOOK_HOME:path.join(dir,'.pmbook'),NODE_NO_WARNINGS:'1'};
    delete env.PMBOOK_DATA;delete env.PMBOOK_DB;
    const res=spawnSync(process.execPath,[path.resolve('scripts/pmbook-cli.mjs'),'people','create','--name','不能写','--data',file,'--json'],{env,encoding:'utf8'});
    assert.notEqual(res.status,0);assert.match(res.stderr,/已迁移至新位置/);
    assert.deepEqual(fs.readFileSync(file),bytesBefore);
    db=new DatabaseSync(file,{readOnly:true});
    assert.equal(db.prepare('PRAGMA journal_mode').get().journal_mode,journalBefore);
    assert.equal(db.prepare("SELECT count(*) AS n FROM sqlite_schema WHERE name='workspace_fts'").get().n,0);
    assert.equal(fs.existsSync(path.join(dir,'backups')),false);
  } finally {db?.close();fs.rmSync(dir,{recursive:true,force:true})}
});

test('CLI reads and writes the current schema without rebuilding or backup', () => {
  const f=fixture();
  try {
    const read=f.run('people','list');assert.equal(read.status,0,read.stderr);
    const created=f.run('people','create','--name','新增人员');assert.equal(created.status,0,created.stderr);
    assert.equal(f.db.prepare("SELECT count(*) AS n FROM people WHERE name='新增人员'").get().n,1);
    assert.equal(f.db.prepare("SELECT count(*) AS n FROM sqlite_schema WHERE name='workspace_fts'").get().n,1);
    assert.equal(fs.existsSync(path.join(f.dir,'backups')),false);
  } finally {f.close()}
});

test('CLI rejects a missing FTS table without rebuilding or modifying business data', () => {
  const f=fixture();
  try {
    makeSchemaIncomplete(f.db);
    const before=readWorkspaceFromDb(f.db);
    const res=f.run('people','create','--name','不能写');
    assert.notEqual(res.status,0);assert.match(res.stderr,/缺少 workspace_fts/);
    assert.deepEqual(readWorkspaceFromDb(f.db),before);
    assert.equal(f.db.prepare("SELECT count(*) AS n FROM sqlite_schema WHERE name='workspace_fts'").get().n,0);
    assert.equal(fs.existsSync(path.join(f.dir,'backups')),false);
  } finally {f.close()}
});

test('CLI rejects a missing unique module index without silently adding it', () => {
  const f=fixture();
  try {
    f.db.exec('DROP INDEX uidx_contract_modules_id');
    const res=f.run('people','create','--name','不能写');
    assert.notEqual(res.status,0);assert.match(res.stderr,/合同功能模块唯一索引不完整/);
    assert.equal(f.db.prepare("SELECT count(*) AS n FROM sqlite_schema WHERE name='uidx_contract_modules_id'").get().n,0);
    assert.equal(f.db.prepare("SELECT count(*) AS n FROM people WHERE name='不能写'").get().n,0);
  } finally {f.close()}
});

test('full snapshot validation rolls back earlier entity and FTS edits', () => {
  const f=fixture();
  try {
    const before=readWorkspaceFromDb(f.db);
    const next=structuredClone(before);
    next.workItems.find((x)=>x.id==='WI-1').title='不应保存的事项标题';
    next.worklogs.push(log({itemId:'WI-GHOST'}));
    assert.throws(()=>saveWorkspaceSafe(f.db,next,{baseRevision:before.revision,baseSnapshot:before,expectedWorkspaceUid:before.workspaceUid}),/已有需求/);
    const after=readWorkspaceFromDb(f.db);
    assert.equal(after.revision,before.revision);
    assert.equal(after.workItems.find((x)=>x.id==='WI-1').title,'需求');
    assert.equal(after.worklogs.length,0);
    assert.equal(require('../packages/sqlite/src/search-fts.cjs').searchWorkspaceFts(f.db,'不应保存的事项标题').length,0);
  } finally {f.close()}
});

test('desktop open refuses retired and pending databases before schema migration', () => {
  for (const marker of ['migrated_to_db_path','migration_pending']) {
    const dir=fs.mkdtempSync(path.join(os.tmpdir(),'pmbook-desktop-retired-'));
    const file=path.join(dir,'workspace.db');const { DatabaseSync }=require('node:sqlite');
    let db=new DatabaseSync(file);
    try {
      require('../packages/sqlite/src/migrations.cjs').ensureWorkspaceSchema(db);
      db.prepare('INSERT INTO meta(key,value) VALUES(?,?)').run(marker,'/tmp/pmbook-another-workspace');
      db.exec('DROP TABLE workspace_fts');
      db.close();db=null;const before=fs.readFileSync(file);
      assert.throws(()=>openDatabase(file),marker==='migration_pending'?/迁移尚未完成/:/退役/);
      assert.deepEqual(fs.readFileSync(file),before);
      assert.equal(fs.existsSync(path.join(dir,'backups')),false);
      db=new DatabaseSync(file,{readOnly:true});
      assert.equal(db.prepare("SELECT count(*) AS n FROM sqlite_schema WHERE name='workspace_fts'").get().n,0);
    } finally {db?.close();fs.rmSync(dir,{recursive:true,force:true})}
  }
});

test('normal directory migration, pending recovery and destination opening remain usable', () => {
  const f=fixture();const api=require('../build/dist-electron/db.js');
  let active, sample, migrated;
  try {
    const oldDir=path.join(f.dir,'old'),newDir=path.join(f.dir,'new'),home=path.join(f.dir,'pmbook-home');
    fs.mkdirSync(oldDir,{recursive:true});
    active=openDatabase(path.join(oldDir,'pmbook.db'));
    const source=readWorkspaceFromDb(f.db);
    writeWorkspaceToDb(active,source);
    sample=openDatabase(path.join(oldDir,'pmbook-sample.db'));
    writeWorkspaceToDb(sample,{...source,workspaceUid:'ws-sample'});sample.close();sample=null;
    let switched=false;
    const result=api.migrateActiveDatabaseToDirectory({activeProdDb:active,oldDir,newDir,homeDir:home,
      commitSettingsSwitch:()=>{switched=true}});
    assert.equal(switched,true);assert.equal(result.migratedSample,true);
    assert.throws(()=>openDatabase(path.join(oldDir,'pmbook.db')),/退役/);
    migrated=openDatabase(path.join(newDir,'pmbook.db'));
    assert.ok(readWorkspaceFromDb(migrated).workItems.some((item)=>item.id==='WI-1'));
    migrated.close();migrated=null;
    const recovered=path.join(f.dir,'pending.db'),journal=path.join(f.dir,'migration-journal.json');
    const db=openDatabase(recovered);
    db.prepare("INSERT INTO meta(key,value) VALUES('migration_pending',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(journal);
    db.close();
    assert.throws(()=>openDatabase(recovered),/迁移尚未完成/);
    api.activateMigrationTarget(recovered,journal);
    const ok=openDatabase(recovered);ok.close();
  } finally {migrated?.close();sample?.close();active?.close();f.close()}
});
