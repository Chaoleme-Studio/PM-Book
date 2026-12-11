'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'); const os=require('node:os'); const path=require('node:path');
const {spawnSync}=require('node:child_process');
const {mergeWorkspacesThreeWay,openDatabase,readWorkspaceFromDb,saveWorkspaceSafe,writeWorkspaceToDb}=require('../build/dist-electron/db.js');
const old={date:'2026-12-10',actor:'收件箱归并',kind:'progress',text:'发送材料'};
const newAct=(id,text)=>({id,date:'2026-12-10',actor:'我',kind:'progress',text});
const wrap=(activities)=>({workItems:[{id:'WI-1',projectId:'',title:'任务',activities}]});
const merge=(base,next,current)=>{const conflicts=[];const data=mergeWorkspacesThreeWay(wrap(base),wrap(next),wrap(current),undefined,conflicts);return {activities:data.workItems[0].activities,conflicts};};
const originals=(items)=>items.filter((item)=>item.text==='发送材料');

test('both sides adding different activities preserves both identical historical entries',()=>{
  const base=[old,{...old}], next=[newAct('A','桌面新增'),...base], current=[newAct('B','CLI新增'),...base];
  const result=merge(base,next,current);
  assert.equal(originals(result.activities).length,2);
  assert.deepEqual(new Set(result.activities.map((item)=>item.text)),new Set(['发送材料','桌面新增','CLI新增']));
  assert.deepEqual(result.conflicts,[]);
});

test('identical activity keys with different attachments and mentions remain independent',()=>{
  const first={...old,attachmentFileIds:['F-1'],mentions:['U-1']};
  const second={...old,attachmentFileIds:['F-2'],mentions:['U-2']};
  const result=merge([first,second],[newAct('A','桌面新增'),first,second],[newAct('B','CLI新增'),first,second]);
  const history=originals(result.activities);
  assert.equal(history.length,2);
  assert.deepEqual(history.map((activity)=>activity.attachmentFileIds),[['F-1'],['F-2']]);
  assert.deepEqual(history.map((activity)=>activity.mentions),[['U-1'],['U-2']]);
});

test('two independently added identical anonymous activities are preserved with no duplicate base',()=>{
  const result=merge([], [old], [{...old}]);
  assert.equal(originals(result.activities).length,2);
});

test('deleting one repeated entry and appending from either side keeps the remaining entry',()=>{
  const base=[old,{...old}], deleted=[old], added=[newAct('X','另一端新增'),...base];
  for (const [next,current] of [[deleted,added],[added,deleted]]) {
    const result=merge(base,next,current);
    assert.equal(originals(result.activities).length,1); assert.ok(result.activities.some((item)=>item.id==='X'));
    assert.deepEqual(result.conflicts,[]);
  }
});

test('concurrent delete versus edited duplicate retains the edit and reports ambiguity in both directions',()=>{
  const base=[old,{...old}], deleted=[old], edited=[old,{...old,attachmentFileIds:['F-1']}];
  for (const [next,current] of [[deleted,edited],[edited,deleted]]) {
    const result=merge(base,next,current);
    assert.equal(originals(result.activities).length,2);
    assert.ok(result.activities.some((item)=>(item.attachmentFileIds??[]).includes('F-1')));
    assert.equal(result.conflicts.length,1);
  }
});

test('same ID entries still merge field edits and repeated IDs are not conflated',()=>{
  const identified={id:'ACT-1',...old,mentions:[],attachmentFileIds:[]};
  let result=merge([identified],[{...identified,mentions:['U-1']}],[{...identified,attachmentFileIds:['F-1']}]);
  assert.deepEqual(result.activities[0].mentions,['U-1']);assert.deepEqual(result.activities[0].attachmentFileIds,['F-1']);
  const a={id:'same',date:'1',actor:'A',kind:'progress',text:'第一条'};
  const b={id:'same',date:'1',actor:'A',kind:'progress',text:'第二条'};
  result=merge([a,b],[b],[a,{...b,mentions:['U-1']}]);
  assert.equal(result.activities.length,1);assert.equal(result.activities[0].text,'第二条');assert.deepEqual(result.activities[0].mentions,['U-1']);
});

test('identical newly added anonymous activities on two sides remain two separate records',()=>{
  const base=[old,{...old}], both=[old,{...old},{...old}];
  const result=merge(base,both,both);assert.equal(originals(result.activities).length,4);
});

test('real CLI progress and desktop progress survive SQLite merge without dropping duplicate history',()=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'pmbook-duplicate-activity-'));const file=path.join(dir,'workspace.db');let db;
  try {
    db=openDatabase(file);writeWorkspaceToDb(db,{workspaceUid:'ws-dup',projects:[],people:[{id:'U-ME',name:'我',tags:[]}],workItems:[{id:'WI-1',projectId:'',type:'任务',title:'任务',status:'未开始',ownerId:'U-ME',activities:[old,{...old}]}],worklogs:[],signals:[],meetings:[],files:[],contracts:[],reportSnapshots:[],notifications:[],notes:[],milestones:[],risks:[],mentionTodos:[]});
    const base=readWorkspaceFromDb(db),desktop=structuredClone(base);desktop.workItems[0].activities.unshift(newAct('ACT-desktop','桌面新增'));
    const env={...process.env,HOME:dir,USERPROFILE:dir,APPDATA:path.join(dir,'appdata'),LOCALAPPDATA:path.join(dir,'local'),XDG_CONFIG_HOME:path.join(dir,'config'),XDG_DATA_HOME:path.join(dir,'data'),XDG_CACHE_HOME:path.join(dir,'cache'),TMPDIR:dir,PMBOOK_HOME:'',PMBOOK_DATA:'',PMBOOK_DB:''};
    const cli=spawnSync(process.execPath,[path.resolve('scripts/pmbook-cli.mjs'),'items','progress','--id','WI-1','--text','CLI新增','--data',file,'--json'],{cwd:process.cwd(),env,encoding:'utf8'});
    assert.equal(cli.status,0,cli.stderr);
    const saved=saveWorkspaceSafe(db,desktop,{baseRevision:base.revision,baseSnapshot:base,expectedWorkspaceUid:base.workspaceUid});assert.equal(saved.merged,true);
    const activities=readWorkspaceFromDb(db).workItems[0].activities;
    assert.equal(originals(activities).length,2);assert.ok(activities.some((act)=>act.text==='桌面新增'));assert.ok(activities.some((act)=>act.text==='CLI新增'));
  } finally {db?.close();fs.rmSync(dir,{recursive:true,force:true});}
});
