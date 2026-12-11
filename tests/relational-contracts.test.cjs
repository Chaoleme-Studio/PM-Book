'use strict';
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { DatabaseSync } = require('node:sqlite');
const {
  contractsDDL,
  contractRelationsDDL,
  contractIndexesDDL,
  contractTableState,
  readContracts,
  upsertContract,
  deleteContract,
} = require('../packages/sqlite/src/relational-contracts.cjs');
const { ensureWorkspaceSchema } = require('../packages/sqlite/src/migrations.cjs');

function distinctFixture(id) {
  const value = fixture(id);
  value.modules[0].id = 'MOD-3';
  value.modules[1].id = 'MOD-4';
  value.modules[1].parentId = 'MOD-3';
  return value;
}

function fixture(id = 'CT-1') {
  return {
    id, projectId: 'P-1', direction: 'receivable', code: 'HT-001', version: 'V1', name: '合同', vendor: '甲方',
    totalAmount: 2000.123456789, paidAmount: 1.000000000001, signDate: '2026-12-10', createdBy: 'agent', updatedBy: 'user', source: 'cli',
    modules: [
      { id: 'MOD-1', contractId: id, parentId: null, code: '01', codeSource: 'explicit', name: '商品', scope: 'in', description: '原始需求', sortOrder: 1 },
      { id: 'MOD-2', contractId: id, parentId: 'MOD-1', code: '01.02', name: '标准化', scope: 'out', sortOrder: 2 },
    ],
    clauses: [{ no: '一', title: '条款', linkedItemIds: ['WI-1', 'WI-1', 'WI-2'] }],
    teams: [{ id: 'T-1', name: '团队', leadId: 'U-1', memberIds: ['U-1', 'U-deleted', 'U-1'], scope: '范围' }],
    attachments: [{ id: 'A-1', name: '合同.pdf', category: '合同扫描件', path: '\\\\srv\\share\\合同.pdf', verified: false, addedAt: '2026-12-10' }],
    installments: [{
      id: 'I-1', name: '首付款', teamName: '团队', amount: null, status: '未填写',
      conditions: [{ text: '验收', met: false }, { text: '签字', met: true }],
      applyMaterials: [{ name: '申请单', ready: true }],
      extraMaterials: [{ name: '材料', ready: false }],
      attachments: [
        { id: 'BA-1', name: '凭证', category: '其他材料', path: '/tmp/only-a-string', verified: true },
        { id: 'INV-1', name: '发票.pdf', category: '发票', path: '/tmp/invoice.pdf', verified: false },
        { id: 'REC-1', name: '回单.pdf', category: '银行回单', path: '/tmp/receipt.pdf', verified: true },
      ],
      payments: [{ date: '2026-12-01', amount: 0.1, channel: '银行', note: '首期' }, { date: '2026-12-02', amount: 100.005, channel: '银行', note: '次期' }],
    }],
  };
}

test('incremental updates, reparenting, insertion and deletion preserve files and unrelated contract rows', () => {
  const db = new DatabaseSync(':memory:');
  try {
    db.exec('PRAGMA foreign_keys=ON');
    db.exec(contractsDDL);
    db.exec(contractRelationsDDL);
    db.exec(contractIndexesDDL);
    assert.equal(contractTableState(db), 'relational');
    const a = fixture('CT-1');
    const b = distinctFixture('CT-2');
    upsertContract(db, a, 0);
    upsertContract(db, b, 1);
    db.exec("CREATE TABLE files(id TEXT PRIMARY KEY,path TEXT);INSERT INTO files VALUES('F-1','actual/path');CREATE TABLE audit(table_name TEXT);CREATE TRIGGER audit_modules_update AFTER UPDATE ON contract_modules BEGIN INSERT INTO audit VALUES('modules'); END;CREATE TRIGGER audit_modules_delete AFTER DELETE ON contract_modules BEGIN INSERT INTO audit VALUES('modules-delete'); END;");
    upsertContract(db, { ...a, name: '合同重命名' }, 3);
    assert.equal(db.prepare('select count(*) n from audit').get().n, 0);
    assert.equal(db.prepare('select sort_order from contracts where id=?').get('CT-1').sort_order, 0);
    const changed = structuredClone(a);
    changed.modules[1].parentId = null;
    changed.installments[0].payments[1].amount = 888.99;
    changed.attachments[0].path = 'D:\\new\\file.docx';
    upsertContract(db, changed, 0, { updateSortOrder: true });
    assert.deepEqual(readContracts(db)[0], changed);
    assert.deepEqual(readContracts(db)[1], b);
    deleteContract(db, 'CT-1');
    assert.deepEqual(readContracts(db), [b]);
    assert.equal(db.prepare('select count(*) n from files').get().n, 1);
    assert.equal(db.prepare('PRAGMA foreign_key_check').all().length, 0);
  } finally {
    db.close();
  }
});

