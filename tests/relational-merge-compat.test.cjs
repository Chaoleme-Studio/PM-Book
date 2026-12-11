'use strict';
const { test }=require('node:test');const assert=require('node:assert/strict');const fs=require('node:fs');const os=require('node:os');const path=require('node:path');const {spawnSync}=require('node:child_process');
const {mergeWorkspacesThreeWay,readWorkspaceFromDb,openDatabase,saveWorkspaceSafe,writeWorkspaceToDb}=require('../build/dist-electron/db.js');

function empty(){return {projects:[],people:[],workItems:[],worklogs:[]};}
function merge(base,next,curr){const conflicts=[];const result=mergeWorkspacesThreeWay(base,next,curr,undefined,conflicts);return {result,conflicts};}

test('relational normalization and object key order cannot resurrect deleted records',()=>{
 const base={projects:[{id:'P-1',name:'项目'}],people:[{id:'U-1',name:'甲'}],workItems:[{id:'WI-1',projectId:'P-1',title:'事项',activities:[{id:'ACT-1',date:'2026-12-01',actor:'A',kind:'progress',text:'before'}]}],worklogs:[{id:'WL-1',note:'工时'}]};
 const curr={projects:[{name:'项目',id:'P-1',budgetDays:null,members:[]}],people:[{name:'甲',id:'U-1',tags:[]}],workItems:[{title:'事项',projectId:'P-1',id:'WI-1',parentId:null,contractRef:null,relatedProjectIds:[],participantIds:[],assignments:[],linkedItemIds:[],sources:[],actions:[],activities:[{id:'ACT-1',text:'before',kind:'progress',actor:'A',date:'2026-12-01',mentions:[],attachmentFileIds:[]}],fileIds:[],recurringCompletions:[]}],worklogs:[{note:'工时',id:'WL-1',hours:null}]};
 const {result,conflicts}=merge(base,empty(),curr);for(const key of Object.keys(base))assert.deepEqual(result[key],[],key);assert.deepEqual(conflicts,[]);
 const reversed=merge(base,curr,empty());for(const key of Object.keys(base))assert.deepEqual(reversed.result[key],[],key);
});

test('real concurrent changes remain distinct from targeted normalization',()=>{
 const cases=[
  ['projects',{id:'P-1',name:'旧'},{id:'P-1',name:'新',members:[],budgetDays:null}],
  ['people',{id:'U-1',name:'旧'},{id:'U-1',name:'旧',tags:['新增']}],
  ['workItems',{id:'WI-1',title:'旧',projectId:''},{id:'WI-1',title:'新',projectId:'',parentId:null,contractRef:null}],
  ['workItems',{id:'WI-1',title:'旧',projectId:''},{id:'WI-1',title:'旧',projectId:'',dueDate:null}],
  ['worklogs',{id:'WL-1',hours:null},{id:'WL-1',hours:0}],
  ['worklogs',{id:'WL-1',hours:1},{id:'WL-1',hours:1,attributionMode:null}],
 ];
 for(const [key,b,c] of cases){const base={...empty(),[key]:[b]},curr={...empty(),[key]:[c]};assert.equal(merge(base,empty(),curr).result[key].length,1,`${key} true change must survive`);}
});

test('desktop activity deletion ignores only empty normalization, while concurrent real details survive',()=>{
 const activity={id:'ACT-1',date:'2026-12-01',actor:'A',kind:'progress',text:'before'};
 const base={...empty(),workItems:[{id:'WI-1',activities:[activity]}]};
 const deleted={...empty(),workItems:[{id:'WI-1',activities:[]}]};
 const normalized={...empty(),workItems:[{id:'WI-1',activities:[{...activity,mentions:[],attachmentFileIds:[]}]}]};
 assert.deepEqual(merge(base,deleted,normalized).result.workItems[0].activities,[]);
 const mentioned={...empty(),workItems:[{id:'WI-1',activities:[{...activity,mentions:['U-1'],attachmentFileIds:[]}]}]};
 assert.deepEqual(merge(base,deleted,mentioned).result.workItems[0].activities[0].mentions,['U-1']);
 const desktop={...empty(),workItems:[{id:'WI-1',activities:[{...activity,mentions:['U-1']}]}]};
 const cli={...empty(),workItems:[{id:'WI-1',activities:[{...activity,attachmentFileIds:['F-1']}]}]};
 const result=merge(base,desktop,cli).result.workItems[0].activities[0];assert.deepEqual(result.mentions,['U-1']);assert.deepEqual(result.attachmentFileIds,['F-1']);
});

