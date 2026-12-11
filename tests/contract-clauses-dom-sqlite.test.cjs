'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { openDatabase, readWorkspaceFromDb, saveWorkspaceSafe, writeWorkspaceToDb } = require('../build/dist-electron/db.js');

test('contract clause editing, drafts, item references and confirmed deletion survive real SQLite', async (t) => {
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
    const tab=async(label)=>{const button=[...target.querySelectorAll('[role="tablist"] button')].find((entry)=>entry.textContent.includes(label));assert.ok(button,`missing tab ${label}`);button.click();await tick();};
    const change=async(selector,value,scope=target)=>{const input=scope.querySelector(selector);assert.ok(input,selector);input.value=value;input.dispatchEvent(new browser.Event(input.tagName==='SELECT'?'change':'input',{bubbles:true}));await tick();return input;};
    const submit=async(selector,scope=target)=>{const input=scope.querySelector(selector);assert.ok(input,selector);input.closest('form').dispatchEvent(new browser.Event('submit',{bubbles:true,cancelable:true}));await tick();};
    const contract=(id='CT-001')=>store.contracts.find((entry)=>entry.id===id);
    const card=()=>[...target.querySelectorAll('.clause-card')].find((entry)=>entry.textContent.includes('测试履约条款') ||
      entry.querySelector('[aria-label="编辑条款标题"]')?.value.includes('测试履约条款'));

    // Payment drafts and confirmation paths stay intact while the clause
    // panel is created and cached on another tab.
    await tab('付款管理');
    target.querySelector('.batch-tabs-bar button.btn-primary').click();await tick();
    await change('#batch-name','测试付款批次');
    await change('#batch-amount','1000');
    await tab('合同条款');await tab('付款管理');
    assert.equal(target.querySelector('#batch-name').value,'测试付款批次');
    assert.equal(target.querySelector('#batch-amount').value,'1000');
    const beforePaid=contract().paidAmount;
    await submit('#batch-name');
    const batch=contract().installments.find((entry)=>entry.name==='测试付款批次');assert.ok(batch);
    let paymentCard=[...target.querySelectorAll('.payment-stage-card')].find((entry)=>entry.textContent.includes('测试付款批次'));
    assert.ok(paymentCard);
    paymentCard.querySelector('.zone-tx-toggle-btn').click();await tick();
    await change('[aria-label="实付/实收日期"]','2026-12-10',paymentCard);
    await change('[aria-label="实际金额"]','120',paymentCard);
    await submit('[aria-label="实际金额"]',paymentCard);
    assert.equal(contract().installments.find((entry)=>entry.id===batch.id).payments[0].amount,120);
    assert.equal(contract().paidAmount,beforePaid+120);
    paymentCard=[...target.querySelectorAll('.payment-stage-card')].find((entry)=>entry.textContent.includes('测试付款批次'));
    paymentCard.querySelector('[aria-label="删除该笔流水"]').click();await tick();
    assert.match(store.confirmDialog.title,/删除收付款流水/);store.closeConfirmDialog();
    assert.equal(contract().installments.find((entry)=>entry.id===batch.id).payments.length,1);
    paymentCard.querySelector('[aria-label="删除该笔流水"]').click();await tick();store.confirmActiveDialog();await tick();
    assert.equal(contract().paidAmount,beforePaid);
    paymentCard.querySelector('.stage-delete-btn').click();await tick();
    assert.match(store.confirmDialog.title,/删除收付款批次/);store.confirmActiveDialog();await tick();
    assert.equal(contract().installments.some((entry)=>entry.id===batch.id),false);

    await tab('合同条款');
    await change('[aria-label="新增条款编号"]',' 99.1 ');
    await change('[aria-label="新增条款标题"]',' 测试履约条款 ');
    await tab('全部视图');
    assert.equal(target.querySelector('[aria-label="新增条款编号"]').value,' 99.1 ');
    await tab('合同条款');
    await tab('付款管理');
    assert.equal(target.querySelector('[aria-label="新增条款编号"]'),null);
    await tab('合同条款');
    assert.equal(target.querySelector('[aria-label="新增条款编号"]').value,' 99.1 ');
    assert.equal(target.querySelector('[aria-label="新增条款标题"]').value,' 测试履约条款 ');
    await submit('[aria-label="新增条款编号"]');
    const created=contract().clauses.find((entry)=>entry.no==='99.1');
    assert.equal(created.title,'测试履约条款');
    assert.equal(target.querySelector('[aria-label="新增条款编号"]').value,'');
    assert.ok(card());

    // Duplicate validation must keep the user's form contents for correction.
    const count=contract().clauses.length;
    await change('[aria-label="新增条款编号"]','99.1');
    await change('[aria-label="新增条款标题"]','重复的编号');
    await submit('[aria-label="新增条款编号"]');
    assert.equal(contract().clauses.length,count);
    assert.equal(target.querySelector('[aria-label="新增条款标题"]').value,'重复的编号');
    await tab('功能清单');
    await change('[aria-label="切换合同"]','CT-002');
    await change('[aria-label="切换合同"]','CT-001');
    await tab('合同条款');
    assert.equal(target.querySelector('[aria-label="新增条款标题"]').value,'', 'switching away and back while hidden clears the old draft');
    await change('[aria-label="新增条款编号"]','99.3');
    await change('[aria-label="新增条款标题"]','临时草稿');
    await tab('功能清单');
    await change('[aria-label="切换合同"]','CT-002');
    await tab('合同条款');
    assert.equal(target.querySelector('[aria-label="新增条款编号"]').value,'');
    await change('[aria-label="切换合同"]','CT-001');
    assert.equal(target.querySelector('[aria-label="新增条款标题"]').value,'');

    let clauseCard=card();assert.ok(clauseCard);
    clauseCard.querySelector('[aria-label="编辑该条款"]').click();await tick();
    await change('[aria-label="编辑条款编号"]','99.2',clauseCard);
    await change('[aria-label="编辑条款标题"]','测试履约条款（编辑中）',clauseCard);
    await tab('付款管理');await tab('合同条款');
    clauseCard=card();
    assert.equal(clauseCard.querySelector('[aria-label="编辑条款编号"]').value,'99.2');
    assert.equal(clauseCard.querySelector('[aria-label="编辑条款标题"]').value,'测试履约条款（编辑中）');

    // Link an item while editing and verify that a later clause renumber updates its reference.
    const select=clauseCard.querySelector('[aria-label="关联事项至该合同条款"]');
    const option=[...select.options].find((entry)=>entry.value);
    assert.ok(option);
    const itemId=option.value;
    await change('[aria-label="关联事项至该合同条款"]',itemId,clauseCard);
    assert.equal(select.value,'');
    assert.equal(store.workItems.find((entry)=>entry.id===itemId).contractRef.clause,'99.1');
    await submit('[aria-label="编辑条款编号"]',clauseCard);
    assert.equal(contract().clauses.find((entry)=>entry.no==='99.2').title,'测试履约条款（编辑中）');
    assert.equal(store.workItems.find((entry)=>entry.id===itemId).contractRef.clause,'99.2');
    clauseCard=card();assert.ok(clauseCard);
    const chip=clauseCard.querySelector('.clause-item-chip');assert.ok(chip);
    chip.click();await tick();assert.equal(store.inspector.id,itemId);store.closeInspector();
    clauseCard.querySelector('[aria-label="取消关联该事项"]').click();await tick();
    assert.equal(store.inspector,null);
    assert.equal(store.workItems.find((entry)=>entry.id===itemId).contractRef,null);
    clauseCard=card();await change('[aria-label="关联事项至该合同条款"]',itemId,clauseCard);
    assert.equal(await store.flushPendingPersistence(),true,store.saveError);
    let stored=readWorkspaceFromDb(db);
    assert.equal(stored.contracts.find((entry)=>entry.id==='CT-001').clauses.find((entry)=>entry.no==='99.2').linkedItemIds.includes(itemId),true);
    assert.equal(stored.workItems.find((entry)=>entry.id===itemId).contractRef.clause,'99.2');

    clauseCard=card();clauseCard.querySelector('[aria-label="删除该条款"]').click();await tick();
    assert.match(store.confirmDialog.message,/关联了 1 条事项/);
    store.closeConfirmDialog();await tick();assert.ok(contract().clauses.some((entry)=>entry.no==='99.2'));
    clauseCard.querySelector('[aria-label="删除该条款"]').click();await tick();
    await change('[aria-label="切换合同"]','CT-002');
    const secondCount=contract('CT-002').clauses.length;
    store.confirmActiveDialog();await tick();
    assert.equal(contract().clauses.some((entry)=>entry.no==='99.2'),false);
    assert.equal(contract('CT-002').clauses.length,secondCount);
    assert.equal(store.workItems.find((entry)=>entry.id===itemId).contractRef,null);
    assert.equal(await store.flushPendingPersistence(),true,store.saveError);
    const verifyDb=new DatabaseSync(dbPath,{readOnly:true});
    try {
      stored=readWorkspaceFromDb(verifyDb);
      assert.equal(stored.contracts.find((entry)=>entry.id==='CT-001').clauses.some((entry)=>entry.no==='99.2'),false);
      assert.equal(stored.workItems.find((entry)=>entry.id===itemId).contractRef,null);
    } finally { verifyDb.close(); }

    await t.test('同合同刷新应保留条款草稿', async () => {
      await change('[aria-label="切换合同"]','CT-001');
      await change('[aria-label="新增条款编号"]','99.8');
      await change('[aria-label="新增条款标题"]','即将刷新的草稿');
      const beforeReload=contract();
      assert.equal(await store.hydrate(false),true);
      await tick();
      assert.notEqual(contract(),beforeReload);
      assert.equal(target.querySelector('[aria-label="新增条款编号"]').value,'99.8');
    });

    await t.test('外部删除前项后仍编辑原条款，目标变更或删除则保留草稿并阻止错写', async () => {
      assert.equal(store.addContractClause('CT-001',{no:'97.1',title:'待外部删除的第一条'}),true);
      assert.equal(store.addContractClause('CT-001',{no:'97.2',title:'正在编辑的第二条'}),true);
      assert.equal(store.addContractClause('CT-001',{no:'97.3',title:'必须保留的第三条'}),true);
      assert.equal(await store.flushPendingPersistence(),true,store.saveError);
      await tick();
      const editByTitle=async (title)=>{
        const row=[...target.querySelectorAll('.clause-card')].find((entry)=>entry.textContent.includes(title));
        assert.ok(row,title);row.querySelector('[aria-label="编辑该条款"]').click();await tick();
      };
      const updateExternal=(mutate)=>{
        const connection=openDatabase(dbPath);
        try {
          const base=readWorkspaceFromDb(connection), changed=structuredClone(base);
          mutate(changed.contracts.find((entry)=>entry.id==='CT-001'));
          saveWorkspaceSafe(connection,changed,{baseRevision:base.revision,baseSnapshot:base,expectedWorkspaceUid:base.workspaceUid});
        } finally {connection.close();}
      };
      await editByTitle('正在编辑的第二条');
      await change('[aria-label="编辑条款编号"]','97.9');
      await change('[aria-label="编辑条款标题"]','第二条的未提交草稿');
      updateExternal((ct)=>{ct.clauses=ct.clauses.filter((entry)=>entry.no!=='97.1');});
      assert.equal(await store.hydrate(false,{autoRefresh:true}),true);await tick();
      assert.equal(target.querySelector('[aria-label="编辑条款标题"]').value,'第二条的未提交草稿');
      await submit('[aria-label="编辑条款标题"]');
      assert.equal(await store.flushPendingPersistence(),true,store.saveError);
      const after=readWorkspaceFromDb(db).contracts.find((entry)=>entry.id==='CT-001');
      assert.ok(after.clauses.some((entry)=>entry.no==='97.9'&&entry.title==='第二条的未提交草稿'));
      assert.ok(after.clauses.some((entry)=>entry.no==='97.3'&&entry.title==='必须保留的第三条'));
      assert.equal(after.clauses.some((entry)=>entry.no==='97.2'),false);

      await editByTitle('第二条的未提交草稿');
      await change('[aria-label="编辑条款标题"]','本地第二次草稿');
      updateExternal((ct)=>{ct.clauses.find((entry)=>entry.no==='97.9').title='外部修改后的条款';});
      assert.equal(await store.hydrate(false,{autoRefresh:true}),true);await tick();
      assert.equal(target.querySelector('[aria-label="编辑条款标题"]').value,'本地第二次草稿');
      assert.match(target.textContent,/条款内容已变化/);
      await submit('[aria-label="编辑条款标题"]');
      assert.equal(readWorkspaceFromDb(db).contracts.find((entry)=>entry.id==='CT-001').clauses.find((entry)=>entry.no==='97.9').title,'外部修改后的条款');
      const cancel=[...target.querySelectorAll('.clause-edit-form button')].find((entry)=>entry.textContent.trim()==='取消');
      assert.ok(cancel);cancel.click();await tick();

      await editByTitle('必须保留的第三条');
      await change('[aria-label="编辑条款标题"]','被删除条款的草稿');
      updateExternal((ct)=>{ct.clauses=ct.clauses.filter((entry)=>entry.no!=='97.3');});
      assert.equal(await store.hydrate(false,{autoRefresh:true}),true);await tick();
      assert.equal(target.querySelector('[aria-label="编辑条款标题"]').value,'被删除条款的草稿');
      assert.match(target.textContent,/原条款已删除/);
      assert.equal(target.querySelector('[aria-label="编辑条款标题"]').closest('form'),null);
    });

    await t.test('功能模块快捷任务表单在合同标签切换后保留', async () => {
      await tab('功能清单');
      const open=()=>target.querySelector('[title="基于该功能模块快捷新建任务"]');
      assert.ok(open());open().click();await tick();
      await change('[aria-label="事项标题"]','跨标签保留的任务草稿');
      await change('[aria-label="截止日期"]','2027-03-01');
      await tab('付款管理');await tab('功能清单');
      assert.equal(target.querySelector('[aria-label="事项标题"]').value,'跨标签保留的任务草稿');
      assert.equal(target.querySelector('[aria-label="截止日期"]').value,'2027-03-01');
    });
  } finally {
    app?.unmount();if(store)await store.flushPendingPersistence();if(server)await server.close();db?.close();
    await browser.happyDOM.close();
    for(const [key,descriptor] of previous){if(descriptor)Object.defineProperty(globalThis,key,descriptor);else delete globalThis[key];}
    fs.rmSync(dir,{recursive:true,force:true,maxRetries:5,retryDelay:20});
  }
});
