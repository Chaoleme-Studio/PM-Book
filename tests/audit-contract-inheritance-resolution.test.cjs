'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const {resolveWorklogAttribution, resolveItemAttribution} = require('../packages/core/src/hierarchyRollup.ts');
const contracts = [
  {id:'CT-1',projectId:'P-1',name:'甲合同',modules:[{id:'MOD-1',contractId:'CT-1',name:'甲模块',scope:'in'}]},
  {id:'CT-2',projectId:'P-2',name:'乙合同',modules:[{id:'MOD-2',contractId:'CT-2',name:'乙模块',scope:'in'}]}
];
const item = {id:'WI-1',projectId:'P-1',relatedProjectIds:['P-2'],contractId:'CT-1',contractModuleId:'MOD-1',contractScope:'in',parentId:null};
const items = new Map([[item.id,item]]);
const resolve = (entry) => resolveWorklogAttribution(entry,items,contracts);
test('inherit follows the item when no contract or the same contract is selected',()=>{
  for (const mode of ['inherit',undefined]) for (const contract of ['', 'CT-1', undefined]) {
    const entry = {projectId:'P-1',itemId:'WI-1',attributionMode:mode,contractId:contract};
    const before = JSON.stringify(entry), attr = resolve(entry);
    assert.equal(attr.contractId,'CT-1'); assert.equal(attr.contractModuleId,'MOD-1');
    assert.equal(JSON.stringify(entry),before,'resolution is read only');
  }
});
test('invalid attribution modes are rejected',()=>{
  assert.throws(() => resolve({projectId:'P-1',itemId:'WI-1',attributionMode:null}), /归属方式无效/);
});
test('contract clause links do not silently substitute for the canonical contract attribution',()=>{
  const clauseOnly = {...item, contractId:'', contractModuleId:'', contractScope:undefined,
    contractRef:{contractId:'CT-1',version:'v1',clause:'1'}};
  assert.equal(resolveItemAttribution(clauseOnly,new Map([[clauseOnly.id,clauseOnly]]),contracts).contractId,'');
  const attributed = {...clauseOnly,contractId:'CT-1'};
  assert.equal(resolveItemAttribution(attributed,new Map([[attributed.id,attributed]]),contracts).contractId,'CT-1');
});
test('existing explicit other contract takes precedence without importing another contract module',()=>{
  for (const mode of ['inherit',undefined]) {
    const entry = {projectId:'P-2',itemId:'WI-1',attributionMode:mode,contractId:'CT-2'};
    const before = JSON.stringify(entry), attr = resolve(entry);
    assert.equal(attr.contractId,'CT-2'); assert.equal(attr.contractModuleId,'');
    assert.equal(JSON.stringify(entry),before,'resolution does not change historic fields');
  }
});
test('custom contract-only, explicit module and unassigned modes stay distinct',()=>{
  const custom = resolve({projectId:'P-2',itemId:'WI-1',attributionMode:'custom',contractId:'CT-2'});
  assert.equal(custom.contractId,'CT-2'); assert.equal(custom.contractModuleId,'');
  const selected = resolve({projectId:'P-2',itemId:'WI-1',attributionMode:'custom',contractId:'CT-2',contractModuleId:'MOD-2'});
  assert.equal(selected.contractId,'CT-2'); assert.equal(selected.contractModuleId,'MOD-2');
  const none = resolve({projectId:'P-2',itemId:'WI-1',attributionMode:'unassigned',contractId:'CT-2'});
  assert.equal(none.contractId,''); assert.equal(none.contractModuleId,'');
});
test('other-contract inheritance must not reuse unrelated module scope',()=>{
  const outsideItem = {...item, contractScope:'out'};
  const otherItems = new Map([[item.id,outsideItem]]);
  const base = {projectId:'P-2',itemId:'WI-1',attributionMode:'inherit',contractId:'CT-2'};
  const automatic = resolveWorklogAttribution(base,otherItems,contracts);
  assert.equal(automatic.contractId,'CT-2'); assert.equal(automatic.contractModuleId,'');
  assert.equal(automatic.contractScope,'in','no module defaults to the chosen contract rather than the other item module scope');
  const explicitlyOut = resolveWorklogAttribution({...base,contractScope:'out'},otherItems,contracts);
  assert.equal(explicitlyOut.contractScope,'out','explicit historical scope must be preserved');
});
test('cross-project inheritance is unassigned dynamically, while explicit historical choices survive',()=>{
  const automatic = {projectId:'P-2',itemId:'WI-1',attributionMode:'inherit'};
  const before = JSON.stringify(automatic);
  let attr = resolve(automatic);
  assert.equal(attr.projectId,'P-2');
  assert.equal(attr.contractId,''); assert.equal(attr.contractModuleId,''); assert.equal(attr.contractScope,'out');
  assert.equal(JSON.stringify(automatic),before,'reading must not rewrite historical input');
  const explicitScope = resolve({...automatic,contractScope:'in'});
  assert.equal(explicitScope.contractId,''); assert.equal(explicitScope.contractModuleId,''); assert.equal(explicitScope.contractScope,'in');
  const custom = resolve({...automatic,attributionMode:'custom',contractId:'CT-1',contractModuleId:'MOD-1',contractScope:'out'});
  assert.equal(custom.contractId,'CT-1'); assert.equal(custom.contractModuleId,'MOD-1'); assert.equal(custom.contractScope,'out');
  const unassigned = resolve({...automatic,attributionMode:'unassigned',contractScope:'in'});
  assert.equal(unassigned.contractId,''); assert.equal(unassigned.contractModuleId,''); assert.equal(unassigned.contractScope,'in');
  const moved = {...item,contractId:'CT-2',contractModuleId:'MOD-2',contractScope:'in'};
  attr = resolveWorklogAttribution(automatic,new Map([[moved.id,moved]]),contracts);
  assert.equal(attr.contractId,'CT-2'); assert.equal(attr.contractModuleId,'MOD-2'); assert.equal(attr.contractScope,'in');
  assert.equal(JSON.stringify(automatic),before,'automatic following remains dynamic without rewriting the worklog');
});
