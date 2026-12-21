'use strict';
const {test}=require('node:test');const assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');const {spawnSync}=require('node:child_process');
const {openDatabase,writeWorkspaceToDb,readWorkspaceFromDb,saveWorkspaceSafe}=require('../build/dist-electron/db.js');

test('desktop and real CLI enforce the same parent graph rules with existing messages', {timeout:120000}, async()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'pmbook-shared-parent-')),file=path.join(dir,'workspace.db'),db=openDatabase(file);
 const {Window}=await import('happy-dom');const browser=new Window({url:'http://localhost/'});
 const globals=['window','document','Node','Element','HTMLElement','SVGElement','Event','localStorage','getComputedStyle'];
 const previous=new Map(globals.map((key)=>[key,Object.getOwnPropertyDescriptor(globalThis,key)]));
 for(const key of globals)Object.defineProperty(globalThis,key,{configurable:true,writable:true,value:key==='window'?browser:key==='getComputedStyle'?browser.getComputedStyle.bind(browser):browser[key]});
 browser.desktop={loadWorkspace:async()=>({data:readWorkspaceFromDb(db),storagePath:file,sampleMode:false,backups:[]}),saveWorkspace:async(data,options)=>({ok:true,...saveWorkspaceSafe(db,data,options)}),onExternalWorkspaceChange:()=>()=>{}};
 const env={...process.env,HOME:dir,USERPROFILE:dir,PMBOOK_HOME:path.join(dir,'.pmbook'),APPDATA:path.join(dir,'appdata'),LOCALAPPDATA:path.join(dir,'local'),XDG_CONFIG_HOME:path.join(dir,'config'),XDG_DATA_HOME:path.join(dir,'data'),XDG_CACHE_HOME:path.join(dir,'cache'),TMPDIR:dir,NODE_NO_WARNINGS:'1'};delete env.PMBOOK_DATA;delete env.PMBOOK_DB;
 const run=(...args)=>spawnSync(process.execPath,[path.resolve('scripts/pmbook-cli.mjs'),...args,'--data',file,'--json'],{encoding:'utf8',env});
 let server,store;
 try {
  const {createServer}=await import('vite');const {createPinia,setActivePinia}=await import('pinia');
  server=await createServer({configFile:path.resolve('vite.config.ts'),cacheDir:path.join(dir,'vite'),server:{middlewareMode:true,hmr:false,ws:false,watch:null},appType:'custom',logLevel:'silent'});
  const {usePmBookStore}=await server.ssrLoadModule('/src/stores/pmbook.ts');const {createSeedWorkspace}=await server.ssrLoadModule('/src/data/seed.ts');
  const data=createSeedWorkspace();data.workspaceUid='parent-test';const item=(id,type,parentId)=>({...data.workItems[0],id,title:id,type,parentId,projectId:'P-001',relatedProjectIds:[],activities:[],fileIds:[],participantIds:[]});
  data.workItems=[item('WI-A','需求',null),item('WI-B','需求','WI-A'),item('WI-T','任务','WI-A'),item('WI-D','需求',null)];data.worklogs=[];data.contracts=[];data.meetings=[];data.notes=[];data.files=[];data.risks=[];data.milestones=[];data.signals=[];data.reportSnapshots=[];
  writeWorkspaceToDb(db,data);setActivePinia(createPinia());store=usePmBookStore();assert.equal(await store.hydrate(),true);assert.equal(await store.flushPendingPersistence(),true);
  assert.equal(store.setWorkItemParent('WI-A','missing'),false);assert.equal(store.setWorkItemParent('WI-D','WI-T'),true);assert.equal(store.setWorkItemParent('WI-D',null),true);assert.equal(store.setWorkItemParent('WI-A','WI-A'),false);assert.equal(store.setWorkItemParent('WI-A','WI-B'),false);assert.equal(store.workItems.find((x)=>x.id==='WI-A').parentId,null);assert.equal(await store.flushPendingPersistence(),true);
  for(const [parent,pattern] of [['missing',/未找到上级事项: missing/],['WI-A',/不能将自身或下级节点设为父事项/],['WI-B',/不能将自身或下级节点设为父事项/]]){
   const before=readWorkspaceFromDb(db);const result=run('items','update','--id','WI-A','--parent',parent);assert.notEqual(result.status,0);assert.match(result.stderr,pattern);const after=readWorkspaceFromDb(db);assert.equal(after.revision,before.revision);assert.equal(after.workItems.find((x)=>x.id==='WI-A').parentId,null);
  }
  const created=run('items','create','--title','挂在任务下的子任务','--parent','WI-T');assert.equal(created.status,0,created.stderr);assert.equal(JSON.parse(created.stdout).item.parentId,'WI-T');
  const moved=run('items','update','--id','WI-T','--parent','WI-D');assert.equal(moved.status,0,moved.stderr);assert.equal(JSON.parse(moved.stdout).item.parentId,'WI-D');
  assert.equal(await store.hydrate(),true);assert.equal(store.workItems.find((x)=>x.id==='WI-T').parentId,'WI-D');
  assert.equal(store.setWorkItemParent('WI-T',null),true);assert.equal(await store.flushPendingPersistence(),true);assert.equal(readWorkspaceFromDb(db).workItems.find((x)=>x.id==='WI-T').parentId,null);
 }finally{store?.$dispose();await server?.close();await browser.happyDOM.close();db.close();for(const[key,descriptor]of previous){if(descriptor)Object.defineProperty(globalThis,key,descriptor);else delete globalThis[key]}fs.rmSync(dir,{recursive:true,force:true,maxRetries:5,retryDelay:50})}
});
