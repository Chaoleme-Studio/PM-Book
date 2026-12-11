'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {spawnSync}=require('node:child_process');
const {openDatabase,writeWorkspaceToDb,readWorkspaceFromDb,saveWorkspaceSafe,getWorkspaceVersion}=require('../build/dist-electron/db.js');
const {watchWorkspaceVersion}=require('../build/dist-electron/workspaceWatcher.js');

test('new relational workspaces support normal UI, CLI, statistics and sample switching',{timeout:120000},async()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'pmbook-fresh-relational-'));
 const file=path.join(dir,'prod.db'),sampleFile=path.join(dir,'sample.db');
 const db=openDatabase(file),sampleDb=openDatabase(sampleFile);
 const {Window}=await import('happy-dom'),browser=new Window({url:'http://localhost/'});
 const globals=['window','document','Document','ShadowRoot','Node','Element','HTMLElement','SVGElement','Event','localStorage','getComputedStyle'];
 const previous=new Map(globals.map((key)=>[key,Object.getOwnPropertyDescriptor(globalThis,key)]));
 for(const key of globals)Object.defineProperty(globalThis,key,{configurable:true,writable:true,value:key==='window'?browser:key==='getComputedStyle'?browser.getComputedStyle.bind(browser):browser[key]});
 const env={...process.env,HOME:dir,USERPROFILE:dir,APPDATA:path.join(dir,'appdata'),LOCALAPPDATA:path.join(dir,'local'),XDG_CONFIG_HOME:path.join(dir,'config'),XDG_DATA_HOME:path.join(dir,'data'),XDG_CACHE_HOME:path.join(dir,'cache'),TMPDIR:dir,NODE_NO_WARNINGS:'1'};
 delete env.PMBOOK_HOME;delete env.PMBOOK_DATA;delete env.PMBOOK_DB;
 const run=(...args)=>spawnSync(process.execPath,[path.resolve('scripts/pmbook-cli.mjs'),...args,'--data',file,'--json'],{encoding:'utf8',env,timeout:45000});
 let server,store,app,watcher,listener;
 const waitUntil=async(fn,msg)=>{for(let i=0;i<600&&!fn();i++)await new Promise((resolve)=>setTimeout(resolve,10));assert.ok(fn(),msg)};
 browser.desktop={
  loadWorkspace:async(options)=>({data:readWorkspaceFromDb(options?.sampleMode?sampleDb:db),storagePath:options?.sampleMode?sampleFile:file,sampleMode:Boolean(options?.sampleMode),backups:[]}),
  saveWorkspace:async(data,options)=>({ok:true,...saveWorkspaceSafe(options?.sampleMode?sampleDb:db,data,options)}),
  onExternalWorkspaceChange:(cb)=>{listener=cb;return()=>{}}
 };
 try{
  const {parse,compileScript,compileTemplate}=require('vue/compiler-sfc'),ts=require('typescript');
  const vue=await import('vue'),{createPinia,setActivePinia}=await import('pinia'),{createServer}=await import('vite');
  server=await createServer({configFile:path.resolve('vite.config.ts'),cacheDir:path.join(dir,'vite'),server:{middlewareMode:true,hmr:false,ws:false,watch:null},appType:'custom',logLevel:'silent'});
  async function load(filePath){const descriptor=parse(fs.readFileSync(path.resolve(`.${filePath}`),'utf8')).descriptor;const bindings=compileScript(descriptor,{id:filePath}).bindings;const compiled=compileTemplate({source:descriptor.template.content,filename:filePath,id:filePath,compilerOptions:{mode:'function',bindingMetadata:bindings}});assert.deepEqual(compiled.errors,[]);const component=(await server.ssrLoadModule(filePath)).default;component.render=new Function('Vue',ts.transpileModule(compiled.code,{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText)(vue);return component;}
  for(const component of ['/src/components/MentionEditor.vue','/src/components/MentionText.vue','/src/components/RecurringOccurrenceInput.vue','/src/features/inspector/RecurringItemEditor.vue'])await load(component);
  const inspector=await load('/src/components/InspectorPanel.vue');
  const {createEmptyWorkspace}=await server.ssrLoadModule('/src/data/seed.ts');
  const {usePmBookStore,todayStr}=await server.ssrLoadModule('/src/stores/pmbook.ts');
  const prod=createEmptyWorkspace();prod.workspaceUid='fresh-prod-uid';writeWorkspaceToDb(db,prod);
  const sample=createEmptyWorkspace();sample.workspaceUid='fresh-sample-uid';writeWorkspaceToDb(sampleDb,sample);
  for(const table of ['projects','people','work_items','signals','meetings','files','contracts','worklogs','report_snapshots','notifications','notes','milestones','risks']) {
   const columns=db.prepare(`PRAGMA table_info(${table})`).all().map((entry)=>entry.name);
   assert.ok(columns.length,table);assert.equal(columns.includes('payload'),false,`${table} must use structured storage`);
  }
  for(const table of ['mention_todos','installment_invoice_files','installment_receipts']) {
   assert.equal(db.prepare("SELECT count(*) AS n FROM sqlite_schema WHERE type = 'table' AND name = ?").get(table).n,0,`${table} must not exist in a new database`);
  }
  watcher=watchWorkspaceVersion(file,()=>getWorkspaceVersion(db),(info)=>listener?.({sampleMode:false,...info}),30);
  const pinia=createPinia();setActivePinia(pinia);store=usePmBookStore();assert.equal(await store.hydrate(),true);
  const project=await store.createProject({name:'全新项目',skipInitialScan:true});assert.ok(project);
  const person=store.createPerson({name:'张三',phone:'12345678',email:'z@example.test'});assert.ok(person);
  const contract=store.createContract({projectId:project.id,name:'新建合同',totalAmount:10000});assert.ok(contract);
  const module=store.addContractModule(contract.id,{name:'商品管理',scope:'in'});assert.ok(module);
  const childModule=store.addContractModule(contract.id,{parentId:module.id,name:'商品标准化',scope:'in'});assert.ok(childModule);
  const requirement=store.createWorkItem({title:'商品标准化需求',type:'需求',projectId:project.id,contractId:contract.id,contractModuleId:childModule.id,ownerId:person.id,openInInspector:false});assert.ok(requirement);
  const task=store.createWorkItem({title:'核对商品资料',type:'任务',projectId:project.id,parentId:requirement.id,ownerId:person.id,openInInspector:false});assert.ok(task);
  const today=todayStr();
  const meeting=store.createMeeting({projectId:project.id,title:'商品沟通会',date:today,attendees:[person.id]});assert.ok(meeting);
  assert.ok(store.addWorklog(project.id,task.id,1.5,'桌面工作',today,person.id,false));
  assert.ok(store.addWorklog(project.id,'',0.75,'会议投入',today,person.id,false,{meetingId:meeting.id}));
  assert.equal(await store.flushPendingPersistence(),true);
  const before=readWorkspaceFromDb(db);
  assert.equal(before.workItems.find((item)=>item.id===task.id).parentId,requirement.id);
  assert.equal(before.contracts.find((entry)=>entry.id===contract.id).modules.find((entry)=>entry.id===childModule.id).parentId,module.id);
  store.openInspector('item',task.id);
  const target=browser.document.createElement('div');browser.document.body.append(target);
  app=vue.createApp(inspector);app.use(pinia);app.provide(vue.ssrContextKey,{modules:new Set()});app.mount(target);await vue.nextTick();
  const summary=target.querySelector('[aria-label="事项摘要"]');assert.ok(summary);summary.value='桌面更新摘要';summary.dispatchEvent(new browser.Event('input',{bubbles:true}));summary.dispatchEvent(new browser.Event('change',{bubbles:true}));await vue.nextTick();
  assert.equal(await store.flushPendingPersistence(),true);
  assert.equal(readWorkspaceFromDb(db).workItems.find((item)=>item.id===task.id).summary,'桌面更新摘要');
  const statusControl=target.querySelector('[aria-label="变更事项状态"]');assert.ok(statusControl);
  statusControl.value='进行中';statusControl.dispatchEvent(new browser.Event('change',{bubbles:true}));await vue.nextTick();
  assert.equal(await store.flushPendingPersistence(),true);
  assert.equal(readWorkspaceFromDb(db).workItems.find((item)=>item.id===task.id).status,'进行中');
  const completed=run('items','status','--id',task.id,'--status','已完成');assert.equal(completed.status,0,completed.stderr);
  await waitUntil(()=>store.workItems.find((item)=>item.id===task.id)?.status==='已完成','CLI status did not refresh');
  assert.equal(store.workItems.find((item)=>item.id===task.id).completedAt,today);
  const invalid=run('items','update','--id',requirement.id,'--parent',task.id);assert.notEqual(invalid.status,0,'task cannot be a requirement parent');
  store.updateWorkItem(requirement.id,{parentId:task.id});assert.notEqual(store.workItems.find((item)=>item.id===requirement.id).parentId,task.id);
  const cliAdd=run('worklogs','add','--item',task.id,'--project',project.id,'--date',today,'--hours','2.25','--person',person.id,'--note','CLI 工作');assert.equal(cliAdd.status,0,cliAdd.stderr);
  await waitUntil(()=>store.worklogs.some((entry)=>entry.note==='CLI 工作'),'watcher did not deliver CLI worklog');
  const analytics=run('analytics','summary','--range','all');assert.equal(analytics.status,0,analytics.stderr);
  const cliStats=JSON.parse(analytics.stdout);assert.equal(cliStats.totalHours,4.5);
  assert.equal(cliStats.byContractModule.find((entry)=>entry.moduleId===module.id).cumulativeHours,3.8);
  assert.equal(store.workspaceRollup.byModuleId.get(module.id).cumulativeHours,3.75);
  const cliLog=JSON.parse(cliAdd.stdout).worklog;
  const cliUpdate=run('worklogs','update','--id',cliLog.id,'--hours','3','--note','CLI 修订工作');assert.equal(cliUpdate.status,0,cliUpdate.stderr);
  await waitUntil(()=>store.worklogs.some((entry)=>entry.id===cliLog.id&&entry.hours===3&&entry.note==='CLI 修订工作'),'CLI worklog update did not refresh');
  assert.equal(store.workspaceRollup.byModuleId.get(module.id).cumulativeHours,4.5);
  const cliDelete=run('worklogs','delete','--id',cliLog.id);assert.equal(cliDelete.status,0,cliDelete.stderr);
  await waitUntil(()=>!store.worklogs.some((entry)=>entry.id===cliLog.id),'CLI worklog delete did not refresh');
  assert.equal(store.workspaceRollup.byModuleId.get(module.id).cumulativeHours,1.5);
  assert.ok(store.worklogs.some((entry)=>entry.meetingId===meeting.id&&entry.hours===0.75));
  await store.enterSampleWorkspace();assert.equal(store.isSampleMode,true);assert.equal(store.workItems.length,0);
  const sampleProject=await store.createProject({name:'仅示例项目',skipInitialScan:true});assert.ok(sampleProject);
  const sampleItem=store.createWorkItem({title:'仅示例任务',type:'任务',projectId:sampleProject.id,openInInspector:false});assert.ok(sampleItem);
  assert.equal(await store.flushPendingPersistence(),true);
  await store.exitSampleWorkspace();assert.equal(store.isSampleMode,false);
  assert.ok(store.workItems.some((entry)=>entry.id===task.id&&entry.title==='核对商品资料'));
  assert.equal(store.workItems.some((entry)=>entry.title==='仅示例任务'),false);
  assert.ok(readWorkspaceFromDb(sampleDb).workItems.some((entry)=>entry.title==='仅示例任务'));
  assert.equal(readWorkspaceFromDb(db).workItems.some((entry)=>entry.title==='仅示例任务'),false);
  assert.equal(db.prepare('PRAGMA quick_check').get().quick_check,'ok');
 }finally{
  app?.unmount();watcher?.close();if(store)await store.flushPendingPersistence();store?.$dispose();await server?.close();await browser.happyDOM.close();db.close();sampleDb.close();
  for(const [key,descriptor] of previous){if(descriptor)Object.defineProperty(globalThis,key,descriptor);else delete globalThis[key]}
  fs.rmSync(dir,{recursive:true,force:true,maxRetries:5,retryDelay:50});
 }
});
