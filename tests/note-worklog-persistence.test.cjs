'use strict';
const {test}=require('node:test');const assert=require('node:assert/strict');const fs=require('node:fs'),os=require('node:os'),path=require('node:path');const {spawnSync}=require('node:child_process');
const {openDatabase,writeWorkspaceToDb,readWorkspaceFromDb,saveWorkspaceSafe,upsertNoteAtomic}=require('../build/dist-electron/db.js');
const cli=path.resolve('scripts/pmbook-cli.mjs');
function fixture(){const dir=fs.mkdtempSync(path.join(os.tmpdir(),'pmbook-independent-review-')),file=path.join(dir,'workspace.db'),db=openDatabase(file); const env={...process.env,HOME:dir,USERPROFILE:dir,PMBOOK_HOME:path.join(dir,'.pmbook'),APPDATA:path.join(dir,'appdata'),LOCALAPPDATA:path.join(dir,'local'),XDG_CONFIG_HOME:path.join(dir,'config'),XDG_DATA_HOME:path.join(dir,'data'),XDG_CACHE_HOME:path.join(dir,'cache'),TMPDIR:dir,NODE_NO_WARNINGS:'1'};delete env.PMBOOK_DATA;delete env.PMBOOK_DB;return {dir,file,db,run:(...args)=>spawnSync(process.execPath,[cli,...args,'--data',file,'--json'],{encoding:'utf8',env}),close(){db.close();fs.rmSync(dir,{recursive:true,force:true})}}}
function ws(){return {workspaceUid:'ws-audit',hoursPerDay:8,projects:[{id:'P-1',name:'项目甲',members:[]}],people:[{id:'U-1',name:'张三',tags:[]},{id:'U-2',name:'李四',tags:[]}],contracts:[{id:'CT-1',name:'商品合同',projectId:'P-1',modules:[{id:'MOD-1',contractId:'CT-1',name:'标准化',scope:'in',code:'M1',parentId:null}],clauses:[],installments:[]}],workItems:[{id:'WI-1',projectId:'P-1',title:'父需求',type:'需求',status:'进行中',ownerId:'U-1',contractId:'CT-1',contractModuleId:'MOD-1',contractScope:'in',activities:[]},{id:'WI-2',projectId:'P-1',title:'子任务',type:'任务',status:'进行中',ownerId:'U-1',parentId:'WI-1',activities:[]}],worklogs:[{id:'WL-1',date:'2026-12-10',projectId:'P-1',personId:'U-1',itemId:'WI-2',attributionMode:'inherit',hours:2,workCategory:'研发',note:'张三任务'},{id:'WL-2',date:'2026-12-10',projectId:'P-1',personId:'U-2',itemId:'WI-2',attributionMode:'inherit',hours:6,workCategory:'测试',note:'李四任务'}],signals:[],meetings:[],files:[],reportSnapshots:[],notifications:[],notes:[{id:'NOTE-1',title:'旧笔记',projectId:'P-1',contentHtml:'<p>旧文</p>',tags:[],pinned:false,createdAt:'2026-12-10',updatedAt:'2026-12-10'}],milestones:[],risks:[],mentionTodos:[]}}
test('direct note upsert inserts ahead of existing notes',()=>{const f=fixture();try{writeWorkspaceToDb(f.db,ws());const before=readWorkspaceFromDb(f.db);const added={id:'NOTE-2',title:'新笔记',projectId:'P-1',contentHtml:'<p>新文</p>',tags:[],pinned:false,createdAt:'2026-12-10',updatedAt:'2026-12-10'};upsertNoteAtomic(f.db,{expectedWorkspaceUid:before.workspaceUid,expectedRevision:before.revision,note:added,sortOrder:0});const all=readWorkspaceFromDb(f.db).notes;console.log('NOTE_ORDER',JSON.stringify(all.map(x=>x.id)));assert.deepEqual(all.map(x=>x.id),['NOTE-2','NOTE-1']);}finally{f.close()}});

