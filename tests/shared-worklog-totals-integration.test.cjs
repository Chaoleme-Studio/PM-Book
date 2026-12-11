'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { openDatabase, readWorkspaceFromDb, writeWorkspaceToDb, saveWorkspaceSafe, deleteWorkItemAtomic } = require('../build/dist-electron/db.js');

const cli = path.resolve(__dirname, '../scripts/pmbook-cli.mjs');
test('Store, CLI, and atomic item deletion use one actual-worklog total', {timeout: 120000}, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pmbook-worklog-totals-'));
  const file = path.join(dir, 'workspace.db');
  const db = openDatabase(file);
  const { Window } = await import('happy-dom');
  const browser = new Window({ url: 'http://localhost/' });
  const globals = ['window','document','Node','Element','HTMLElement','SVGElement','Event','localStorage','getComputedStyle'];
  const previous = new Map(globals.map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const key of globals) Object.defineProperty(globalThis, key, { configurable:true, writable:true, value:key === 'window' ? browser : key === 'getComputedStyle' ? browser.getComputedStyle.bind(browser) : browser[key] });
  browser.desktop = {
    loadWorkspace: async () => ({data:readWorkspaceFromDb(db),storagePath:file,sampleMode:false,backups:[]}),
    saveWorkspace: async (data, options) => ({ok:true,...saveWorkspaceSafe(db,data,options)}),
    onExternalWorkspaceChange: () => () => {},
  };
  const env={...process.env,HOME:dir,USERPROFILE:dir,PMBOOK_HOME:path.join(dir,'.pmbook'),APPDATA:path.join(dir,'appdata'),LOCALAPPDATA:path.join(dir,'local'),XDG_CONFIG_HOME:path.join(dir,'config'),XDG_DATA_HOME:path.join(dir,'data'),XDG_CACHE_HOME:path.join(dir,'cache'),TMPDIR:dir,NODE_NO_WARNINGS:'1'};
  delete env.PMBOOK_DATA;delete env.PMBOOK_DB;
  const run = (...args) => {
    const result = spawnSync(process.execPath,[cli,...args,'--data',file,'--json'],{encoding:'utf8',env});
    assert.equal(result.status,0,result.stderr);
    return JSON.parse(result.stdout);
  };
  let server, store;
  try {
    const { createServer } = await import('vite');
    const { createPinia, setActivePinia } = await import('pinia');
    server = await createServer({configFile:path.resolve('vite.config.ts'),cacheDir:path.join(dir,'vite'),server:{middlewareMode:true,hmr:false,ws:false,watch:null},appType:'custom',logLevel:'silent'});
    const { usePmBookStore } = await server.ssrLoadModule('/src/stores/pmbook.ts');
    const { createSeedWorkspace } = await server.ssrLoadModule('/src/data/seed.ts');
    const data=createSeedWorkspace();
    data.workspaceUid='totals-test';data.hoursPerDay=8;
    data.projects=[{...data.projects[0],id:'P-1',name:'P1',usedDays:0},{...data.projects[0],id:'P-2',name:'P2',usedDays:2.75}];
    data.people=[{id:'U-ME',name:'自己',short:'自',title:'',dept:'',capacityHours:40,external:false,tags:[]}];
    data.workItems=[{...data.workItems[0],id:'WI-1',projectId:'P-1',title:'工时归集',type:'需求',parentId:null,participantIds:[],mentionParticipantsMigrated:true,relatedProjectIds:[],activities:[],fileIds:[]}];
    const log=(id,hours,entryType)=>({id,projectId:'P-1',itemId:'WI-1',personId:'U-ME',date:'2026-12-01',hours,note:id,...(entryType?{entryType}:{})});
    data.worklogs=[log('WL-001',0.125),log('WL-002',0.375),log('WL-003',5,'planned'),log('WL-004',9,'prefill'),log('WL-005',null)];
    data.meetings=[];data.contracts=[];data.files=[];data.signals=[];data.risks=[];data.milestones=[];data.reportSnapshots=[];data.mentionTodos=[];
    writeWorkspaceToDb(db,data);
    setActivePinia(createPinia());store=usePmBookStore();
    assert.equal(await store.hydrate(),true);assert.equal(await store.flushPendingPersistence(),true);
    assert.equal(store.getProjectLoggedHours('P-1'),0.5);
    assert.equal(store.getProjectUsedDays('P-1'),0.06);
    assert.equal(store.getProjectUsedDays('P-2'),2.75,'legacy project without logs keeps its stored usedDays');
    run('worklogs','add','--item','WI-1','--date','2026-12-01','--hours','0.25','--note','CLI 小数工时');
    assert.equal(readWorkspaceFromDb(db).projects.find((p)=>p.id==='P-1').usedDays,0.09);
    assert.equal(await store.hydrate(),true);
    assert.equal(store.getProjectLoggedHours('P-1'),0.75);
    const added=store.addWorklog('P-1','WI-1',0.25,'桌面小数工时','2026-12-01','U-ME',false);
    assert.ok(added);assert.equal(await store.flushPendingPersistence(),true);
    let snapshot=readWorkspaceFromDb(db);
    assert.equal(snapshot.projects.find((p)=>p.id==='P-1').usedDays,0.13);
    assert.equal(run('analytics','summary','--range','all').totalHours,1);
    deleteWorkItemAtomic(db,{itemId:'WI-1',expectedWorkspaceUid:snapshot.workspaceUid,expectedRevision:snapshot.revision,deleteChildren:false,deleteWorklogs:true});
    snapshot=readWorkspaceFromDb(db);
    assert.equal(snapshot.worklogs.length,0);
    assert.equal(snapshot.projects.find((p)=>p.id==='P-1').usedDays,0);
    assert.equal(snapshot.projects.find((p)=>p.id==='P-2').usedDays,2.75);
  } finally {
    if (store) store.$dispose();
    await server?.close();await browser.happyDOM.close();db.close();
    for (const [key,descriptor] of previous) { if (descriptor) Object.defineProperty(globalThis,key,descriptor); else delete globalThis[key]; }
    fs.rmSync(dir,{recursive:true,force:true,maxRetries:5,retryDelay:50});
  }
});