test('relational snapshot merges on CLI write and does not undo unsaved desktop activity deletion',()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'pmbook-relational-merge-'));const file=path.join(dir,'db.sqlite');let db;
 try{
  const item={id:'WI-1',projectId:'',type:'任务',title:'事项',status:'未开始',activities:[{id:'ACT-1',date:'2026-12-01',actor:'A',kind:'progress',text:'before'}]};
  db=openDatabase(file);writeWorkspaceToDb(db,{workspaceUid:'ws-old',...empty(),workItems:[item],signals:[],meetings:[],files:[],contracts:[],reportSnapshots:[],notifications:[],notes:[],milestones:[],risks:[]});
  const base=readWorkspaceFromDb(db);const desktop=structuredClone(base);desktop.workItems[0].activities=[];db.close();db=null;
  const env={...process.env,HOME:dir,USERPROFILE:dir,APPDATA:path.join(dir,'appdata'),XDG_CONFIG_HOME:path.join(dir,'config'),XDG_DATA_HOME:path.join(dir,'data'),TMPDIR:dir,PMBOOK_HOME:'',PMBOOK_DATA:'',PMBOOK_DB:''};
  const cli=spawnSync(process.execPath,[path.resolve('scripts/pmbook-cli.mjs'),'projects','create','--name','CLI 创建项目','--data',file,'--json'],{cwd:process.cwd(),env,encoding:'utf8',timeout:30000});assert.equal(cli.status,0,cli.stderr);
  db=openDatabase(file);const result=saveWorkspaceSafe(db,desktop,{baseRevision:base.revision,baseSnapshot:base,expectedWorkspaceUid:base.workspaceUid});assert.equal(result.merged,true);
  const after=readWorkspaceFromDb(db);assert.deepEqual(after.workItems[0].activities,[]);assert.ok(after.projects.some(p=>p.name==='CLI 创建项目'));
 }finally{db?.close();fs.rmSync(dir,{recursive:true,force:true});}
});

test('reordered relationship fields do not resurrect desktop-deleted children while another child changes',()=>{
 const examples=[
  ['projects','members',{personId:'U-A',role:'dev',since:'2026'},{personId:'U-B',role:'dev',since:'2026'},{personId:'U-B',role:'lead',since:'2026'}],
  ['workItems','assignments',{id:'A',personId:'U-A',task:'a'},{id:'B',personId:'U-B',task:'b'},{id:'B',personId:'U-B',task:'changed'}],
  ['workItems','sources',{id:'SRC-A',type:'meeting',refId:'A',label:'a'},{id:'SRC-B',type:'meeting',refId:'B',label:'b'},{id:'SRC-B',type:'meeting',refId:'B',label:'changed'}],
  ['workItems','actions',{id:'A',title:'a',done:false},{id:'B',title:'b',done:false},{id:'B',title:'b',done:true}],
  ['workItems','recurringCompletions',{id:'A',occurrenceDate:'2026-12-04',note:'a'},{id:'B',occurrenceDate:'2026-12-11',note:'b'},{id:'B',occurrenceDate:'2026-12-11',note:'changed'}],
 ];
 const reorder=(v)=>Object.fromEntries(Object.entries(v).reverse());
 for(const [collection,field,a,b,changedB] of examples){
  const base={...empty(),[collection]:[{id:'X',[field]:[a,b]}]};
  const next={...empty(),[collection]:[{id:'X',[field]:[b]}]};
  const curr={...empty(),[collection]:[{id:'X',[field]:[reorder(a),reorder(changedB)]}]};
  const result=merge(base,next,curr).result[collection][0][field];
  assert.deepEqual(result,[reorder(changedB)],`${collection}.${field}`);
 }
});

