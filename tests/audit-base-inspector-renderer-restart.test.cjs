'use strict';
const {test}=require('node:test');const assert=require('node:assert/strict');const fs=require('node:fs'),os=require('node:os'),path=require('node:path');const {_spawnSync}=require('node:child_process');
const {openDatabase,writeWorkspaceToDb,readWorkspaceFromDb,saveWorkspaceSafe,changeItemStatusAtomic,resetDatabaseContentsInPlace,replaceDatabaseContentsInPlace}=require('../build/dist-electron/db.js');
const _cli=path.resolve(__dirname,'../scripts/pmbook-cli.mjs');

test('independent inspector renderer-restart',{timeout:120000},async()=>{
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
 const waitUntil=async(fn,description)=>{for(let i=0;i<400&&!fn();i++)await new Promise((resolve)=>setTimeout(resolve,10));assert.ok(fn(),description)};
 try{
  const {parse,compileScript,compileTemplate}=require('vue/compiler-sfc'),ts=require('typescript');const vue=await import('vue');const {createPinia,setActivePinia}=await import('pinia');const {createServer}=await import('vite');
  server=await createServer({configFile:path.resolve('vite.config.ts'),cacheDir:path.join(dir,'vite'),server:{middlewareMode:true,hmr:false,ws:false,watch:null},appType:'custom',logLevel:'silent'});
  async function load(filePath){const descriptor=parse(fs.readFileSync(path.resolve(`.${filePath}`),'utf8')).descriptor;const bindings=compileScript(descriptor,{id:filePath}).bindings;const compiled=compileTemplate({source:descriptor.template.content,filename:filePath,id:filePath,compilerOptions:{mode:'function',bindingMetadata:bindings}});assert.deepEqual(compiled.errors,[]);const component=(await server.ssrLoadModule(filePath)).default;component.render=new Function('Vue',ts.transpileModule(compiled.code,{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText)(vue);return component;}
  for(const filePath of ['/src/components/MentionEditor.vue','/src/components/MentionText.vue','/src/components/RecurringOccurrenceInput.vue','/src/features/inspector/RecurringItemEditor.vue'])await load(filePath);
  const inspector=await load('/src/components/InspectorPanel.vue');const {usePmBookStore}=await server.ssrLoadModule('/src/stores/pmbook.ts');const {createSeedWorkspace}=await server.ssrLoadModule('/src/data/seed.ts');
  const data=createSeedWorkspace();data.workspaceUid='ws-command-dom';data.idSequences={};data.workItems=[{...data.workItems[0],id:'WI-001',title:'真实状态事项',status:'未开始',activities:[{id:'ACT-old',date:'2026-01-01',actor:'U-ME',kind:'progress',text:'历史推进',attachmentFileIds:['F-old'],mentions:['U-old']}],fileIds:['F-old'],participantIds:[],mentionParticipantsMigrated:true}];data.worklogs=[];data.files=[];data.meetings=[];data.contracts=[];data.risks=[];data.milestones=[];data.signals=[];data.mentionTodos=[];data.reportSnapshots=[];
  writeWorkspaceToDb(db,data);
  const sample=structuredClone(data);sample.workspaceUid='ws-sample-dom';sample.workItems[0].title='示例同号事项';sample.workItems[0].status='待反馈';writeWorkspaceToDb(sampleDb,sample);
  const source=openDatabase(importFile);try{const imported=structuredClone(data);imported.workspaceUid='ws-source-dom';imported.workItems[0].title='导入同号事项';imported.workItems[0].status='待反馈';writeWorkspaceToDb(source,imported)}finally{source.close()}
  const pinia=createPinia();setActivePinia(pinia);store=usePmBookStore();assert.equal(await store.hydrate(),true);await store.flushPendingPersistence();store.openInspector('item','WI-001');
  const target=browser.document.createElement('div');browser.document.body.append(target);app=vue.createApp(inspector);app.use(pinia);app.provide(vue.ssrContextKey,{modules:new Set()});app.mount(target);await vue.nextTick();
  // Simulate a renderer restart with cleared localStorage and recover the
  // unsaved editor from real draft files under an explicit temporary home.
  const home=path.join(dir,'isolated-home');const draftFs=require('../build/dist-electron/pmbookHome.js');
  browser.desktop.saveDraftFile=async(key,payload,ts)=>draftFs.saveDraftFile(key,payload,home,ts);
  browser.desktop.clearDraftFile=async(key,ts)=>draftFs.clearDraftFile(key,home,ts);
  browser.desktop.loadAllDraftFiles=async()=>draftFs.loadAllDraftFilesWithMeta(home);
  const local='应用重开后需要恢复的摘要';const summary=target.querySelector('[aria-label="事项摘要"]');assert.ok(summary);summary.value=local;summary.dispatchEvent(new browser.Event('input',{bubbles:true}));await vue.nextTick();
  await waitUntil(()=>Object.values(draftFs.loadAllDraftFilesWithMeta(home)).some((entry)=>JSON.stringify(entry).includes(local)),'unsaved editor draft was not saved to disk');
  app.unmount();app=null;store.$dispose();await server.close();browser.localStorage.clear();
  server=await createServer({configFile:path.resolve('vite.config.ts'),cacheDir:path.join(dir,'vite-after-restart'),server:{middlewareMode:true,hmr:false,ws:false,watch:null},appType:'custom',logLevel:'silent'});
  for(const filePath of ['/src/components/MentionEditor.vue','/src/components/MentionText.vue','/src/components/RecurringOccurrenceInput.vue','/src/features/inspector/RecurringItemEditor.vue'])await load(filePath);
  const inspector2=await load('/src/components/InspectorPanel.vue');const reloadedModule=await server.ssrLoadModule('/src/stores/pmbook.ts');const pinia2=createPinia();setActivePinia(pinia2);store=reloadedModule.usePmBookStore();
  assert.equal(await store.hydrate(),true);store.openInspector('item','WI-001');app=vue.createApp(inspector2);app.use(pinia2);app.provide(vue.ssrContextKey,{modules:new Set()});app.mount(target);await vue.nextTick();
  assert.equal(target.querySelector('[aria-label="事项摘要"]').value,local,'disk draft not recovered after renderer restart');
 }finally{
  gate=null;release?.();release=null;app?.unmount();if(store)await store.flushPendingPersistence();store?.$dispose();await server?.close();await browser.happyDOM.close();db.close();sampleDb.close();for(const [key,desc] of previous){if(desc)Object.defineProperty(globalThis,key,desc);else delete globalThis[key]}fs.rmSync(dir,{recursive:true,force:true,maxRetries:5,retryDelay:50});
 }
});
