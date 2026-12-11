'use strict';
const {test}=require('node:test');const assert=require('node:assert/strict');const fs=require('node:fs');const os=require('node:os');const path=require('node:path');const {spawnSync}=require('node:child_process');const {DatabaseSync}=require('node:sqlite');
const {openDatabase,readWorkspaceFromDb,writeWorkspaceToDb,saveWorkspaceSafe}=require('../build/dist-electron/db.js');
function env(dir){return {...process.env,HOME:dir,USERPROFILE:dir,APPDATA:path.join(dir,'appdata'),LOCALAPPDATA:path.join(dir,'local'),XDG_CONFIG_HOME:path.join(dir,'config'),XDG_DATA_HOME:path.join(dir,'data'),XDG_CACHE_HOME:path.join(dir,'cache'),TMPDIR:dir,PMBOOK_HOME:'',PMBOOK_DATA:'',PMBOOK_DB:''};}
function contract(id,moduleId){return {id,projectId:'P-1',direction:'receivable',name:id,modules:[{id:moduleId,contractId:id,parentId:null,code:'01',name:'同名功能',scope:'in'}]};}

test('legacy payload databases are rejected cleanly on open',()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'pmbook-duplicate-mod-'));const file=path.join(dir,'old.db');let db;
 try{
  db=new DatabaseSync(file);db.exec(`PRAGMA journal_mode=WAL;CREATE TABLE meta(key TEXT PRIMARY KEY,value TEXT NOT NULL);INSERT INTO meta VALUES('initialized','1'),('workspace_uid','ws-old'),('revision','1');CREATE TABLE projects(id TEXT PRIMARY KEY,name TEXT NOT NULL,sort_order INTEGER NOT NULL,payload TEXT NOT NULL);CREATE TABLE contracts(id TEXT PRIMARY KEY,project_id TEXT NOT NULL,direction TEXT NOT NULL,sort_order INTEGER NOT NULL,payload TEXT NOT NULL)`);
  db.close();db=null;
  assert.throws(()=>openDatabase(file),/payload/);
 }finally{db?.close();fs.rmSync(dir,{recursive:true,force:true});}
});

test('distinct contract modules stay distinct in desktop and CLI statistics; collisions roll back',async()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'pmbook-module-stats-'));const file=path.join(dir,'workspace.db');const db=openDatabase(file);
 try{
  const contracts=[contract('CT-1','MOD-1'),contract('CT-2','MOD-2')];
  const items=contracts.map((ct,i)=>({id:`WI-${i+1}`,projectId:'P-1',type:'任务',title:`任务 ${i+1}`,status:'进行中',contractId:ct.id,contractModuleId:ct.modules[0].id,attributionMode:'custom'}));
  const logs=items.map((item,i)=>({id:`WL-${i+1}`,date:'2026-12-10',personId:'U-ME',projectId:'P-1',itemId:item.id,note:'工时',hours:i?4:2,contractId:item.contractId,contractModuleId:item.contractModuleId,attributionMode:'custom'}));
  writeWorkspaceToDb(db,{workspaceUid:'ws-module-stats',projects:[{id:'P-1',name:'项目',members:[]}],people:[{id:'U-ME',name:'我',tags:[]}],workItems:items,worklogs:logs,contracts,signals:[],meetings:[],files:[],reportSnapshots:[],notifications:[],notes:[],milestones:[],risks:[]});
  const base=readWorkspaceFromDb(db);const {computeHierarchyRollup}=await import('../packages/core/src/hierarchyRollup.ts');const result=computeHierarchyRollup({workItems:base.workItems,worklogs:base.worklogs,contracts:base.contracts});
  assert.equal(result.byModuleId.get('MOD-1').cumulativeHours,2);assert.equal(result.byModuleId.get('MOD-2').cumulativeHours,4);
  const cli=spawnSync(process.execPath,[path.resolve('scripts/pmbook-cli.mjs'),'analytics','summary','--range','all','--data',file,'--json'],{cwd:process.cwd(),env:env(dir),encoding:'utf8',timeout:30000});assert.equal(cli.status,0,cli.stderr);const stats=JSON.parse(cli.stdout);assert.deepEqual(stats.byContractModule.map(m=>[m.contractId,m.moduleId,m.cumulativeHours]),[['CT-1','MOD-1',2],['CT-2','MOD-2',4]]);
  const changed=structuredClone(base);changed.projects[0].name='不应提交';changed.contracts[1].modules[0].id='MOD-1';
  assert.throws(()=>saveWorkspaceSafe(db,changed,{baseRevision:base.revision,baseSnapshot:base,expectedWorkspaceUid:base.workspaceUid}),/MOD-1.*CT-1/);
  const after=readWorkspaceFromDb(db);assert.equal(after.projects[0].name,'项目');assert.deepEqual(after.contracts.map(c=>c.modules[0].id),['MOD-1','MOD-2']);assert.deepEqual(after.worklogs.map(w=>w.hours),[2,4]);
 }finally{db.close();fs.rmSync(dir,{recursive:true,force:true});}
});

test('workspaces missing the unique module index are rejected without migration or mutation',()=>{
 for(const duplicate of [false,true]){
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'pmbook-module-index-'));const file=path.join(dir,'workspace.db');let db;
  try{
   db=openDatabase(file);writeWorkspaceToDb(db,{workspaceUid:'ws-index',projects:[],people:[],workItems:[],worklogs:[],contracts:[contract('CT-1','MOD-1'),contract('CT-2','MOD-2')],signals:[],meetings:[],files:[],reportSnapshots:[],notifications:[],notes:[],milestones:[],risks:[]});db.close();db=null;
   const previous=new DatabaseSync(file);previous.exec('DROP INDEX uidx_contract_modules_id');if(duplicate)previous.prepare('UPDATE contract_modules SET module_id=? WHERE module_id=?').run('MOD-1','MOD-2');previous.close();
   const before=fs.readFileSync(file);
   assert.throws(()=>openDatabase(file),/合同功能模块唯一索引不完整/);
   for(const args of [['analytics','summary','--range','all'],['projects','create','--name','不得创建']]){
    const cli=spawnSync(process.execPath,[path.resolve('scripts/pmbook-cli.mjs'),...args,'--data',file,'--json'],{cwd:process.cwd(),env:env(dir),encoding:'utf8',timeout:30000});
    assert.notEqual(cli.status,0);assert.match(cli.stderr,/合同功能模块唯一索引不完整/);
   }
   assert.deepEqual(fs.readFileSync(file),before);assert.equal(fs.existsSync(path.join(dir,'backups')),false);
   const actual=new DatabaseSync(file,{readOnly:true});try{
    assert.equal(actual.prepare('SELECT COUNT(*) AS n FROM contract_modules WHERE module_id=?').get('MOD-1').n,duplicate?2:1);
    assert.equal(actual.prepare("PRAGMA index_list('contract_modules')").all().some(x=>x.name==='uidx_contract_modules_id'),false);
   }finally{actual.close();}
  }finally{db?.close();fs.rmSync(dir,{recursive:true,force:true});}
 }
});
