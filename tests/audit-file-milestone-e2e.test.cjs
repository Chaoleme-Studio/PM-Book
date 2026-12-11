'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');const {spawnSync}=require('node:child_process');
const {openDatabase,writeWorkspaceToDb,readWorkspaceFromDb,saveWorkspaceSafe}=require('../build/dist-electron/db.js');
const {mergeWorkspacesThreeWay}=require('../build/dist-electron/db.js');

test('real Pinia creates file and module milestone, CLI updates it, unlink preserves actual file',async()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'pmbook-file-milestone-e2e-'));
 const {Window}=await import('happy-dom');const browser=new Window({url:'http://localhost/'});
 const globals=['window','document','Node','Element','HTMLElement','SVGElement','Event','localStorage'];
 const previous=new Map(globals.map((key)=>[key,Object.getOwnPropertyDescriptor(globalThis,key)]));
 for(const key of globals)Object.defineProperty(globalThis,key,{configurable:true,writable:true,value:key==='window'?browser:browser[key]});
 let server,db,store;
 try{
  const {createServer}=await import('vite'),{createPinia,setActivePinia}=await import('pinia');
  server=await createServer({configFile:path.resolve('vite.config.ts'),cacheDir:path.join(dir,'vite'),server:{middlewareMode:true,hmr:false,ws:false},appType:'custom',logLevel:'silent'});
  const {createSeedWorkspace}=await server.ssrLoadModule('/src/data/seed.ts');const {usePmBookStore}=await server.ssrLoadModule('/src/stores/pmbook.ts');
  const seed=JSON.parse(JSON.stringify(createSeedWorkspace()));seed.files=[];seed.milestones=[];seed.workspaceUid='e2e-file-milestone';
  const dbPath=path.join(dir,'workspace.db'),physical=path.join(dir,'real-evidence.txt');fs.writeFileSync(physical,'保留原文件');db=openDatabase(dbPath);writeWorkspaceToDb(db,seed);
  browser.desktop={loadWorkspace:async()=>({data:readWorkspaceFromDb(db),storagePath:dbPath,backups:[]}),saveWorkspace:async(data,opts)=>({ok:true,...saveWorkspaceSafe(db,data,opts)})};
  setActivePinia(createPinia());store=usePmBookStore();assert.equal(await store.hydrate(false),true);
  const file=store.addLocalFileReference('P-001','04 工作记录','real-evidence.txt','txt',physical,'14 B',{relativePath:'04 工作记录/real-evidence.txt',sizeBytes:14,mtimeMs:1.5,sha256Prefix:'abc'});
  const milestone=store.createMilestone({projectId:'P-001',contractId:'CT-001',contractModuleId:'MOD-001-01',phase:'上线',title:'模块上线',targetDate:'2027-01-20'});
  store.updateMilestone(milestone.id,{fileIds:[file.id]});assert.equal(await store.flushPendingPersistence(),true,store.saveError);
  let stored=readWorkspaceFromDb(db);assert.equal(stored.files.find((x)=>x.id===file.id).absolutePath,physical);assert.deepEqual(stored.milestones.find((x)=>x.id===milestone.id).fileIds,[file.id]);
  const env={...process.env,HOME:dir,USERPROFILE:dir,APPDATA:path.join(dir,'appdata'),LOCALAPPDATA:path.join(dir,'local'),XDG_CONFIG_HOME:path.join(dir,'config'),XDG_DATA_HOME:path.join(dir,'data'),XDG_CACHE_HOME:path.join(dir,'cache'),TMPDIR:dir,PMBOOK_HOME:'',PMBOOK_DATA:'',PMBOOK_DB:''};
  const cli=(...args)=>{const r=spawnSync(process.execPath,[path.resolve('scripts/pmbook-cli.mjs'),...args,'--data',dbPath,'--json'],{cwd:process.cwd(),env,encoding:'utf8',timeout:30000});assert.equal(r.status,0,r.stderr);return JSON.parse(r.stdout);};
  assert.equal(cli('resources','inventory','--project','P-001').totalFiles,1);
  assert.equal(cli('milestones','list','--contract','CT-001','--module','MOD-001-01').find((x)=>x.id===milestone.id).title,'模块上线');
  cli('milestones','update','--id',milestone.id,'--status','进行中');
  assert.equal(await store.hydrate(false),true);assert.equal(store.milestones.find((x)=>x.id===milestone.id).status,'进行中');
  assert.deepEqual([...store.milestones.find((x)=>x.id===milestone.id).fileIds],[file.id]);
  store.unlinkFileRef(file.id);assert.equal(await store.flushPendingPersistence(),true,store.saveError);
  stored=readWorkspaceFromDb(db);assert.equal(stored.files.some((x)=>x.id===file.id),false);assert.deepEqual(stored.milestones.find((x)=>x.id===milestone.id).fileIds,[]);
  assert.equal(cli('resources','inventory','--project','P-001').totalFiles,0);assert.equal(fs.readFileSync(physical,'utf8'),'保留原文件');
 }finally{if(store)await store.flushPendingPersistence();if(server)await server.close();db?.close();await browser.happyDOM.close();for(const [key,descriptor] of previous){if(descriptor)Object.defineProperty(globalThis,key,descriptor);else delete globalThis[key];}fs.rmSync(dir,{recursive:true,force:true});}
});

