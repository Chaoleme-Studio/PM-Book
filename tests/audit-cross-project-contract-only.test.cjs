'use strict';
const {test}=require('node:test');const assert=require('node:assert/strict');const fs=require('node:fs'),os=require('node:os'),path=require('node:path');const {spawnSync}=require('node:child_process');
const {openDatabase,writeWorkspaceToDb,readWorkspaceFromDb}=require('../build/dist-electron/db.js');
const {resolveWorklogAttribution}=require('../packages/core/src/hierarchyRollup.ts');
test('cross-project worklog selecting only a contract keeps that contract in statistics',()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'pmbook-contract-only-')),file=path.join(dir,'workspace.db'),db=openDatabase(file);
 const env={...process.env,HOME:dir,USERPROFILE:dir,PMBOOK_HOME:path.join(dir,'.pmbook'),APPDATA:path.join(dir,'appdata'),LOCALAPPDATA:path.join(dir,'local'),XDG_CONFIG_HOME:path.join(dir,'config'),XDG_DATA_HOME:path.join(dir,'data'),XDG_CACHE_HOME:path.join(dir,'cache'),TMPDIR:dir,NODE_NO_WARNINGS:'1'};delete env.PMBOOK_DATA;delete env.PMBOOK_DB;
 const run=(...args)=>spawnSync(process.execPath,[path.resolve('scripts/pmbook-cli.mjs'),...args,'--data',file,'--json'],{encoding:'utf8',env});
 try{
  const wi={id:'WI-001',projectId:'P-1',relatedProjectIds:['P-2'],title:'跨项目事项',type:'任务',parentId:null,status:'进行中',ownerId:'U-ME',participantIds:[],mentionParticipantsMigrated:true,contractId:'CT-1',contractModuleId:'MOD-1',contractScope:'in',activities:[],assignments:[],sources:[],actions:[],fileIds:[]};
  const data={workspaceUid:'contract-only',hoursPerDay:8,projects:[{id:'P-1',name:'甲项目'},{id:'P-2',name:'乙项目'}],people:[{id:'U-ME',name:'本人'}],workItems:[wi],contracts:[{id:'CT-1',projectId:'P-1',name:'甲合同',modules:[{id:'MOD-1',name:'甲模块',scope:'in'}],clauses:[]},{id:'CT-2',projectId:'P-2',name:'乙合同',modules:[{id:'MOD-2',name:'乙模块',scope:'in'}],clauses:[]}],worklogs:[],signals:[],meetings:[],files:[],reportSnapshots:[],notifications:[],notes:[],milestones:[],risks:[],mentionTodos:[]};
  writeWorkspaceToDb(db,data);
  const r=run('worklogs','add','--item','WI-001','--project','P-2','--contract','CT-2','--date','2026-12-01','--hours','2','--note','乙合同投入');assert.equal(r.status,0,r.stderr);const result=JSON.parse(r.stdout).worklog;
  assert.equal(result.projectId,'P-2');assert.equal(result.contractId,'CT-2');
  const after=readWorkspaceFromDb(db);const attr=resolveWorklogAttribution(after.worklogs.find((x)=>x.id===result.id),new Map(after.workItems.map((x)=>[x.id,x])),after.contracts);
  assert.equal(attr.contractId,'CT-2','explicit contract should not silently revert to the item\'s different contract');
  assert.notEqual(attr.contractModuleId,'MOD-1','cross-project module must not be reported under another project');
 }finally{db.close();fs.rmSync(dir,{recursive:true,force:true,maxRetries:5,retryDelay:50})}
});