test('Pinia createNote direct IPC agrees with SQLite order',{timeout:30000},async()=>{const f=fixture();let server,store;const {Window}=await import('happy-dom');const browser=new Window({url:'http://localhost/'});const keys=['window','document','Document','ShadowRoot','Node','Element','HTMLElement','SVGElement','Event','localStorage','getComputedStyle'];const prev=new Map(keys.map((key)=>[key,Object.getOwnPropertyDescriptor(globalThis,key)]));for(const key of keys)Object.defineProperty(globalThis,key,{configurable:true,writable:true,value:key==='window'?browser:key==='getComputedStyle'?browser.getComputedStyle.bind(browser):browser[key]});let direct=0,snapshot=0;browser.desktop={loadWorkspace:async()=>({data:readWorkspaceFromDb(f.db),storagePath:f.file,sampleMode:false,backups:[]}),saveWorkspace:async(data,opts)=>{snapshot++;return{ok:true,...saveWorkspaceSafe(f.db,data,opts)}},saveNoteRecord:async(req)=>{direct++;return upsertNoteAtomic(f.db,req)},onExternalWorkspaceChange:()=>()=>{}};
try{const data=ws();const now=new Date();const date=[now.getFullYear(),String(now.getMonth()+1).padStart(2,'0'),String(now.getDate()).padStart(2,'0')].join('-');const minute=date+' '+String(now.getHours()).padStart(2,'0')+':'+String(now.getMinutes()).padStart(2,'0');data.notes[0].createdAt=minute;data.notes[0].updatedAt=minute;writeWorkspaceToDb(f.db,data);const {createServer}=await import('vite');server=await createServer({optimizeDeps:{noDiscovery:true,include:[]},configFile:path.resolve('vite.config.ts'),cacheDir:path.join(f.dir,'vite'),server:{middlewareMode:true,hmr:false,ws:false,watch:null},appType:'custom',logLevel:'silent'});const {createPinia,setActivePinia}=await import('pinia');const {usePmBookStore}=await server.ssrLoadModule('/src/stores/pmbook.ts');setActivePinia(createPinia());store=usePmBookStore();assert.equal(await store.hydrate(),true);assert.equal(await store.flushPendingPersistence(),true);const snapshotBefore=snapshot;const n=store.createNote({title:'新建笔记',projectId:'P-1'});assert.equal(await store.flushPendingPersistence(),true);const disk=readWorkspaceFromDb(f.db).notes;console.log('NOTE_STORE_ORDER',JSON.stringify({direct,snapshotDelta:snapshot-snapshotBefore,memory:store.notes.map(x=>x.id),disk:disk.map(x=>x.id)}));assert.equal(direct,1);assert.equal(snapshot,snapshotBefore);assert.equal(store.notes[0].id,n.id);assert.equal(disk[0].id,n.id);assert.equal(disk[1].id,'NOTE-1');
}finally{if(store){await store.flushPendingPersistence();store.$dispose()}await server?.close();await browser.happyDOM.close();for(const[key,desc]of prev){if(desc)Object.defineProperty(globalThis,key,desc);else delete globalThis[key]}f.close()}});

test('direct note deletion persists its notification through flush',{timeout:30000},async()=>{const f=fixture();let server,store;const {deleteNoteAtomic}=require('../build/dist-electron/db.js');const {Window}=await import('happy-dom');const browser=new Window({url:'http://localhost/'});const keys=['window','document','Document','ShadowRoot','Node','Element','HTMLElement','SVGElement','Event','localStorage','getComputedStyle'];const prev=new Map(keys.map((key)=>[key,Object.getOwnPropertyDescriptor(globalThis,key)]));for(const key of keys)Object.defineProperty(globalThis,key,{configurable:true,writable:true,value:key==='window'?browser:key==='getComputedStyle'?browser.getComputedStyle.bind(browser):browser[key]});let direct=0,snapshot=0;browser.desktop={loadWorkspace:async()=>({data:readWorkspaceFromDb(f.db),storagePath:f.file,sampleMode:false,backups:[]}),saveWorkspace:async(data,opts)=>{snapshot++;return{ok:true,...saveWorkspaceSafe(f.db,data,opts)}},deleteNoteRecord:async(req)=>{direct++;return deleteNoteAtomic(f.db,req)},onExternalWorkspaceChange:()=>()=>{}};
try{writeWorkspaceToDb(f.db,ws());const {createServer}=await import('vite');server=await createServer({optimizeDeps:{noDiscovery:true,include:[]},configFile:path.resolve('vite.config.ts'),cacheDir:path.join(f.dir,'vite'),server:{middlewareMode:true,hmr:false,ws:false,watch:null},appType:'custom',logLevel:'silent'});const {createPinia,setActivePinia}=await import('pinia');const {usePmBookStore}=await server.ssrLoadModule('/src/stores/pmbook.ts');setActivePinia(createPinia());store=usePmBookStore();assert.equal(await store.hydrate(),true);assert.equal(await store.flushPendingPersistence(),true);const initialSnapshots=snapshot;store.deleteNote('NOTE-1');assert.equal(await store.flushPendingPersistence(),true);const disk=readWorkspaceFromDb(f.db);console.log('DELETE_NOTE_NOTIFICATION',JSON.stringify({direct,snapshotDelta:snapshot-initialSnapshots,memory:store.notifications.map(x=>x.message),disk:disk.notifications.map(x=>x.message)}));assert.equal(direct,1);assert.equal(snapshot,initialSnapshots);assert.ok(store.notifications.some(n=>n.message==='已删除该条自由笔记'));assert.ok(disk.notifications.some(n=>n.message==='已删除该条自由笔记'));assert.equal(disk.notes.length,0);
}finally{if(store){await store.flushPendingPersistence();store.$dispose()}await server?.close();await browser.happyDOM.close();for(const[key,desc]of prev){if(desc)Object.defineProperty(globalThis,key,desc);else delete globalThis[key]}f.close()}});