test('relational file/milestone concurrent changes do not revive deleted entries or touch physical files',()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'pmbook-file-milestone-old-')),dbPath=path.join(dir,'old.db'),physical=path.join(dir,'on-disk.txt');let db;
 try{
  fs.writeFileSync(physical,'必须保留');
  const files=[{id:'F-1',projectId:'P-1',folder:'资料',relativePath:'a.txt',name:'a.txt',size:'1 B',updatedAt:'2026-12-10',ext:'txt',status:'ok',acceptanceCode:'',absolutePath:physical,preview:''},{id:'F-2',projectId:'P-1',folder:'资料',relativePath:'b.txt',name:'b.txt',size:'1 B',updatedAt:'2026-12-10',ext:'txt',status:'ok',acceptanceCode:'',preview:''}];
  const milestones=[{id:'MS-1',projectId:'P-1',phase:'上线',title:'待删节点',targetDate:'2027-01-01',status:'未开始',ownerId:'U-ME',deliverables:'',note:''},{id:'MS-2',projectId:'P-1',phase:'验收',title:'待更新节点',targetDate:'2027-02-01',status:'未开始',ownerId:'U-ME',deliverables:'',note:''}];
  db=openDatabase(dbPath);
  writeWorkspaceToDb(db,{workspaceUid:'old-assets',projects:[],people:[],workItems:[],worklogs:[],signals:[],meetings:[],files,contracts:[],reportSnapshots:[],notifications:[],notes:[],milestones,risks:[],mentionTodos:[]});
  const base=readWorkspaceFromDb(db);db.close();db=null;
  const desktop=structuredClone(base);desktop.files=desktop.files.filter((x)=>x.id!=='F-1');desktop.milestones=desktop.milestones.filter((x)=>x.id!=='MS-1');
  const env={...process.env,HOME:dir,USERPROFILE:dir,APPDATA:path.join(dir,'appdata'),LOCALAPPDATA:path.join(dir,'local'),XDG_CONFIG_HOME:path.join(dir,'config'),XDG_DATA_HOME:path.join(dir,'data'),XDG_CACHE_HOME:path.join(dir,'cache'),TMPDIR:dir,PMBOOK_HOME:'',PMBOOK_DATA:'',PMBOOK_DB:''};
  const cli=spawnSync(process.execPath,[path.resolve('scripts/pmbook-cli.mjs'),'projects','create','--name','迁移测试','--data',dbPath,'--json'],{cwd:process.cwd(),env,encoding:'utf8',timeout:30000});assert.equal(cli.status,0,cli.stderr);
  const external=openDatabase(dbPath);try{const snap=readWorkspaceFromDb(external),current=structuredClone(snap);current.files.find((x)=>x.id==='F-2').name='已更名.txt';current.milestones.find((x)=>x.id==='MS-2').title='已更新节点';saveWorkspaceSafe(external,current,{baseRevision:snap.revision,baseSnapshot:snap,expectedWorkspaceUid:snap.workspaceUid});}finally{external.close();}
  db=openDatabase(dbPath);saveWorkspaceSafe(db,desktop,{baseRevision:base.revision,baseSnapshot:base,expectedWorkspaceUid:base.workspaceUid});const after=readWorkspaceFromDb(db);
  assert.deepEqual(after.files.map((x)=>x.id),['F-2']);assert.equal(after.files[0].name,'已更名.txt');assert.deepEqual(after.milestones.map((x)=>x.id),['MS-2']);assert.equal(after.milestones[0].title,'已更新节点');assert.equal(fs.readFileSync(physical,'utf8'),'必须保留');
 }finally{db?.close();fs.rmSync(dir,{recursive:true,force:true});}
});

