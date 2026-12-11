'use strict';
const {test}=require('node:test');const assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');const {spawnSync}=require('node:child_process');
const {mergeWorkspacesThreeWay,readWorkspaceFromDb,openDatabase,saveWorkspaceSafe,writeWorkspaceToDb}=require('../build/dist-electron/db.js');
const reverse=(object)=>Object.fromEntries(Object.entries(object).reverse());
const merge=(base,next,current)=>{const conflicts=[];const result=mergeWorkspacesThreeWay(base,next,current,undefined,conflicts);return {result,conflicts};};
const wrap=(field,entries)=>({contracts:[{id:'CT-1',installments:[{id:'INS-1',amount:100,[field]:entries}]}]});

test('identified contract conditions, materials and attachments survive key reordering without reviving deleted entries',()=>{
 const examples=[
  ['conditions',{id:'A',met:false,text:'A'},{id:'B',met:false,text:'B'},{id:'B',text:'B',met:true}],
  ['applyMaterials',{id:'A',ready:false,name:'A'},{id:'B',ready:false,name:'B'},{id:'B',name:'B',ready:true}],
  ['extraMaterials',{id:'A',ready:false,name:'A'},{id:'B',ready:false,name:'B'},{id:'B',name:'B',ready:true}],
  ['attachments',{id:'A',verified:false,category:'其他材料',name:'A'},{id:'B',verified:false,category:'其他材料',name:'B'},{id:'B',name:'B',category:'其他材料',verified:true}],
 ];
 for(const [field,a,b,changedB] of examples){
   const result=merge(wrap(field,[a,b]),wrap(field,[b]),wrap(field,[reverse(a),changedB]));
   assert.deepEqual(result.result.contracts[0].installments[0][field],[changedB],field);
   assert.deepEqual(result.conflicts,[],field);
 }
});

test('identified teams and batches compare nested absent collections as equivalent to empty without hiding content',()=>{
 const teamA={id:'A',name:'A'},teamB={id:'B',name:'B'};
 const wrapTeams=(teams)=>({contracts:[{id:'CT-1',teams}]});
 let result=merge(wrapTeams([teamA,teamB]),wrapTeams([teamB]),wrapTeams([{id:'A',memberIds:[],name:'A'},{id:'B',memberIds:['U-1'],name:'B'}]));
 assert.deepEqual(result.result.contracts[0].teams,[{id:'B',memberIds:['U-1'],name:'B'}]);
 const insA={id:'A',amount:null,name:'A'},insB={id:'B',amount:1,name:'B'};
 const asContracts=(installments)=>({contracts:[{id:'CT-1',installments}]});
 const canonicalA={id:'A',name:'A',amount:null,conditions:[],applyMaterials:[],extraMaterials:[],attachments:[],payments:[]};
 const changedB={id:'B',name:'B',amount:2,conditions:[],applyMaterials:[],payments:[]};
 result=merge(asContracts([insA,insB]),asContracts([insB]),asContracts([canonicalA,changedB]));
 assert.deepEqual(result.result.contracts[0].installments,[changedB]);
});

test('payment conditions survive concurrent edits without reviving deleted condition',()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'pmbook-contract-child-merge-'));const file=path.join(dir,'db.sqlite');let db;
 try {
  const contract={id:'CT-1',projectId:'',direction:'receivable',name:'合同',modules:[],clauses:[],installments:[{id:'INS-1',name:'付款批次',amount:100,status:'未填写',conditions:[{id:'A',met:false,text:'A'},{id:'B',met:false,text:'B'}],applyMaterials:[],payments:[]}]};
  db=openDatabase(file);writeWorkspaceToDb(db,{workspaceUid:'contract-relational',projects:[],people:[],workItems:[],worklogs:[],signals:[],meetings:[],files:[],contracts:[contract],reportSnapshots:[],notifications:[],notes:[],milestones:[],risks:[]});
  const base=readWorkspaceFromDb(db);const desktop=structuredClone(base);desktop.contracts[0].installments[0].conditions.shift();db.close();db=null;
  const env={...process.env,HOME:dir,USERPROFILE:dir,APPDATA:path.join(dir,'appdata'),LOCALAPPDATA:path.join(dir,'local'),XDG_CONFIG_HOME:path.join(dir,'config'),XDG_DATA_HOME:path.join(dir,'data'),XDG_CACHE_HOME:path.join(dir,'cache'),TMPDIR:dir,PMBOOK_HOME:'',PMBOOK_DATA:'',PMBOOK_DB:''};
  const cli=spawnSync(process.execPath,[path.resolve('scripts/pmbook-cli.mjs'),'projects','create','--name','触发迁移','--data',file,'--json'],{cwd:process.cwd(),env,encoding:'utf8',timeout:30000});assert.equal(cli.status,0,cli.stderr);
  const external=openDatabase(file);try{const snapshot=readWorkspaceFromDb(external),updated=structuredClone(snapshot);updated.contracts[0].installments[0].conditions.find((c)=>c.text==='B').met=true;saveWorkspaceSafe(external,updated,{baseRevision:snapshot.revision,baseSnapshot:snapshot,expectedWorkspaceUid:snapshot.workspaceUid});}finally{external.close();}
  db=openDatabase(file);saveWorkspaceSafe(db,desktop,{baseRevision:base.revision,baseSnapshot:base,expectedWorkspaceUid:base.workspaceUid});
  assert.deepEqual(readWorkspaceFromDb(db).contracts[0].installments[0].conditions,[{id:'B',text:'B',met:true}]);
 }finally{db?.close();fs.rmSync(dir,{recursive:true,force:true});}
});
