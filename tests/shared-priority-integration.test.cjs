'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {spawnSync}=require('node:child_process');
const {openDatabase,writeWorkspaceToDb,readWorkspaceFromDb,saveWorkspaceSafe}=require('../build/dist-electron/db.js');
const cli=path.resolve(__dirname,'../scripts/pmbook-cli.mjs');
const today=()=>{const d=new Date(),p=(x)=>String(x).padStart(2,'0');return `${d.getFullYear()}-${p(d.getMonth()+1)}-${p(d.getDate())}`};
function item(id='WI-001') {return {id,projectId:'',relatedProjectIds:[],type:'任务',parentId:null,title:'待核对',status:'未开始',priority:'中',ownerId:'U-ME',participantIds:[],assignments:[],raisedAt:'2026-01-01',raisedPrecision:'day',dueDate:'',plannedAt:'',lastMovedAt:'2026-01-01',nonWorklogMovedAt:'2026-01-01',nextFollowUpAt:'',contractId:'',contractModuleId:'',contractRef:null,riskFlag:false,summary:'旧描述',sources:[],actions:[],activities:[{id:'ACT-old',date:'2026-01-01',actor:'U-ME',kind:'progress',text:'历史记录',attachmentFileIds:['F-old'],mentions:['U-old']}],fileIds:['F-old']};}
function setup(){const dir=fs.mkdtempSync(path.join(os.tmpdir(),'pmbook-priority-')),file=path.join(dir,'space.db'),db=openDatabase(file);writeWorkspaceToDb(db,{projects:[],people:[{id:'U-ME',name:'自己'}],workItems:[item()],contracts:[],worklogs:[],signals:[],meetings:[],files:[],reportSnapshots:[],notifications:[],notes:[],milestones:[],risks:[]});const env={...process.env,HOME:dir,USERPROFILE:dir,PMBOOK_HOME:path.join(dir,'.pmbook'),APPDATA:path.join(dir,'appdata'),LOCALAPPDATA:path.join(dir,'local'),XDG_CONFIG_HOME:path.join(dir,'config'),XDG_DATA_HOME:path.join(dir,'data'),XDG_CACHE_HOME:path.join(dir,'cache'),TMPDIR:dir,NODE_NO_WARNINGS:'1'};delete env.PMBOOK_DATA;delete env.PMBOOK_DB;return {dir,file,db,run:(...args)=>spawnSync(process.execPath,[cli,...args,'--data',file,'--json'],{encoding:'utf8',env}),close(){db.close();fs.rmSync(dir,{recursive:true,force:true})}};}

test('both interfaces use the shared priority rules without losing their existing source/activities behavior',async()=>{
 const {applyWorkItemPriority,isPriorityLevel}=await import('../packages/core/src/workItemPriority.ts');
 const state={...item(),priority:'低',lastMovedAt:'2099-01-01',nonWorklogMovedAt:'2026-01-01'};
 applyWorkItemPriority(state,'高','2026-02-01',new Map([[state.id,state]]),[]);
 assert.equal(state.priority,'高');assert.equal(state.lastMovedAt,'2099-01-01');assert.equal(state.nonWorklogMovedAt,'2026-02-01');assert.equal(typeof state.expectedFolderPath,'string');
 assert.equal(isPriorityLevel('紧急'),false);assert.throws(()=>applyWorkItemPriority(state,'紧急','2026-02-01',new Map([[state.id,state]]),[]),/优先级/);
 const f=setup();try{
  const result=f.run('items','update','--id','WI-001','--priority','高');assert.equal(result.status,0,result.stderr);const updated=JSON.parse(result.stdout).item;
  assert.equal(updated.priority,'高');assert.equal(updated.lastMovedAt,today());assert.equal(updated.nonWorklogMovedAt,today());
  assert.equal(updated.activities[0].text,'通过 pmbook CLI 更新字段：优先级');assert.equal(updated.activities[0].kind,'progress');
  assert.equal(updated.activities[1].id,'ACT-old');assert.deepEqual(updated.activities[1].attachmentFileIds,['F-old']);assert.equal(updated.updatedBy,'CLI');assert.equal(updated.createdBy,'CLI');assert.equal(updated.source,'cli');
 }finally{f.close()}
});