test('relational project concurrent child modification never revives a deleted member',()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'pmbook-project-merge-'));const file=path.join(dir,'db.sqlite');let db;
 try{
  const project={id:'P-1',name:'项目',members:[{since:'2026',role:'dev',personId:'U-A'},{since:'2026',role:'dev',personId:'U-B'}]};
  db=openDatabase(file);writeWorkspaceToDb(db,{workspaceUid:'ws-old',...empty(),projects:[project],signals:[],meetings:[],files:[],contracts:[],reportSnapshots:[],notifications:[],notes:[],milestones:[],risks:[]});
  const base=readWorkspaceFromDb(db);const desktop=structuredClone(base);desktop.projects[0].members=desktop.projects[0].members.filter(x=>x.personId!=='U-A');db.close();db=null;
  const env={...process.env,HOME:dir,USERPROFILE:dir,APPDATA:path.join(dir,'appdata'),XDG_CONFIG_HOME:path.join(dir,'config'),XDG_DATA_HOME:path.join(dir,'data'),TMPDIR:dir,PMBOOK_HOME:'',PMBOOK_DATA:'',PMBOOK_DB:''};
  const cli=spawnSync(process.execPath,[path.resolve('scripts/pmbook-cli.mjs'),'projects','create','--name','CLI 项目','--data',file,'--json'],{cwd:process.cwd(),env,encoding:'utf8',timeout:30000});assert.equal(cli.status,0,cli.stderr);
  const external=openDatabase(file);try{const snap=readWorkspaceFromDb(external);const updated=structuredClone(snap);updated.projects.find(x=>x.id==='P-1').members.find(x=>x.personId==='U-B').role='lead';saveWorkspaceSafe(external,updated,{baseRevision:snap.revision,baseSnapshot:snap,expectedWorkspaceUid:snap.workspaceUid});}finally{external.close();}
  db=openDatabase(file);saveWorkspaceSafe(db,desktop,{baseRevision:base.revision,baseSnapshot:base,expectedWorkspaceUid:base.workspaceUid});
  assert.deepEqual(readWorkspaceFromDb(db).projects.find(x=>x.id==='P-1').members,[{personId:'U-B',role:'lead',since:'2026'}]);
 }finally{db?.close();fs.rmSync(dir,{recursive:true,force:true});}
});

test('recurring meeting cancellation is distinct from missing exception during concurrent edits',()=>{
 const wrap=(exceptions)=>({...empty(),meetings:[{id:'MTG-1',title:'周会',recurrence:{frequency:'weekly',exceptions}}]});
 const base=wrap({}),cancel=wrap({'2027-01-08':null}),move=wrap({'2027-01-15':'2027-01-16'});
 let outcome=merge(base,cancel,move);assert.deepEqual(outcome.result.meetings[0].recurrence.exceptions,{'2027-01-15':'2027-01-16','2027-01-08':null});assert.deepEqual(outcome.conflicts,[]);
 outcome=merge(base,move,cancel);assert.deepEqual(outcome.result.meetings[0].recurrence.exceptions,{'2027-01-08':null,'2027-01-15':'2027-01-16'});assert.deepEqual(outcome.conflicts,[]);
 outcome=merge(cancel,wrap({}),wrap({'2027-01-08':null,'2027-01-15':'2027-01-16'}));assert.deepEqual(outcome.result.meetings[0].recurrence.exceptions,{'2027-01-15':'2027-01-16'});assert.deepEqual(outcome.conflicts,[]);
 outcome=merge(base,cancel,wrap({'2027-01-08':'2027-01-09'}));assert.equal(outcome.result.meetings[0].recurrence.exceptions['2027-01-08'],null);assert.equal(outcome.conflicts.length,1);
 outcome=merge(cancel,wrap({}),wrap({'2027-01-08':'2027-01-09'}));assert.equal(Object.hasOwn(outcome.result.meetings[0].recurrence.exceptions,'2027-01-08'),false);assert.equal(outcome.conflicts.length,1);
});

