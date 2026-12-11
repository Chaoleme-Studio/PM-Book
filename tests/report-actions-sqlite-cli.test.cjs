'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {spawnSync}=require('node:child_process');
const {openDatabase,readWorkspaceFromDb,writeWorkspaceToDb,saveWorkspaceSafe}=require('../build/dist-electron/db.js');
const cli=path.resolve(__dirname,'../scripts/pmbook-cli.mjs');

test('report actions preserve snapshot data, project assignment and concurrent CLI edits through SQLite',{timeout:120000},async()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'pmbook-report-actions-')),file=path.join(dir,'workspace.db'),db=openDatabase(file);
 const {Window}=await import('happy-dom');const browser=new Window({url:'http://localhost/'});
 const globals=['window','document','Document','Node','Element','HTMLElement','SVGElement','Event','localStorage','getComputedStyle'];
 const previous=new Map(globals.map((key)=>[key,Object.getOwnPropertyDescriptor(globalThis,key)]));
 for(const key of globals)Object.defineProperty(globalThis,key,{configurable:true,writable:true,value:key==='window'?browser:key==='getComputedStyle'?browser.getComputedStyle.bind(browser):browser[key]});
 const env={...process.env,HOME:dir,USERPROFILE:dir,PMBOOK_HOME:path.join(dir,'.pmbook'),APPDATA:path.join(dir,'appdata'),LOCALAPPDATA:path.join(dir,'local'),XDG_CONFIG_HOME:path.join(dir,'config'),XDG_DATA_HOME:path.join(dir,'data'),XDG_CACHE_HOME:path.join(dir,'cache'),TMPDIR:dir,NODE_NO_WARNINGS:'1'};delete env.PMBOOK_DATA;delete env.PMBOOK_DB;
 const run=(...args)=>spawnSync(process.execPath,[cli,...args,'--data',file,'--json'],{encoding:'utf8',env});
 const ok=(r)=>{assert.equal(r.status,0,`stdout: ${r.stdout}\nstderr: ${r.stderr}`);return JSON.parse(r.stdout)};
 let server,store,gate=null,entered=null,releaseCurrent=null,rejectSave=false;
 browser.desktop={loadWorkspace:async()=>({data:readWorkspaceFromDb(db),storagePath:file,sampleMode:false,backups:[]}),
  saveWorkspace:async(data,options)=>{if(entered){entered();entered=null;}if(gate)await gate;if(rejectSave)return {ok:false,error:'模拟报告保存失败'};return {ok:true,...saveWorkspaceSafe(db,data,options)};},onExternalWorkspaceChange:()=>()=>{}};
 const holdSave=()=>{let notify;gate=new Promise((resolve)=>{releaseCurrent=resolve});const waiting=new Promise((resolve)=>{notify=resolve});entered=notify;return {waiting,release(){gate=null;releaseCurrent?.();releaseCurrent=null}}};
 try{
  const {createPinia,setActivePinia}=await import('pinia');const {createServer}=await import('vite');
  server=await createServer({configFile:path.resolve('vite.config.ts'),cacheDir:path.join(dir,'vite'),server:{middlewareMode:true,hmr:false,ws:false,watch:null},appType:'custom',logLevel:'silent'});
  const {usePmBookStore}=await server.ssrLoadModule('/src/stores/pmbook.ts');const {createSeedWorkspace}=await server.ssrLoadModule('/src/data/seed.ts');
  const data=createSeedWorkspace();data.workspaceUid='ws-report-actions';
  data.worklogs=[{id:'WL-A',date:'2026-12-09',personId:'U-ME',projectId:'P-001',itemId:'WI-001',hours:2.25,note:'已完成事项',entryType:'actual'},
   {id:'WL-B',date:'2026-12-09',personId:'U-ME',projectId:'P-001',itemId:'',meetingId:'MTG-001',meetingTitle:'合同对接会',hours:9,note:'计划中的会议',entryType:'planned'},
   {id:'WL-C',date:'2026-12-10',personId:'U-ME',projectId:'P-001',itemId:'WI-001',hours:null,note:'待补',entryType:'actual'}];
  const savedEntry={date:'2026-12-09',personId:'U-ME',projectId:'P-001',itemId:'WI-001',meetingId:'MTG-001',meetingTitle:'合同对接会',meetingOccurrenceDate:'2026-12-09',hours:2.25,note:'会议原始记录'};
  const refs={projectIds:['P-001'],personIds:['U-ME'],itemIds:['WI-001'],milestoneIds:['MS-001'],riskIds:['RSK-001']};
  data.reportSnapshots=[{id:'SNAP-OLD',kind:'weekly',period:'历史周报',createdAt:'2026-12-09',totalHours:2.25,totalDays:.28,summary:'历史摘要',markdown:'# 原始纪要',entries:[savedEntry],referenceIds:refs}];
  writeWorkspaceToDb(db,data);setActivePinia(createPinia());store=usePmBookStore();assert.equal(await store.hydrate(),true);
  store.freezeWeeklySnapshot('P-001','2026-12-09',{personId:'U-ME',milestoneIds:['MS-001','MS-001'],riskIds:['RSK-001']});
  const weekly=store.reportSnapshots[0];assert.equal(weekly.totalHours,2.3);assert.equal(weekly.entries.length,3);assert.deepEqual(weekly.referenceIds.projectIds,['P-001']);assert.deepEqual(weekly.referenceIds.milestoneIds,['MS-001']);
  store.freezeMonthlySnapshot('2026-12','P-001',{personId:'U-ME'});const monthly=store.reportSnapshots[0];assert.equal(monthly.totalHours,2.25);assert.equal(monthly.entries.length,3);
  const created=store.createReport({preserveSourceProject:true,source:{period:'复制来源',summary:'原始摘要',entries:[savedEntry],referenceIds:refs,totalHours:2.25,totalDays:.28},contentHtml:'<p>初始正文</p>'});
  const temporaryId='U-TMP-0123456789abcdef0123456789abcdef';
  const mentionReport=store.createReport({contentHtml:`<p>请 <span class="pm-mention" data-person-id="${temporaryId}">@临时访客</span> 复核</p>`});
  assert.ok(store.people.some((person)=>person.id===temporaryId&&person.name==='临时访客'&&person.temporary));
  store.deleteReport(mentionReport.id);
  assert.equal(Object.hasOwn(created,'reportProjectId'),false);assert.equal(await store.flushPendingPersistence(),true);
  const disk=readWorkspaceFromDb(db),stored=disk.reportSnapshots.find((report)=>report.id===created.id);assert.equal(Object.hasOwn(stored,'reportProjectId'),false);assert.deepEqual(stored.entries,[savedEntry]);
  let view=ok(run('reports','get','--id',created.id));assert.equal(view.sourceProjectId,'P-001');assert.deepEqual(view.originalSnapshot.entries,[savedEntry]);
  const held=holdSave();store.updateReport(created.id,{contentHtml:'<p>本地正文</p>'});const save=store.flushPendingPersistence();await held.waiting;
  const external=ok(run('reports','update','--id',created.id,'--if-version',view.version,'--title','CLI 标题')).report;
  store.updateReport(created.id,{tags:['保存中新增'],projectId:''});held.release();assert.equal(await save,true);
  view=ok(run('reports','get','--id',created.id));assert.equal(view.title,'CLI 标题');assert.equal(view.contentHtml,'<p>本地正文</p>');assert.deepEqual(view.tags,['保存中新增']);assert.equal(view.projectAssignment,'explicit');assert.equal(view.projectId,'');
  assert.deepEqual(view.originalSnapshot.entries,[savedEntry]);assert.deepEqual(view.originalSnapshot.referenceIds,refs);assert.notEqual(view.version,external.version);
  const held2=holdSave();store.updateReport(created.id,{contentHtml:'<p>本地冲突正文</p>'});const save2=store.flushPendingPersistence();await held2.waiting;
  const beforeConflict=ok(run('reports','get','--id',created.id));ok(run('reports','update','--id',created.id,'--if-version',beforeConflict.version,'--content','CLI 冲突正文'));
  held2.release();assert.equal(await save2,true);
  const after=readWorkspaceFromDb(db).reportSnapshots;const main=after.find((report)=>report.id===created.id);const conflict=after.find((report)=>report.reportTitle?.includes('外部修改冲突副本'));
  assert.equal(main.reportContentHtml,'<p>本地冲突正文</p>');assert.ok(conflict);assert.equal(conflict.reportContentHtml,'<p>CLI 冲突正文</p>');assert.deepEqual(conflict.entries,[savedEntry]);
  rejectSave=true;store.updateReport(created.id,{contentHtml:'<p>失败后仍保留</p>'});assert.equal(await store.flushPendingPersistence(),false);assert.equal(store.reportSnapshots.find((r)=>r.id===created.id).reportContentHtml,'<p>失败后仍保留</p>');assert.equal(readWorkspaceFromDb(db).reportSnapshots.find((r)=>r.id===created.id).reportContentHtml,'<p>本地冲突正文</p>');
  rejectSave=false;assert.equal(await store.flushPendingPersistence(),true);assert.equal(readWorkspaceFromDb(db).reportSnapshots.find((r)=>r.id===created.id).reportContentHtml,'<p>失败后仍保留</p>');
 }finally{
  rejectSave=false;gate=null;releaseCurrent?.();releaseCurrent=null;if(store)await store.flushPendingPersistence();store?.$dispose();await server?.close();await browser.happyDOM.close();db.close();for(const [key,desc] of previous){if(desc)Object.defineProperty(globalThis,key,desc);else delete globalThis[key]}fs.rmSync(dir,{recursive:true,force:true,maxRetries:5,retryDelay:50});
 }
});
