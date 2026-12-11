'use strict';
const {test}=require('node:test');const assert=require('node:assert/strict');const fs=require('node:fs'),os=require('node:os'),path=require('node:path');const {spawnSync}=require('node:child_process');
const {openDatabase,writeWorkspaceToDb,readWorkspaceFromDb,saveWorkspaceSafe,upsertNoteAtomic}=require('../build/dist-electron/db.js');
const {queryWorkspaceAnalytics}=require('../packages/sqlite/src/analytics-queries.cjs');
const {searchWorkspaceFts}=require('../packages/sqlite/src/search-fts.cjs');
const {ensureWorkspaceSchema}=require('../packages/sqlite/src/migrations.cjs');
const cli=path.resolve('scripts/pmbook-cli.mjs');
function fixture(){const dir=fs.mkdtempSync(path.join(os.tmpdir(),'pmbook-independent-review-')),file=path.join(dir,'workspace.db'),db=openDatabase(file); const env={...process.env,HOME:dir,USERPROFILE:dir,PMBOOK_HOME:path.join(dir,'.pmbook'),APPDATA:path.join(dir,'appdata'),LOCALAPPDATA:path.join(dir,'local'),XDG_CONFIG_HOME:path.join(dir,'config'),XDG_DATA_HOME:path.join(dir,'data'),XDG_CACHE_HOME:path.join(dir,'cache'),TMPDIR:dir,NODE_NO_WARNINGS:'1'};delete env.PMBOOK_DATA;delete env.PMBOOK_DB;return {dir,file,db,run:(...args)=>spawnSync(process.execPath,[cli,...args,'--data',file,'--json'],{encoding:'utf8',env}),close(){db.close();fs.rmSync(dir,{recursive:true,force:true})}}}
function ws(){return {workspaceUid:'ws-audit',hoursPerDay:8,projects:[{id:'P-1',name:'项目甲',members:[]}],people:[{id:'U-1',name:'张三',tags:[]},{id:'U-2',name:'李四',tags:[]}],contracts:[{id:'CT-1',name:'商品合同',projectId:'P-1',modules:[{id:'MOD-1',contractId:'CT-1',name:'标准化',scope:'in',code:'M1',parentId:null}],clauses:[],installments:[]}],workItems:[{id:'WI-1',projectId:'P-1',title:'父需求',type:'需求',status:'进行中',ownerId:'U-1',contractId:'CT-1',contractModuleId:'MOD-1',contractScope:'in',activities:[]},{id:'WI-2',projectId:'P-1',title:'子任务',type:'任务',status:'进行中',ownerId:'U-1',parentId:'WI-1',activities:[]}],worklogs:[{id:'WL-1',date:'2026-12-10',projectId:'P-1',personId:'U-1',itemId:'WI-2',attributionMode:'inherit',hours:2,workCategory:'研发',note:'张三任务'},{id:'WL-2',date:'2026-12-10',projectId:'P-1',personId:'U-2',itemId:'WI-2',attributionMode:'inherit',hours:6,workCategory:'测试',note:'李四任务'}],signals:[],meetings:[],files:[],reportSnapshots:[],notifications:[],notes:[{id:'NOTE-1',title:'旧笔记',projectId:'P-1',contentHtml:'<p>旧文</p>',tags:[],pinned:false,createdAt:'2026-12-10',updatedAt:'2026-12-10'}],milestones:[],risks:[]}}
test('CLI person filter and inherited scope agree across SQL dimensions',()=>{const f=fixture();try{writeWorkspaceToDb(f.db,ws());const out=f.run('analytics','summary','--range','all','--person','U-1');assert.equal(out.status,0,out.stderr);const r=JSON.parse(out.stdout);console.log('ANALYTICS_PERSON',JSON.stringify({totalHours:r.totalHours,inContractHours:r.inContractHours,byContractScope:r.byContractScope,byWorkCategory:r.byWorkCategory}));assert.equal(r.totalHours,2);assert.equal(r.inContractHours,2);assert.equal(r.byWorkCategory.reduce((sum,x)=>sum+x.actualHours,0),2);assert.equal(r.byContractScope.find(x=>x.scope==='in').actualHours,2);const all=queryWorkspaceAnalytics(f.db);assert.equal(all.hoursSummary.totalActualHours,8);assert.equal(all.byContractScope.find(x=>x.scope==='in').actualHours,8)}finally{f.close()}});

