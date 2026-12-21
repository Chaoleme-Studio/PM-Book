'use strict';
const { test }=require('node:test');
const assert=require('node:assert/strict');
const {validateWorkItemParent,canSetWorkItemParent}=require('../packages/core/src/hierarchyRollup.ts');

test('shared parent validation allows task or requirement parents while blocking missing and cyclic graphs',()=>{
  const items=[{id:'A',type:'需求',parentId:null},{id:'B',type:'需求',parentId:'A'},
    {id:'C',type:'需求',parentId:'B'},{id:'T',type:'任务',parentId:null},
    {id:'X',type:'需求',parentId:'Y'},{id:'Y',type:'需求',parentId:'X'},
    {id:'Z',type:'需求',parentId:'missing'}];
  assert.deepEqual(validateWorkItemParent(items,'A',null),{ok:true});
  assert.deepEqual(validateWorkItemParent(items,'A','none'),{ok:false,code:'missing'});
  assert.deepEqual(validateWorkItemParent(items,'A','T'),{ok:true});
  for(const parent of ['A','B','C','X'])assert.deepEqual(validateWorkItemParent(items,'A',parent),{ok:false,code:'cycle'});
  assert.deepEqual(validateWorkItemParent(items,'A','Z'),{ok:true},'keep historical dangling-ancestor behavior');
  assert.deepEqual(canSetWorkItemParent(items,'A','none'),{ok:false,reason:'未找到所选上级事项'});
  assert.deepEqual(canSetWorkItemParent(items,'A','T'),{ok:true});
  assert.deepEqual(canSetWorkItemParent(items,'A','C'),{ok:false,reason:'不能将自身或下级节点设为父事项（已拦截循环嵌套）'});
});
