'use strict';
const {test}=require('node:test');const assert=require('node:assert/strict');const fs=require('node:fs'),os=require('node:os'),path=require('node:path');const {_spawnSync}=require('node:child_process');
const {openDatabase,writeWorkspaceToDb,readWorkspaceFromDb,saveWorkspaceSafe,changeItemStatusAtomic,resetDatabaseContentsInPlace,replaceDatabaseContentsInPlace}=require('../build/dist-electron/db.js');
const _cli=path.resolve(__dirname,'../scripts/pmbook-cli.mjs');

test('assignment draft stays in its workspace and recovered executor requires confirmation',{timeout:120000},async()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'pmbook-status-dom-')),file=path.join(dir,'workspace.db'),sampleFile=path.join(dir,'sample.db'),importFile=path.join(dir,'import.db'),db=openDatabase(file),sampleDb=openDatabase(sampleFile);
 const {Window}=await import('happy-dom');const browser=new Window({url:'http://localhost/'});
 const globals=['window','document','Document','ShadowRoot','Node','Element','HTMLElement','SVGElement','Event','localStorage','getComputedStyle'];const previous=new Map(globals.map((key)=>[key,Object.getOwnPropertyDescriptor(globalThis,key)]));
 for(const key of globals)Object.defineProperty(globalThis,key,{configurable:true,writable:true,value:key==='window'?browser:key==='getComputedStyle'?browser.getComputedStyle.bind(browser):browser[key]});
 const env={...process.env,HOME:dir,USERPROFILE:dir,PMBOOK_HOME:path.join(dir,'.pmbook'),APPDATA:path.join(dir,'appdata'),LOCALAPPDATA:path.join(dir,'local'),XDG_CONFIG_HOME:path.join(dir,'config'),XDG_DATA_HOME:path.join(dir,'data'),XDG_CACHE_HOME:path.join(dir,'cache'),TMPDIR:dir,NODE_NO_WARNINGS:'1'};delete env.PMBOOK_DATA;delete env.PMBOOK_DB;
 let server,store,app,mode='after',gate=null,release=null,entered=null,_changeCalls=0,_saveCalls=0;
 const _hold=(kind)=>{mode=kind;let notify;gate=new Promise((resolve)=>{release=resolve});const waiting=new Promise((resolve)=>{notify=resolve});entered=notify;return {waiting,release(){const done=release;gate=null;release=null;done?.()}}};
 browser.desktop={loadWorkspace:async(options)=>({data:readWorkspaceFromDb(options?.sampleMode?sampleDb:db),storagePath:options?.sampleMode?sampleFile:file,sampleMode:Boolean(options?.sampleMode),backups:[]}),saveWorkspace:async(data,options)=>{_saveCalls++;return {ok:true,...saveWorkspaceSafe(options?.sampleMode?sampleDb:db,data,options)}},onExternalWorkspaceChange:()=>()=>{},
  resetWorkspace:async(options)=>({ok:true,...resetDatabaseContentsInPlace({targetDbPath:options.sampleMode?sampleFile:file,emptyWorkspace:options.emptyWorkspace})}),
  importDatabase:async(source)=>({ok:true,...replaceDatabaseContentsInPlace({targetDbPath:file,validatedSourceDbPath:source,currentBackupPath:path.join(dir,'before-import.db')}),dbPath:file}),
  changeItemStatus:async(request)=>{_changeCalls++;const connection=request.sampleMode?sampleDb:db;if(mode==='before'){entered?.();entered=null;await gate;if(Boolean(request.sampleMode)!==Boolean(store.isSampleMode))throw new Error('当前工作区已切换');return changeItemStatusAtomic(connection,request)}const result=changeItemStatusAtomic(connection,request);entered?.();entered=null;await gate;return result}};
 const _waitUntil=async(fn,description)=>{for(let i=0;i<400&&!fn();i++)await new Promise((resolve)=>setTimeout(resolve,10));assert.ok(fn(),description)};
 try{
  const {parse,compileScript,compileTemplate}=require('vue/compiler-sfc'),ts=require('typescript');const vue=await import('vue');const {createPinia,setActivePinia}=await import('pinia');const {createServer}=await import('vite');
  server=await createServer({configFile:path.resolve('vite.config.ts'),cacheDir:path.join(dir,'vite'),server:{middlewareMode:true,hmr:false,ws:false,watch:null},appType:'custom',logLevel:'silent'});
  async function load(filePath){const descriptor=parse(fs.readFileSync(path.resolve(`.${filePath}`),'utf8')).descriptor;const bindings=compileScript(descriptor,{id:filePath}).bindings;const compiled=compileTemplate({source:descriptor.template.content,filename:filePath,id:filePath,compilerOptions:{mode:'function',bindingMetadata:bindings}});assert.deepEqual(compiled.errors,[]);const component=(await server.ssrLoadModule(filePath)).default;component.render=new Function('Vue',ts.transpileModule(compiled.code,{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText)(vue);return component;}
  for(const filePath of ['/src/components/MentionEditor.vue','/src/components/MentionText.vue','/src/components/RecurringOccurrenceInput.vue','/src/features/inspector/RecurringItemEditor.vue'])await load(filePath);
  const inspector=await load('/src/components/InspectorPanel.vue');const {usePmBookStore}=await server.ssrLoadModule('/src/stores/pmbook.ts');const {createSeedWorkspace}=await server.ssrLoadModule('/src/data/seed.ts');
  const data=createSeedWorkspace();data.workspaceUid='ws-command-dom';data.idSequences={};data.workItems=[{...data.workItems[0],id:'WI-001',title:'真实状态事项',ownerId:'U-01',assignments:[],status:'未开始',activities:[{id:'ACT-old',date:'2026-01-01',actor:'U-ME',kind:'progress',text:'历史推进',attachmentFileIds:['F-old'],mentions:['U-old']}],fileIds:['F-old'],participantIds:[],mentionParticipantsMigrated:true}];data.worklogs=[];data.files=[];data.meetings=[];data.contracts=[];data.risks=[];data.milestones=[];data.signals=[];data.mentionTodos=[];data.reportSnapshots=[];
  writeWorkspaceToDb(db,data);
  const sample=structuredClone(data);sample.workspaceUid='ws-sample-dom';sample.workItems[0].title='示例同号事项';sample.workItems[0].ownerId='U-02';sample.workItems[0].summary='示例库初始摘要';sample.workItems[0].status='待反馈';writeWorkspaceToDb(sampleDb,sample);
  const source=openDatabase(importFile);try{const imported=structuredClone(data);imported.workspaceUid='ws-source-dom';imported.workItems[0].title='导入同号事项';imported.workItems[0].status='待反馈';writeWorkspaceToDb(source,imported)}finally{source.close()}
  const pinia=createPinia();setActivePinia(pinia);store=usePmBookStore();assert.equal(await store.hydrate(),true);await store.flushPendingPersistence();store.openInspector('item','WI-001');
  const target=browser.document.createElement('div');browser.document.body.append(target);app=vue.createApp(inspector);app.use(pinia);app.provide(vue.ssrContextKey,{modules:new Set()});app.mount(target);await vue.nextTick();
  const task=()=>target.querySelector('[placeholder="输入具体分工内容..."]');
  const due=()=>target.querySelector('[aria-label="分工目标日期（可选）"]');
  const assignee=()=>target.querySelector('[aria-label="分工执行人"]');
  const set=async(element,value,event='input')=>{assert.ok(element);element.value=value;element.dispatchEvent(new browser.Event(event,{bubbles:true}));await vue.nextTick()};
  const remount=async()=>{app?.unmount();app=vue.createApp(inspector);app.use(pinia);app.provide(vue.ssrContextKey,{modules:new Set()});app.mount(target);await vue.nextTick()};
  await set(assignee(),'U-04','change');await set(task(),'正式库分工草稿');await set(due(),'2027-03-07');
  await store.enterSampleWorkspace();await vue.nextTick();await remount();store.openInspector('item','WI-001');await vue.nextTick();
  assert.equal(assignee().value,'U-02');assert.equal(task().value,'');assert.equal(due().value,'');
  await set(task(),'示例库分工草稿');await store.exitSampleWorkspace();await vue.nextTick();await remount();store.openInspector('item','WI-001');await vue.nextTick();
  assert.equal(task().value,'正式库分工草稿');assert.equal(due().value,'2027-03-07');assert.equal(assignee().value,'U-01');
  const confirm=[...target.querySelectorAll('button')].find(button=>button.textContent.includes('确认执行人'));assert.ok(confirm,'restored explicit person needs confirmation');
  assert.ok(target.textContent.includes('原执行人：王昊'),'the prior person name should be visible for review');
  task().closest('form').dispatchEvent(new browser.Event('submit',{bubbles:true,cancelable:true}));await vue.nextTick();assert.equal(store.workItems[0].assignments.length,0,'unconfirmed person must not be submitted');
  await set(assignee(),'U-04','change');task().closest('form').dispatchEvent(new browser.Event('submit',{bubbles:true,cancelable:true}));await vue.nextTick();
  assert.equal(store.workItems[0].assignments[0].personId,'U-04');assert.equal(store.workItems[0].assignments[0].task,'正式库分工草稿');

 }finally{
  gate=null;release?.();release=null;app?.unmount();if(store)await store.flushPendingPersistence();store?.$dispose();await server?.close();await browser.happyDOM.close();db.close();sampleDb.close();for(const [key,desc] of previous){if(desc)Object.defineProperty(globalThis,key,desc);else delete globalThis[key]}fs.rmSync(dir,{recursive:true,force:true,maxRetries:5,retryDelay:50});
 }
});
