'use strict';
const {test}=require('node:test');const assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');const {spawnSync}=require('node:child_process');
const {mergeWorkspacesThreeWay,readWorkspaceFromDb,openDatabase,saveWorkspaceSafe,writeWorkspaceToDb}=require('../build/dist-electron/db.js');
const reverse=(object)=>Object.fromEntries(Object.entries(object).reverse());
const merge=(base,next,current)=>{const conflicts=[];const result=mergeWorkspacesThreeWay(base,next,current,undefined,conflicts);return {result,conflicts};};
const wrap=(field,entries)=>({contracts:[{id:'CT-1',installments:[{id:'INS-1',amount:100,[field]:entries}]}]});

test('anonymous contract conditions, materials, receipts and attachments survive key reordering without reviving deleted entries',()=>{
 const examples=[
  ['conditions',{met:false,text:'A'},{met:false,text:'B'},{text:'B',met:true}],
  ['applyMaterials',{ready:false,name:'A'},{ready:false,name:'B'},{name:'B',ready:true}],
  ['extraMaterials',{ready:false,name:'A'},{ready:false,name:'B'},{name:'B',ready:true}],
  ['receipts',{remaining:100,verified:false,name:'A'},{remaining:50,verified:false,name:'B'},{name:'B',verified:true,remaining:50}],
  ['attachments',{verified:false,category:'其他材料',name:'A'},{verified:false,category:'其他材料',name:'B'},{name:'B',category:'其他材料',verified:true}],
 ];
 for(const [field,a,b,changedB] of examples){
   const result=merge(wrap(field,[a,b]),wrap(field,[b]),wrap(field,[reverse(a),changedB]));
   assert.deepEqual(result.result.contracts[0].installments[0][field],[changedB],field);
   assert.deepEqual(result.conflicts,[],field);
 }
});

test('anonymous teams and batches compare nested absent collections as equivalent to empty without hiding content',()=>{
 const teamA={name:'A'},teamB={name:'B'};
 const wrapTeams=(teams)=>({contracts:[{id:'CT-1',teams}]});
 let result=merge(wrapTeams([teamA,teamB]),wrapTeams([teamB]),wrapTeams([{memberIds:[],name:'A'},{memberIds:['U-1'],name:'B'}]));
 assert.deepEqual(result.result.contracts[0].teams,[{memberIds:['U-1'],name:'B'}]);
 const insA={amount:null,name:'A'},insB={amount:1,name:'B'};
 const asContracts=(installments)=>({contracts:[{id:'CT-1',installments}]});
 const canonicalA={name:'A',amount:null,conditions:[],applyMaterials:[],extraMaterials:[],invoiceFiles:[],attachments:[],payments:[],receipts:[]};
 const changedB={name:'B',amount:2,conditions:[],applyMaterials:[],payments:[],receipts:[]};
 result=merge(asContracts([insA,insB]),asContracts([insB]),asContracts([canonicalA,changedB]));
 assert.deepEqual(result.result.contracts[0].installments,[changedB]);
});

test('payment conditions survive concurrent edits without reviving deleted condition',()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'pmbook-contract-child-merge-'));const file=path.join(dir,'db.sqlite');let db;
 try {
  const contract={id:'CT-1',projectId:'',direction:'receivable',name:'合同',modules:[],clauses:[],installments:[{id:'INS-1',name:'付款批次',amount:100,status:'未填写',conditions:[{met:false,text:'A'},{met:false,text:'B'}],applyMaterials:[],payments:[],receipts:[]}]};
  db=openDatabase(file);writeWorkspaceToDb(db,{workspaceUid:'contract-relational',projects:[],people:[],workItems:[],worklogs:[],signals:[],meetings:[],files:[],contracts:[contract],reportSnapshots:[],notifications:[],notes:[],milestones:[],risks:[],mentionTodos:[]});
  const base=readWorkspaceFromDb(db);const desktop=structuredClone(base);desktop.contracts[0].installments[0].conditions.shift();db.close();db=null;
  const env={...process.env,HOME:dir,USERPROFILE:dir,APPDATA:path.join(dir,'appdata'),LOCALAPPDATA:path.join(dir,'local'),XDG_CONFIG_HOME:path.join(dir,'config'),XDG_DATA_HOME:path.join(dir,'data'),XDG_CACHE_HOME:path.join(dir,'cache'),TMPDIR:dir,PMBOOK_HOME:'',PMBOOK_DATA:'',PMBOOK_DB:''};
  const cli=spawnSync(process.execPath,[path.resolve('scripts/pmbook-cli.mjs'),'projects','create','--name','触发迁移','--data',file,'--json'],{cwd:process.cwd(),env,encoding:'utf8',timeout:30000});assert.equal(cli.status,0,cli.stderr);
  const external=openDatabase(file);try{const snapshot=readWorkspaceFromDb(external),updated=structuredClone(snapshot);updated.contracts[0].installments[0].conditions.find((c)=>c.text==='B').met=true;saveWorkspaceSafe(external,updated,{baseRevision:snapshot.revision,baseSnapshot:snapshot,expectedWorkspaceUid:snapshot.workspaceUid});}finally{external.close();}
  db=openDatabase(file);saveWorkspaceSafe(db,desktop,{baseRevision:base.revision,baseSnapshot:base,expectedWorkspaceUid:base.workspaceUid});
  assert.deepEqual(readWorkspaceFromDb(db).contracts[0].installments[0].conditions,[{text:'B',met:true}]);
 }finally{db?.close();fs.rmSync(dir,{recursive:true,force:true});}
});
