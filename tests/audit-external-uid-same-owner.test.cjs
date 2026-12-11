'use strict';
const {test}=require('node:test');const assert=require('node:assert/strict');const fs=require('node:fs'),os=require('node:os'),path=require('node:path');const {_spawnSync}=require('node:child_process');
const {openDatabase,writeWorkspaceToDb,readWorkspaceFromDb,saveWorkspaceSafe,changeItemStatusAtomic,resetDatabaseContentsInPlace,replaceDatabaseContentsInPlace,getWorkspaceVersion}=require('../build/dist-electron/db.js');
const _cli=path.resolve(__dirname,'../scripts/pmbook-cli.mjs');
const {watchWorkspaceVersion}=require('../build/dist-electron/workspaceWatcher.js');

test('external UID replacement isolates inspector controls even when owner and item ID coincide',{timeout:120000},async()=>{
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
  data.files.push({id:'F-TEST',projectId:'P-001',folder:'04',name:'测试文件.txt',size:'1 B',updatedAt:'2026-01-01',ext:'txt',status:'ok',acceptanceCode:'',linkedItems:[],preview:''});
  writeWorkspaceToDb(db,data);
  const sample=structuredClone(data);sample.workspaceUid='ws-sample-dom';sample.workItems[0].title='示例同号事项';sample.workItems[0].summary='示例库初始摘要';sample.workItems[0].status='待反馈';writeWorkspaceToDb(sampleDb,sample);
  const source=openDatabase(importFile);try{const imported=structuredClone(data);imported.workspaceUid='ws-source-dom';imported.workItems[0].title='导入同号事项';imported.workItems[0].ownerId='U-01';imported.workItems[0].status='待反馈';writeWorkspaceToDb(source,imported)}finally{source.close()}
  watcher=watchWorkspaceVersion(file,()=>getWorkspaceVersion(db),(info)=>listener?.({sampleMode:false,...info}),30);
  const pinia=createPinia();setActivePinia(pinia);store=usePmBookStore();assert.equal(await store.hydrate(),true);await store.flushPendingPersistence();store.openInspector('item','WI-001');
  const target=browser.document.createElement('div');browser.document.body.append(target);app=vue.createApp(inspector);app.use(pinia);app.provide(vue.ssrContextKey,{modules:new Set()});app.mount(target);await vue.nextTick();
  const asg=()=>target.querySelector('[aria-label="分工执行人"]');
  const asgTask=()=>target.querySelector('[placeholder="输入具体分工内容..."]');
  const asgDue=()=>target.querySelector('[aria-label="分工目标日期（可选）"]');
  assert.equal(asg().value,'U-01');
  asg().value='U-04';asg().dispatchEvent(new browser.Event('change',{bubbles:true}));await vue.nextTick();
  asgTask().value='旧库未提交分工';asgTask().dispatchEvent(new browser.Event('input',{bubbles:true}));await vue.nextTick();
  asgDue().value='2027-01-01';asgDue().dispatchEvent(new browser.Event('input',{bubbles:true}));await vue.nextTick();
  // These selectors commit immediately; selecting an option must not leave a pending value.
  const selectors=['添加参与人员','添加关联项目','关联其他事项'];
  for (const label of selectors) {
    const control=target.querySelector(`[aria-label="${label}"]`);
    assert.ok(control,label);const option=[...control.options].find((entry)=>entry.value);
    assert.ok(option,`available option for ${label}`);control.value=option.value;
    control.dispatchEvent(new browser.Event('change',{bubbles:true}));await vue.nextTick();
    const current=target.querySelector(`[aria-label="${label}"]`);
    if(current)assert.equal(current.value,'',`${label} should commit and reset immediately`);
  }
  store.inspector.tab='files';await vue.nextTick();
  const fileControl=target.querySelector('[aria-label="关联本地文件"]');assert.ok(fileControl);
  const fileOption=[...fileControl.options].find((entry)=>entry.value);assert.ok(fileOption);
  fileControl.value=fileOption.value;fileControl.dispatchEvent(new browser.Event('change',{bubbles:true}));await vue.nextTick();
  if(target.querySelector('[aria-label="关联本地文件"]'))assert.equal(target.querySelector('[aria-label="关联本地文件"]').value,'');
  store.inspector.tab='overview';await vue.nextTick();
  assert.equal(await store.flushPendingPersistence(),true);
  replaceDatabaseContentsInPlace({targetDbPath:file,validatedSourceDbPath:importFile,currentBackupPath:path.join(dir,'external-before.db')});
  await waitUntil(()=>store.workItems[0]?.title==='导入同号事项','external replacement was not refreshed');
  await vue.nextTick();await vue.nextTick();
  if(!asg()) {store.openInspector('item','WI-001');await vue.nextTick();}
  const issues=[];
  if(asg().value!=='U-01')issues.push({field:'asgPersonId',actual:asg().value});
  if(asgTask().value!=='')issues.push({field:'asgTaskDraft',actual:asgTask().value});
  if(asgDue().value!=='')issues.push({field:'asgDueDateDraft',actual:asgDue().value});
  for(const label of selectors){const control=target.querySelector(`[aria-label="${label}"]`);if(control&&control.value!=='')issues.push({field:label,actual:control.value})}
  store.inspector.tab='files';await vue.nextTick();
  const importedFileControl=target.querySelector('[aria-label="关联本地文件"]');
  if(importedFileControl&&importedFileControl.value!=='')issues.push({field:'关联本地文件',actual:importedFileControl.value});
  assert.deepEqual(issues,[], 'new workspace must not inherit old workspace draft controls');

 }finally{
  gate=null;release?.();release=null;watcher?.close();app?.unmount();if(store)await store.flushPendingPersistence();store?.$dispose();await server?.close();await browser.happyDOM.close();db.close();sampleDb.close();for(const [key,desc] of previous){if(desc)Object.defineProperty(globalThis,key,desc);else delete globalThis[key]}fs.rmSync(dir,{recursive:true,force:true,maxRetries:5,retryDelay:50});
 }
});