test('FTS avoids full rebuilds on unrelated changes and single note writes',()=>{const f=fixture();try{writeWorkspaceToDb(f.db,ws());const before=readWorkspaceFromDb(f.db);let deletes=0;const exec=f.db.exec.bind(f.db);f.db.exec=(sql)=>{if(sql.trim()==='DELETE FROM workspace_fts')deletes++;return exec(sql)};const data=structuredClone(before);data.theme='dark';saveWorkspaceSafe(f.db,data,{baseRevision:before.revision,baseSnapshot:before,expectedWorkspaceUid:before.workspaceUid});const after=readWorkspaceFromDb(f.db);assert.equal(deletes,0);upsertNoteAtomic(f.db,{expectedWorkspaceUid:after.workspaceUid,expectedRevision:after.revision,note:{...after.notes[0],title:'改了标题'}});assert.equal(deletes,0);console.log('FTS_REBUILDS',{indexed:f.db.prepare('select count(*) as n from workspace_fts').get().n,rebuilds:deletes});}finally{f.close()}});

test('FTS includes associated projects for multi-project items',()=>{const f=fixture();try{const d=ws();d.projects.push({id:'P-2',name:'项目乙',members:[]});d.workItems[0].relatedProjectIds=['P-2'];writeWorkspaceToDb(f.db,d);assert.ok(searchWorkspaceFts(f.db,'父需求').some(x=>x.entityId==='WI-1'));const hits=searchWorkspaceFts(f.db,'父需求',{projectId:'P-2'});console.log('FTS_RELATED_PROJECT',JSON.stringify(hits));assert.ok(hits.some(x=>x.entityId==='WI-1'));}finally{f.close()}});

test('current FTS index is preserved on schema checks and a missing index is rejected',()=>{const f=fixture();try{writeWorkspaceToDb(f.db,ws());const count=f.db.prepare('SELECT COUNT(*) AS n FROM workspace_fts').get().n;ensureWorkspaceSchema(f.db);assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM workspace_fts').get().n,count);assert.ok(searchWorkspaceFts(f.db,'父需求').length);f.db.exec('DROP TABLE workspace_fts');assert.throws(()=>ensureWorkspaceSchema(f.db),/缺少 workspace_fts/);assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM work_items').get().n,2);assert.equal(f.db.prepare("SELECT COUNT(*) AS n FROM sqlite_schema WHERE name='workspace_fts'").get().n,0);}finally{f.close()}});

test('analytics SQL queries keep one committed workspace revision',{timeout:30000},()=>{const f=fixture();try{writeWorkspaceToDb(f.db,ws());const prepare=f.db.prepare.bind(f.db);let injected=false;f.db.prepare=(sql)=>{const stmt=prepare(sql);if(!String(sql).toLowerCase().includes('totalactualhours'))return stmt;return new Proxy(stmt,{get(target,key){if(key==='get')return(...args)=>{const result=target.get(...args);if(!injected){injected=true;const cliWrite=f.run('worklogs','add','--item','WI-1','--person','U-1','--date','2026-12-10','--hours','3','--note','并发增加工时');assert.equal(cliWrite.status,0,cliWrite.stderr)}return result};const value=target[key];return typeof value==='function'?value.bind(target):value}})};const result=queryWorkspaceAnalytics(f.db);console.log('MIXED_SQL_SNAPSHOT',JSON.stringify({hoursSummary:result.hoursSummary.totalActualHours,projectHours:result.byProject.find(x=>x.projectId==='P-1').actualHours,personHours:result.byPerson.reduce((s,x)=>s+x.actualHours,0)}));assert.equal(result.hoursSummary.totalActualHours,8);assert.equal(result.byProject.find(x=>x.projectId==='P-1').actualHours,8);assert.equal(result.byPerson.reduce((s,x)=>s+x.actualHours,0),8);
}finally{f.close()}});

