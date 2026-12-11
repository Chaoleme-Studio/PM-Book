'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { openDatabase, readWorkspaceFromDb, saveWorkspaceSafe, writeWorkspaceToDb } = require('../build/dist-electron/db.js');

test('restoring contract-name draft must not overwrite externally updated amount', async () => {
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
    browser.desktop={loadWorkspace:async()=>({data:readWorkspaceFromDb(db),storagePath:dbPath,backups:[]}),
      saveWorkspace:async(data,opts)=>({ok:true,...saveWorkspaceSafe(db,data,opts)})};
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
    const openEdit=async()=>{
      const button=[...target.querySelectorAll('button')].find(el=>el.textContent.trim()==='编辑合同');
      assert.ok(button);button.click();await tick();
    };
    await openEdit();
    const previousAmount=contract().totalAmount;
    await change('#edit-ct-name','我只编辑合同名称');
    const external=openDatabase(dbPath);
    try {
      const base=readWorkspaceFromDb(external), changed=structuredClone(base);
      changed.contracts.find(x=>x.id==='CT-001').totalAmount=previousAmount+123456;
      saveWorkspaceSafe(external,changed,{baseRevision:base.revision,baseSnapshot:base,expectedWorkspaceUid:base.workspaceUid});
    } finally {external.close();}
    assert.equal(await store.hydrate(false,{autoRefresh:true}),true);
    await tick();
    assert.equal(contract().totalAmount,previousAmount+123456);
    assert.ok(target.querySelector('[aria-label="编辑合同基础信息"]'),'同合同刷新应保留编辑表单');
    assert.equal(target.querySelector('#edit-ct-name').value,'我只编辑合同名称','保留标题草稿');
    const restoredAmount=Number(target.querySelector('#edit-ct-amount').value);
    await submit('#edit-ct-name');
    assert.equal(await store.flushPendingPersistence(),true,store.saveError);
    const after=readWorkspaceFromDb(db).contracts.find(x=>x.id==='CT-001');
    assert.equal(after.totalAmount,previousAmount+123456,'恢复名称草稿不应覆盖外部更新的金额，恢复前金额为 '+restoredAmount);

    await openEdit();
    await change('#edit-ct-name','本地合同名称');
    const updateExternal=(patch)=>{
      const connection=openDatabase(dbPath);
      try {
        const base=readWorkspaceFromDb(connection), changed=structuredClone(base);
        Object.assign(changed.contracts.find(x=>x.id==='CT-001'),patch);
        saveWorkspaceSafe(connection,changed,{baseRevision:base.revision,baseSnapshot:base,expectedWorkspaceUid:base.workspaceUid});
      } finally {connection.close();}
    };
    updateExternal({name:'外部合同名称'});
    assert.equal(await store.hydrate(false,{autoRefresh:true}),true);await tick();
    assert.equal(target.querySelector('#edit-ct-name').value,'本地合同名称');
    await submit('#edit-ct-name');
    assert.ok(store.confirmDialog,'已观察到同字段变化时必须确认');
    assert.match(store.confirmDialog.message,/外部合同名称/);
    assert.match(store.confirmDialog.message,/本地合同名称/);
    store.closeConfirmDialog();await tick();
    assert.equal(readWorkspaceFromDb(db).contracts.find(x=>x.id==='CT-001').name,'外部合同名称');
    assert.equal(target.querySelector('#edit-ct-name').value,'本地合同名称');

    await submit('#edit-ct-name');assert.ok(store.confirmDialog);
    updateExternal({name:'外部再次修改'});
    assert.equal(await store.hydrate(false,{autoRefresh:true}),true);await tick();
    store.confirmActiveDialog();await tick();
    assert.equal(readWorkspaceFromDb(db).contracts.find(x=>x.id==='CT-001').name,'外部再次修改');
    assert.equal(target.querySelector('#edit-ct-name').value,'本地合同名称');
    await submit('#edit-ct-name');assert.ok(store.confirmDialog);
    store.confirmActiveDialog();await tick();
    assert.equal(await store.flushPendingPersistence(),true,store.saveError);
    assert.equal(readWorkspaceFromDb(db).contracts.find(x=>x.id==='CT-001').name,'本地合同名称');

    await openEdit();
    await change('#edit-ct-name','关闭后恢复的名称草稿');
    target.querySelector('[aria-label="关闭弹窗"]').click();await tick();
    assert.ok(store.confirmDialog);store.confirmActiveDialog();await tick();
    assert.equal(target.querySelector('[aria-label="编辑合同基础信息"]'),null);
    updateExternal({totalAmount:previousAmount+234567});
    assert.equal(await store.hydrate(false,{autoRefresh:true}),true);await tick();
    await openEdit();
    assert.equal(target.querySelector('#edit-ct-name').value,'关闭后恢复的名称草稿');
    assert.equal(Number(target.querySelector('#edit-ct-amount').value),previousAmount+234567);
    await submit('#edit-ct-name');
    assert.equal(store.confirmDialog,null,'外部修改未编辑字段不应制造冲突');
    assert.equal(await store.flushPendingPersistence(),true,store.saveError);
    const recovered=readWorkspaceFromDb(db).contracts.find(x=>x.id==='CT-001');
    assert.equal(recovered.name,'关闭后恢复的名称草稿');
    assert.equal(recovered.totalAmount,previousAmount+234567);


  } finally {
    app?.unmount();if(store)await store.flushPendingPersistence();if(server)await server.close();db?.close();
    await browser.happyDOM.close();
    for(const [key,descriptor] of previous){if(descriptor)Object.defineProperty(globalThis,key,descriptor);else delete globalThis[key];}
    fs.rmSync(dir,{recursive:true,force:true,maxRetries:5,retryDelay:20});
  }
});
