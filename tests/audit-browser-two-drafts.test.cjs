'use strict';
const { test }=require('node:test');const assert=require('node:assert/strict');const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
test('two browser tabs retain independently edited fields of the same item',{timeout:60000},async()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'pmbook-two-drafts-'));const {Window}=await import('happy-dom');const browser=new Window({url:'http://localhost/'});
 const names=['window','document','Document','ShadowRoot','Node','Element','HTMLElement','SVGElement','Event','localStorage','getComputedStyle'];const previous=new Map(names.map((n)=>[n,Object.getOwnPropertyDescriptor(globalThis,n)]));
 for(const name of names)Object.defineProperty(globalThis,name,{configurable:true,writable:true,value:name==='window'?browser:name==='getComputedStyle'?browser.getComputedStyle.bind(browser):browser[name]});
 let server,storeA,storeB,appA,appB;
 try{
  const {parse,compileScript,compileTemplate}=require('vue/compiler-sfc'),ts=require('typescript');const vue=await import('vue');const {createPinia}=await import('pinia');const {createServer}=await import('vite');
  server=await createServer({configFile:path.resolve('vite.config.ts'),cacheDir:path.join(dir,'vite'),server:{middlewareMode:true,hmr:false,ws:false,watch:null},appType:'custom',logLevel:'silent'});
  async function load(file){const descriptor=parse(fs.readFileSync(path.resolve(`.${file}`),'utf8')).descriptor;const bindings=compileScript(descriptor,{id:file}).bindings;const compiled=compileTemplate({source:descriptor.template.content,filename:file,id:file,compilerOptions:{mode:'function',bindingMetadata:bindings}});assert.deepEqual(compiled.errors,[]);const component=(await server.ssrLoadModule(file)).default;component.render=new Function('Vue',ts.transpileModule(compiled.code,{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText)(vue);return component;}
  for(const file of ['/src/components/MentionEditor.vue','/src/components/MentionText.vue','/src/components/RecurringOccurrenceInput.vue','/src/features/inspector/RecurringItemEditor.vue'])await load(file);
  const inspector=await load('/src/components/InspectorPanel.vue');const {usePmBookStore}=await server.ssrLoadModule('/src/stores/pmbook.ts');const {createSeedWorkspace}=await server.ssrLoadModule('/src/data/seed.ts');
  const data=createSeedWorkspace();data.workspaceUid='browser-shared';data.workItems=[{...data.workItems[0],id:'WI-001',title:'原始标题',summary:'原始摘要',participantIds:[],mentionParticipantsMigrated:true}];
  data.worklogs=[];data.files=[];data.meetings=[];data.contracts=[];data.risks=[];data.milestones=[];data.signals=[];data.mentionTodos=[];data.reportSnapshots=[];
  browser.localStorage.setItem('pmbook_prod_v2_workspace',JSON.stringify(data));
  const pa=createPinia(),pb=createPinia();storeA=usePmBookStore(pa);storeB=usePmBookStore(pb);assert.equal(await storeA.hydrate(),true);assert.equal(await storeB.hydrate(),true);storeA.openInspector('item','WI-001');storeB.openInspector('item','WI-001');
  function mount(pinia){const target=browser.document.createElement('div');browser.document.body.append(target);const app=vue.createApp(inspector);app.use(pinia);app.provide(vue.ssrContextKey,{modules:new Set()});app.mount(target);return {app,target}}
  let a=mount(pa),b=mount(pb);appA=a.app;appB=b.app;await vue.nextTick();
  const title=a.target.querySelector('[aria-label="事项标题"]');title.value='甲标签未提交标题';title.dispatchEvent(new browser.Event('input',{bubbles:true}));await vue.nextTick();
  const summary=b.target.querySelector('[aria-label="事项摘要"]');summary.value='乙标签未提交摘要';summary.dispatchEvent(new browser.Event('input',{bubbles:true}));await vue.nextTick();
  appA.unmount();a=mount(pa);appA=a.app;await vue.nextTick();
  assert.equal(a.target.querySelector('[aria-label="事项标题"]').value,'甲标签未提交标题','tab B must not replace tab A’s unsaved title');
  appB.unmount();b=mount(pb);appB=b.app;await vue.nextTick();
  assert.equal(b.target.querySelector('[aria-label="事项摘要"]').value,'乙标签未提交摘要');
 }finally{appA?.unmount();appB?.unmount();storeA?.$dispose();storeB?.$dispose();await server?.close();await browser.happyDOM.close();for(const[name,desc]of previous){if(desc)Object.defineProperty(globalThis,name,desc);else delete globalThis[name]}fs.rmSync(dir,{recursive:true,force:true,maxRetries:5,retryDelay:50})}
});
