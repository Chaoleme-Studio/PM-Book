'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { openDatabase, readWorkspaceFromDb, saveWorkspaceSafe, writeWorkspaceToDb, ProtectedWorkspaceConflictError } = require('../build/dist-electron/db.js');

test('guarded contract save preserves live draft, rejects late CLI writes and retries explicitly', async () => {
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
    const openEdit=async()=>{
      const button=[...target.querySelectorAll('button')].find(el=>el.textContent.trim()==='编辑合同');
      assert.ok(button);button.click();await tick();
    };
    await openEdit();
    const savedContract = readWorkspaceFromDb(db).contracts.find((entry) => entry.id === 'CT-001');
    await change('#edit-ct-name','第一次提交的本地名称');
    await submit('#edit-ct-name'); await started;
    await change('#edit-ct-name','保存中继续输入的草稿');
    const updateExternal=(patch)=>{
      const connection=openDatabase(dbPath);
      try {
        const base=readWorkspaceFromDb(connection), changed=structuredClone(base);
        Object.assign(changed.contracts.find((entry)=>entry.id==='CT-001'),patch);
        saveWorkspaceSafe(connection,changed,{baseRevision:base.revision,baseSnapshot:base,expectedWorkspaceUid:base.workspaceUid});
      } finally {connection.close();}
    };
    updateExternal({name:'外部第一次名称',vendor:'外部更新供应商'});
    store.updateNote('NOTE-002', { title: '同时编辑的普通笔记' });
    releaseSave();
    const waitFor=async(predicate,message)=>{for(let i=0;i<500;i++){await tick();if(predicate())return;await new Promise((resolve)=>setTimeout(resolve,10));}assert.fail(message);};
    await waitFor(()=>store.protectedSaveConflicts.length>0,'未显示事务冲突');
    assert.match(store.saveError, /并发修改/);
    assert.ok(store.toasts.some((entry)=>entry.level==='warn'&&entry.message.includes('查看并处理冲突')));
    assert.ok(!store.toasts.some((entry)=>entry.message.includes('请检查磁盘权限')));
    assert.equal(readWorkspaceFromDb(db).contracts.find((entry)=>entry.id==='CT-001').name,'外部第一次名称');
    assert.equal(readWorkspaceFromDb(db).notes.find((entry)=>entry.id==='NOTE-002').title,'多项目周度汇报与跨部门协调模板');
    assert.equal(target.querySelector('#edit-ct-name').value,'保存中继续输入的草稿');
    const drafts=await server.ssrLoadModule('/src/utils/drafts.ts');
    assert.equal(drafts.loadFormDraft('contract:edit:CT-001').name,'保存中继续输入的草稿');
    store.showProtectedSaveConflicts(); assert.ok(store.confirmDialog);
    assert.match(store.confirmDialog.message,/外部第一次名称/);
    store.closeConfirmDialog();
    assert.ok(store.protectedSaveConflicts.length, '取消后全局冲突入口仍然存在');
    store.showProtectedSaveConflicts(); assert.ok(store.confirmDialog);
    updateExternal({name:'外部第二次名称',totalAmount:savedContract.totalAmount+99});
    store.confirmActiveDialog();
    await waitFor(()=>store.protectedSaveConflicts.some((conflict)=>conflict.currentValue==='外部第二次名称'),'确认后再次并发必须再次拒绝');
    assert.equal(readWorkspaceFromDb(db).contracts.find((entry)=>entry.id==='CT-001').name,'外部第二次名称');
    store.showProtectedSaveConflicts(); store.confirmActiveDialog();
    await waitFor(()=>readWorkspaceFromDb(db).contracts.find((entry)=>entry.id==='CT-001').name==='第一次提交的本地名称','明确覆盖后未保存');
    const result=readWorkspaceFromDb(db);
    assert.equal(result.contracts.find((entry)=>entry.id==='CT-001').vendor,'外部更新供应商');
    assert.equal(result.contracts.find((entry)=>entry.id==='CT-001').totalAmount,savedContract.totalAmount+99);
    assert.equal(result.notes.find((entry)=>entry.id==='NOTE-002').title,'同时编辑的普通笔记');
    assert.equal(target.querySelector('#edit-ct-name').value,'保存中继续输入的草稿');
    assert.equal(drafts.loadFormDraft('contract:edit:CT-001').name,'保存中继续输入的草稿');
  } finally {
    app?.unmount();if(store)await store.flushPendingPersistence();if(server)await server.close();db?.close();
    await browser.happyDOM.close();
    for(const [key,descriptor] of previous){if(descriptor)Object.defineProperty(globalThis,key,descriptor);else delete globalThis[key];}
    fs.rmSync(dir,{recursive:true,force:true,maxRetries:5,retryDelay:20});
  }
});