test('actual desktop cancellation and CLI occurrence rescheduling both survive SQLite merge',()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'pmbook-meeting-merge-'));const file=path.join(dir,'db.sqlite');let db;
 try{
  db=openDatabase(file);
  const meeting={id:'MTG-1',projectId:'',title:'周会',date:'2027-01-01 09:00',location:'',attendees:[],mediaFiles:[],notesHtml:[],candidates:[],recurrence:{frequency:'weekly',exceptions:{}}};
  require('../build/dist-electron/db.js').writeWorkspaceToDb(db,{workspaceUid:'ws-meeting',...empty(),signals:[],meetings:[meeting],files:[],contracts:[],reportSnapshots:[],notifications:[],notes:[],milestones:[],risks:[]});
  const base=readWorkspaceFromDb(db);const desktop=structuredClone(base);desktop.meetings.find(x=>x.id==='MTG-1').recurrence.exceptions['2027-01-08']=null;
  const env={...process.env,HOME:dir,USERPROFILE:dir,APPDATA:path.join(dir,'appdata'),XDG_CONFIG_HOME:path.join(dir,'config'),XDG_DATA_HOME:path.join(dir,'data'),TMPDIR:dir,PMBOOK_HOME:'',PMBOOK_DATA:'',PMBOOK_DB:''};
  const cli=spawnSync(process.execPath,[path.resolve('scripts/pmbook-cli.mjs'),'meetings','update','--id','MTG-1','--occurrence','2027-01-15','--date','2027-01-16','--data',file,'--json'],{cwd:process.cwd(),env,encoding:'utf8',timeout:30000});assert.equal(cli.status,0,cli.stderr);
  const saved=saveWorkspaceSafe(db,desktop,{baseRevision:base.revision,baseSnapshot:base,expectedWorkspaceUid:base.workspaceUid});assert.equal(saved.merged,true);
  assert.deepEqual(readWorkspaceFromDb(db).meetings.find(x=>x.id==='MTG-1').recurrence.exceptions,{'2027-01-15':'2027-01-16','2027-01-08':null});
 }finally{db?.close();fs.rmSync(dir,{recursive:true,force:true});}
});

test('meeting candidate normalization cannot revive a deleted candidate when another changes',()=>{
 const a={id:'C-1',text:'行动项',ownerId:'U-A',parentId:null};const b={id:'C-2',text:'待确认',ownerId:'U-B',confirmed:false};
 const wrap=(candidates)=>({...empty(),meetings:[{id:'MTG-1',title:'周会',candidates}]});
 const base=wrap([a,b]),desktop=wrap([b]),cli=wrap([{id:'C-1',ownerId:'U-A',text:'行动项'},{confirmed:true,ownerId:'U-B',text:'待确认',id:'C-2'}]);
 const result=merge(base,desktop,cli);assert.deepEqual(result.result.meetings[0].candidates,[{confirmed:true,ownerId:'U-B',text:'待确认',id:'C-2'}]);assert.deepEqual(result.conflicts,[]);
 const actualChange=wrap([{id:'C-1',ownerId:'U-A',text:'行动项',targetItemId:'WI-1'},b]);assert.equal(merge(base,desktop,actualChange).result.meetings[0].candidates.length,2);
});

test('relational meeting concurrent candidate edit does not resurrect a deleted candidate',()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'pmbook-meeting-candidate-'));const file=path.join(dir,'db.sqlite');let db;
 try{
  const meeting={id:'MTG-1',projectId:'',title:'周会',date:'2027-01-01',attendees:[],candidates:[{id:'C-1',text:'历史行动',ownerId:'U-A',parentId:null},{id:'C-2',text:'后续',confirmed:false}]};
  db=openDatabase(file);writeWorkspaceToDb(db,{workspaceUid:'ws-meeting-old',...empty(),signals:[],meetings:[meeting],files:[],contracts:[],reportSnapshots:[],notifications:[],notes:[],milestones:[],risks:[]});
  const base=readWorkspaceFromDb(db);const desktop=structuredClone(base);desktop.meetings[0].candidates.shift();db.close();db=null;
  const env={...process.env,HOME:dir,USERPROFILE:dir,APPDATA:path.join(dir,'appdata'),XDG_CONFIG_HOME:path.join(dir,'config'),XDG_DATA_HOME:path.join(dir,'data'),TMPDIR:dir,PMBOOK_HOME:'',PMBOOK_DATA:'',PMBOOK_DB:''};
  const cli=spawnSync(process.execPath,[path.resolve('scripts/pmbook-cli.mjs'),'meetings','update','--id','MTG-1','--title','已调整会议','--data',file,'--json'],{cwd:process.cwd(),env,encoding:'utf8',timeout:30000});assert.equal(cli.status,0,cli.stderr);
  const external=openDatabase(file);try{const snap=readWorkspaceFromDb(external);const updated=structuredClone(snap);updated.meetings[0].candidates.find(c=>c.id==='C-2').confirmed=true;saveWorkspaceSafe(external,updated,{baseRevision:snap.revision,baseSnapshot:snap,expectedWorkspaceUid:snap.workspaceUid});}finally{external.close();}
  db=openDatabase(file);saveWorkspaceSafe(db,desktop,{baseRevision:base.revision,baseSnapshot:base,expectedWorkspaceUid:base.workspaceUid});
  const result=readWorkspaceFromDb(db).meetings.find(m=>m.id==='MTG-1');assert.equal(result.title,'已调整会议');assert.deepEqual(result.candidates,[{id:'C-2',text:'后续',confirmed:true}]);
 }finally{db?.close();fs.rmSync(dir,{recursive:true,force:true});}
});

