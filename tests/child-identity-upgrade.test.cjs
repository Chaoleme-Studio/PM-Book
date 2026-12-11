'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { DatabaseSync } = require('node:sqlite');
const { ensureWorkspaceSchema } = require('../packages/sqlite/src/migrations.cjs');
const { upsertContract, readContracts } = require('../packages/sqlite/src/relational-contracts.cjs');

test('current child identities preserve identical records and reject missing or duplicate IDs', () => {
  const db = new DatabaseSync(':memory:');
  try {
    db.exec('PRAGMA foreign_keys=ON');
    ensureWorkspaceSchema(db);
    db.exec(`INSERT INTO work_items(id,type) VALUES('WI-1','任务');
      INSERT INTO work_item_sources(item_id,position,source_id,type,label,quote) VALUES
        ('WI-1',0,'SRC-1','手工记录','相同','原文'),('WI-1',1,'SRC-2','手工记录','相同','原文');`);
    assert.deepEqual(db.prepare('SELECT source_id FROM work_item_sources ORDER BY position').all().map((row) => row.source_id), ['SRC-1','SRC-2']);
    assert.throws(() => db.prepare('INSERT INTO work_item_sources(item_id,position,type) VALUES(?,?,?)').run('WI-1', 2, '手工记录'), /稳定身份/);
    assert.throws(() => db.prepare('INSERT INTO work_item_sources(item_id,position,source_id) VALUES(?,?,?)').run('WI-1', 2, 'SRC-1'), /UNIQUE/);
    assert.throws(() => db.prepare("INSERT INTO worklogs(id,contract_module_id) VALUES('WL-invalid','M-1')").run(), /归属方式无效/);
    db.prepare("INSERT INTO worklogs(id,contract_module_id,attribution_mode) VALUES('WL-1','M-1','custom')").run();
    assert.throws(() => db.prepare("UPDATE worklogs SET attribution_mode='unknown' WHERE id='WL-1'").run(), /归属方式无效/);
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
  } finally { db.close(); }
});

test('contract children can be reordered and deleted under stable identity constraints', () => {
  const db = new DatabaseSync(':memory:');
  try {
    db.exec('PRAGMA foreign_keys=ON');
    ensureWorkspaceSchema(db);
    const contract = { id: 'CT-1', name: '合同', modules: [], clauses: [{id:'C-1',no:'1',title:'甲',linkedItemIds:[]},{id:'C-2',no:'2',title:'乙',linkedItemIds:[]}],
      installments: [{id:'I-1',name:'首期',amount:100,status:'未填写',conditions:[{id:'X-1',text:'相同',met:false},{id:'X-2',text:'相同',met:false}],applyMaterials:[],payments:[]}] };
    upsertContract(db, contract, 0);
    const changed = structuredClone(contract);
    changed.clauses.reverse();
    changed.installments[0].conditions.reverse();
    upsertContract(db, changed, 0);
    assert.deepEqual(readContracts(db)[0], changed);
    changed.clauses.shift();
    changed.installments[0].conditions.shift();
    upsertContract(db, changed, 0);
    assert.deepEqual(readContracts(db)[0], changed);
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
  } finally { db.close(); }
});

test('concurrent identical sources and payment conditions remain independent', () => {
  const { mergeWorkspacesThreeWay } = require('../build/dist-electron/db.js');
  const state = (source, condition) => ({
    workItems: [{ id:'WI-1', sources: source ? [source] : [] }],
    contracts: [{ id:'CT-1', installments: [{ id:'I-1', amount:100, conditions: condition ? [condition] : [] }] }],
  });
  const source = (id) => ({ id, type:'手工记录', refId:'', label:'相同', quote:'相同' });
  const condition = (id) => ({ id, text:'同一条件', met:false });
  const conflicts = [];
  const merged = mergeWorkspacesThreeWay(state(), state(source('SRC-A'), condition('COND-A')),
    state(source('SRC-B'), condition('COND-B')), undefined, conflicts);
  assert.deepEqual(new Set(merged.workItems[0].sources.map((entry) => entry.id)), new Set(['SRC-A','SRC-B']));
  assert.deepEqual(new Set(merged.contracts[0].installments[0].conditions.map((entry) => entry.id)), new Set(['COND-A','COND-B']));
  assert.deepEqual(conflicts, []);
});
