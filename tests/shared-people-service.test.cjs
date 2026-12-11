'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const emptyHistory = () => ({ worklogs: [], workItems: [], projects: [], meetings: [], milestones: [], risks: [], contracts: [], signals: [], mentionTodos: [] });

test('person domain applies editor rules and visibility consistently', async () => {
  const { createPersonRecord, updatePersonRecord, selectPeople, setPersonArchived } = await import('../packages/core/src/people.ts');
  const person = createPersonRecord({ name: '  林嘉  ', title: ' ', dept: ' 设计部 ', capacityHours: 32,
    phone: ' 123 ', email: ' a@b.c ', tags: ['设计'] }, 'U-1');
  assert.deepEqual(person, { id: 'U-1', name: '林嘉', short: '林', title: '项目成员', dept: '设计部',
    capacityHours: 32, external: false, phone: '123', email: 'a@b.c', tags: ['设计'] });
  const original = person;
  updatePersonRecord(person, { name: ' 新名 ', external: true, phone: ' ', capacityHours: 10 });
  assert.equal(person, original);
  assert.equal(person.name, '新名'); assert.equal(person.short, '新'); assert.equal(person.phone, ''); assert.equal(person.capacityHours, 0);
  updatePersonRecord(person, { external: false, capacityHours: -5 });
  assert.equal(person.capacityHours, 0);
  assert.equal(setPersonArchived(person, true, '2026-12-10'), true);
  assert.equal(person.archivedAt, '2026-12-10');
  assert.equal(setPersonArchived(person, false, ''), true); assert.equal(person.archivedAt, undefined);
  const me = { ...person, id: 'U-ME' };
  assert.equal(setPersonArchived(me, true, '2026-12-10'), false);
  const external = { ...person, id: 'U-2', external: true };
  const archived = { ...person, id: 'U-3', archived: true };
  const temporary = { ...person, id: 'U-4', temporary: true };
  const archivedTemporary = { ...person, id: 'U-5', archived: true, temporary: true, external: true };
  const list = [person, external, archived, temporary, archivedTemporary];
  assert.deepEqual(selectPeople(list).map((p) => p.id), ['U-1']);
  assert.deepEqual(selectPeople(list, { includeExternal: true }).map((p) => p.id), ['U-1', 'U-2']);
  assert.deepEqual(selectPeople(list, { status: 'all', includeExternal: true }).map((p) => p.id), ['U-1', 'U-2', 'U-3']);
  assert.deepEqual(selectPeople(list, { status: 'archived', includeExternal: true, includeTemporary: true }).map((p) => p.id), ['U-3', 'U-5']);
});

test('deletion decision protects self and recognizes every existing history relation', async () => {
  const { personRemoval } = await import('../packages/core/src/people.ts');
  assert.equal(personRemoval('U-ME', emptyHistory()), 'protected');
  assert.equal(personRemoval('U-X', emptyHistory()), 'delete');
  const variants = [
    { worklogs: [{personId:'U-X'}] }, { worklogs: [{personId:'U-Y',recorderId:'U-X'}] },
    { workItems:[{ownerId:'U-X',actions:[]}] }, {workItems:[{ownerId:'U-Y',participantIds:['U-X'],actions:[]}]},
    { workItems:[{ownerId:'U-Y',assignments:[{personId:'U-X'}],actions:[]}] }, {workItems:[{ownerId:'U-Y',actions:[{ownerId:'U-X'}]}]},
    { projects:[{members:[{personId:'U-X'}]}] }, { meetings:[{attendees:['U-X'],candidates:[]}] },
    { meetings:[{attendees:[],candidates:[{ownerId:'U-X'}]}] }, { milestones:[{ownerId:'U-X'}] },
    { risks:[{ownerId:'U-X'}] }, { contracts:[{teams:[{leadId:'U-X',memberIds:[]}]}] },
    { contracts:[{teams:[{leadId:'U-Y',memberIds:['U-X']}]}] },
    { signals:[{mentions:['U-X']}] }, { mentionTodos:[{personId:'U-X'}] },
  ];
  for (const variant of variants) assert.equal(personRemoval('U-X', { ...emptyHistory(), ...variant }), 'archive', JSON.stringify(variant));
  assert.equal(personRemoval('U-X', { ...emptyHistory(), workItems:[{ownerId:'U-Y'}], projects:[{}], meetings:[{}] }), 'delete');
});