test('GUI and CLI can find a module when its parent contract does not match',{timeout:30000},async()=>{const f=fixture();let server,store,app;const {Window}=await import('happy-dom');const browser=new Window({url:'http://localhost/'});const keys=['window','document','Document','ShadowRoot','Node','Element','HTMLElement','SVGElement','Event','localStorage','getComputedStyle'];const prev=new Map(keys.map((key)=>[key,Object.getOwnPropertyDescriptor(globalThis,key)]));for(const key of keys)Object.defineProperty(globalThis,key,{configurable:true,writable:true,value:key==='window'?browser:key==='getComputedStyle'?browser.getComputedStyle.bind(browser):browser[key]});browser.desktop={loadWorkspace:async()=>({data:readWorkspaceFromDb(f.db),storagePath:f.file,sampleMode:false,backups:[]}),saveWorkspace:async(data,opts)=>({ok:true,...saveWorkspaceSafe(f.db,data,opts)}),searchWorkspaceFts:async(opts)=>searchWorkspaceFts(f.db,opts.query,{projectId:opts.projectId,limit:opts.limit}),onExternalWorkspaceChange:()=>()=>{}};
try{writeWorkspaceToDb(f.db,ws());const {createServer}=await import('vite');server=await createServer({configFile:path.resolve('vite.config.ts'),cacheDir:path.join(f.dir,'vite'),server:{middlewareMode:true,hmr:false,ws:false,watch:null},appType:'custom',logLevel:'silent'});const vue=await import('vue');const {createPinia,setActivePinia}=await import('pinia');const {usePmBookStore}=await server.ssrLoadModule('/src/stores/pmbook.ts');const pinia=createPinia();setActivePinia(pinia);store=usePmBookStore();assert.equal(await store.hydrate(),true);const {parse,compileScript,compileTemplate}=require('vue/compiler-sfc'),ts=require('typescript');const filename='src/components/CommandPaletteModal.vue',desc=parse(fs.readFileSync(filename,'utf8')).descriptor,bindings=compileScript(desc,{id:filename}).bindings,compiled=compileTemplate({source:desc.template.content,filename,id:filename,compilerOptions:{mode:'function',bindingMetadata:bindings}});assert.deepEqual(compiled.errors,[]);const component=(await server.ssrLoadModule('/'+filename)).default;component.render=new Function('Vue',ts.transpileModule(compiled.code,{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText)(vue);const target=browser.document.createElement('div');browser.document.body.append(target);store.cmdPaletteOpen=true;app=vue.createApp(component);app.use(pinia);app.provide(vue.ssrContextKey,{modules:new Set()});app.mount(target);await vue.nextTick();const input=target.querySelector('input[placeholder^="检索"]');assert.ok(input);input.value='标准化';input.dispatchEvent(new browser.Event('input',{bubbles:true}));await vue.nextTick();await new Promise(resolve=>setTimeout(resolve,130));await vue.nextTick();const guiText=target.textContent;const cliResult=f.run('search','标准化');assert.equal(cliResult.status,0,cliResult.stderr);const cliSearch=JSON.parse(cliResult.stdout);console.log('MODULE_SEARCH',JSON.stringify({guiShowsModule:guiText.includes('M1 标准化'),cliContracts:cliSearch.results.contracts.length,fts:cliSearch.ftsHits.length}));assert.ok(guiText.includes('M1 标准化'));assert.equal(cliSearch.results.contracts.length,1);input.value='商品合同';input.dispatchEvent(new browser.Event('input',{bubbles:true}));await vue.nextTick();assert.ok(target.textContent.includes('M1 标准化'),'the module exists and appears when the parent contract matches');
}finally{app?.unmount();if(store){await store.flushPendingPersistence();store.$dispose()}await server?.close();await browser.happyDOM.close();for(const[key,desc]of prev){if(desc)Object.defineProperty(globalThis,key,desc);else delete globalThis[key]}f.close()}});

test('CLI FTS searches meeting candidates, item sources, contract modules and English infixes',()=>{const f=fixture();try{const d=ws();d.workItems[0].title='BackendAuthProvider';d.workItems[0].sources=[{id:'SRC-1',type:'会议原文',refId:'MTG-1',label:'来源记录',quote:'财税专属稽核词'}];d.meetings=[{id:'MTG-1',projectId:'P-1',title:'项目例会',candidates:[{id:'C-1',text:'独有采购待办词'}]}];d.contracts[0].modules[0].description='银联专属功能词';writeWorkspaceToDb(f.db,d);const cases=[['财税专属稽核词','workItems'],['独有采购待办词','meetings'],['银联专属功能词','contracts'],['endAuth','workItems']];for(const [q,group]of cases){const out=f.run('search',q);assert.equal(out.status,0,out.stderr);const data=JSON.parse(out.stdout);assert.equal(data.results[group].length,1)}
}finally{f.close()}});

test('ordinary note direct IPC create, update, delete and CLI item edits update indexed Chinese terms',()=>{const f=fixture();try{writeWorkspaceToDb(f.db,ws());let version=readWorkspaceFromDb(f.db);const n={id:'NOTE-888',title:'海洋整理',projectId:'P-1',contentHtml:'<p>蓝色内容</p>',tags:[],pinned:false,createdAt:'2026-12-10',updatedAt:'2026-12-10'};upsertNoteAtomic(f.db,{expectedWorkspaceUid:version.workspaceUid,expectedRevision:version.revision,note:n,sortOrder:0});assert.ok(searchWorkspaceFts(f.db,'蓝色').some(x=>x.entityId===n.id));version=readWorkspaceFromDb(f.db);upsertNoteAtomic(f.db,{expectedWorkspaceUid:version.workspaceUid,expectedRevision:version.revision,note:{...n,contentHtml:'<p>红色内容</p>'}});assert.ok(!searchWorkspaceFts(f.db,'蓝色').some(x=>x.entityId===n.id));assert.ok(searchWorkspaceFts(f.db,'红色').some(x=>x.entityId===n.id));version=readWorkspaceFromDb(f.db);const {deleteNoteAtomic}=require('../build/dist-electron/db.js');deleteNoteAtomic(f.db,{expectedWorkspaceUid:version.workspaceUid,expectedRevision:version.revision,id:n.id});assert.ok(!searchWorkspaceFts(f.db,'红色').some(x=>x.entityId===n.id));const created=f.run('items','create','--title','宁夏工程准备','--project','P-1');assert.equal(created.status,0,created.stderr);const id=JSON.parse(created.stdout).item.id;assert.ok(searchWorkspaceFts(f.db,'宁夏').some(x=>x.entityId===id));const updated=f.run('items','update','--id',id,'--title','青海工程完成');assert.equal(updated.status,0,updated.stderr);assert.equal(f.db.prepare('SELECT title FROM workspace_fts WHERE entity_id = ?').get(id).title,'青海工程完成');assert.ok(searchWorkspaceFts(f.db,'青海').some(x=>x.entityId===id));
}finally{f.close()}});

test('literal search avoids token false positives and includes related meetings', () => {
  const f = fixture();
  try {
    const data = ws();
    data.projects.push({ id: 'P-2', name: '项目乙', members: [] });
    data.workItems[0].title = 'alpha unrelated beta';
    data.meetings = [{ id: 'MTG-1', title: '季度专项会议', projectId: 'P-1', relatedProjectIds: ['P-2'], candidates: [] }];
    writeWorkspaceToDb(f.db, data);
    assert.equal(searchWorkspaceFts(f.db, 'alpha beta').length, 0);
    assert.equal(searchWorkspaceFts(f.db, 'alpha%').length, 0);
    assert.ok(searchWorkspaceFts(f.db, '季度专项', { projectId: 'P-2' }).some((x) => x.entityId === 'MTG-1'));
    assert.throws(() => searchWorkspaceFts(f.db, 'a'.repeat(513)), /512/);
  } finally { f.close(); }
});

test('failed index update rolls back business row and revision', () => {
  const f = fixture();
  try {
    writeWorkspaceToDb(f.db, ws());
    const before = readWorkspaceFromDb(f.db);
    const prepare = f.db.prepare.bind(f.db);
    f.db.prepare = (sql) => {
      if (sql.startsWith('DELETE FROM workspace_fts WHERE')) throw new Error('故障注入: 索引不可写');
      return prepare(sql);
    };
    assert.throws(() => upsertNoteAtomic(f.db, {
      expectedWorkspaceUid: before.workspaceUid, expectedRevision: before.revision,
      note: { ...before.notes[0], title: '应回滚' },
    }), /索引不可写/);
    f.db.prepare = prepare;
    const after = readWorkspaceFromDb(f.db);
    assert.equal(after.revision, before.revision);
    assert.equal(after.notes[0].title, before.notes[0].title);
    assert.ok(searchWorkspaceFts(f.db, '旧笔记').some((x) => x.entityId === 'NOTE-1'));
  } finally { f.close(); }
});

test('CLI default database path ignores legacy AppData databases', () => {
  const f = fixture();
  try {
    const legacyDir = process.platform === 'darwin'
      ? path.join(f.dir, 'Library', 'Application Support', 'PM Book Dev')
      : process.platform === 'win32' ? path.join(f.dir, 'appdata', 'PM Book Dev')
        : path.join(f.dir, 'config', 'PM Book Dev');
    fs.mkdirSync(legacyDir, { recursive: true });
    writeWorkspaceToDb(f.db, ws());
    f.db.exec('PRAGMA wal_checkpoint(FULL)');
    fs.copyFileSync(f.file, path.join(legacyDir, 'pmbook.db'));
    const legacyBytes = fs.readFileSync(path.join(legacyDir, 'pmbook.db'));
    const env = { ...process.env, HOME: f.dir, USERPROFILE: f.dir, PMBOOK_HOME: path.join(f.dir, '.pmbook'),
      APPDATA: path.join(f.dir, 'appdata'), XDG_CONFIG_HOME: path.join(f.dir, 'config'), NODE_NO_WARNINGS: '1' };
    delete env.PMBOOK_DATA; delete env.PMBOOK_DB;
    const result = spawnSync(process.execPath, [cli, 'db', 'path', '--json'], { encoding: 'utf8', env });
    assert.equal(result.status, 0, result.stderr);
    const target = JSON.parse(result.stdout);
    assert.equal(target.dbPath, path.join(f.dir, '.pmbook', 'pmbook.db'));
    assert.equal(target.source, 'pmbook-home-default');
    assert.equal(fs.existsSync(target.dbPath), false);
    const created = spawnSync(process.execPath, [cli, 'projects', 'create', '--name', '全新项目', '--json'], { encoding: 'utf8', env });
    assert.equal(created.status, 0, created.stderr);
    const newDb = new (require('node:sqlite').DatabaseSync)(target.dbPath, { readOnly: true });
    try { assert.deepEqual(newDb.prepare('SELECT name FROM projects').all().map((row) => row.name), ['全新项目']); }
    finally { newDb.close(); }
    assert.deepEqual(fs.readFileSync(path.join(legacyDir, 'pmbook.db')), legacyBytes);
  } finally { f.close(); }
});

test('snapshot reordering refreshes only changed search documents', () => {
  const f = fixture();
  try {
    const data = ws();
    data.notes.push({ ...data.notes[0], id: 'NOTE-2', title: '第二篇' });
    writeWorkspaceToDb(f.db, data);
    const before = readWorkspaceFromDb(f.db);
    const deletedDocuments = [];
    const prepare = f.db.prepare.bind(f.db);
    f.db.prepare = (sql) => {
      const statement = prepare(sql);
      if (!sql.startsWith('DELETE FROM workspace_fts WHERE')) return statement;
      return new Proxy(statement, { get(target, key) {
        if (key === 'run') return (...args) => { deletedDocuments.push(args); return target.run(...args); };
        const value = target[key];
        return typeof value === 'function' ? value.bind(target) : value;
      } });
    };
    const after = structuredClone(before);
    after.notes.unshift({ ...after.notes[0], id: 'NOTE-3', title: '第三篇' });
    const result = saveWorkspaceSafe(f.db, after, { baseRevision: before.revision,
      baseSnapshot: before, expectedWorkspaceUid: before.workspaceUid });
    assert.notEqual(result.ok, false);
    assert.deepEqual(deletedDocuments, [['note', 'NOTE-3']]);
    assert.ok(searchWorkspaceFts(f.db, '第三篇').some((x) => x.entityId === 'NOTE-3'));
  } finally { f.close(); }
});

test('real CLI holds the same read snapshot for in-memory totals and SQL dimensions', { timeout: 20000 }, async () => {
  const f = fixture();
  let child;
  try {
    writeWorkspaceToDb(f.db, ws());
    const ready = path.join(f.dir, 'analytics-ready');
    const release = path.join(f.dir, 'analytics-release');
    const preload = path.join(f.dir, 'analytics-gate.cjs');
    fs.writeFileSync(preload, `
      const fs = require('node:fs');
      const { DatabaseSync } = require('node:sqlite');
      const prepare = DatabaseSync.prototype.prepare;
      DatabaseSync.prototype.prepare = function(sql) {
        const stmt = prepare.call(this, sql);
        if (!String(sql).toLowerCase().includes('totalactualhours')) return stmt;
        return new Proxy(stmt, { get(target, key) {
          if (key === 'get') return (...args) => {
            fs.writeFileSync(${JSON.stringify(ready)}, 'ready');
            const deadline = Date.now() + 10000;
            while (!fs.existsSync(${JSON.stringify(release)})) {
              if (Date.now() > deadline) throw new Error('analytics gate timed out');
              Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10);
            }
            return target.get(...args);
          };
          const value = target[key];
          return typeof value === 'function' ? value.bind(target) : value;
        } });
      };
    `);
    const env = { ...process.env, HOME: f.dir, USERPROFILE: f.dir, PMBOOK_HOME: path.join(f.dir, '.pmbook'),
      APPDATA: path.join(f.dir, 'appdata'), XDG_CONFIG_HOME: path.join(f.dir, 'config'),
      NODE_OPTIONS: `--require=${preload}`, NODE_NO_WARNINGS: '1' };
    delete env.PMBOOK_DATA; delete env.PMBOOK_DB;
    const { spawn } = require('node:child_process');
    child = spawn(process.execPath, [cli, 'analytics', 'summary', '--range', 'all', '--data', f.file, '--json'], { env });
    let stdout = ''; let stderr = '';
    child.stdout.on('data', (chunk) => { stdout += chunk; });
    child.stderr.on('data', (chunk) => { stderr += chunk; });
    const completion = new Promise((resolve, reject) => {
      child.on('error', reject); child.on('close', resolve);
    });
    const deadline = Date.now() + 10000;
    while (!fs.existsSync(ready) && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 10));
    assert.ok(fs.existsSync(ready), `CLI did not reach analytics gate: ${stderr}`);
    const write = f.run('worklogs', 'add', '--item', 'WI-1', '--person', 'U-1', '--date', '2026-12-10', '--hours', '3', '--note', '并发新增');
    assert.equal(write.status, 0, write.stderr);
    fs.writeFileSync(release, 'go');
    assert.equal(await completion, 0, stderr);
    const result = JSON.parse(stdout);
    assert.equal(result.totalHours, 8);
    assert.equal(result.byWorkCategory.reduce((sum, row) => sum + row.actualHours, 0), 8);
    assert.equal(result.byContractScope.reduce((sum, row) => sum + row.actualHours, 0), 8);
    assert.equal(queryWorkspaceAnalytics(f.db).hoursSummary.totalActualHours, 11);
  } finally {
    if (child && child.exitCode === null) child.kill();
    f.close();
  }
});

test('CLI search-index failure rolls back the business write and revision', () => {
  const f = fixture();
  try {
    writeWorkspaceToDb(f.db, ws());
    const before = readWorkspaceFromDb(f.db);
    const preload = path.join(f.dir, 'fts-failure.cjs');
    fs.writeFileSync(preload, `
      const { DatabaseSync } = require('node:sqlite');
      const prepare = DatabaseSync.prototype.prepare;
      DatabaseSync.prototype.prepare = function(sql) {
        if (String(sql).startsWith('DELETE FROM workspace_fts WHERE')) throw new Error('注入全文索引写入失败');
        return prepare.call(this, sql);
      };
    `);
    const env = { ...process.env, HOME: f.dir, USERPROFILE: f.dir, PMBOOK_HOME: path.join(f.dir, '.pmbook'),
      APPDATA: path.join(f.dir, 'appdata'), XDG_CONFIG_HOME: path.join(f.dir, 'config'),
      NODE_OPTIONS: `--require=${preload}`, NODE_NO_WARNINGS: '1' };
    delete env.PMBOOK_DATA; delete env.PMBOOK_DB;
    const result = spawnSync(process.execPath, [cli, 'notes', 'create', '--title', '回滚笔记', '--data', f.file, '--json'], { env, encoding: 'utf8' });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /全文索引写入失败/);
    const after = readWorkspaceFromDb(f.db);
    assert.equal(after.revision, before.revision);
    assert.ok(!after.notes.some((n) => n.title === '回滚笔记'));
    assert.equal(searchWorkspaceFts(f.db, '回滚笔记').length, 0);
    assert.ok(searchWorkspaceFts(f.db, '旧笔记').some((n) => n.entityId === 'NOTE-1'));
  } finally { f.close(); }
});