test('note direct IPC reconciles a CLI-created same-ID record and does not switch workspace mid-save',{timeout:30000},async()=>{const f=fixture();const sample=openDatabase(path.join(f.dir,'sample.db'));let server,store;const {Window}=await import('happy-dom');const browser=new Window({url:'http://localhost/'});const keys=['window','document','Document','ShadowRoot','Node','Element','HTMLElement','SVGElement','Event','localStorage','getComputedStyle'];const prev=new Map(keys.map((key)=>[key,Object.getOwnPropertyDescriptor(globalThis,key)]));for(const key of keys)Object.defineProperty(globalThis,key,{configurable:true,writable:true,value:key==='window'?browser:key==='getComputedStyle'?browser.getComputedStyle.bind(browser):browser[key]});let release,entered;const gate=new Promise(resolve=>{release=resolve}),started=new Promise(resolve=>{entered=resolve});let calls=0;browser.desktop={loadWorkspace:async(options)=>({data:readWorkspaceFromDb(options?.sampleMode?sample:f.db),storagePath:options?.sampleMode?'sample':f.file,sampleMode:Boolean(options?.sampleMode),backups:[]}),saveWorkspace:async(data,opts)=>({ok:true,...saveWorkspaceSafe(opts?.sampleMode?sample:f.db,data,opts)}),saveNoteRecord:async(req)=>{calls++;entered();await gate;return upsertNoteAtomic(req.sampleMode?sample:f.db,req)},onExternalWorkspaceChange:()=>()=>{}};
try{const data=ws();writeWorkspaceToDb(f.db,data);data.workspaceUid='ws-sample';data.notes[0].title='示例笔记';writeWorkspaceToDb(sample,data);const {createServer}=await import('vite');server=await createServer({optimizeDeps:{noDiscovery:true,include:[]},configFile:path.resolve('vite.config.ts'),cacheDir:path.join(f.dir,'vite'),server:{middlewareMode:true,hmr:false,ws:false,watch:null},appType:'custom',logLevel:'silent'});const {createPinia,setActivePinia}=await import('pinia');const {usePmBookStore}=await server.ssrLoadModule('/src/stores/pmbook.ts');setActivePinia(createPinia());store=usePmBookStore();assert.equal(await store.hydrate(),true);assert.equal(await store.flushPendingPersistence(),true);const note=store.createNote({title:'桌面并发新笔记',projectId:'P-1'});await started;const cliNote=f.run('notes','create','--title','CLI 并发新笔记','--project','P-1');assert.equal(cliNote.status,0,cliNote.stderr);assert.equal(JSON.parse(cliNote.stdout).note.id,note.id);const switching=store.enterSampleWorkspace();await new Promise(resolve=>setTimeout(resolve,30));assert.equal(store.isSampleMode,false);release();await switching;assert.equal(store.isSampleMode,true);const dataAfter=readWorkspaceFromDb(f.db);const desktop=dataAfter.notes.find(n=>n.title==='桌面并发新笔记');const cli=dataAfter.notes.find(n=>n.title==='CLI 并发新笔记');console.log('NOTE_RACE',JSON.stringify({calls,desktop:desktop?.id,cli:cli?.id,sampleNotes:readWorkspaceFromDb(sample).notes.map(x=>x.title)}));assert.ok(desktop&&cli);assert.notEqual(desktop.id,cli.id);assert.deepEqual(readWorkspaceFromDb(sample).notes.map(x=>x.title),['示例笔记']);
}finally{release();if(store){await store.flushPendingPersistence();store.$dispose()}await server?.close();await browser.happyDOM.close();for(const[key,desc]of prev){if(desc)Object.defineProperty(globalThis,key,desc);else delete globalThis[key]}sample.close();f.close()}});

async function withStore(f, desktopOverrides, run) {
  const {Window}=await import('happy-dom');
  const browser=new Window({url:'http://localhost/'});
  const keys=['window','document','Document','ShadowRoot','Node','Element','HTMLElement','SVGElement','Event','localStorage','getComputedStyle'];
  const previous=new Map(keys.map((key)=>[key,Object.getOwnPropertyDescriptor(globalThis,key)]));
  for(const key of keys) Object.defineProperty(globalThis,key,{configurable:true,writable:true,
    value:key==='window'?browser:key==='getComputedStyle'?browser.getComputedStyle.bind(browser):browser[key]});
  const {deleteNoteAtomic,upsertWorklogAtomic,deleteWorklogAtomic}=require('../build/dist-electron/db.js');
  browser.desktop={
    loadWorkspace:async()=>({data:readWorkspaceFromDb(f.db),storagePath:f.file,sampleMode:false,backups:[]}),
    saveWorkspace:async(data,opts)=>{
      try { return {ok:true,...saveWorkspaceSafe(f.db,data,opts)}; }
      catch(error) {
        if (error.protectedConflicts) return {ok:false,error:error.message,protectedConflicts:error.protectedConflicts};
        throw error;
      }
    },
    saveNoteRecord:async(req)=>upsertNoteAtomic(f.db,req),
    deleteNoteRecord:async(req)=>deleteNoteAtomic(f.db,req),
    saveWorklogRecord:async(req)=>upsertWorklogAtomic(f.db,req),
    deleteWorklogRecord:async(req)=>deleteWorklogAtomic(f.db,req),
    onExternalWorkspaceChange:()=>()=>{}, ...desktopOverrides,
  };
  let server,store;
  try {
    const {createServer}=await import('vite');
    server=await createServer({optimizeDeps:{noDiscovery:true,include:[]},configFile:path.resolve('vite.config.ts'),cacheDir:path.join(f.dir,'vite'),
      server:{middlewareMode:true,hmr:false,ws:false,watch:null},appType:'custom',logLevel:'silent'});
    const {createPinia,setActivePinia}=await import('pinia');
    const {usePmBookStore}=await server.ssrLoadModule('/src/stores/pmbook.ts');
    setActivePinia(createPinia());store=usePmBookStore();
    assert.equal(await store.hydrate(),true);
    await run({store,browser,createPinia,setActivePinia,usePmBookStore});
  } finally {
    if(store){await store.flushPendingPersistence();store.$dispose()}
    await server?.close();await browser.happyDOM.close();
    for(const[key,desc]of previous){if(desc)Object.defineProperty(globalThis,key,desc);else delete globalThis[key]}
  }
}

