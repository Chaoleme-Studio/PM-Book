'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {spawnSync} = require('node:child_process');
const {openDatabase,writeWorkspaceToDb,readWorkspaceFromDb} = require('../build/dist-electron/db.js');
const {resolveWorklogAttribution} = require('../packages/core/src/hierarchyRollup.ts');
test('contract and module must belong to the actual worklog project, including related meetings', {timeout:120000}, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(),'pmbook-cross-project-scope-'));
  const dbPath = path.join(dir, 'data.db');
  const db = openDatabase(dbPath);
  const env = {...process.env, HOME:dir, USERPROFILE:dir, APPDATA:path.join(dir,'appdata'), LOCALAPPDATA:path.join(dir,'local'), XDG_CONFIG_HOME:path.join(dir,'config'), XDG_DATA_HOME:path.join(dir,'data'), XDG_CACHE_HOME:path.join(dir,'cache'), TMPDIR:dir, NODE_NO_WARNINGS:'1'};
  delete env.PMBOOK_HOME; delete env.PMBOOK_DATA; delete env.PMBOOK_DB;
  const run = (...args) => spawnSync(process.execPath,[path.resolve('scripts/pmbook-cli.mjs'),...args,'--data',dbPath,'--json'],{encoding:'utf8',env,timeout:45000});
  try {
    const wi = {id:'WI-1',projectId:'P-1',relatedProjectIds:['P-2'],title:'跨项目事项',type:'任务',parentId:null,status:'进行中',ownerId:'U-ME',participantIds:[],mentionParticipantsMigrated:true,contractId:'CT-1',contractModuleId:'MOD-1',contractScope:'in',activities:[],assignments:[],sources:[],actions:[],fileIds:[]};
    const meeting = {id:'MTG-1',projectId:'P-1',relatedProjectIds:['P-2'],title:'跨项目会议',date:'2026-12-01',attendees:[],candidates:[]};
    const data = {workspaceUid:'cross-project-tests',hoursPerDay:8,projects:[{id:'P-1',name:'甲项目'},{id:'P-2',name:'乙项目'}],people:[{id:'U-ME',name:'本人'}],workItems:[wi],contracts:[{id:'CT-1',projectId:'P-1',name:'甲合同',modules:[{id:'MOD-1',name:'甲模块',scope:'in'}],clauses:[]},{id:'CT-2',projectId:'P-2',name:'乙合同',modules:[{id:'MOD-2',name:'乙模块',scope:'in'}],clauses:[]}],worklogs:[],signals:[],meetings:[meeting],files:[],reportSnapshots:[],notifications:[],notes:[],milestones:[],risks:[],mentionTodos:[]};
    writeWorkspaceToDb(db,data);
    let previous = readWorkspaceFromDb(db);
    const unchanged = () => {const current=readWorkspaceFromDb(db);assert.deepEqual(current.worklogs,previous.worklogs);assert.deepEqual(current.workItems,previous.workItems);assert.deepEqual(current.projects,previous.projects);assert.deepEqual(current.meetings,previous.meetings)};
    for (const target of [['--item','WI-1'], ['--meeting','MTG-1']]) for (const chosen of [['--contract','CT-1'],['--module','MOD-1']]) {
      const rejected = run('worklogs','add',...target,'--project','P-2',...chosen,'--date','2026-12-01','--hours','2','--note','不应写入');
      assert.notEqual(rejected.status,0,`must reject ${target.join(' ')} ${chosen.join(' ')} from another project`);
      unchanged();
    }
    let good = run('worklogs','add','--item','WI-1','--project','P-1','--contract','CT-1','--module','MOD-1','--date','2026-12-01','--hours','2','--note','先建甲项目工时');
    assert.equal(good.status,0,good.stderr);
    const goodId = JSON.parse(good.stdout).worklog.id;
    previous = readWorkspaceFromDb(db);
    const conflictingUpdate = run('worklogs','update','--id',goodId,'--project','P-2','--note','不能半途写入');
    assert.notEqual(conflictingUpdate.status,0,'changing project cannot retain a contract from another project');
    unchanged();
    good = run('worklogs','add','--meeting','MTG-1','--project','P-2','--contract','CT-2','--date','2026-12-01','--hours','2','--note','乙合同会议投入');
    assert.equal(good.status,0,good.stderr);
    const id = JSON.parse(good.stdout).worklog.id;
    const after = readWorkspaceFromDb(db);
    const attr = resolveWorklogAttribution(after.worklogs.find((entry)=>entry.id===id),new Map(after.workItems.map((item)=>[item.id,item])),after.contracts);
    assert.equal(attr.projectId,'P-2'); assert.equal(attr.contractId,'CT-2'); assert.equal(attr.contractModuleId,'');
  } finally {db.close();fs.rmSync(dir,{recursive:true,force:true,maxRetries:5,retryDelay:50});}
});
