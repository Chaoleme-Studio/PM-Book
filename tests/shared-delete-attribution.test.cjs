'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { deleteWorkItemFromWorkspace } = require('../scripts/work-item-deletion.cjs');
const { resolveItemAttribution, resolveWorklogAttribution } = require('../packages/core/src/hierarchyRollup.ts');

function workspace() {
  const item = (id, parentId, extra = {}) => ({ id, title:id, parentId, type:'需求', projectId:'P-1', ...extra });
  return {
    projects:[{id:'P-1'}],
    contracts:[{id:'CT-1',modules:[{id:'M-1',scope:'in'},{id:'M-2',scope:'out'}]},
      {id:'CT-2',modules:[{id:'M-3',scope:'in'}]}],
    workItems:[
      item('ROOT',null,{contractId:'CT-2',contractModuleId:'M-3',contractScope:'in'}),
      item('DEL','ROOT',{contractId:'CT-1',contractModuleId:'M-1',contractScope:'out'}),
      item('INHERIT','DEL'),
      item('INNER','INHERIT',{contractModuleId:'M-2'}),
      item('UNASSIGNED','DEL',{attributionMode:'unassigned',contractScope:'in'}),
      item('CUSTOM','DEL',{contractId:'CT-2',contractModuleId:'M-3',contractScope:'in'}),
    ],
    worklogs:[
      {id:'WL-1',itemId:'DEL',projectId:'P-1',hours:1.25},
      {id:'WL-2',itemId:'INHERIT',projectId:'P-1',hours:2.5},
      {id:'WL-3',itemId:'INNER',projectId:'P-1',hours:3},
      {id:'WL-4',itemId:'UNASSIGNED',projectId:'P-1',hours:4},
      {id:'WL-5',itemId:'CUSTOM',projectId:'P-1',hours:null},
      {id:'WL-6',itemId:'INHERIT',projectId:'P-1',hours:1,attributionMode:'custom',contractId:'CT-1',contractModuleId:'M-2',contractScope:'in'},
      {id:'WL-7',itemId:'INNER',projectId:'P-1',hours:1,attributionMode:'unassigned',contractScope:'out'},
    ],
    files:[{id:'F-1',path:'/reference-only.txt',linkedItems:['DEL','INHERIT']}],
  };
}
function index(snapshot) { return new Map(snapshot.workItems.map((item) => [item.id,item])); }
for (const deleteChildren of [false,true]) {
  test(`deletion keeps shared contract attribution when children are ${deleteChildren ? 'deleted' : 'retained'}`, () => {
    const original=workspace(), beforeItems=index(original);
    const beforeWorklogs=new Map(original.worklogs.map((log) => [log.id,resolveWorklogAttribution(log,beforeItems,original.contracts)]));
    const beforeChildren=new Map(original.workItems.filter((item) => !['ROOT','DEL'].includes(item.id))
      .map((item) => [item.id,resolveItemAttribution(item,beforeItems,original.contracts)]));
    const { data: after }=deleteWorkItemFromWorkspace(original,'DEL',{deleteChildren,deleteWorklogs:false});
    const afterItems=index(after);
    for (const log of after.worklogs) {
      assert.deepEqual(resolveWorklogAttribution(log,afterItems,after.contracts), beforeWorklogs.get(log.id),`worklog ${log.id}`);
      assert.equal(log.hours,original.worklogs.find((entry) => entry.id === log.id).hours,`hours ${log.id}`);
    }
    if (!deleteChildren) for (const [id, attribution] of beforeChildren) {
      assert.deepEqual(resolveItemAttribution(afterItems.get(id),afterItems,after.contracts),attribution,`item ${id}`);
    }
    assert.equal(after.files[0].path,'/reference-only.txt');
    assert.deepEqual(after.files[0].linkedItems,deleteChildren ? [] : ['INHERIT']);
    assert.equal(original.workItems.length,6,'the pure deletion helper must not mutate the caller snapshot');
  });
}
