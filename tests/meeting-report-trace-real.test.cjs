'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {spawnSync}=require('node:child_process');
const {openDatabase,readWorkspaceFromDb,writeWorkspaceToDb,saveWorkspaceSafe}=require('../build/dist-electron/db.js');
const cli=path.resolve(__dirname,'../scripts/pmbook-cli.mjs');

test('UI report retains two same-day meeting occurrences without a work item through SQLite and CLI',{timeout:120000},async()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'pmbook-meeting-trace-')),file=path.join(dir,'workspace.db'),db=openDatabase(file);
 const {Window}=await import('happy-dom');const browser=new Window({url:'http://localhost/'});
 const globals=['window','document','Document','ShadowRoot','Node','Element','HTMLElement','HTMLSelectElement','SVGElement','Event','DOMParser','localStorage','getComputedStyle'];
 const previous=new Map(globals.map((key)=>[key,Object.getOwnPropertyDescriptor(globalThis,key)]));
 for(const key of globals)Object.defineProperty(globalThis,key,{configurable:true,writable:true,value:key==='window'?browser:key==='getComputedStyle'?browser.getComputedStyle.bind(browser):browser[key]});
 const env={...process.env,HOME:dir,USERPROFILE:dir,PMBOOK_HOME:path.join(dir,'.pmbook'),APPDATA:path.join(dir,'appdata'),LOCALAPPDATA:path.join(dir,'local'),XDG_CONFIG_HOME:path.join(dir,'config'),XDG_DATA_HOME:path.join(dir,'data'),XDG_CACHE_HOME:path.join(dir,'cache'),TMPDIR:dir,NODE_NO_WARNINGS:'1'};delete env.PMBOOK_DATA;delete env.PMBOOK_DB;
 let server,store,app;
 browser.desktop={loadWorkspace:async()=>({data:readWorkspaceFromDb(db),storagePath:file,sampleMode:false,backups:[]}),saveWorkspace:async(data,options)=>({ok:true,...saveWorkspaceSafe(db,data,options)}),onExternalWorkspaceChange:()=>()=>{}};
 try{
  const {parse,compileScript,compileTemplate}=require('vue/compiler-sfc');const ts=require('typescript');const vue=await import('vue');const {createPinia,setActivePinia}=await import('pinia');const {createServer}=await import('vite');
  server=await createServer({configFile:path.resolve('vite.config.ts'),cacheDir:path.join(dir,'vite'),server:{middlewareMode:true,hmr:false,ws:false,watch:null},appType:'custom',logLevel:'silent'});
  async function load(filePath){const descriptor=parse(fs.readFileSync(path.resolve(`.${filePath}`),'utf8')).descriptor;const bindings=compileScript(descriptor,{id:filePath}).bindings;const compiled=compileTemplate({source:descriptor.template.content,filename:filePath,id:filePath,compilerOptions:{mode:'function',bindingMetadata:bindings}});assert.deepEqual(compiled.errors,[]);const component=(await server.ssrLoadModule(filePath)).default;component.render=new Function('Vue',ts.transpileModule(compiled.code,{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText)(vue);return component;}
  const stats=await load('/src/components/ReportStatistics.vue'),notes=await load('/src/views/NotesView.vue');
  const {usePmBookStore,todayStr}=await server.ssrLoadModule('/src/stores/pmbook.ts');const {createSeedWorkspace}=await server.ssrLoadModule('/src/data/seed.ts');
  const anchor=new Date(`${todayStr()}T00:00:00Z`),day=anchor.getUTCDay()||7;anchor.setUTCDate(anchor.getUTCDate()+5-day);const sameDay=anchor.toISOString().slice(0,10);anchor.setUTCDate(anchor.getUTCDate()-7);const prior=anchor.toISOString().slice(0,10);
  const data=createSeedWorkspace();data.workspaceUid='ws-meeting-report-trace';data.notes=[];
  data.meetings=[{...data.meetings[0],id:'MTG-series',title:'周期合同对接会',date:`${prior} 09:00`,recurrence:{frequency:'weekly',exceptions:{[prior]:sameDay}}}];
  data.worklogs=[{id:'WL-M1',date:sameDay,personId:'U-ME',projectId:'',itemId:'',meetingId:'MTG-series',meetingTitle:'旧标题',meetingOccurrenceDate:prior,hours:2,note:'第一场',entryType:'actual'},
   {id:'WL-M2',date:sameDay,personId:'U-ME',projectId:'',itemId:'',meetingId:'MTG-series',meetingTitle:'旧标题',meetingOccurrenceDate:sameDay,hours:3,note:'第二场',entryType:'actual'}];
  data.reportSnapshots=[];writeWorkspaceToDb(db,data);const pinia=createPinia();setActivePinia(pinia);store=usePmBookStore();assert.equal(await store.hydrate(),true);
  const target=browser.document.createElement('div');browser.document.body.append(target);let reportId='';
  app=vue.createApp(stats,{onCreated:(id)=>{reportId=id}});app.use(pinia);app.provide(vue.ssrContextKey,{modules:new Set()});app.mount(target);
  const flush=async()=>{await vue.nextTick();await vue.nextTick();await vue.nextTick()};await flush();
  assert.match(target.textContent,/周期合同对接会/);assert.ok(target.textContent.includes(`原场次 ${prior}`));
  const save=[...target.querySelectorAll('button')].find((button)=>button.textContent.includes('保存为可编辑报告'));assert.ok(save);save.click();await flush();assert.ok(reportId);assert.equal(await store.flushPendingPersistence(),true);
  const persisted=readWorkspaceFromDb(db).reportSnapshots.find((report)=>report.id===reportId);assert.ok(persisted);const first=persisted.entries.find((entry)=>entry.worklogId==='WL-M1'),second=persisted.entries.find((entry)=>entry.worklogId==='WL-M2');
  for(const entry of [first,second]){assert.equal(entry.itemId,'');assert.equal(entry.meetingId,'MTG-series');assert.equal(entry.meetingTitle,'周期合同对接会');assert.equal(entry.meetingActualDate,sameDay)}
  assert.equal(first.meetingOccurrenceDate,prior);assert.equal(second.meetingOccurrenceDate,sameDay);
  const result=spawnSync(process.execPath,[cli,'reports','get','--id',reportId,'--data',file,'--json'],{encoding:'utf8',env});assert.equal(result.status,0,result.stderr);assert.deepEqual(JSON.parse(result.stdout).originalSnapshot.entries,persisted.entries);
  // Removing the meeting does not remove its frozen report provenance.
  store.meetings=[];store.updateReport(reportId,{title:'会议来源验证'});assert.equal(await store.flushPendingPersistence(),true);assert.equal(readWorkspaceFromDb(db).meetings.length,0);
  app.unmount();app=vue.createApp(notes,{reports:true,selectedReportId:reportId});app.use(pinia);app.provide(vue.ssrContextKey,{modules:new Set()});app.mount(target);await flush();
  assert.match(target.textContent,/周期合同对接会/);assert.ok(target.textContent.includes(`场次 ${sameDay}`));assert.ok(target.textContent.includes(`原场次 ${prior}`));assert.ok(target.textContent.includes('WL-M1'));assert.ok(target.textContent.includes('WL-M2'));
 }finally{
  app?.unmount();if(store)await store.flushPendingPersistence();store?.$dispose();await server?.close();await browser.happyDOM.close();db.close();for(const [key,desc] of previous){if(desc)Object.defineProperty(globalThis,key,desc);else delete globalThis[key]}fs.rmSync(dir,{recursive:true,force:true,maxRetries:5,retryDelay:50});
 }
});
