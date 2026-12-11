'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { openDatabase, readWorkspaceFromDb, writeWorkspaceToDb, saveWorkspaceSafe, deleteNoteAtomic } = require('../build/dist-electron/db.js');

for (const errorStyle of ['returned', 'thrown']) {
  for (const switchKind of ['mode', 'uid']) {
    test(`late ${errorStyle} direct IPC failure cannot poison a new workspace (${switchKind})`, { timeout: 30000 }, async () => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pmbook-stale-save-'));
      const { Window } = await import('happy-dom'); const browser = new Window({ url: 'http://localhost/' });
      const keys = ['window','document','Document','ShadowRoot','Node','Element','HTMLElement','SVGElement','Event','localStorage','getComputedStyle'];
      const previous = new Map(keys.map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
      for (const key of keys) Object.defineProperty(globalThis,key,{configurable:true,writable:true,value:key==='window'?browser:key==='getComputedStyle'?browser.getComputedStyle.bind(browser):browser[key]});
      let db, other, server, store, release;
      try {
        const { createServer } = await import('vite');
        server = await createServer({ configFile:path.resolve('vite.config.ts'),cacheDir:path.join(dir,'vite'),server:{middlewareMode:true,hmr:false,ws:false,watch:null},appType:'custom',logLevel:'silent' });
        const { createSeedWorkspace } = await server.ssrLoadModule('/src/data/seed.ts');
        const { createPinia, setActivePinia } = await import('pinia');
        const { usePmBookStore } = await server.ssrLoadModule('/src/stores/pmbook.ts');
        const first = createSeedWorkspace(); first.workspaceUid='first-workspace';
        const second = createSeedWorkspace(); second.workspaceUid='second-workspace';
        second.meetings.find((entry)=>entry.id==='MTG-001').title='新工作区会议';
        db=openDatabase(path.join(dir,'first.db')); other=openDatabase(path.join(dir,'second.db'));
        writeWorkspaceToDb(db,first);writeWorkspaceToDb(other,second);
        let useOther=false, notify, fallbackCalls=0, allowSave=false;
        const started=new Promise((resolve)=>{notify=resolve});const gate=new Promise((resolve)=>{release=resolve});
        browser.desktop={
          loadWorkspace:async(options)=>({data:readWorkspaceFromDb(options?.sampleMode||useOther?other:db),storagePath:'isolated',backups:[]}),
          deleteNoteRecord:async()=>{notify();await gate;if(errorStyle==='thrown')throw new Error('旧工作区迟到错误');return {ok:false,error:'旧工作区迟到错误'}},
          saveWorkspace:async(data,opts)=>{fallbackCalls++;if(!allowSave)return {ok:false,error:'不能向新工作区回退旧请求'};return {ok:true,...saveWorkspaceSafe(db,data,opts)}},
        };
        setActivePinia(createPinia());store=usePmBookStore();assert.equal(await store.hydrate(false),true);
        store.deleteNote('NOTE-002');
        const saving=store.flushPendingPersistence();await started;
        // Model a replacement/switch already committed by the owner of the transition.
        // Normal UI transitions first wait for the pending save and do not take this shortcut.
        store.workspaceTransitionLabel='测试工作区切换';
        if(switchKind==='uid')useOther=true;
        assert.equal(await store.hydrate(switchKind==='mode'),true);
        store.workspaceTransitionLabel=null;release();
        assert.equal(await saving,false,'失败回执不能声称保存成功');
        assert.equal(fallbackCalls,0,'旧工作区直接请求不能在新工作区回退整库写入');
        assert.ok(store.toasts.some((entry)=>entry.level==='error'&&entry.message.includes('的记录未能保存')),'必须提示原工作区有失败操作');
        assert.equal(store.saveError,'');assert.deepEqual(store.protectedSaveConflicts,[]);
        assert.equal(store.meetings.find((entry)=>entry.id==='MTG-001').title,'新工作区会议');
        assert.equal(readWorkspaceFromDb(other).meetings.find((entry)=>entry.id==='MTG-001').title,'新工作区会议');
        const old=readWorkspaceFromDb(db);
        deleteNoteAtomic(db,{id:'NOTE-002',expectedWorkspaceUid:old.workspaceUid,expectedRevision:old.revision});
        useOther=false;store.workspaceTransitionLabel='测试返回原工作区';
        assert.equal(await store.hydrate(false),true);store.workspaceTransitionLabel=null;
        allowSave=true;store.createNote({title:'返回后新增的笔记'});
        assert.equal(await store.flushPendingPersistence(),true);
        assert.ok(!readWorkspaceFromDb(db).notifications.some((entry)=>entry.message==='已删除该条自由笔记'),'旧失败请求不能在之后误报成功');
      } finally {
        release?.();store?.$dispose();await server?.close();db?.close();other?.close();await browser.happyDOM.close();
        for(const [key,desc] of previous){if(desc)Object.defineProperty(globalThis,key,desc);else delete globalThis[key];}
        fs.rmSync(dir,{recursive:true,force:true,maxRetries:5,retryDelay:20});
      }
    });
  }
}