test('new linked notes retain ordering after CLI insertion and a fresh Store restart', {timeout:30000}, async()=>{
  const f=fixture();
  try {
    const data=ws();
    data.meetings=[{id:'MTG-1',title:'项目会',projectId:'P-1',date:'2026-12-10',candidates:[]}];
    writeWorkspaceToDb(f.db,data);
    await withStore(f,{},async({store,createPinia,setActivePinia,usePmBookStore})=>{
      const first=store.createNote({title:'关联笔记',projectId:'P-1',linkedMeetingIds:['MTG-1'],linkedItemIds:['WI-2']});
      assert.equal(await store.flushPendingPersistence(),true);
      const cliNote=f.run('notes','create','--title','外部新笔记','--project','P-1');
      assert.equal(cliNote.status,0,cliNote.stderr);
      assert.equal(await store.hydrate(false,{autoRefresh:true}),true);
      const second=store.createNote({title:'最新笔记',projectId:'P-1',linkedMeetingIds:['MTG-1'],linkedItemIds:['WI-1']});
      assert.equal(await store.flushPendingPersistence(),true);
      const expected=store.notes.map((note)=>note.id);
      assert.equal(expected[0],second.id);
      assert.deepEqual(readWorkspaceFromDb(f.db).notes.map((note)=>note.id),expected);
      store.$dispose();setActivePinia(createPinia());const restarted=usePmBookStore();
      assert.equal(await restarted.hydrate(),true);
      assert.deepEqual(restarted.notes.map((note)=>note.id),expected);
      assert.deepEqual(restarted.notes.find((note)=>note.id===first.id).linkedMeetingIds,['MTG-1']);
      assert.deepEqual(restarted.notes.find((note)=>note.id===second.id).linkedItemIds,['WI-1']);
      restarted.$dispose();
    });
  } finally {f.close()}
});

test('IPC conflict preserves external note links and both notification histories', {timeout:30000}, async()=>{
  const f=fixture();let release;
  try {
    const data=ws();data.notes[0].linkedItemIds=['WI-1'];writeWorkspaceToDb(f.db,data);
    let started;const entered=new Promise((resolve)=>{started=resolve});const gate=new Promise((resolve)=>{release=resolve});
    const {deleteNoteAtomic}=require('../build/dist-electron/db.js');
    await withStore(f,{deleteNoteRecord:async(req)=>{started();await gate;return deleteNoteAtomic(f.db,req)}},async({store})=>{
      store.deleteNote('NOTE-1');await entered;
      const cli=f.run('notes','update','--id','NOTE-1','--items','WI-2');assert.equal(cli.status,0,cli.stderr);
      const ext=readWorkspaceFromDb(f.db),changed=structuredClone(ext);
      changed.notifications.unshift({id:'N-external',message:'外部通知',level:'info',timestamp:'2026-12-10 10:00:00',read:false});
      saveWorkspaceSafe(f.db,changed,{baseRevision:ext.revision,baseSnapshot:ext,expectedWorkspaceUid:ext.workspaceUid});
      release();assert.equal(await store.flushPendingPersistence(),false);
      const saved=readWorkspaceFromDb(f.db);
      assert.deepEqual(saved.notes.find((note)=>note.id==='NOTE-1').linkedItemIds,['WI-2']);
      assert.ok(saved.notifications.some((n)=>n.id==='N-external'));
      assert.ok(!saved.notifications.some((n)=>n.message==='已删除该条自由笔记'),'a retained external note must not be reported as deleted');
      assert.ok(store.protectedSaveConflicts.some((entry)=>entry.field==='$delete'));
      store.showProtectedSaveConflicts(); assert.ok(store.confirmDialog); store.closeConfirmDialog();
      assert.ok(store.protectedSaveConflicts.length,'取消后仍可处理冲突');
    });
  } finally {release?.();f.close()}
});

test('failed note IPC and failed snapshot keep unsaved note recoverable for retry', {timeout:30000}, async()=>{
  const f=fixture();let fail=true;
  try {
    const data=ws();writeWorkspaceToDb(f.db,data);
    await withStore(f,{
      saveNoteRecord:async()=>{throw new Error('注入单条写入失败')},
      saveWorkspace:async(payload,opts)=>fail?{ok:false,error:'注入整库写入失败'}:{ok:true,...saveWorkspaceSafe(f.db,payload,opts)},
    },async({store})=>{
      const note=store.createNote({title:'待重试笔记',projectId:'P-1',linkedItemIds:['WI-2']});
      assert.equal(await store.flushPendingPersistence(),false);
      assert.ok(store.toasts.some((entry)=>entry.message.includes('请检查磁盘权限')), '普通存储错误仍显示原有提示');
      assert.ok(store.notes.some((entry)=>entry.id===note.id));
      assert.ok(!readWorkspaceFromDb(f.db).notes.some((entry)=>entry.id===note.id));
      fail=false;assert.equal(await store.flushPendingPersistence(),true);
      const saved=readWorkspaceFromDb(f.db).notes.find((entry)=>entry.id===note.id);
      assert.equal(saved.title,'待重试笔记');assert.deepEqual(saved.linkedItemIds,['WI-2']);
    });
  } finally {f.close()}
});

