'use strict';
const {test}=require('node:test');const assert=require('node:assert/strict');const fs=require('node:fs');const os=require('node:os');const path=require('node:path');
const {openDatabase,readWorkspaceFromDb,writeWorkspaceToDb,saveWorkspaceSafe}=require('../build/dist-electron/db.js');

test('real quick-capture failure retry persists one task and its token through SQLite reload',async()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'pmbook-capture-sqlite-'));const file=path.join(dir,'test.db');const db=openDatabase(file);
 const {Window}=await import('happy-dom');const browser=new Window({url:'http://localhost/'});
 const globals=['window','document','Document','Node','Element','HTMLElement','ShadowRoot','SVGElement','Event','localStorage','getComputedStyle'];
 const previous=new Map(globals.map(key=>[key,Object.getOwnPropertyDescriptor(globalThis,key)]));
 for(const key of globals)Object.defineProperty(globalThis,key,{configurable:true,writable:true,value:key==='window'?browser:key==='getComputedStyle'?browser.getComputedStyle.bind(browser):browser[key]});
 let server,app,store;let fail=true;
 browser.desktop={loadWorkspace:async()=>({data:readWorkspaceFromDb(db),storagePath:file,sampleMode:false,backups:[]}),saveWorkspace:async(data,options)=>fail?{ok:false,error:'模拟失败'}:{ok:true,...saveWorkspaceSafe(db,data,options)},onExternalWorkspaceChange:()=>()=>{}};
 try{
  const {parse,compileScript,compileTemplate}=require('vue/compiler-sfc');const ts=require('typescript');const vue=await import('vue');const {createPinia,setActivePinia}=await import('pinia');const {createServer}=await import('vite');
  server=await createServer({configFile:path.resolve('vite.config.ts'),cacheDir:path.join(dir,'vite'),server:{middlewareMode:true,hmr:false,ws:false},appType:'custom',logLevel:'silent'});
  async function load(filePath){const descriptor=parse(fs.readFileSync(path.resolve(`.${filePath}`),'utf8')).descriptor;const bindings=compileScript(descriptor,{id:filePath}).bindings;const compiled=compileTemplate({source:descriptor.template.content,filename:filePath,id:filePath,compilerOptions:{mode:'function',bindingMetadata:bindings}});assert.deepEqual(compiled.errors,[]);const component=(await server.ssrLoadModule(filePath)).default;component.render=new Function('Vue',ts.transpileModule(compiled.code,{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText)(vue);return component;}
  await load('/src/components/MentionEditor.vue');const component=await load('/src/components/QuickCaptureModal.vue');
  const {usePmBookStore}=await server.ssrLoadModule('/src/stores/pmbook.ts');const {createSeedWorkspace}=await server.ssrLoadModule('/src/data/seed.ts');
  const initial=createSeedWorkspace();initial.workspaceUid='ws-quick-capture';writeWorkspaceToDb(db,initial);
  const pinia=createPinia();setActivePinia(pinia);store=usePmBookStore();assert.equal(await store.hydrate(),true);
  const target=browser.document.createElement('div');browser.document.body.append(target);app=vue.createApp(component);app.use(pinia);app.provide(vue.ssrContextKey,{modules:new Set()});app.mount(target);
  const waitUntil=async(fn,message)=>{for(let n=0;n<200&&!fn();n++)await new Promise(resolve=>setTimeout(resolve,10));assert.ok(fn(),`${message}: ${store.saveError??''}`);};
  store.quickCaptureOpen=true;await vue.nextTick();await vue.nextTick();
  const mode=target.querySelector('[aria-label="选择录入类型"]');mode.value='任务';mode.dispatchEvent(new browser.Event('change',{bubbles:true}));await vue.nextTick();
  const textarea=target.querySelector('textarea');textarea.value='真实速记任务\n初始说明';textarea.dispatchEvent(new browser.Event('input',{bubbles:true}));await vue.nextTick();
  const submit=()=>[...target.querySelectorAll('button')].find(button=>button.textContent.trim()==='创建任务').click();
  submit();await waitUntil(()=>Boolean(store.saveError),'first write failure');assert.equal(store.workItems.filter(item=>item.title==='真实速记任务').length,1);
  textarea.value='真实速记任务\n重试说明';textarea.dispatchEvent(new browser.Event('input',{bubbles:true}));await vue.nextTick();fail=false;submit();
  await waitUntil(()=>!store.quickCaptureOpen,'retry completion');
  const persisted=readWorkspaceFromDb(db).workItems.filter(item=>item.title==='真实速记任务');assert.equal(persisted.length,1);assert.equal(persisted[0].summary,'重试说明');assert.ok(persisted[0].__quickCaptureToken);
  assert.equal(db.prepare('SELECT quick_capture_token FROM work_items WHERE id=?').get(persisted[0].id).quick_capture_token,persisted[0].__quickCaptureToken);
 }finally{app?.unmount();if(store)await store.flushPendingPersistence();await server?.close();await browser.happyDOM.close();db.close();for(const [key,descriptor] of previous){if(descriptor)Object.defineProperty(globalThis,key,descriptor);else delete globalThis[key];}fs.rmSync(dir,{recursive:true,force:true,maxRetries:5,retryDelay:50});}
});
