'use strict';
const {test}=require('node:test');const assert=require('node:assert/strict');const fs=require('node:fs'),os=require('node:os'),path=require('node:path');const {spawnSync}=require('node:child_process');
const {openDatabase,writeWorkspaceToDb,readWorkspaceFromDb,saveWorkspaceSafe,setWorkItemPinAtomic,getWorkspaceVersion}=require('../build/dist-electron/db.js');
const {watchWorkspaceVersion}=require('../build/dist-electron/workspaceWatcher.js');
test('assignment defaults follow owner changes without discarding explicit selections',{timeout:60000},async()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'pmbook-pin-dom-')),file=path.join(dir,'prod.db'),db=openDatabase(file);const {Window}=await import('happy-dom');const browser=new Window({url:'http://localhost/'});
 const globals=['window','document','Document','ShadowRoot','Node','Element','HTMLElement','SVGElement','Event','localStorage','getComputedStyle'];const previous=new Map(globals.map((key)=>[key,Object.getOwnPropertyDescriptor(globalThis,key)]));for(const key of globals)Object.defineProperty(globalThis,key,{configurable:true,writable:true,value:key==='window'?browser:key==='getComputedStyle'?browser.getComputedStyle.bind(browser):browser[key]});
 const env={...process.env,HOME:dir,USERPROFILE:dir,PMBOOK_HOME:path.join(dir,'.pmbook'),APPDATA:path.join(dir,'appdata'),LOCALAPPDATA:path.join(dir,'local'),XDG_CONFIG_HOME:path.join(dir,'config'),XDG_DATA_HOME:path.join(dir,'data'),XDG_CACHE_HOME:path.join(dir,'cache'),TMPDIR:dir,NODE_NO_WARNINGS:'1'};delete env.PMBOOK_DATA;delete env.PMBOOK_DB;
 let server,store,app,watcher,listener,_loads=0,_requests=0,gate=null,release=null,entered=null;const events=[];
 const _hold=()=>{let signal;gate=new Promise((resolve)=>{release=resolve});const waiting=new Promise((resolve)=>{signal=resolve});entered=signal;return {waiting,release(){const done=release;gate=null;release=null;done?.()}}};
 const waitUntil=async(fn,message)=>{for(let i=0;i<600&&!fn();i++)await new Promise((resolve)=>setTimeout(resolve,10));assert.ok(fn(),message)};
 browser.desktop={loadWorkspace:async()=>{_loads++;return {data:readWorkspaceFromDb(db),storagePath:file,sampleMode:false,backups:[]}},saveWorkspace:async(data,options)=>({ok:true,...saveWorkspaceSafe(db,data,options)}),onExternalWorkspaceChange:(cb)=>{listener=cb;return()=>{}},setWorkItemPin:async(request)=>{_requests++;const result=setWorkItemPinAtomic(db,request);entered?.();entered=null;await gate;return result}};
 try{
  const {parse,compileScript,compileTemplate}=require('vue/compiler-sfc'),ts=require('typescript');const vue=await import('vue');const {createPinia,setActivePinia}=await import('pinia');const {createServer}=await import('vite');server=await createServer({configFile:path.resolve('vite.config.ts'),cacheDir:path.join(dir,'vite'),server:{middlewareMode:true,hmr:false,ws:false,watch:null},appType:'custom',logLevel:'silent'});
  async function load(filePath){const descriptor=parse(fs.readFileSync(path.resolve(`.${filePath}`),'utf8')).descriptor;const bindings=compileScript(descriptor,{id:filePath}).bindings;const compiled=compileTemplate({source:descriptor.template.content,filename:filePath,id:filePath,compilerOptions:{mode:'function',bindingMetadata:bindings}});assert.deepEqual(compiled.errors,[]);const component=(await server.ssrLoadModule(filePath)).default;component.render=new Function('Vue',ts.transpileModule(compiled.code,{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText)(vue);return component;}
  for(const component of ['/src/components/MentionEditor.vue','/src/components/MentionText.vue','/src/components/RecurringOccurrenceInput.vue','/src/features/inspector/RecurringItemEditor.vue'])await load(component);const inspector=await load('/src/components/InspectorPanel.vue');const {usePmBookStore}=await server.ssrLoadModule('/src/stores/pmbook.ts'),{createSeedWorkspace}=await server.ssrLoadModule('/src/data/seed.ts');
  const data=createSeedWorkspace();data.workspaceUid='pin-dom';data.workItems=[{...data.workItems[0],id:'WI-001',title:'原事项',summary:'原摘要',ownerId:'U-01',assignments:[],pinned:false,mentionParticipantsMigrated:true}];data.worklogs=[];data.files=[];data.meetings=[];data.contracts=[];data.risks=[];data.milestones=[];data.signals=[];data.mentionTodos=[];data.reportSnapshots=[];writeWorkspaceToDb(db,data);
  watcher=watchWorkspaceVersion(file,()=>getWorkspaceVersion(db),(info)=>{events.push(info);listener?.({sampleMode:false,...info})},30);
  const pinia=createPinia();setActivePinia(pinia);store=usePmBookStore();assert.equal(await store.hydrate(),true);await store.flushPendingPersistence();store.openInspector('item','WI-001');const target=browser.document.createElement('div');browser.document.body.append(target);app=vue.createApp(inspector);app.use(pinia);app.provide(vue.ssrContextKey,{modules:new Set()});app.mount(target);await vue.nextTick();
  const pick=async(selector,id)=>{const control=target.querySelector(selector);assert.ok(control,selector);control.value=id;control.dispatchEvent(new browser.Event('change',{bubbles:true}));await vue.nextTick();await vue.nextTick();};
  const assigned=()=>target.querySelector('[aria-label="分工执行人"]')?.value;
  const issues=[];
  if(assigned()!=='U-01')issues.push({step:'initial owner',actual:assigned()});
  await pick('[aria-label="主责人"]','U-02');
  if(assigned()!=='U-02')issues.push({step:'local owner change',actual:assigned()});
  const task=target.querySelector('[placeholder="输入具体分工内容..."]');assert.ok(task);task.value='检查默认执行人';task.dispatchEvent(new browser.Event('input',{bubbles:true}));await vue.nextTick();
  task.closest('form').dispatchEvent(new browser.Event('submit',{bubbles:true,cancelable:true}));await vue.nextTick();
  const assignment=store.workItems[0].assignments.find((entry)=>entry.task==='检查默认执行人');assert.ok(assignment);
  if(assignment.personId!=='U-02')issues.push({step:'assignment actually created',actual:assignment.personId});
  assert.equal(await store.flushPendingPersistence(),true);
  const cli=spawnSync(process.execPath,[path.resolve('scripts/pmbook-cli.mjs'),'items','update','--id','WI-001','--owner','U-03','--data',file,'--json'],{encoding:'utf8',env});assert.equal(cli.status,0,cli.stderr);
  const externalRev=readWorkspaceFromDb(db).revision;await waitUntil(()=>events.some((event)=>event?.revision>=externalRev),'real watcher did not see CLI owner');await waitUntil(()=>store.workItems[0].ownerId==='U-03','CLI owner did not reach store');await vue.nextTick();
  if(assigned()!=='U-03')issues.push({step:'CLI owner change',actual:assigned()});
  await pick('[aria-label="分工执行人"]','U-04');
  task.value='旧工作区尚未提交分工';task.dispatchEvent(new browser.Event('input',{bubbles:true}));
  const due=target.querySelector('[aria-label="分工目标日期（可选）"]');assert.ok(due);due.value='2027-03-07';due.dispatchEvent(new browser.Event('input',{bubbles:true}));await vue.nextTick();
  await pick('[aria-label="主责人"]','U-05');
  if(assigned()!=='U-04')issues.push({step:'explicit assignment selection after owner change',actual:assigned()});
  assert.equal(await store.flushPendingPersistence(),true);
  const cliAgain=spawnSync(process.execPath,[path.resolve('scripts/pmbook-cli.mjs'),'items','update','--id','WI-001','--owner','U-06','--data',file,'--json'],{encoding:'utf8',env});assert.equal(cliAgain.status,0,cliAgain.stderr);
  const secondRev=readWorkspaceFromDb(db).revision;await waitUntil(()=>events.some((event)=>event?.revision>=secondRev),'watcher did not see second CLI owner');await waitUntil(()=>store.workItems[0].ownerId==='U-06','second CLI owner did not reach store');await vue.nextTick();
  if(assigned()!=='U-04')issues.push({step:'explicit assignment selection after CLI owner change',actual:assigned()});
  assert.equal(task.value,'旧工作区尚未提交分工');assert.equal(due.value,'2027-03-07');
  assert.deepEqual(issues,[], 'default follows owner; deliberate assignment selection is preserved');
 }finally{gate=null;release?.();app?.unmount();watcher?.close();if(store)await store.flushPendingPersistence();store?.$dispose();await server?.close();await browser.happyDOM.close();db.close();for(const[key,descriptor]of previous){if(descriptor)Object.defineProperty(globalThis,key,descriptor);else delete globalThis[key]}fs.rmSync(dir,{recursive:true,force:true,maxRetries:5,retryDelay:50})}
});
