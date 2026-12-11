'use strict';
const {test}=require('node:test');const assert=require('node:assert/strict');const fs=require('node:fs'),os=require('node:os'),path=require('node:path');const {_spawnSync}=require('node:child_process');
const {openDatabase,writeWorkspaceToDb,readWorkspaceFromDb,saveWorkspaceSafe,changeItemStatusAtomic,resetDatabaseContentsInPlace,replaceDatabaseContentsInPlace,getWorkspaceVersion}=require('../build/dist-electron/db.js');
const _cli=path.resolve(__dirname,'../scripts/pmbook-cli.mjs');
const {watchWorkspaceVersion}=require('../build/dist-electron/workspaceWatcher.js');

test('physical screenshot completing after external UID replacement never attaches to new same-ID item',{timeout:120000},async()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'pmbook-status-dom-')),file=path.join(dir,'workspace.db'),sampleFile=path.join(dir,'sample.db'),importFile=path.join(dir,'import.db'),db=openDatabase(file),sampleDb=openDatabase(sampleFile);
 const {Window}=await import('happy-dom');const browser=new Window({url:'http://localhost/'});
 const globals=['window','document','Document','ShadowRoot','Node','Element','HTMLElement','SVGElement','Event','localStorage','getComputedStyle'];const previous=new Map(globals.map((key)=>[key,Object.getOwnPropertyDescriptor(globalThis,key)]));
 for(const key of globals)Object.defineProperty(globalThis,key,{configurable:true,writable:true,value:key==='window'?browser:key==='getComputedStyle'?browser.getComputedStyle.bind(browser):browser[key]});
 const env={...process.env,HOME:dir,USERPROFILE:dir,PMBOOK_HOME:path.join(dir,'.pmbook'),APPDATA:path.join(dir,'appdata'),LOCALAPPDATA:path.join(dir,'local'),XDG_CONFIG_HOME:path.join(dir,'config'),XDG_DATA_HOME:path.join(dir,'data'),XDG_CACHE_HOME:path.join(dir,'cache'),TMPDIR:dir,NODE_NO_WARNINGS:'1'};delete env.PMBOOK_DATA;delete env.PMBOOK_DB;
 let watcher,listener;let server,store,app,mode='after',gate=null,release=null,entered=null,_changeCalls=0,_saveCalls=0;
 const _hold=(kind)=>{mode=kind;let notify;gate=new Promise((resolve)=>{release=resolve});const waiting=new Promise((resolve)=>{notify=resolve});entered=notify;return {waiting,release(){const done=release;gate=null;release=null;done?.()}}};
 browser.desktop={loadWorkspace:async(options)=>({data:readWorkspaceFromDb(options?.sampleMode?sampleDb:db),storagePath:options?.sampleMode?sampleFile:file,sampleMode:Boolean(options?.sampleMode),backups:[]}),saveWorkspace:async(data,options)=>{_saveCalls++;return {ok:true,...saveWorkspaceSafe(options?.sampleMode?sampleDb:db,data,options)}},onExternalWorkspaceChange:(cb)=>{listener=cb;return()=>{}},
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
  const data=createSeedWorkspace();data.workspaceUid='ws-command-dom';data.idSequences={};data.workItems=[{...data.workItems[0],id:'WI-001',title:'真实状态事项',ownerId:'U-01',relatedProjectIds:[],linkedItemIds:[],assignments:[],status:'未开始',activities:[],fileIds:[],participantIds:[],mentionParticipantsMigrated:true},{...data.workItems[1],id:'WI-002',title:'关联事项',participantIds:[],fileIds:[],mentionParticipantsMigrated:true}];data.worklogs=[];data.meetings=[];data.contracts=[];data.risks=[];data.milestones=[];data.signals=[];data.mentionTodos=[];data.reportSnapshots=[];
  data.projects.find((entry)=>entry.id==='P-001').rootPath=path.join(dir,'old-project');fs.mkdirSync(path.join(dir,'old-project'),{recursive:true});
  data.files.push({id:'F-TEST',projectId:'P-001',folder:'04',name:'测试文件.txt',size:'1 B',updatedAt:'2026-01-01',ext:'txt',status:'ok',acceptanceCode:'',linkedItems:[],preview:''});
  writeWorkspaceToDb(db,data);
  const sample=structuredClone(data);sample.workspaceUid='ws-sample-dom';sample.workItems[0].title='示例同号事项';sample.workItems[0].summary='示例库初始摘要';sample.workItems[0].status='待反馈';writeWorkspaceToDb(sampleDb,sample);
  const source=openDatabase(importFile);try{const imported=structuredClone(data);imported.workspaceUid='ws-source-dom';imported.workItems[0].title='导入同号事项';imported.workItems[0].ownerId='U-02';imported.workItems[0].status='待反馈';writeWorkspaceToDb(source,imported)}finally{source.close()}
  watcher=watchWorkspaceVersion(file,()=>getWorkspaceVersion(db),(info)=>listener?.({sampleMode:false,...info}),30);
  const pinia=createPinia();setActivePinia(pinia);store=usePmBookStore();assert.equal(await store.hydrate(),true);await store.flushPendingPersistence();store.openInspector('item','WI-001');
  const target=browser.document.createElement('div');browser.document.body.append(target);app=vue.createApp(inspector);app.use(pinia);app.provide(vue.ssrContextKey,{modules:new Set()});app.mount(target);await vue.nextTick();
  let enteredDisk,releaseDisk;
  const enteredPromise=new Promise((resolve)=>{enteredDisk=resolve});
  const diskGate=new Promise((resolve)=>{releaseDisk=resolve});
  let savedPath='';
  browser.desktop.savePastedImage=async(root,relativeDir,_dataUrl,name)=>{
    enteredDisk();await diskGate;
    const folder=path.join(root,relativeDir);fs.mkdirSync(folder,{recursive:true});
    savedPath=path.join(folder,name);fs.writeFileSync(savedPath,Buffer.from('isolated screenshot'));
    return {absolutePath:savedPath,relativePath:path.join(relativeDir,name),folder:relativeDir,name,size:'19 B',updatedAt:'2026-12-10'};
  };
  assert.equal(await store.flushPendingPersistence(),true);
  const oldUid=readWorkspaceFromDb(db).workspaceUid;
  const shot=store.pasteScreenshotToWorkItem('WI-001','data:image/png;base64,aGVsbG8=','旧工作区截图.png');
  await enteredPromise;
  replaceDatabaseContentsInPlace({targetDbPath:file,validatedSourceDbPath:importFile,currentBackupPath:path.join(dir,'external-before.db')});
  await waitUntil(()=>store.workItems[0]?.title==='导入同号事项','external replacement was not refreshed');
  const newUid=readWorkspaceFromDb(db).workspaceUid;assert.notEqual(newUid,oldUid);
  releaseDisk();
  assert.equal(await shot,null,'a file created for an old workspace must not attach to the new one');
  assert.ok(fs.existsSync(savedPath),'the already written physical file remains recoverable');
  assert.equal(await store.flushPendingPersistence(),true);
  const after=readWorkspaceFromDb(db);
  assert.equal(after.files.some((entry)=>entry.name==='旧工作区截图.png'),false);
  assert.equal(after.workItems.find((entry)=>entry.id==='WI-001').fileIds.length,0);

 }finally{
  gate=null;release?.();release=null;watcher?.close();app?.unmount();if(store)await store.flushPendingPersistence();store?.$dispose();await server?.close();await browser.happyDOM.close();db.close();sampleDb.close();for(const [key,desc] of previous){if(desc)Object.defineProperty(globalThis,key,desc);else delete globalThis[key]}fs.rmSync(dir,{recursive:true,force:true,maxRetries:5,retryDelay:50});
 }
});
