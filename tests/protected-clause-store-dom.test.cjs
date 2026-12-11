'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { openDatabase, readWorkspaceFromDb, saveWorkspaceSafe, writeWorkspaceToDb, ProtectedWorkspaceConflictError } = require('../build/dist-electron/db.js');

test('clause conflict retry preserves unrelated external clause changes and contract fields', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pmbook-contract-clauses-'));
  const { Window } = await import('happy-dom');
  const browser = new Window({url:'http://localhost/'});
  const globals = ['window','document','Document','ShadowRoot','Node','Element','HTMLElement','SVGElement','Event','localStorage','getComputedStyle'];
  const previous = new Map(globals.map((key)=>[key,Object.getOwnPropertyDescriptor(globalThis,key)]));
  for (const key of globals) Object.defineProperty(globalThis,key,{configurable:true,writable:true,
    value:key === 'window' ? browser : key === 'getComputedStyle' ? browser.getComputedStyle.bind(browser) : browser[key]});
  let app,server,store,db;
  try {
    const { parse,compileScript,compileTemplate } = require('vue/compiler-sfc');
    const typescript = require('typescript');
    const vue = await import('vue');
    const { createPinia,setActivePinia } = await import('pinia');
    const { createServer } = await import('vite');
    server = await createServer({configFile:path.resolve('vite.config.ts'),cacheDir:path.join(dir,'vite'),server:{middlewareMode:true,hmr:false,ws:false,watch:null},appType:'custom',logLevel:'silent'});
    async function loadComponent(file) {
      const descriptor = parse(fs.readFileSync(path.resolve(file),'utf8')).descriptor;
      const bindings = compileScript(descriptor,{id:file}).bindings;
      const compiled = compileTemplate({source:descriptor.template.content,filename:file,id:file,compilerOptions:{mode:'function',bindingMetadata:bindings}});
      assert.deepEqual(compiled.errors,[]);
      const component=(await server.ssrLoadModule(`/${file}`)).default;
      component.render=new Function('Vue',typescript.transpileModule(compiled.code,{compilerOptions:{target:typescript.ScriptTarget.ES2022}}).outputText)(vue);
      return component;
    }
    await loadComponent('src/components/MentionEditor.vue');
    await loadComponent('src/features/contracts/ContractAttachmentsPanel.vue');
    await loadComponent('src/features/contracts/ContractClausesPanel.vue');
    await loadComponent('src/features/contracts/ContractInstallmentsPanel.vue');
    await loadComponent('src/features/contracts/ContractModulesTreePanel.vue');
    const component = await loadComponent('src/views/ContractsView.vue');
    const { createSeedWorkspace } = await server.ssrLoadModule('/src/data/seed.ts');
    const { usePmBookStore } = await server.ssrLoadModule('/src/stores/pmbook.ts');
    const seed=JSON.parse(JSON.stringify(createSeedWorkspace()));
    seed.workspaceUid='ws-contract-clauses';
    const dbPath=path.join(dir,'workspace.db');
    db=openDatabase(dbPath);
    writeWorkspaceToDb(db,seed);
    let releaseSave; let saveStarted;
    const started = new Promise((resolve) => { saveStarted = resolve; });
    const gate = new Promise((resolve) => { releaseSave = resolve; });
    let hold = true;
    browser.desktop={loadWorkspace:async()=>({data:readWorkspaceFromDb(db),storagePath:dbPath,backups:[]}),
      saveWorkspace:async(data,opts)=>{
        if (hold) { hold = false; saveStarted(); await gate; }
        try { return { ok:true, ...saveWorkspaceSafe(db,data,opts) }; }
        catch (error) { if (error instanceof ProtectedWorkspaceConflictError) return { ok:false, error:error.message, protectedConflicts:error.protectedConflicts }; throw error; }
      }};
    const pinia=createPinia();setActivePinia(pinia);store=usePmBookStore();
    assert.equal(await store.hydrate(false),true);
    store.activeTab.projectId=null;
    store.selectedContractId='CT-001';
    const target=browser.document.createElement('div');browser.document.body.append(target);
    app=vue.createApp(component);app.use(pinia);app.provide(vue.ssrContextKey,{modules:new Set()});app.mount(target);
    const tick=async()=>{await new Promise((resolve)=>setImmediate(resolve));await vue.nextTick();};
    const change=async(selector,value,scope=target)=>{const input=scope.querySelector(selector);assert.ok(input,selector);input.value=value;input.dispatchEvent(new browser.Event(input.tagName==='SELECT'?'change':'input',{bubbles:true}));await tick();return input;};
    const submit=async(selector,scope=target)=>{const input=scope.querySelector(selector);assert.ok(input,selector);input.closest('form').dispatchEvent(new browser.Event('submit',{bubbles:true,cancelable:true}));await tick();};
    const contract=(id='CT-001')=>store.contracts.find((entry)=>entry.id===id);
    const tab=[...target.querySelectorAll('[role="tablist"] button')].find((entry)=>entry.textContent.includes('合同条款'));
    assert.ok(tab); tab.click(); await tick();
    const first=contract().clauses[0]; const second=contract().clauses[1];
    assert.ok(first && second);
    const firstNo=first.no, secondNo=second.no;
    const card=[...target.querySelectorAll('.clause-card')].find((entry)=>entry.textContent.includes(firstNo));
    assert.ok(card); card.querySelector('[aria-label="编辑该条款"]').click(); await tick();
    await change('[aria-label="编辑条款标题"]','本地条款标题',card);
    await submit('[aria-label="编辑条款标题"]',card); await started;
    const external=openDatabase(dbPath);
    try {
      const base=readWorkspaceFromDb(external), next=structuredClone(base);
      const ct=next.contracts.find((entry)=>entry.id==='CT-001');
      ct.clauses.find((entry)=>entry.no===firstNo).title='外部同条款标题';
      ct.clauses.find((entry)=>entry.no===secondNo).title='外部其他条款标题';
      ct.clauses.push({id:'CLAUSE-external',no:'新增条款99',title:'外部新增条款',linkedItemIds:[]});
      ct.vendor='外部供应商';
      saveWorkspaceSafe(external,next,{baseRevision:base.revision,baseSnapshot:base,expectedWorkspaceUid:base.workspaceUid});
    } finally {external.close();}
    releaseSave();
    const waitFor=async(predicate,message)=>{for(let i=0;i<500;i++){await tick();if(predicate())return;await new Promise((resolve)=>setTimeout(resolve,10));}assert.fail(message);};
    await waitFor(()=>store.protectedSaveConflicts.some((entry)=>entry.field==='clauses'),'条款冲突未阻断');
    assert.equal(readWorkspaceFromDb(db).contracts.find((entry)=>entry.id==='CT-001').clauses.find((entry)=>entry.no===firstNo).title,'外部同条款标题');
    assert.equal(target.querySelector('[aria-label="编辑条款标题"]').value,'本地条款标题');
    store.showProtectedSaveConflicts(); store.confirmActiveDialog();
    await waitFor(()=>readWorkspaceFromDb(db).contracts.find((entry)=>entry.id==='CT-001').clauses.find((entry)=>entry.no===firstNo).title==='本地条款标题','明确确认后未保存');
    const ct=readWorkspaceFromDb(db).contracts.find((entry)=>entry.id==='CT-001');
    assert.equal(ct.clauses.find((entry)=>entry.no===secondNo).title,'外部其他条款标题');
    assert.equal(ct.clauses.find((entry)=>entry.no==='新增条款99').title,'外部新增条款');
    assert.equal(ct.vendor,'外部供应商');
  } finally {
    app?.unmount();if(store)await store.flushPendingPersistence();if(server)await server.close();db?.close();
    await browser.happyDOM.close();
    for(const [key,descriptor] of previous){if(descriptor)Object.defineProperty(globalThis,key,descriptor);else delete globalThis[key];}
    fs.rmSync(dir,{recursive:true,force:true,maxRetries:5,retryDelay:20});
  }
});
