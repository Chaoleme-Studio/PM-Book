'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {spawnSync}=require('node:child_process');
const {openDatabase,writeWorkspaceToDb,readWorkspaceFromDb}=require('../build/dist-electron/db.js');

test('CLI status and composite update share transition semantics and roll back invalid mixed edits',{timeout:120000},()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'pmbook-status-composite-')),dbPath=path.join(dir,'fresh.db'),db=openDatabase(dbPath);
 const env={...process.env,HOME:dir,USERPROFILE:dir,APPDATA:path.join(dir,'appdata'),LOCALAPPDATA:path.join(dir,'local'),XDG_CONFIG_HOME:path.join(dir,'config'),XDG_DATA_HOME:path.join(dir,'data'),XDG_CACHE_HOME:path.join(dir,'cache'),TMPDIR:dir,NODE_NO_WARNINGS:'1'};
 delete env.PMBOOK_HOME;delete env.PMBOOK_DATA;delete env.PMBOOK_DB;
 const run=(...args)=>spawnSync(process.execPath,[path.resolve('scripts/pmbook-cli.mjs'),...args,'--actor','张三','--source','ai','--data',dbPath,'--json'],{encoding:'utf8',env,timeout:45000});
 const template={projectId:'P-001',relatedProjectIds:[],type:'任务',title:'状态测试',status:'未开始',priority:'中',ownerId:'U-ME',participantIds:[],mentionParticipantsMigrated:true,raisedAt:'2026-01-01',raisedPrecision:'day',dueDate:'',plannedAt:'',lastMovedAt:'2026-01-01',nextFollowUpAt:'2027-01-01',contractRef:null,summary:'旧摘要',sources:[],assignments:[],actions:[],activities:[],fileIds:[]};
 const data={workspaceUid:'fresh-status',hoursPerDay:8,projects:[{id:'P-001',name:'新项目'}],people:[{id:'U-ME',name:'本人'},{id:'U-01',name:'李四'}],workItems:[{...template,id:'WI-001'},{...template,id:'WI-002'},{...template,id:'WI-003'},{...template,id:'WI-004'}],contracts:[],worklogs:[],signals:[],meetings:[],files:[],reportSnapshots:[],notifications:[],notes:[],milestones:[],risks:[],mentionTodos:[]};
 const get=(id)=>readWorkspaceFromDb(db).workItems.find((item)=>item.id===id);
 const compare=(item)=>({status:item.status,statusUpdatedAt:item.statusUpdatedAt,completedAt:item.completedAt,lastMovedAt:item.lastMovedAt,nonWorklogMovedAt:item.nonWorklogMovedAt,nextFollowUpAt:item.nextFollowUpAt,terminationReason:item.terminationReason,createdBy:item.createdBy,updatedBy:item.updatedBy,source:item.source,activities:item.activities.map(({id:_id,...rest})=>rest)});
 try{
  writeWorkspaceToDb(db,data);
  for(const status of ['进行中','已完成','待反馈','待反馈']){
   const direct=run('items','status','--id','WI-001','--status',status);assert.equal(direct.status,0,direct.stderr);
   const composite=run('items','update','--id','WI-002','--status',status);assert.equal(composite.status,0,composite.stderr);
   assert.deepEqual(compare(get('WI-002')),compare(get('WI-001')));
  }
  const before=readWorkspaceFromDb(db);
  for(const bad of [
   ['items','status','--id','WI-001','--status','已终止'],
   ['items','update','--id','WI-002','--status','已终止','--title','不可写入','--summary','不能部分保存'],
   ['items','update','--id','WI-002','--status','不存在','--title','不可写入'],
   ['items','update','--id','WI-002','--status','已完成','--due','2026-02-30','--title','不可写入']
  ]) {const rejected=run(...bad);assert.notEqual(rejected.status,0,`must reject ${bad.join(' ')}`);assert.deepEqual(readWorkspaceFromDb(db),before,'invalid command must not partially update any workspace records');}
  for(const [command,id] of [['status','WI-001'],['update','WI-002']]){
   const terminated=run('items',command,'--id',id,'--status','已终止','--reason','计划调整');assert.equal(terminated.status,0,terminated.stderr);
  }
  assert.deepEqual(compare(get('WI-002')),compare(get('WI-001')));
  assert.equal(get('WI-002').terminationReason,'计划调整');assert.equal(get('WI-002').nextFollowUpAt,'');
  assert.equal(get('WI-002').activities[0].kind,'terminated');assert.equal(get('WI-002').activities[0].actor,'张三');
  const beforeRepeated=readWorkspaceFromDb(db);
  const noReason=run('items','update','--id','WI-002','--status','已终止','--summary','无原因不应修改');
  assert.notEqual(noReason.status,0);assert.deepEqual(readWorkspaceFromDb(db),beforeRepeated);
  const mixed=run('items','update','--id','WI-003','--status','已完成','--title','新标题','--summary','新摘要','--due','2027-01-01','--owner','U-01','--priority','高');
  assert.equal(mixed.status,0,mixed.stderr);
  const updated=get('WI-003');assert.equal(updated.title,'新标题');assert.equal(updated.summary,'新摘要');assert.equal(updated.ownerId,'U-01');assert.equal(updated.dueDate,'2027-01-01');assert.equal(updated.priority,'高');assert.equal(updated.status,'已完成');assert.ok(updated.completedAt);
  assert.equal(updated.createdBy,'张三');assert.equal(updated.updatedBy,'张三');assert.equal(updated.source,'ai');
  assert.equal(updated.activities.filter((entry)=>entry.kind==='status').length,1);
  assert.equal(updated.activities.filter((entry)=>entry.kind==='progress').length,1);
  assert.ok(updated.activities.every((entry)=>entry.actor==='张三'));
  const terminatedMixed=run('items','update','--id','WI-004','--status','已终止','--reason','范围调整','--summary','终止说明');
  assert.equal(terminatedMixed.status,0,terminatedMixed.stderr);
  const mixedTerm=get('WI-004');assert.equal(mixedTerm.summary,'终止说明');assert.equal(mixedTerm.terminationReason,'范围调整');
  assert.equal(mixedTerm.activities.filter((entry)=>entry.kind==='terminated').length,1);
  assert.equal(mixedTerm.activities.filter((entry)=>entry.kind==='progress').length,1);
  assert.equal(db.prepare('PRAGMA quick_check').get().quick_check,'ok');
 } finally {db.close();fs.rmSync(dir,{recursive:true,force:true,maxRetries:5,retryDelay:50});}
});