test('CLI accepts only requirement and task types on create and update', () => {
  const f = fixture();
  try {
    writeWorkspaceToDb(f.db, ws());
    const before = readWorkspaceFromDb(f.db);
    for (const type of ['专项', '问题', '风险', '行动项']) {
      const create = f.run('items', 'create', '--title', `拒绝${type}`, '--type', type);
      assert.notEqual(create.status, 0);
      assert.match(create.stderr, /需求.*任务/);
      const update = f.run('items', 'update', '--id', 'WI-1', '--type', type);
      assert.notEqual(update.status, 0);
      assert.match(update.stderr, /需求.*任务/);
    }
    const unchanged = readWorkspaceFromDb(f.db);
    assert.equal(unchanged.revision, before.revision);
    assert.equal(unchanged.workItems.length, before.workItems.length);
    assert.equal(unchanged.workItems.find((x) => x.id === 'WI-1').type, '需求');
    const task = f.run('items', 'create', '--title', '有风险的任务', '--type', '任务', '--risk', 'true');
    assert.equal(task.status, 0, task.stderr);
    assert.equal(JSON.parse(task.stdout).item.riskFlag, true);
    const requirement = f.run('items', 'create', '--title', '新需求', '--type', '需求');
    assert.equal(requirement.status, 0, requirement.stderr);
    assert.equal(JSON.parse(requirement.stdout).item.type, '需求');
    const help = spawnSync(process.execPath, [cli, 'help'], { encoding: 'utf8' });
    assert.equal(help.status, 0, help.stderr);
    assert.match(help.stdout, /--type 需求\|任务\]/);
    assert.doesNotMatch(help.stdout, /--type 需求\|任务\|专项/);
  } finally { f.close(); }
});