test('contract normalization and reordered keys preserve deletions without hiding genuine changes',()=>{
 const moduleA={id:'MOD-1',contractId:'CT-1',parentId:null,name:'甲',code:'01',scope:'in'},moduleB={id:'MOD-2',contractId:'CT-1',parentId:null,name:'乙',code:'02',scope:'in'};
 const wrap=(contract)=>({...empty(),contracts:[contract]});
 const base=wrap({id:'CT-1',name:'合同',modules:[moduleA,moduleB],installments:[{id:'I-1',amount:null}]});
 const canonical=wrap({name:'合同',id:'CT-1',modules:[{scope:'in',code:'01',name:'甲',parentId:null,contractId:'CT-1',id:'MOD-1'},{scope:'in',code:'02',name:'乙',parentId:null,contractId:'CT-1',id:'MOD-2'}],clauses:[],teams:[],attachments:[],installments:[{id:'I-1',amount:null,conditions:[],applyMaterials:[],extraMaterials:[],attachments:[],payments:[]}]});
 assert.deepEqual(merge(base,{...empty(),contracts:[]},canonical).result.contracts,[]);
 const next=wrap({id:'CT-1',name:'合同',modules:[moduleB],installments:[{id:'I-1',amount:null}]});
 const other=structuredClone(canonical);other.contracts[0].modules[1].name='乙已修改';
 let result=merge(base,next,other).result.contracts[0];assert.deepEqual(result.modules.map(m=>m.id),['MOD-2']);assert.equal(result.modules[0].name,'乙已修改');
 const editedA=structuredClone(canonical);editedA.contracts[0].modules[0].description='真实外部修改';editedA.contracts[0].modules[1].name='乙已修改';
 result=merge(base,next,editedA).result.contracts[0];assert.deepEqual(new Set(result.modules.map(m=>m.id)),new Set(['MOD-1','MOD-2']));
 const changed=structuredClone(canonical);changed.contracts[0].installments[0].amount=0;assert.equal(merge(base,{...empty(),contracts:[]},changed).result.contracts.length,1,'zero is not null');
});

test('relational contract concurrent module edit does not revive a deleted module',()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'pmbook-contract-merge-'));const file=path.join(dir,'db.sqlite');let db;
 try{
  const contract={id:'CT-1',projectId:'',direction:'receivable',name:'合同',modules:[{id:'MOD-1',contractId:'CT-1',code:'01',name:'甲',scope:'in'},{id:'MOD-2',contractId:'CT-1',code:'02',name:'乙',scope:'in'}]};
  db=openDatabase(file);writeWorkspaceToDb(db,{workspaceUid:'ws-contract-old',...empty(),signals:[],meetings:[],files:[],contracts:[contract],reportSnapshots:[],notifications:[],notes:[],milestones:[],risks:[]});
  const base=readWorkspaceFromDb(db);const desktop=structuredClone(base);desktop.contracts[0].modules.shift();db.close();db=null;
  const env={...process.env,HOME:dir,USERPROFILE:dir,APPDATA:path.join(dir,'appdata'),XDG_CONFIG_HOME:path.join(dir,'config'),XDG_DATA_HOME:path.join(dir,'data'),TMPDIR:dir,PMBOOK_HOME:'',PMBOOK_DATA:'',PMBOOK_DB:''};
  const cli=spawnSync(process.execPath,[path.resolve('scripts/pmbook-cli.mjs'),'projects','create','--name','触发迁移','--data',file,'--json'],{cwd:process.cwd(),env,encoding:'utf8',timeout:30000});assert.equal(cli.status,0,cli.stderr);
  const external=openDatabase(file);try{const snapshot=readWorkspaceFromDb(external),updated=structuredClone(snapshot);updated.contracts[0].modules.find(m=>m.id==='MOD-2').name='乙已修改';saveWorkspaceSafe(external,updated,{baseRevision:snapshot.revision,baseSnapshot:snapshot,expectedWorkspaceUid:snapshot.workspaceUid});}finally{external.close();}
  db=openDatabase(file);saveWorkspaceSafe(db,desktop,{baseRevision:base.revision,baseSnapshot:base,expectedWorkspaceUid:base.workspaceUid});
  const actual=readWorkspaceFromDb(db).contracts[0];assert.deepEqual(actual.modules.map(m=>m.id),['MOD-2']);assert.equal(actual.modules[0].name,'乙已修改');
 }finally{db?.close();fs.rmSync(dir,{recursive:true,force:true});}
});