test('concurrent file link additions and removals merge as an ordered set of references',()=>{
 const wrap=(linkedItems)=>({files:[{id:'F',name:'文件',linkedItems}]});
 const merge=(base,next,current)=>{const conflicts=[];const data=mergeWorkspacesThreeWay(wrap(base),wrap(next),wrap(current),undefined,conflicts);return {links:data.files[0].linkedItems,conflicts};};
 let result=merge([],['A'],['B']);assert.deepEqual(new Set(result.links),new Set(['A','B']));assert.deepEqual(result.conflicts,[]);
 result=merge(['A'],[],['A','B']);assert.deepEqual(result.links,['B']);assert.deepEqual(result.conflicts,[]);
 result=merge([],['A'],['A']);assert.deepEqual(result.links,['A']);assert.deepEqual(result.conflicts,[]);
 result=merge(['A'],[],[]);assert.deepEqual(result.links,[]);assert.deepEqual(result.conflicts,[]);
 result=merge(['A','B'],['B','C'],['A','D']);assert.deepEqual(new Set(result.links),new Set(['C','D']));assert.deepEqual(result.conflicts,[]);
});

test('concurrent file associations persist both directions and preserve physical data despite other field conflict',()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'pmbook-file-link-merge-')),dbPath=path.join(dir,'workspace.db'),physical=path.join(dir,'source.txt');let db;
 try {
  fs.writeFileSync(physical,'不可删除');db=openDatabase(dbPath);
  const file={id:'F',projectId:'P',folder:'资料',relativePath:'source.txt',name:'source.txt',size:'1 B',updatedAt:'2026-12-10',ext:'txt',status:'ok',acceptanceCode:'',linkedItems:[],absolutePath:physical,preview:''};
  const items=['A','B'].map((id)=>({id,title:id,projectId:'P',type:'任务',status:'未开始',fileIds:[],activities:[]}));
  writeWorkspaceToDb(db,{workspaceUid:'file-link-merge',projects:[{id:'P',name:'项目',members:[]}],people:[],workItems:items,worklogs:[],signals:[],meetings:[],files:[file],contracts:[],reportSnapshots:[],notifications:[],notes:[],milestones:[],risks:[],mentionTodos:[]});
  const base=readWorkspaceFromDb(db),next=structuredClone(base),current=structuredClone(base);
  next.files[0].linkedItems=['A'];next.files[0].name='桌面.txt';next.workItems.find((x)=>x.id==='A').fileIds=['F'];
  current.files[0].linkedItems=['B'];current.files[0].name='外部.txt';current.workItems.find((x)=>x.id==='B').fileIds=['F'];
  saveWorkspaceSafe(db,current,{baseRevision:base.revision,baseSnapshot:base,expectedWorkspaceUid:base.workspaceUid});
  const result=saveWorkspaceSafe(db,next,{baseRevision:base.revision,baseSnapshot:base,expectedWorkspaceUid:base.workspaceUid});
  assert.equal(result.merged,true);assert.ok(result.conflicts.some((x)=>x.collection==='files'&&x.field==='name'));
  assert.equal(result.conflicts.some((x)=>x.collection==='files'&&x.field==='linkedItems'),false);
  const stored=readWorkspaceFromDb(db);assert.deepEqual(new Set(stored.files[0].linkedItems),new Set(['A','B']));
  for(const item of stored.workItems)assert.deepEqual(item.fileIds,['F']);
  assert.equal(stored.files[0].absolutePath,physical);assert.equal(fs.readFileSync(physical,'utf8'),'不可删除');
 }finally{db?.close();fs.rmSync(dir,{recursive:true,force:true});}
});