test('direct worklog create, update and delete persist notification history', {timeout:30000}, async()=>{
  const f=fixture();
  try {
    const data=ws();data.workItems.push({id:'WI-FREE',projectId:'',type:'任务',status:'未开始',title:'独立工作',ownerId:'U-1',activities:[]});
    writeWorkspaceToDb(f.db,data);
    let saves=0,deletes=0,snapshots=0;const {upsertWorklogAtomic,deleteWorklogAtomic}=require('../build/dist-electron/db.js');
    await withStore(f,{saveWorkspace:async(data,opts)=>{snapshots++;return {ok:true,...saveWorkspaceSafe(f.db,data,opts)}},
      saveWorklogRecord:async(req)=>{saves++;return upsertWorklogAtomic(f.db,req)},
      deleteWorklogRecord:async(req)=>{deletes++;return deleteWorklogAtomic(f.db,req)}},async({store})=>{
      assert.equal(await store.flushPendingPersistence(),true);
      const initialSnapshots=snapshots;
      const initialRevision=readWorkspaceFromDb(f.db).revision;
      const wl=store.addWorklog('','WI-FREE',1,'记录一次','2030-01-01','U-1',false);
      assert.ok(wl);assert.equal(await store.flushPendingPersistence(),true);assert.equal(saves,1);
      assert.equal(readWorkspaceFromDb(f.db).worklogs[0].id,wl.id);
      assert.ok(readWorkspaceFromDb(f.db).notifications.some((n)=>n.message.includes('已登记 2030-01-01')));
      assert.equal(store.updateWorklog(wl.id,{note:'更新记录'}),true);
      assert.equal(await store.flushPendingPersistence(),true);
      assert.ok(readWorkspaceFromDb(f.db).notifications.some((n)=>n.message==='已更新工作记录并同步关联事项推进'));
      store.deleteWorklog(wl.id);assert.equal(await store.flushPendingPersistence(),true);
      assert.ok(readWorkspaceFromDb(f.db).notifications.some((n)=>n.message==='已删除该条工作记录并同步清理关联推进记录'));
      assert.ok(!readWorkspaceFromDb(f.db).worklogs.some((row)=>row.id===wl.id));
      assert.equal(deletes,1);
      assert.equal(saves,2);
      assert.equal(snapshots,initialSnapshots,'record and notification must not trigger an extra full snapshot');
      assert.equal(readWorkspaceFromDb(f.db).revision,initialRevision+3);
    });
  } finally {f.close()}
});


test('record and notification are committed or rolled back together',()=>{
  const f=fixture();
  try {
    const data=ws();
    data.notifications=[{id:'N-existing',message:'已有',level:'info',timestamp:'2026-12-10',read:false}];
    writeWorkspaceToDb(f.db,data);
    const {deleteNoteAtomic}=require('../build/dist-electron/db.js');
    const before=readWorkspaceFromDb(f.db);
    assert.throws(()=>deleteNoteAtomic(f.db,{expectedWorkspaceUid:before.workspaceUid,expectedRevision:before.revision,
      id:'NOTE-1',notification:{id:'N-existing',message:'碰撞',level:'info',timestamp:'2026-12-10',read:false}}),/通知编号已存在/);
    const failed=readWorkspaceFromDb(f.db);
    assert.equal(failed.revision,before.revision);
    assert.deepEqual(failed.notes,before.notes);
    assert.deepEqual(failed.notifications,before.notifications);
    const notification={id:'N-new',message:'删除通知',level:'success',timestamp:'2026-12-11',read:false};
    deleteNoteAtomic(f.db,{expectedWorkspaceUid:before.workspaceUid,expectedRevision:before.revision,id:'NOTE-1',notification});
    const saved=readWorkspaceFromDb(f.db);
    assert.equal(saved.revision,before.revision+1);
    assert.equal(saved.notes.length,0);
    assert.deepEqual(saved.notifications.map((n)=>n.id),['N-new','N-existing']);
  } finally {f.close()}
});


test('success messages wait for the real record commit and are absent after failure', {timeout:30000}, async()=>{
  const f=fixture();let release;
  try {
    writeWorkspaceToDb(f.db,ws());
    let started;const entered=new Promise((resolve)=>{started=resolve});const gate=new Promise((resolve)=>{release=resolve});
    let fail=true;const {deleteNoteAtomic}=require('../build/dist-electron/db.js');
    await withStore(f,{
      deleteNoteRecord:async(req)=>{started();await gate;if(fail)throw new Error('单条写入失败');return deleteNoteAtomic(f.db,req)},
      saveWorkspace:async(data,opts)=>fail?{ok:false,error:'快照写入失败'}:{ok:true,...saveWorkspaceSafe(f.db,data,opts)},
    },async({store})=>{
      store.deleteNote('NOTE-1');await entered;
      assert.ok(!store.toasts.some((n)=>n.message==='已删除该条自由笔记'));
      assert.ok(!store.notifications.some((n)=>n.message==='已删除该条自由笔记'));
      release();assert.equal(await store.flushPendingPersistence(),false);
      assert.ok(!store.notifications.some((n)=>n.message==='已删除该条自由笔记'));
      assert.ok(readWorkspaceFromDb(f.db).notes.some((n)=>n.id==='NOTE-1'));
      assert.ok(!readWorkspaceFromDb(f.db).notifications.some((n)=>n.message==='已删除该条自由笔记'));
      fail=false;assert.equal(await store.flushPendingPersistence(),true);
      assert.ok(!readWorkspaceFromDb(f.db).notes.some((n)=>n.id==='NOTE-1'));
      assert.ok(readWorkspaceFromDb(f.db).notifications.some((n)=>n.message==='已删除该条自由笔记'));
    });
  } finally {release?.();f.close()}
});