test('Pinia and CLI share visibility while concurrent edits and the save queue remain safe', async () => {
  const { openDatabase, readWorkspaceFromDb, saveWorkspaceSafe, writeWorkspaceToDb } = require('../build/dist-electron/db.js');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pmbook-people-service-'));
  const dbPath = path.join(dir, 'workspace.db'); const db = openDatabase(dbPath);
  const { Window } = await import('happy-dom');
  const browser = new Window({ url: 'http://localhost/' });
  const globals = ['window', 'document', 'Document', 'ShadowRoot', 'Node', 'Element', 'HTMLElement', 'SVGElement', 'Event', 'localStorage', 'getComputedStyle'];
  const previous = new Map(globals.map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const key of globals) Object.defineProperty(globalThis, key, { configurable: true, writable: true, value: key === 'window' ? browser : browser[key] });
  browser.desktop = {
    loadWorkspace: async () => ({ data: readWorkspaceFromDb(db), storagePath: dbPath, sampleMode: false, backups: [] }),
    saveWorkspace: async (data, options) => ({ ok: true, ...saveWorkspaceSafe(db, data, options) }),
    onExternalWorkspaceChange: () => () => {},
  };
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('PMBOOK_')));
  Object.assign(env, { HOME: dir, USERPROFILE: dir, APPDATA: path.join(dir, 'appdata'), LOCALAPPDATA:path.join(dir,'local'),
    XDG_CONFIG_HOME: path.join(dir, 'config'), XDG_DATA_HOME: path.join(dir, 'data'), XDG_CACHE_HOME: path.join(dir, 'cache'), TMPDIR: dir });
  const runCli = (...args) => {
    const result = spawnSync(process.execPath, [path.resolve('scripts/pmbook-cli.mjs'), ...args, '--data', dbPath, '--json'], { env, encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr); return JSON.parse(result.stdout);
  };
  let server; let store;
  try {
    writeWorkspaceToDb(db, { workspaceUid:'ws-people-test', projects:[], people:[{id:'U-ME',name:'我',short:'我',title:'',dept:'',capacityHours:40,tags:[]}],
      workItems:[],signals:[],meetings:[],files:[],contracts:[],worklogs:[],reportSnapshots:[],notifications:[],notes:[],milestones:[],risks:[],mentionTodos:[],theme:'light',tabs:[],activeTabId:'T-1' });
    const { createServer } = await import('vite'); const { createPinia, setActivePinia } = await import('pinia');
    server = await createServer({configFile:path.resolve('vite.config.ts'),cacheDir:path.join(dir,'vite'),server:{middlewareMode:true},appType:'custom',logLevel:'silent'});
    const { usePmBookStore } = await server.ssrLoadModule('/src/stores/pmbook.ts');
    setActivePinia(createPinia()); store = usePmBookStore(); assert.equal(await store.hydrate(), true);
    const team = store.createPerson({name:' 林嘉 ',dept:' 产品组 '});
    const external = store.createPerson({name:'客户',external:true});
    const temporary = store.createPerson({name:'临时人员',temporary:true});
    const observed = store.getPerson(team.id); store.updatePerson(team.id,{name:' 林嘉更新 ',phone:' 123 '});
    assert.equal(store.getPerson(team.id), observed); assert.equal(observed.name,'林嘉更新');
    assert.ok(store.activePeople.some((p)=>p.id===external.id)); assert.ok(!store.internalActivePeople.some((p)=>p.id===external.id));
    assert.ok(!store.activePeople.some((p)=>p.id===temporary.id));
    assert.equal(await store.flushPendingPersistence(),true);
    assert.ok(runCli('people','list').some((p)=>p.id===team.id));
    assert.ok(!runCli('people','list').some((p)=>p.id===external.id));
    assert.ok(runCli('people','list','--all').some((p)=>p.id===external.id));
    assert.ok(!runCli('people','list','--all').some((p)=>p.id===temporary.id));
    store.archivePerson(team.id); assert.ok(!store.internalActivePeople.some((p)=>p.id===team.id));
    store.restorePerson(team.id); assert.ok(store.internalActivePeople.some((p)=>p.id===team.id));
    store.deletePerson(external.id); assert.ok(!store.people.some((p)=>p.id===external.id));
    store.deletePerson('U-ME'); assert.ok(store.people.some((p)=>p.id==='U-ME'));
    assert.equal(await store.flushPendingPersistence(),true);
    store.updatePerson(team.id,{dept:'并发本地'});
    const other = runCli('people','create','--name','并发外部').person;
    assert.equal(await store.flushPendingPersistence(),true);
    const disk = readWorkspaceFromDb(db);
    assert.equal(disk.people.find((p)=>p.id===team.id).dept,'并发本地');
    assert.ok(disk.people.some((p)=>p.id===other.id&&p.name==='并发外部'));
  } finally {
    if (store) await store.flushPendingPersistence();
    if (server) await server.close(); await browser.happyDOM.close();
    for (const [key, descriptor] of previous) { if (descriptor) Object.defineProperty(globalThis,key,descriptor); else delete globalThis[key]; }
    db.close(); fs.rmSync(dir,{recursive:true,force:true});
  }
});
