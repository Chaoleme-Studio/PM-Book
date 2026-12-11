'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');const fs=require('node:fs'),os=require('node:os'),path=require('node:path');const {spawnSync}=require('node:child_process');const {DatabaseSync}=require('node:sqlite');
const {WORKSPACE_SCHEMA}=require('../packages/sqlite/src/schema.cjs');
const {openDatabase,writeWorkspaceToDb,readWorkspaceFromDb,deleteWorkItemAtomic}=require('../build/dist-electron/db.js');
const item={id:'WI-1',title:'商品标准化需求',projectId:'',type:'任务',status:'未开始',ownerId:'U-ME',activities:[],fileIds:[]};
const meeting={id:'MTG-1',projectId:'',title:'会议',date:'2026-12-10',location:'',attendees:[],mediaFiles:[],notesHtml:[],candidates:[{id:'C-1',text:'会议结论',ownerId:'U-ME',targetItemId:'WI-1',mode:'append',confirmed:true}]};
function workspace(){return {workspaceUid:'audit-deletion',projects:[],people:[],workItems:[item],signals:[],meetings:[meeting],files:[],contracts:[],worklogs:[],reportSnapshots:[],notifications:[],notes:[],milestones:[],risks:[],mentionTodos:[]};}
function expectDeleted(data){const candidate=data.meetings[0].candidates[0];assert.equal(data.workItems.length,0);assert.equal(candidate.targetItemId,'');assert.equal(candidate.confirmed,false);assert.equal(candidate.deletedTargetItemTitle,'商品标准化需求');}
test('GUI transaction and real CLI delete retain meeting candidate historical title after SQLite reopen',()=>{
 for(const mode of ['gui','cli']){
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'pmbook-meeting-delete-')),file=path.join(dir,'db.sqlite');let db=openDatabase(file);
  try{
   writeWorkspaceToDb(db,workspace());const base=readWorkspaceFromDb(db);
   if(mode==='gui')deleteWorkItemAtomic(db,{itemId:'WI-1',expectedWorkspaceUid:base.workspaceUid,expectedRevision:base.revision,deleteChildren:false,deleteWorklogs:false});
   else {
    const env={...process.env,HOME:dir,USERPROFILE:dir,APPDATA:path.join(dir,'appdata'),LOCALAPPDATA:path.join(dir,'local'),XDG_CONFIG_HOME:path.join(dir,'config'),XDG_DATA_HOME:path.join(dir,'data'),XDG_CACHE_HOME:path.join(dir,'cache'),TMPDIR:dir,PMBOOK_HOME:'',PMBOOK_DATA:'',PMBOOK_DB:''};
    const args=['items','delete','--id','WI-1','--workspace-uid',base.workspaceUid,'--if-revision',String(base.revision),'--children','keep','--worklogs','keep','--confirm','true','--data',file,'--json'];
    const run=spawnSync(process.execPath,[path.resolve('scripts/pmbook-cli.mjs'),...args],{cwd:process.cwd(),env,encoding:'utf8',timeout:30000});assert.equal(run.status,0,run.stderr);
   }
   expectDeleted(readWorkspaceFromDb(db));db.close();db=openDatabase(file);expectDeleted(readWorkspaceFromDb(db));
  }finally{db.close();fs.rmSync(dir,{recursive:true,force:true});}
 }
});

test('meeting candidate deletedTargetItemTitle persists across SQLite reopen and rejects legacy payload DBs',()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'pmbook-meeting-delete-check-')),file=path.join(dir,'db.sqlite'),legacyFile=path.join(dir,'legacy.sqlite');let db;
 try{
  db=new DatabaseSync(file);db.exec('PRAGMA journal_mode=WAL');db.exec(WORKSPACE_SCHEMA);
  db.prepare('INSERT INTO meta VALUES(?,?)').run('initialized','1');db.prepare('INSERT INTO meta VALUES(?,?)').run('workspace_uid','relational-meeting');
  db.prepare('INSERT INTO meetings(id,project_id,title,date,location,transcript_snippet,sort_order) VALUES(?,?,?,?,?,?,?)').run('MTG-1','','会议','2026-12-10','','',0);
  db.prepare('INSERT INTO meeting_candidates(meeting_id,position,candidate_id,owner_id,text,target_item_id,mode,confirmed,deleted_target_item_title) VALUES(?,?,?,?,?,?,?,?,?)').run('MTG-1',0,'C-1','U-ME','会议结论','','new',0,'商品标准化需求');
  db.close();db=null;
  db=openDatabase(file);assert.equal(readWorkspaceFromDb(db).meetings[0].candidates[0].deletedTargetItemTitle,'商品标准化需求');
  db.close();db=null;
  const legacy=new DatabaseSync(legacyFile);legacy.exec('CREATE TABLE meetings(id TEXT PRIMARY KEY,payload TEXT NOT NULL)');legacy.close();
  assert.throws(()=>openDatabase(legacyFile),/payload|不支持/);
 }finally{db?.close();fs.rmSync(dir,{recursive:true,force:true});}
});