test('successful record toast is not displayed until its delayed IPC commits', {timeout:30000}, async()=>{
  const f=fixture();let release;
  try {
    writeWorkspaceToDb(f.db,ws());
    let started;const entered=new Promise((resolve)=>{started=resolve});const gate=new Promise((resolve)=>{release=resolve});
    const {deleteNoteAtomic}=require('../build/dist-electron/db.js');
    await withStore(f,{deleteNoteRecord:async(req)=>{started();await gate;return deleteNoteAtomic(f.db,req)}},async({store})=>{
      store.deleteNote('NOTE-1');await entered;
      assert.ok(!store.notifications.some((n)=>n.message==='已删除该条自由笔记'));
      assert.ok(readWorkspaceFromDb(f.db).notes.some((n)=>n.id==='NOTE-1'));
      release();assert.equal(await store.flushPendingPersistence(),true);
      assert.ok(store.notifications.some((n)=>n.message==='已删除该条自由笔记'));
      assert.ok(readWorkspaceFromDb(f.db).notifications.some((n)=>n.message==='已删除该条自由笔记'));
    });
  } finally {release?.();f.close()}
});

test('worklog affecting a project and item is confirmed only after snapshot fallback commits', {timeout:30000}, async()=>{
  const f=fixture();let release;
  try {
    writeWorkspaceToDb(f.db,ws());
    let started;const entered=new Promise((resolve)=>{started=resolve});const gate=new Promise((resolve)=>{release=resolve});
    await withStore(f,{saveWorkspace:async(data,opts)=>{started();await gate;return {ok:true,...saveWorkspaceSafe(f.db,data,opts)}}},async({store})=>{
      const log=store.addWorklog('P-1','WI-2',2,'涉及事项与项目','2030-01-02','U-1',true);
      assert.ok(log);const flushing=store.flushPendingPersistence();await entered;
      assert.ok(!store.notifications.some((n)=>n.message.includes('已登记 2030-01-02')));
      assert.ok(!readWorkspaceFromDb(f.db).worklogs.some((entry)=>entry.id===log.id));
      release();assert.equal(await flushing,true);
      const saved=readWorkspaceFromDb(f.db);
      assert.ok(saved.worklogs.some((entry)=>entry.id===log.id));
      assert.ok(saved.notifications.some((n)=>n.message.includes('已登记 2030-01-02')));
    });
  } finally {release?.();f.close()}
});

test('notification insert failure rolls back note deletion and FTS; limit keeps newest notifications',()=>{
  const f=fixture();
  try {
    const data=ws();data.notes[0].title='原子搜索';
    data.notifications=Array.from({length:150},(_,i)=>({id:`N-${i}`,message:`通知${i}`,level:'info',timestamp:'2026-12-10',read:false}));
    writeWorkspaceToDb(f.db,data);
    const {deleteNoteAtomic,searchWorkspaceFts}=require('../build/dist-electron/db.js');
    const before=readWorkspaceFromDb(f.db);
    const notification={id:'N-new',message:'删除笔记',level:'success',timestamp:'2026-12-11',read:false};
    f.db.exec("CREATE TRIGGER fail_notification BEFORE INSERT ON notifications BEGIN SELECT RAISE(ABORT,'injected failure'); END");
    assert.throws(()=>deleteNoteAtomic(f.db,{expectedWorkspaceUid:before.workspaceUid,expectedRevision:before.revision,id:'NOTE-1',notification}),/injected failure/);
    const failed=readWorkspaceFromDb(f.db);
    assert.equal(failed.revision,before.revision);assert.deepEqual(failed.notes,before.notes);assert.deepEqual(failed.notifications,before.notifications);
    assert.ok(searchWorkspaceFts(f.db,{query:'原子搜索'}).some((hit)=>hit.entityId==='NOTE-1'));
    f.db.exec('DROP TRIGGER fail_notification');
    deleteNoteAtomic(f.db,{expectedWorkspaceUid:before.workspaceUid,expectedRevision:before.revision,id:'NOTE-1',notification});
    const saved=readWorkspaceFromDb(f.db);
    assert.equal(saved.notes.length,0);assert.equal(saved.notifications.length,150);
    assert.deepEqual(saved.notifications.map((entry)=>entry.id),['N-new',...before.notifications.slice(0,149).map((entry)=>entry.id)]);
    assert.equal(searchWorkspaceFts(f.db,{query:'原子搜索'}).length,0);
  } finally {f.close()}
});

