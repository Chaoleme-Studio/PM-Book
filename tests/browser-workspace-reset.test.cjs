'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

test('browser workspaces remain writable after reset, without touching the other workspace', { timeout: 60000 }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pmbook-browser-reset-'));
  const { Window } = await import('happy-dom');
  const browser = new Window({ url: 'http://localhost/' });
  const names = ['window','document','Node','Element','HTMLElement','SVGElement','Event','localStorage','getComputedStyle'];
  const before = new Map(names.map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)]));
  for (const name of names) Object.defineProperty(globalThis, name, { configurable:true, writable:true,
    value:name === 'window' ? browser : name === 'getComputedStyle' ? browser.getComputedStyle.bind(browser) : browser[name] });
  let server, store;
  try {
    const { createServer } = await import('vite');
    const { createPinia, setActivePinia } = await import('pinia');
    server = await createServer({configFile:path.resolve('vite.config.ts'),cacheDir:path.join(dir,'vite'),
      server:{middlewareMode:true,hmr:false,ws:false,watch:null},appType:'custom',logLevel:'silent'});
    const { createSeedWorkspace } = await server.ssrLoadModule('/src/data/seed.ts');
    const { usePmBookStore } = await server.ssrLoadModule('/src/stores/pmbook.ts');
    const prod=createSeedWorkspace();prod.workspaceUid='prod-old';
    const sample=structuredClone(prod);sample.workspaceUid='sample-old';
    const prodKey='pmbook_preview_workspace',sampleKey='pmbook_preview_sample_workspace';
    browser.localStorage.setItem(prodKey,JSON.stringify(prod));browser.localStorage.setItem(sampleKey,JSON.stringify(sample));
    setActivePinia(createPinia());store=usePmBookStore();assert.equal(await store.hydrate(),true);
    await store.clearToEmptyWorkspace();
    assert.ok(store.createWorkItem({title:'清空正式库后的新事项',type:'任务',openInInspector:false}));
    assert.equal(await store.flushPendingPersistence(),true);
    let storedProd=JSON.parse(browser.localStorage.getItem(prodKey));
    assert.ok(storedProd.workItems.some((item)=>item.title==='清空正式库后的新事项'));
    assert.equal(JSON.parse(browser.localStorage.getItem(sampleKey)).workspaceUid,'sample-old');
    await store.enterSampleWorkspace();assert.equal(store.isSampleMode,true);
    await store.clearToEmptyWorkspace();
    assert.ok(store.createWorkItem({title:'清空示例库后的新事项',type:'任务',openInInspector:false}));
    assert.equal(await store.flushPendingPersistence(),true);
    const storedSample=JSON.parse(browser.localStorage.getItem(sampleKey));
    assert.ok(storedSample.workItems.some((item)=>item.title==='清空示例库后的新事项'));
    storedProd=JSON.parse(browser.localStorage.getItem(prodKey));
    assert.ok(storedProd.workItems.some((item)=>item.title==='清空正式库后的新事项'));
    assert.ok(!storedProd.workItems.some((item)=>item.title==='清空示例库后的新事项'));
  } finally {
    store?.$dispose();await server?.close();await browser.happyDOM.close();
    for(const [name,descriptor] of before){if(descriptor)Object.defineProperty(globalThis,name,descriptor);else delete globalThis[name]}
    fs.rmSync(dir,{recursive:true,force:true,maxRetries:5,retryDelay:50});
  }
});