test('CLI priority changes preserve participants and editing a mention adds its person',()=>{
 const f=setup();try{
  const base=readWorkspaceFromDb(f.db),next=structuredClone(base);
  next.people.push({id:'U-01',name:'小明'});
  next.workItems[0].summary='请 @小明(U-01) 核对';
  saveWorkspaceSafe(f.db,next,{baseRevision:base.revision,baseSnapshot:base,expectedWorkspaceUid:base.workspaceUid});
  const result=f.run('items','update','--id','WI-001','--priority','高');assert.equal(result.status,0,result.stderr);
  const updated=JSON.parse(result.stdout).item;assert.deepEqual(updated.participantIds,[]);
  assert.equal(updated.activities[0].text,'通过 pmbook CLI 更新字段：优先级');
  const mentionEdit=f.run('items','update','--id','WI-001','--summary','请 @小明(U-01) 再次核对');
  assert.equal(mentionEdit.status,0,mentionEdit.stderr);assert.deepEqual(JSON.parse(mentionEdit.stdout).item.participantIds,['U-01']);
 }finally{f.close()}
});

test('real Pinia and CLI priority edits agree on shared fields while retaining distinct activity/source behavior',async()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'pmbook-priority-dom-'));
 const {Window}=await import('happy-dom');const browser=new Window({url:'http://localhost/'});
 const globals=['window','document','Node','Element','HTMLElement','SVGElement','Event','localStorage','getComputedStyle'];
 const before=new Map(globals.map((key)=>[key,Object.getOwnPropertyDescriptor(globalThis,key)]));
 for(const key of globals)Object.defineProperty(globalThis,key,{configurable:true,writable:true,value:key==='window'?browser:key==='getComputedStyle'?browser.getComputedStyle.bind(browser):browser[key]});
 let server,store;const f=setup();
 try{
  const {createServer}=await import('vite');const {createPinia,setActivePinia}=await import('pinia');
  server=await createServer({configFile:path.resolve('vite.config.ts'),cacheDir:path.join(dir,'vite'),server:{middlewareMode:true,hmr:false,ws:false},appType:'custom',logLevel:'silent'});
  const {usePmBookStore}=await server.ssrLoadModule('/src/stores/pmbook.ts');setActivePinia(createPinia());store=usePmBookStore();
  const initial=readWorkspaceFromDb(f.db);store.$patch(initial);const prior=JSON.parse(JSON.stringify(store.workItems[0]));
  store.updateWorkItem('WI-001',{priority:'高'});const desktop=JSON.parse(JSON.stringify(store.workItems[0]));
  const result=f.run('items','update','--id','WI-001','--priority','高');assert.equal(result.status,0,result.stderr);const fromCli=JSON.parse(result.stdout).item;
  for(const field of ['priority','lastMovedAt','nonWorklogMovedAt','expectedFolderPath'])assert.equal(desktop[field],fromCli[field],field);
  assert.deepEqual(desktop.activities,prior.activities,'desktop must not add a CLI-style activity');assert.equal(desktop.updatedBy,prior.updatedBy);assert.equal(desktop.source,prior.source);
  assert.equal(fromCli.activities[0].text,'通过 pmbook CLI 更新字段：优先级');assert.equal(fromCli.updatedBy,'CLI');assert.equal(fromCli.source,'cli');
  store.updateWorkItem('WI-001',{priority:'无效'});assert.equal(store.workItems[0].priority,'高');
  const bad=f.run('items','update','--id','WI-001','--priority','无效');assert.notEqual(bad.status,0);assert.match(bad.stderr,/priority/);
 }finally{
  if(store)store.$dispose();if(server)await server.close();await browser.happyDOM.abort();
  for(const [key,desc] of before)if(desc)Object.defineProperty(globalThis,key,desc);else delete globalThis[key];
  f.close();fs.rmSync(dir,{recursive:true,force:true});
 }
});