test('CLI worklog ID collision confirms the remapped desktop worklog', {timeout:30000}, async()=>{
  const f=fixture();let release;
  try {
    const data=ws();data.workItems.push({id:'WI-FREE',projectId:'',type:'任务',status:'未开始',title:'独立工作',ownerId:'U-1',activities:[]});
    writeWorkspaceToDb(f.db,data);
    let started;const entered=new Promise((resolve)=>{started=resolve});const gate=new Promise((resolve)=>{release=resolve});
    const {upsertWorklogAtomic}=require('../build/dist-electron/db.js');
    await withStore(f,{saveWorklogRecord:async(req)=>{started();await gate;return upsertWorklogAtomic(f.db,req)}},async({store})=>{
      assert.equal(await store.flushPendingPersistence(),true);
      const local=store.addWorklog('','WI-FREE',2,'桌面工时','2030-01-01','U-1',false);await entered;
      const cli=f.run('worklogs','add','--item','WI-FREE','--person','U-1','--date','2030-01-02','--hours','1','--note','CLI 工时');
      assert.equal(cli.status,0,cli.stderr);assert.equal(JSON.parse(cli.stdout).worklog.id,local.id);
      release();assert.equal(await store.flushPendingPersistence(),true);
      const saved=readWorkspaceFromDb(f.db);const desktop=saved.worklogs.find((row)=>row.note==='桌面工时');
      const other=saved.worklogs.find((row)=>row.note==='CLI 工时');
      assert.ok(desktop&&other);assert.notEqual(desktop.id,other.id);
      assert.ok(saved.notifications.some((entry)=>entry.message.includes('已登记 2030-01-01')));
      assert.ok(!saved.notifications.some((entry)=>entry.message.includes('保存结果与本次操作不一致')));
    });
  } finally {release?.();f.close()}
});

test('an older record reply cannot report a newer in-flight update as saved', {timeout:30000}, async()=>{
  const f=fixture();let releaseFirst,releaseSecond;
  try {
    const data=ws();data.workItems.push({id:'WI-FREE',projectId:'',type:'任务',status:'未开始',title:'独立工作',ownerId:'U-1',activities:[]});
    data.worklogs.push({id:'WL-FREE',date:'2030-01-01',personId:'U-1',projectId:'',itemId:'WI-FREE',hours:1,note:'初始记录',syncToItemProgress:false});
    writeWorkspaceToDb(f.db,data);
    let startFirst,startSecond;const enteredFirst=new Promise((resolve)=>{startFirst=resolve});const enteredSecond=new Promise((resolve)=>{startSecond=resolve});
    const gateFirst=new Promise((resolve)=>{releaseFirst=resolve});const gateSecond=new Promise((resolve)=>{releaseSecond=resolve});
    const {upsertWorklogAtomic}=require('../build/dist-electron/db.js');
    await withStore(f,{
      saveWorklogRecord:async(req)=>{startFirst();await gateFirst;return upsertWorklogAtomic(f.db,req)},
      saveWorkspace:async(data,opts)=>{startSecond();await gateSecond;return {ok:true,...saveWorkspaceSafe(f.db,data,opts)}},
    },async({store})=>{
      assert.equal(store.updateWorklog('WL-FREE',{note:'第一个提交'}),true);await enteredFirst;
      assert.equal(store.updateWorklog('WL-FREE',{note:'第二个提交'}),true);
      releaseFirst();await enteredSecond;
      assert.equal(readWorkspaceFromDb(f.db).worklogs.find((entry)=>entry.id==='WL-FREE').note,'第一个提交');
      assert.equal(store.notifications.filter((entry)=>entry.message==='已更新工作记录并同步关联事项推进').length,1);
      releaseSecond();assert.equal(await store.flushPendingPersistence(),true);
      const saved=readWorkspaceFromDb(f.db);
      assert.equal(saved.worklogs.find((entry)=>entry.id==='WL-FREE').note,'第二个提交');
      assert.equal(saved.notifications.filter((entry)=>entry.message==='已更新工作记录并同步关联事项推进').length,2);
    });
  } finally {releaseFirst?.();releaseSecond?.();f.close()}
});


test('an explicit failed record IPC result is never treated as a committed success', {timeout:30000}, async()=>{
  const f=fixture();
  try {
    writeWorkspaceToDb(f.db,ws());
    await withStore(f,{
      deleteNoteRecord:async()=>({ok:false,error:'记录拒绝'}),
      saveWorkspace:async()=>({ok:false,error:'保护冲突',protectedConflicts:[{collection:'notes',id:'NOTE-1',field:'$delete'}]}),
    },async({store})=>{
      store.deleteNote('NOTE-1');assert.equal(await store.flushPendingPersistence(),false);
      assert.ok(store.saveError.includes('保护冲突'));
      assert.ok(!store.notifications.some((n)=>n.message==='已删除该条自由笔记'));
      const persisted=readWorkspaceFromDb(f.db);
      assert.ok(persisted.notes.some((n)=>n.id==='NOTE-1'));
      assert.ok(!persisted.notifications.some((n)=>n.message==='已删除该条自由笔记'));
    });
  } finally {f.close()}
});