test('file and milestone normalization ignores only missing empty links, not real reference changes',()=>{
 for(const [collection,field] of [['files','linkedItems'],['milestones','fileIds']]){
  const base={...empty(),[collection]:[{id:'X',title:'记录'}]};const normalized={...empty(),[collection]:[{title:'记录',id:'X',[field]:[]}]};
  assert.deepEqual(merge(base,{...empty(),[collection]:[]},normalized).result[collection],[]);
  const edited={...empty(),[collection]:[{title:'记录',id:'X',[field]:['WI-1','WI-1']}]};
  assert.deepEqual(merge(base,{...empty(),[collection]:[]},edited).result[collection][0][field],['WI-1','WI-1']);
 }
});

test('report project assignment missing, null, and empty remain distinct across concurrent edits',()=>{
 const make=(value)=>{const report={id:'R-1',reportContentHtml:'旧正文'};if(value!=='missing')report.reportProjectId=value;return {...empty(),reportSnapshots:[report]};};
 for(const [before,after] of [['missing',null],[null,'missing'],['',null],[null,'']]){
  const base=make(before),desktop=make(after),cli=make(before);cli.reportSnapshots[0].reportContentHtml='CLI 新正文';
  const merged=merge(base,desktop,cli).result.reportSnapshots[0];assert.equal(merged.reportContentHtml,'CLI 新正文');
  if(after==='missing')assert.equal(Object.hasOwn(merged,'reportProjectId'),false);else assert.equal(merged.reportProjectId,after);
 }
 const base=make('missing'),canonical=make('missing');canonical.reportSnapshots[0].reportTags=[];
 assert.deepEqual(merge(base,{...empty(),reportSnapshots:[]},canonical).result.reportSnapshots,[]);
 assert.equal(merge(base,{...empty(),reportSnapshots:[]},make(null)).result.reportSnapshots.length,1);
});

test('relational report and actual CLI content edit preserve desktop explicit empty assignment',()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'pmbook-report-merge-'));const file=path.join(dir,'db.sqlite');let db;
 try{
  const report={id:'REPORT-1',period:'周报',reportTitle:'周报',reportContentHtml:'<p>旧正文</p>',isFreeReport:true};
  db=openDatabase(file);writeWorkspaceToDb(db,{workspaceUid:'ws-old-report',...empty(),signals:[],meetings:[],files:[],contracts:[],reportSnapshots:[report],notifications:[],notes:[],milestones:[],risks:[]});
  const base=readWorkspaceFromDb(db);const desktop=structuredClone(base);desktop.reportSnapshots[0].reportProjectId='';db.close();db=null;
  const env={...process.env,HOME:dir,USERPROFILE:dir,APPDATA:path.join(dir,'appdata'),XDG_CONFIG_HOME:path.join(dir,'config'),XDG_DATA_HOME:path.join(dir,'data'),TMPDIR:dir,PMBOOK_HOME:'',PMBOOK_DATA:'',PMBOOK_DB:''};
  const run=(...args)=>{const result=spawnSync(process.execPath,[path.resolve('scripts/pmbook-cli.mjs'),...args,'--data',file,'--json'],{cwd:process.cwd(),env,encoding:'utf8',timeout:30000});assert.equal(result.status,0,result.stderr);return JSON.parse(result.stdout);};
  run('projects','create','--name','触发迁移');const version=run('reports','get','--id','REPORT-1').version;run('reports','update','--id','REPORT-1','--if-version',version,'--content','CLI 新正文');
  db=openDatabase(file);const saved=saveWorkspaceSafe(db,desktop,{baseRevision:base.revision,baseSnapshot:base,expectedWorkspaceUid:base.workspaceUid});assert.equal(saved.merged,true);
  const after=readWorkspaceFromDb(db).reportSnapshots[0];assert.equal(after.reportProjectId,'');assert.equal(after.reportContentHtml,'<p>CLI 新正文</p>');
 }finally{db?.close();fs.rmSync(dir,{recursive:true,force:true});}
});