test('ambiguous modules, missing parents, cycles, unknown fields or legacy payload tables abort safely', () => {
  const invalid = [
    (x) => x.modules.push({ ...x.modules[0] }),
    (x) => { x.modules[1].parentId = 'MISSING'; },
    (x) => { x.modules[0].parentId = 'MOD-2'; },
    (x) => { x.modules[0].contractId = 'wrong'; },
    (x) => { x.installments[0].payments[0].unknown = 'keep'; },
    (x) => { x.modules[0].unmapped = 'keep'; },
  ];
  for (const mutate of invalid) {
    const db = new DatabaseSync(':memory:');
    try {
      db.exec('PRAGMA foreign_keys=ON');
      db.exec(contractsDDL);
      db.exec(contractRelationsDDL);
      db.exec(contractIndexesDDL);
      const c = fixture();
      mutate(c);
      assert.throws(() => upsertContract(db, c, 0));
      assert.deepEqual(readContracts(db), []);
    } finally {
      db.close();
    }
  }
  const legacy = new DatabaseSync(':memory:');
  try {
    legacy.exec('CREATE TABLE contracts(id TEXT PRIMARY KEY,project_id TEXT NOT NULL,direction TEXT NOT NULL,sort_order INTEGER NOT NULL,payload TEXT NOT NULL)');
    assert.equal(contractTableState(legacy), 'legacy');
    assert.throws(() => readContracts(legacy), /payload/);
    assert.throws(() => ensureWorkspaceSchema(legacy), /payload/);
  } finally {
    legacy.close();
  }
});

test('batch attachment SQL failure rolls back parent, modules and files on standalone write', () => {
  const db = new DatabaseSync(':memory:');
  try {
    db.exec('PRAGMA foreign_keys=ON');
    db.exec(contractsDDL);
    db.exec(contractRelationsDDL);
    const base = fixture();
    upsertContract(db, base, 0);
    db.exec("CREATE TRIGGER reject_batch BEFORE INSERT ON installment_attachments WHEN new.name='forbidden' BEGIN SELECT RAISE(ABORT,'blocked'); END");
    const changed = structuredClone(base);
    changed.name = 'should roll back';
    changed.modules[0].name = 'also rollback';
    changed.installments[0].attachments.push({ id: 'new', name: 'forbidden', category: '其他材料', verified: false });
    assert.throws(() => upsertContract(db, changed, 0), /blocked/);
    assert.equal(db.isTransaction, false);
    assert.deepEqual(readContracts(db), [base]);
  } finally {
    db.close();
  }
});

test('deleting a module and promoting its child preserves the original child and module tree', () => {
  const db = new DatabaseSync(':memory:');
  try {
    db.exec('PRAGMA foreign_keys=ON');
    db.exec(contractsDDL);
    db.exec(contractRelationsDDL);
    const base = fixture();
    upsertContract(db, base, 0);
    const changed = structuredClone(base);
    changed.modules = changed.modules.slice(1);
    changed.modules[0].parentId = null;
    upsertContract(db, changed, 0);
    assert.deepEqual(readContracts(db), [changed]);
    assert.equal(db.prepare('pragma foreign_key_check').all().length, 0);
  } finally {
    db.close();
  }
});

test('large module trees and attachment lists avoid SQLite batch parameter limits', { timeout: 120000 }, () => {
  const db = new DatabaseSync(':memory:');
  try {
    db.exec('PRAGMA foreign_keys=ON');
    db.exec(contractsDDL);
    db.exec(contractRelationsDDL);
    const c = fixture();
    c.modules = Array.from({ length: 1100 }, (_, index) => ({
      id: `MOD-${index}`,
      contractId: c.id,
      parentId: index === 0 ? null : `MOD-${index - 1}`,
      code: String(index),
      name: `层级${index}`,
      scope: 'in',
    }));
    c.installments[0].attachments = Array.from({ length: 12000 }, (_, index) => ({ id: `A-${index}`, name: `票据-${index}.pdf` }));
    upsertContract(db, c, 0);
    const read = readContracts(db)[0];
    assert.equal(read.modules.length, 1100);
    assert.equal(read.modules[1099].parentId, 'MOD-1098');
    assert.equal(read.installments[0].attachments.length, 12000);
    assert.equal(read.installments[0].attachments[11999].name, '票据-11999.pdf');
    assert.equal(db.prepare('PRAGMA foreign_key_check').all().length, 0);
  } finally {
    db.close();
  }
});

test('cross-contract module ID collisions abort current writes without changing either contract', () => {
  const active = new DatabaseSync(':memory:');
  try {
    active.exec('PRAGMA foreign_keys=ON');
    active.exec(contractsDDL);
    active.exec(contractRelationsDDL);
    active.exec(contractIndexesDDL);
    const a = fixture('CT-1');
    const b = fixture('CT-2');
    upsertContract(active, a, 0);
    assert.throws(() => upsertContract(active, b, 1), /MOD-1.*CT-1/);
    assert.deepEqual(readContracts(active), [a]);
    assert.throws(() => active.prepare('INSERT INTO contract_modules(contract_id,module_id,position,code,name,scope) VALUES(?,?,?,?,?,?)').run('CT-1', 'MOD-1', 9, '', 'dup', 'in'), /UNIQUE/);
  } finally {
    active.close();
  }
});