test('missing or malformed record replies cannot fake a commit; committed records do not duplicate their notification', {timeout:30000}, async()=>{
  for (const bad of [undefined, {}, {revision:2}, {workspaceUid:'ws-audit'}, {workspaceUid:'wrong',revision:2}, {workspaceUid:'ws-audit',revision:-1}]) {
    const f=fixture();
    try {
      writeWorkspaceToDb(f.db,ws());
      await withStore(f,{
        deleteNoteRecord:async()=>bad,
        saveWorkspace:async()=>({ok:false,error:'快照拒绝'}),
      },async({store})=>{
        store.deleteNote('NOTE-1');assert.equal(await store.flushPendingPersistence(),false);
        assert.ok(readWorkspaceFromDb(f.db).notes.some((n)=>n.id==='NOTE-1'));
        assert.ok(!store.notifications.some((n)=>n.message==='已删除该条自由笔记'));
      });
    } finally {f.close()}
  }
  const f=fixture();
  try {
    writeWorkspaceToDb(f.db,ws());
    const {deleteNoteAtomic}=require('../build/dist-electron/db.js');
    await withStore(f,{deleteNoteRecord:async(req)=>{deleteNoteAtomic(f.db,req);return undefined}},async({store})=>{
      store.deleteNote('NOTE-1');assert.equal(await store.flushPendingPersistence(),true);
      assert.ok(!readWorkspaceFromDb(f.db).notes.some((n)=>n.id==='NOTE-1'));
      assert.equal(store.notifications.filter((n)=>n.message==='已删除该条自由笔记').length,1);
      assert.equal(readWorkspaceFromDb(f.db).notifications.filter((n)=>n.message==='已删除该条自由笔记').length,1);
    });
  } finally {f.close()}
});


test('guarded note conflict and notification survive direct IPC and confirmed retry', {timeout:30000}, async()=>{
  const f=fixture();let release;
  try {
    writeWorkspaceToDb(f.db,ws());
    let started;const entered=new Promise((resolve)=>{started=resolve});const gate=new Promise((resolve)=>{release=resolve});
    const {deleteNoteAtomic,ProtectedWorkspaceConflictError}=require('../build/dist-electron/db.js');
    await withStore(f,{
      deleteNoteRecord:async(req)=>{started();await gate;return deleteNoteAtomic(f.db,req)},
      saveWorkspace:async(data,opts)=>{try{return {ok:true,...saveWorkspaceSafe(f.db,data,opts)}}
        catch(error){if(error instanceof ProtectedWorkspaceConflictError)return {ok:false,error:error.message,protectedConflicts:error.protectedConflicts};throw error}},
    },async({store})=>{
      try {
      assert.equal(await store.flushPendingPersistence(),true);
      store.deleteNote('NOTE-1');await Promise.race([entered,new Promise((_,reject)=>setTimeout(()=>reject(new Error('direct IPC not started')),2000))]);
      assert.ok(!store.notifications.some((entry)=>entry.message==='已删除该条自由笔记'));
      const independent=store.createNote({title:'冲突期间的其他笔记',projectId:'P-1'});assert.ok(independent);
      const external=openDatabase(f.file);
      try {
        const base=readWorkspaceFromDb(external),changed=structuredClone(base);
        changed.notes.find((entry)=>entry.id==='NOTE-1').contentHtml='CLI 并发修改';
        changed.notifications.unshift({id:'N-external',message:'并发通知',level:'info',timestamp:'2026-12-10',read:false});
        saveWorkspaceSafe(external,changed,{baseRevision:base.revision,baseSnapshot:base,expectedWorkspaceUid:base.workspaceUid});
      } finally {external.close()}
      release();assert.equal(await store.flushPendingPersistence(),false);
      assert.ok(store.protectedSaveConflicts.some((entry)=>entry.collection==='notes'&&entry.field==='$delete'));
      assert.ok(!store.notifications.some((entry)=>entry.message==='已删除该条自由笔记'));
      assert.ok(!readWorkspaceFromDb(f.db).notifications.some((entry)=>entry.message==='已删除该条自由笔记'));
      assert.ok(store.notes.some((entry)=>entry.title==='冲突期间的其他笔记'),'冲突失败不能丢弃其他本地编辑');
      assert.equal(readWorkspaceFromDb(f.db).notes.find((entry)=>entry.id==='NOTE-1').contentHtml,'CLI 并发修改');
      store.showProtectedSaveConflicts();assert.ok(store.confirmDialog);store.closeConfirmDialog();
      assert.ok(store.protectedSaveConflicts.length);
      store.showProtectedSaveConflicts();store.confirmActiveDialog();
      for(let i=0;i<100&&readWorkspaceFromDb(f.db).notes.some((entry)=>entry.id==='NOTE-1');i++)await new Promise((resolve)=>setTimeout(resolve,20));
      assert.equal(await store.flushPendingPersistence(),true);
      assert.ok(!readWorkspaceFromDb(f.db).notes.some((entry)=>entry.id==='NOTE-1'));
      assert.ok(readWorkspaceFromDb(f.db).notes.some((entry)=>entry.title==='冲突期间的其他笔记'));
      assert.ok(readWorkspaceFromDb(f.db).notifications.some((entry)=>entry.id==='N-external'));
      assert.equal(readWorkspaceFromDb(f.db).notifications.filter((entry)=>entry.message==='已删除该条自由笔记').length,1);
      } finally {release?.()}
    });
  } finally {release?.();f.close()}
});