test('CLI search project filters include related projects and contract clauses', () => {
  const f = fixture();
  try {
    const data = ws();
    data.projects.push({ id: 'P-2', name: '项目乙', members: [] });
    data.workItems[0].relatedProjectIds = ['P-2'];
    data.meetings = [{ id: 'MTG-2', projectId: 'P-1', relatedProjectIds: ['P-2'], title: '关联会议', candidates: [] }];
    data.contracts[0].clauses = [{ id: 'CLAUSE-1', no: '1', title: '违约责任专用关键字' }];
    writeWorkspaceToDb(f.db, data);
    for (const [query, group, id] of [['父需求', 'workItems', 'WI-1'], ['关联会议', 'meetings', 'MTG-2']]) {
      const result = f.run('search', query, '--project', 'P-2');
      assert.equal(result.status, 0, result.stderr);
      assert.ok(JSON.parse(result.stdout).results[group].some((entry) => entry.id === id));
    }
    const clause = f.run('search', '违约责任专用关键字', '--project', 'P-1');
    assert.equal(clause.status, 0, clause.stderr);
    assert.ok(JSON.parse(clause.stdout).results.contracts.some((entry) => entry.id === 'CT-1'));
    const wrongProject = f.run('search', '违约责任专用关键字', '--project', 'P-2');
    assert.equal(wrongProject.status, 0, wrongProject.stderr);
    assert.equal(JSON.parse(wrongProject.stdout).results.contracts.length, 0);
  } finally { f.close(); }
});
