'use strict';

const { and, eq } = require('drizzle-orm');
const { integer, real, sqliteTable, text } = require('drizzle-orm/sqlite-core');
const { zeroDefaultInteger } = require('./column-defaults.cjs');
const { drizzleNodeSqlite } = require('./node-sqlite-driver.cjs');

const contractsDDL = `CREATE TABLE contracts (
  id TEXT PRIMARY KEY NOT NULL, project_id TEXT, direction TEXT, code TEXT, version TEXT, name TEXT,
  vendor TEXT, total_amount REAL, paid_amount REAL, sign_date TEXT, created_by TEXT, updated_by TEXT,
  source TEXT, sort_order INTEGER NOT NULL DEFAULT 0
)`;

const contractRelationsDDL = `
CREATE TABLE contract_modules (
  contract_id TEXT NOT NULL REFERENCES contracts(id) ON DELETE CASCADE,
  module_id TEXT NOT NULL, position INTEGER NOT NULL CHECK(position >= 0), parent_id TEXT, code TEXT NOT NULL,
  code_source TEXT, name TEXT NOT NULL, scope TEXT NOT NULL CHECK(scope IN ('in','out')),
  description TEXT, sort_order REAL, PRIMARY KEY(contract_id,module_id),
  FOREIGN KEY(contract_id,parent_id) REFERENCES contract_modules(contract_id,module_id) DEFERRABLE INITIALLY DEFERRED
);
CREATE TABLE contract_clauses (
  contract_id TEXT NOT NULL REFERENCES contracts(id) ON DELETE CASCADE, position INTEGER NOT NULL CHECK(position >= 0),
  clause_no TEXT, title TEXT, PRIMARY KEY(contract_id,position)
);
CREATE TABLE contract_clause_items (
  contract_id TEXT NOT NULL, clause_position INTEGER NOT NULL CHECK(clause_position >= 0), position INTEGER NOT NULL CHECK(position >= 0), item_id TEXT NOT NULL,
  PRIMARY KEY(contract_id,clause_position,position),
  FOREIGN KEY(contract_id,clause_position) REFERENCES contract_clauses(contract_id,position) ON DELETE CASCADE
);
CREATE TABLE contract_teams (
  contract_id TEXT NOT NULL REFERENCES contracts(id) ON DELETE CASCADE, position INTEGER NOT NULL CHECK(position >= 0),
  team_id TEXT, name TEXT, lead_id TEXT, scope TEXT, PRIMARY KEY(contract_id,position)
);
CREATE TABLE contract_team_members (
  contract_id TEXT NOT NULL, team_position INTEGER NOT NULL CHECK(team_position >= 0), position INTEGER NOT NULL CHECK(position >= 0), person_id TEXT NOT NULL,
  PRIMARY KEY(contract_id,team_position,position),
  FOREIGN KEY(contract_id,team_position) REFERENCES contract_teams(contract_id,position) ON DELETE CASCADE
);
CREATE TABLE contract_installments (
  contract_id TEXT NOT NULL REFERENCES contracts(id) ON DELETE CASCADE, position INTEGER NOT NULL CHECK(position >= 0),
  installment_id TEXT, name TEXT, team_name TEXT, amount REAL, status TEXT, PRIMARY KEY(contract_id,position)
);
CREATE TABLE installment_conditions (
  contract_id TEXT NOT NULL, installment_position INTEGER NOT NULL CHECK(installment_position >= 0), position INTEGER NOT NULL CHECK(position >= 0), text TEXT, met INTEGER CHECK(met IN (0,1)),
  PRIMARY KEY(contract_id,installment_position,position),
  FOREIGN KEY(contract_id,installment_position) REFERENCES contract_installments(contract_id,position) ON DELETE CASCADE
);
CREATE TABLE installment_materials (
  contract_id TEXT NOT NULL, installment_position INTEGER NOT NULL CHECK(installment_position >= 0), kind TEXT NOT NULL CHECK(kind IN ('apply','extra')),
  position INTEGER NOT NULL CHECK(position >= 0), name TEXT, ready INTEGER CHECK(ready IN (0,1)), PRIMARY KEY(contract_id,installment_position,kind,position),
  FOREIGN KEY(contract_id,installment_position) REFERENCES contract_installments(contract_id,position) ON DELETE CASCADE
);
CREATE TABLE installment_invoice_files (
  contract_id TEXT NOT NULL, installment_position INTEGER NOT NULL CHECK(installment_position >= 0), position INTEGER NOT NULL CHECK(position >= 0), label TEXT NOT NULL,
  PRIMARY KEY(contract_id,installment_position,position),
  FOREIGN KEY(contract_id,installment_position) REFERENCES contract_installments(contract_id,position) ON DELETE CASCADE
);
CREATE TABLE contract_attachments (
  contract_id TEXT NOT NULL REFERENCES contracts(id) ON DELETE CASCADE, position INTEGER NOT NULL CHECK(position >= 0),
  attachment_id TEXT, name TEXT, category TEXT, path TEXT, verified INTEGER CHECK(verified IN (0,1)), added_at TEXT, PRIMARY KEY(contract_id,position)
);
CREATE TABLE installment_attachments (
  contract_id TEXT NOT NULL, installment_position INTEGER NOT NULL CHECK(installment_position >= 0), position INTEGER NOT NULL CHECK(position >= 0),
  attachment_id TEXT, name TEXT, category TEXT, path TEXT, verified INTEGER CHECK(verified IN (0,1)), added_at TEXT,
  PRIMARY KEY(contract_id,installment_position,position),
  FOREIGN KEY(contract_id,installment_position) REFERENCES contract_installments(contract_id,position) ON DELETE CASCADE
);
CREATE TABLE installment_payments (
  contract_id TEXT NOT NULL, installment_position INTEGER NOT NULL CHECK(installment_position >= 0), position INTEGER NOT NULL CHECK(position >= 0),
  date TEXT, amount REAL, channel TEXT, note TEXT, PRIMARY KEY(contract_id,installment_position,position),
  FOREIGN KEY(contract_id,installment_position) REFERENCES contract_installments(contract_id,position) ON DELETE CASCADE
);
CREATE TABLE installment_receipts (
  contract_id TEXT NOT NULL, installment_position INTEGER NOT NULL CHECK(installment_position >= 0), position INTEGER NOT NULL CHECK(position >= 0),
  name TEXT, verified INTEGER CHECK(verified IN (0,1)), remaining REAL, PRIMARY KEY(contract_id,installment_position,position),
  FOREIGN KEY(contract_id,installment_position) REFERENCES contract_installments(contract_id,position) ON DELETE CASCADE
);`;

const contractIndexesDDL = `
CREATE INDEX IF NOT EXISTS idx_contracts_project ON contracts(project_id,sort_order);
CREATE INDEX IF NOT EXISTS idx_contract_modules_parent ON contract_modules(contract_id,parent_id,position);
CREATE UNIQUE INDEX IF NOT EXISTS uidx_contract_modules_id ON contract_modules(module_id);
CREATE INDEX IF NOT EXISTS idx_contract_team_members_person ON contract_team_members(person_id);
CREATE INDEX IF NOT EXISTS idx_contract_clause_items_item ON contract_clause_items(item_id);`;

const definitions = [
  ['contracts', ['id'], { id: 'text', project_id: 'text', direction: 'text', code: 'text', version: 'text', name: 'text', vendor: 'text', total_amount: 'real', paid_amount: 'real', sign_date: 'text', created_by: 'text', updated_by: 'text', source: 'text', sort_order: 'int' }],
  ['contract_modules', ['contract_id', 'module_id'], { contract_id: 'text', module_id: 'text', position: 'int', parent_id: 'text', code: 'text', code_source: 'text', name: 'text', scope: 'text', description: 'text', sort_order: 'real' }],
  ['contract_clauses', ['contract_id', 'position'], { contract_id: 'text', position: 'int', clause_no: 'text', title: 'text' }],
  ['contract_clause_items', ['contract_id', 'clause_position', 'position'], { contract_id: 'text', clause_position: 'int', position: 'int', item_id: 'text' }],
  ['contract_teams', ['contract_id', 'position'], { contract_id: 'text', position: 'int', team_id: 'text', name: 'text', lead_id: 'text', scope: 'text' }],
  ['contract_team_members', ['contract_id', 'team_position', 'position'], { contract_id: 'text', team_position: 'int', position: 'int', person_id: 'text' }],
  ['contract_installments', ['contract_id', 'position'], { contract_id: 'text', position: 'int', installment_id: 'text', name: 'text', team_name: 'text', amount: 'real', status: 'text' }],
  ['installment_conditions', ['contract_id', 'installment_position', 'position'], { contract_id: 'text', installment_position: 'int', position: 'int', text: 'text', met: 'int' }],
  ['installment_materials', ['contract_id', 'installment_position', 'kind', 'position'], { contract_id: 'text', installment_position: 'int', kind: 'text', position: 'int', name: 'text', ready: 'int' }],
  ['installment_invoice_files', ['contract_id', 'installment_position', 'position'], { contract_id: 'text', installment_position: 'int', position: 'int', label: 'text' }],
  ['contract_attachments', ['contract_id', 'position'], { contract_id: 'text', position: 'int', attachment_id: 'text', name: 'text', category: 'text', path: 'text', verified: 'int', added_at: 'text' }],
  ['installment_attachments', ['contract_id', 'installment_position', 'position'], { contract_id: 'text', installment_position: 'int', position: 'int', attachment_id: 'text', name: 'text', category: 'text', path: 'text', verified: 'int', added_at: 'text' }],
  ['installment_payments', ['contract_id', 'installment_position', 'position'], { contract_id: 'text', installment_position: 'int', position: 'int', date: 'text', amount: 'real', channel: 'text', note: 'text' }],
  ['installment_receipts', ['contract_id', 'installment_position', 'position'], { contract_id: 'text', installment_position: 'int', position: 'int', name: 'text', verified: 'int', remaining: 'real' }],
].map(([name, keys, fields]) => {
  const columns = Object.fromEntries(Object.entries(fields).map(([key, type]) => [key,
    name === 'contracts' && key === 'sort_order' ? zeroDefaultInteger(key)
      : type === 'int' ? integer(key) : type === 'real' ? real(key) : text(key)]));
  return { name, keys, table: sqliteTable(name, columns) };
});

const byName = Object.fromEntries(definitions.map((definition) => [definition.name, definition]));
const ownedTables = definitions.slice(1);

const mainFields = {
  projectId: 'project_id', direction: 'direction', code: 'code', version: 'version', name: 'name',
  vendor: 'vendor', totalAmount: 'total_amount', paidAmount: 'paid_amount', signDate: 'sign_date',
  createdBy: 'created_by', updatedBy: 'updated_by', source: 'source',
};
const moduleFields = { codeSource: 'code_source', description: 'description', sortOrder: 'sort_order' };
const attachmentFields = { id: 'attachment_id', name: 'name', category: 'category', path: 'path', verified: 'verified', addedAt: 'added_at' };
const contractFields = new Set(['id', ...Object.keys(mainFields), 'modules', 'clauses', 'teams', 'attachments', 'installments']);
const moduleAllowed = new Set(['id', 'contractId', 'parentId', 'code', 'codeSource', 'name', 'scope', 'description', 'sortOrder']);
const clauseAllowed = new Set(['no', 'title', 'linkedItemIds']);
const teamAllowed = new Set(['id', 'name', 'leadId', 'memberIds', 'scope']);
const attachmentAllowed = new Set(Object.keys(attachmentFields));
const installmentAllowed = new Set([
  'id', 'name', 'teamName', 'amount', 'status', 'conditions',
  'applyMaterials', 'extraMaterials', 'invoiceFiles', 'attachments', 'payments', 'receipts',
]);

function contractTableState(connection) {
  const columns = connection.prepare("PRAGMA table_info('contracts')").all();
  if (!columns.length) return 'missing';
  return columns.some((column) => column.name === 'payload') ? 'legacy' : 'relational';
}

function assertRelationalContracts(connection) {
  const state = contractTableState(connection);
  if (state === 'legacy') throw new Error('检测到历史 payload 格式表，当前版本仅支持纯关系型数据库，请重建数据库。');
  if (state === 'missing') throw new Error('合同表尚未初始化。');
}

function checkObject(value, allowed, label) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(`${label}不是对象，无法安全保存。`);
  for (const key of Object.keys(value)) {
    if (!allowed.has(key) && value[key] !== undefined) throw new Error(`${label}包含尚未映射的字段 ${key}，已保留原始数据库。`);
  }
}

function checkScalar(value, type, label, allowNull = false) {
  if (value === undefined || (allowNull && value === null)) return;
  if (type === 'number' ? (typeof value !== 'number' || !Number.isFinite(value)) : typeof value !== type) {
    throw new Error(`${label}的类型或数值无效，无法安全保存。`);
  }
}

function list(value, label) {
  if (value === undefined) return [];
  if (!Array.isArray(value)) throw new Error(`${label}不是数组，无法安全保存。`);
  return value;
}

function checkStrings(obj, names, label) { for (const name of names) checkScalar(obj[name], 'string', `${label}.${name}`); }
function checkBoolean(obj, names, label) { for (const name of names) checkScalar(obj[name], 'boolean', `${label}.${name}`); }
function checkNumbers(obj, names, label) { for (const name of names) checkScalar(obj[name], 'number', `${label}.${name}`); }

function validateAttachment(att, label) {
  checkObject(att, attachmentAllowed, label);
  checkStrings(att, ['id', 'name', 'category', 'path', 'addedAt'], label);
  checkBoolean(att, ['verified'], label);
}

function validateModuleTree(modules, contractId) {
  const byId = new Map();
  for (const module of modules) {
    checkObject(module, moduleAllowed, `合同 ${contractId} 功能模块`);
    if (typeof module.id !== 'string' || !module.id) throw new Error(`合同 ${contractId} 存在缺少 ID 的功能模块。`);
    if (byId.has(module.id)) throw new Error(`合同 ${contractId} 的功能模块 ${module.id} 重号，无法安全保存。`);
    if (module.contractId !== undefined && module.contractId !== '' && module.contractId !== contractId) {
      throw new Error(`功能模块 ${module.id} 的合同归属不一致。`);
    }
    checkStrings(module, ['contractId', 'code', 'codeSource', 'name', 'scope', 'description'], `功能模块 ${module.id}`);
    checkNumbers(module, ['sortOrder'], `功能模块 ${module.id}`);
    if (module.parentId !== undefined && module.parentId !== null && typeof module.parentId !== 'string') {
      throw new Error(`功能模块 ${module.id} 的父级无效。`);
    }
    if (module.codeSource !== undefined && !['explicit', 'auto'].includes(module.codeSource)) {
      throw new Error(`功能模块 ${module.id} 的编码来源无效。`);
    }
    if (module.scope !== undefined && !['in', 'out'].includes(module.scope)) {
      throw new Error(`功能模块 ${module.id} 的合同内外标识无效。`);
    }
    byId.set(module.id, module);
  }
  const done = new Set();
  for (const start of modules) {
    const path = [];
    const currentPath = new Set();
    let node = start;
    while (node && !done.has(node.id)) {
      if (currentPath.has(node.id)) throw new Error(`合同 ${contractId} 的功能模块存在父级循环。`);
      path.push(node.id);
      currentPath.add(node.id);
      if (node.parentId === null || node.parentId === undefined) break;
      if (!byId.has(node.parentId)) throw new Error(`功能模块 ${node.id} 的父级 ${node.parentId} 不存在。`);
      node = byId.get(node.parentId);
    }
    for (const id of path) done.add(id);
  }
}

function validateContract(contract, id) {
  checkObject(contract, contractFields, '合同');
  if (typeof id !== 'string' || !id || contract.id !== id) throw new Error('合同 ID 缺失或与数据库主键不一致。');
  checkStrings(contract, ['projectId', 'direction', 'code', 'version', 'name', 'vendor', 'signDate', 'createdBy', 'updatedBy', 'source'], `合同 ${id}`);
  checkNumbers(contract, ['totalAmount', 'paidAmount'], `合同 ${id}`);
  const modules = list(contract.modules, `合同 ${id} 的功能模块`);
  validateModuleTree(modules, id);
  for (const clause of list(contract.clauses, `合同 ${id} 的条款`)) {
    checkObject(clause, clauseAllowed, `合同 ${id} 条款`);
    checkStrings(clause, ['no', 'title'], `合同 ${id} 条款`);
    for (const item of list(clause.linkedItemIds, '条款关联事项')) checkScalar(item, 'string', '条款关联事项');
  }
  for (const team of list(contract.teams, `合同 ${id} 的团队`)) {
    checkObject(team, teamAllowed, `合同 ${id} 团队`);
    checkStrings(team, ['id', 'name', 'leadId', 'scope'], `合同 ${id} 团队`);
    for (const person of list(team.memberIds, '团队成员')) checkScalar(person, 'string', '团队成员');
  }
  for (const att of list(contract.attachments, `合同 ${id} 附件`)) validateAttachment(att, `合同 ${id} 附件`);
  for (const installment of list(contract.installments, `合同 ${id} 付款批次`)) {
    const label = `合同 ${id} 付款批次`;
    checkObject(installment, installmentAllowed, label);
    checkStrings(installment, ['id', 'name', 'teamName', 'status'], label);
    if (!Object.hasOwn(installment, 'amount')) throw new Error(`${label}缺少金额，无法安全保存。`);
    checkScalar(installment.amount, 'number', `${label}.amount`, true);
    for (const c of list(installment.conditions, `${label}条件`)) {
      checkObject(c, new Set(['text', 'met']), `${label}条件`);
      checkStrings(c, ['text'], label);
      checkBoolean(c, ['met'], label);
    }
    for (const key of ['applyMaterials', 'extraMaterials']) {
      for (const m of list(installment[key], `${label}材料`)) {
        checkObject(m, new Set(['name', 'ready']), `${label}材料`);
        checkStrings(m, ['name'], label);
        checkBoolean(m, ['ready'], label);
      }
    }
    for (const file of list(installment.invoiceFiles, `${label}发票`)) checkScalar(file, 'string', `${label}发票`);
    for (const att of list(installment.attachments, `${label}附件`)) validateAttachment(att, `${label}附件`);
    for (const pay of list(installment.payments, `${label}流水`)) {
      checkObject(pay, new Set(['date', 'amount', 'channel', 'note']), `${label}流水`);
      checkStrings(pay, ['date', 'channel', 'note'], label);
      checkNumbers(pay, ['amount'], label);
    }
    for (const receipt of list(installment.receipts, `${label}回单`)) {
      checkObject(receipt, new Set(['name', 'verified', 'remaining']), `${label}回单`);
      checkStrings(receipt, ['name'], label);
      checkBoolean(receipt, ['verified'], label);
      checkNumbers(receipt, ['remaining'], label);
    }
  }
  return contract;
}

function toDb(value) {
  if (value === undefined || value === null) return null;
  return typeof value === 'boolean' ? Number(value) : value;
}

function projectScalars(object, mapping) {
  return Object.fromEntries(Object.entries(mapping).map(([name, column]) => [column, toDb(object[name])]));
}

function fromScalars(row, mapping, booleanNames = []) {
  const value = {};
  for (const [name, column] of Object.entries(mapping)) {
    if (row[column] !== null && row[column] !== undefined) value[name] = booleanNames.includes(name) ? Boolean(row[column]) : row[column];
  }
  return value;
}

function canonicalContract(contract) {
  const result = { id: contract.id, ...fromScalars(projectScalars(contract, mainFields), mainFields) };
  result.modules = list(contract.modules, '功能模块').map((module) => ({
    id: module.id,
    contractId: module.contractId || contract.id,
    parentId: module.parentId ?? null,
    code: module.code ?? '',
    name: module.name ?? '',
    scope: module.scope ?? 'in',
    ...fromScalars(projectScalars(module, moduleFields), moduleFields),
  }));
  result.clauses = list(contract.clauses, '条款').map((clause) => ({
    ...fromScalars(projectScalars(clause, { no: 'clause_no', title: 'title' }), { no: 'clause_no', title: 'title' }),
    linkedItemIds: list(clause.linkedItemIds, '条款事项').slice(),
  }));
  const teams = list(contract.teams, '团队').map((team) => ({
    ...fromScalars(projectScalars(team, { id: 'team_id', name: 'name', leadId: 'lead_id', scope: 'scope' }), { id: 'team_id', name: 'name', leadId: 'lead_id', scope: 'scope' }),
    memberIds: list(team.memberIds, '团队成员').slice(),
  }));
  if (teams.length) result.teams = teams;
  const attachments = list(contract.attachments, '合同附件').map((att) => fromScalars(projectScalars(att, attachmentFields), attachmentFields, ['verified']));
  if (attachments.length) result.attachments = attachments;
  result.installments = list(contract.installments, '付款批次').map((installment) => {
    const entry = {
      ...fromScalars(projectScalars(installment, { id: 'installment_id', name: 'name', teamName: 'team_name', status: 'status' }), { id: 'installment_id', name: 'name', teamName: 'team_name', status: 'status' }),
      amount: installment.amount,
    };
    entry.conditions = list(installment.conditions, '付款条件').map((condition) => fromScalars(projectScalars(condition, { text: 'text', met: 'met' }), { text: 'text', met: 'met' }, ['met']));
    entry.applyMaterials = list(installment.applyMaterials, '付款申请材料').map((material) => fromScalars(projectScalars(material, { name: 'name', ready: 'ready' }), { name: 'name', ready: 'ready' }, ['ready']));
    const extra = list(installment.extraMaterials, '额外材料').map((material) => fromScalars(projectScalars(material, { name: 'name', ready: 'ready' }), { name: 'name', ready: 'ready' }, ['ready']));
    if (extra.length) entry.extraMaterials = extra;
    const invoice = list(installment.invoiceFiles, '发票文件').slice();
    if (invoice.length) entry.invoiceFiles = invoice;
    const batchAttachments = list(installment.attachments, '批次附件').map((att) => fromScalars(projectScalars(att, attachmentFields), attachmentFields, ['verified']));
    if (batchAttachments.length) entry.attachments = batchAttachments;
    entry.payments = list(installment.payments, '收付款流水').map((payment) => fromScalars(projectScalars(payment, { date: 'date', amount: 'amount', channel: 'channel', note: 'note' }), { date: 'date', amount: 'amount', channel: 'channel', note: 'note' }));
    entry.receipts = list(installment.receipts, '回单').map((receipt) => fromScalars(projectScalars(receipt, { name: 'name', verified: 'verified', remaining: 'remaining' }), { name: 'name', verified: 'verified', remaining: 'remaining' }, ['verified']));
    return entry;
  });
  return result;
}

function contractRows(contract, sortOrder) {
  const grouped = Object.fromEntries(definitions.map(({ name }) => [name, []]));
  const id = contract.id;
  grouped.contracts.push({ id, ...projectScalars(contract, mainFields), sort_order: sortOrder });
  list(contract.modules, '功能模块').forEach((module, position) => grouped.contract_modules.push({
    contract_id: id,
    module_id: module.id,
    position,
    parent_id: module.parentId ?? null,
    code: module.code ?? '',
    name: module.name ?? '',
    scope: module.scope ?? 'in',
    ...projectScalars(module, moduleFields),
  }));
  list(contract.clauses, '条款').forEach((clause, position) => {
    grouped.contract_clauses.push({ contract_id: id, position, ...projectScalars(clause, { no: 'clause_no', title: 'title' }) });
    list(clause.linkedItemIds, '条款事项').forEach((item, index) => grouped.contract_clause_items.push({ contract_id: id, clause_position: position, position: index, item_id: item }));
  });
  list(contract.teams, '团队').forEach((team, position) => {
    grouped.contract_teams.push({ contract_id: id, position, ...projectScalars(team, { id: 'team_id', name: 'name', leadId: 'lead_id', scope: 'scope' }) });
    list(team.memberIds, '团队成员').forEach((person, index) => grouped.contract_team_members.push({ contract_id: id, team_position: position, position: index, person_id: person }));
  });
  list(contract.attachments, '合同附件').forEach((att, position) => grouped.contract_attachments.push({ contract_id: id, position, ...projectScalars(att, attachmentFields) }));
  list(contract.installments, '付款批次').forEach((ins, position) => {
    grouped.contract_installments.push({ contract_id: id, position, ...projectScalars(ins, { id: 'installment_id', name: 'name', teamName: 'team_name', amount: 'amount', status: 'status' }) });
    list(ins.conditions, '付款条件').forEach((entry, index) => grouped.installment_conditions.push({ contract_id: id, installment_position: position, position: index, ...projectScalars(entry, { text: 'text', met: 'met' }) }));
    for (const [key, kind] of [['applyMaterials', 'apply'], ['extraMaterials', 'extra']]) {
      list(ins[key], '付款材料').forEach((entry, index) => grouped.installment_materials.push({ contract_id: id, installment_position: position, kind, position: index, ...projectScalars(entry, { name: 'name', ready: 'ready' }) }));
    }
    list(ins.invoiceFiles, '发票').forEach((entry, index) => grouped.installment_invoice_files.push({ contract_id: id, installment_position: position, position: index, label: entry }));
    list(ins.attachments, '批次附件').forEach((entry, index) => grouped.installment_attachments.push({ contract_id: id, installment_position: position, position: index, ...projectScalars(entry, attachmentFields) }));
    list(ins.payments, '流水').forEach((entry, index) => grouped.installment_payments.push({ contract_id: id, installment_position: position, position: index, ...projectScalars(entry, { date: 'date', amount: 'amount', channel: 'channel', note: 'note' }) }));
    list(ins.receipts, '回单').forEach((entry, index) => grouped.installment_receipts.push({ contract_id: id, installment_position: position, position: index, ...projectScalars(entry, { name: 'name', verified: 'verified', remaining: 'remaining' }) }));
  });
  return grouped;
}

function groupRows(rows, keys) {
  const grouped = new Map();
  for (const row of rows) {
    const key = JSON.stringify(keys.map((name) => row[name]));
    if (!grouped.has(key)) grouped.set(key, []);
    grouped.get(key).push(row);
  }
  for (const values of grouped.values()) values.sort((a, b) => a.position - b.position);
  return (...values) => grouped.get(JSON.stringify(values)) || [];
}

function decodeContracts(rows) {
  const modules = groupRows(rows.contract_modules, ['contract_id']);
  const clauses = groupRows(rows.contract_clauses, ['contract_id']);
  const clauseItems = groupRows(rows.contract_clause_items, ['contract_id', 'clause_position']);
  const teams = groupRows(rows.contract_teams, ['contract_id']);
  const teamMembers = groupRows(rows.contract_team_members, ['contract_id', 'team_position']);
  const installments = groupRows(rows.contract_installments, ['contract_id']);
  const conditions = groupRows(rows.installment_conditions, ['contract_id', 'installment_position']);
  const materials = groupRows(rows.installment_materials, ['contract_id', 'installment_position', 'kind']);
  const invoices = groupRows(rows.installment_invoice_files, ['contract_id', 'installment_position']);
  const contractAtts = groupRows(rows.contract_attachments, ['contract_id']);
  const batchAtts = groupRows(rows.installment_attachments, ['contract_id', 'installment_position']);
  const payments = groupRows(rows.installment_payments, ['contract_id', 'installment_position']);
  const receipts = groupRows(rows.installment_receipts, ['contract_id', 'installment_position']);
  return rows.contracts.sort((a, b) => a.sort_order - b.sort_order).map((row) => {
    const id = row.id;
    const contract = { id, ...fromScalars(row, mainFields) };
    contract.modules = modules(id).map((module) => ({
      id: module.module_id,
      contractId: id,
      parentId: module.parent_id,
      code: module.code,
      name: module.name,
      scope: module.scope,
      ...fromScalars(module, moduleFields),
    }));
    contract.clauses = clauses(id).map((clause) => ({
      ...fromScalars(clause, { no: 'clause_no', title: 'title' }),
      linkedItemIds: clauseItems(id, clause.position).map((item) => item.item_id),
    }));
    const teamRows = teams(id).map((team) => ({
      ...fromScalars(team, { id: 'team_id', name: 'name', leadId: 'lead_id', scope: 'scope' }),
      memberIds: teamMembers(id, team.position).map((member) => member.person_id),
    }));
    if (teamRows.length) contract.teams = teamRows;
    const atts = contractAtts(id).map((att) => fromScalars(att, attachmentFields, ['verified']));
    if (atts.length) contract.attachments = atts;
    contract.installments = installments(id).map((ins) => {
      const ip = ins.position;
      const entry = {
        ...fromScalars(ins, { id: 'installment_id', name: 'name', teamName: 'team_name', status: 'status' }),
        amount: ins.amount,
      };
      entry.conditions = conditions(id, ip).map((c) => fromScalars(c, { text: 'text', met: 'met' }, ['met']));
      entry.applyMaterials = materials(id, ip, 'apply').map((m) => fromScalars(m, { name: 'name', ready: 'ready' }, ['ready']));
      const extra = materials(id, ip, 'extra').map((m) => fromScalars(m, { name: 'name', ready: 'ready' }, ['ready']));
      if (extra.length) entry.extraMaterials = extra;
      const invoice = invoices(id, ip).map((e) => e.label);
      if (invoice.length) entry.invoiceFiles = invoice;
      const attachments = batchAtts(id, ip).map((e) => fromScalars(e, attachmentFields, ['verified']));
      if (attachments.length) entry.attachments = attachments;
      entry.payments = payments(id, ip).map((pay) => fromScalars(pay, { date: 'date', amount: 'amount', channel: 'channel', note: 'note' }));
      entry.receipts = receipts(id, ip).map((rec) => fromScalars(rec, { name: 'name', verified: 'verified', remaining: 'remaining' }, ['verified']));
      return entry;
    });
    return contract;
  });
}

function readContracts(connection) {
  const state = contractTableState(connection);
  if (state === 'missing') return [];
  if (state === 'legacy') throw new Error('检测到历史 payload 格式表，当前版本仅支持纯关系型数据库，请重建数据库。');
  const db = drizzleNodeSqlite(connection);
  const rows = Object.fromEntries(definitions.map(({ name, table }) => [name, db.select().from(table).all()]));
  return decodeContracts(rows);
}

function keyOf(definition, row) { return JSON.stringify(definition.keys.map((key) => row[key])); }
function keyCondition(definition, row) { return and(...definition.keys.map((key) => eq(definition.table[key], row[key]))); }

function existingRows(db, definition, contractId) {
  return db.select().from(definition.table).where(eq(definition.table.contract_id, contractId)).all();
}

function deleteMissing(db, definition, before, after) {
  const desired = new Set(after.map((row) => keyOf(definition, row)));
  for (const row of before) {
    if (!desired.has(keyOf(definition, row))) db.delete(definition.table).where(keyCondition(definition, row)).run();
  }
}

function insertOrUpdate(db, definition, before, after) {
  const old = new Map(before.map((row) => [keyOf(definition, row), row]));
  for (const row of after) {
    const previous = old.get(keyOf(definition, row));
    if (!previous) {
      db.insert(definition.table).values(row).run();
      continue;
    }
    const changes = Object.fromEntries(Object.entries(row).filter(([key, value]) => !definition.keys.includes(key) && !Object.is(previous[key], value)));
    if (Object.keys(changes).length) db.update(definition.table).set(changes).where(keyCondition(definition, row)).run();
  }
}

function withContractTransaction(connection, callback) {
  if (connection.isTransaction) return callback();
  connection.exec('BEGIN IMMEDIATE');
  try {
    const result = callback();
    connection.exec('COMMIT');
    return result;
  } catch (error) {
    if (connection.isTransaction) {
      try { connection.exec('ROLLBACK'); } catch { /* preserve original */ }
    }
    throw error;
  }
}

function upsertContract(connection, contract, sortOrder, options = {}) {
  assertRelationalContracts(connection);
  const input = contract;
  const id = options.rowId === undefined ? input?.id : options.rowId;
  validateContract(input, id);
  if (!Number.isSafeInteger(sortOrder)) throw new Error('合同排序值无效。');
  return withContractTransaction(connection, () => {
    const findOwner = connection.prepare('SELECT contract_id FROM contract_modules WHERE module_id=? AND contract_id<>? LIMIT 1');
    for (const module of input.modules || []) {
      const owner = findOwner.get(module.id, id);
      if (owner) throw new Error(`功能模块 ${module.id} 已属于合同 ${owner.contract_id}，跨合同重号会造成工时统计歧义，已阻止保存。`);
    }
    const db = drizzleNodeSqlite(connection);
    const main = byName.contracts;
    const currentMain = db.select().from(main.table).where(eq(main.table.id, id)).all();
    const effectiveSort = currentMain.length && !options.updateSortOrder ? currentMain[0].sort_order : sortOrder;
    const desired = contractRows(input, effectiveSort);
    insertOrUpdate(db, main, currentMain, desired.contracts);
    const before = Object.fromEntries(ownedTables.map((definition) => [definition.name, existingRows(db, definition, id)]));
    for (const definition of [...ownedTables].reverse()) deleteMissing(db, definition, before[definition.name], desired[definition.name]);
    for (const definition of ownedTables) insertOrUpdate(db, definition, before[definition.name], desired[definition.name]);
  });
}

function deleteContract(connection, id) {
  assertRelationalContracts(connection);
  return withContractTransaction(connection, () => {
    const db = drizzleNodeSqlite(connection);
    for (const definition of [...ownedTables].reverse()) {
      db.delete(definition.table).where(eq(definition.table.contract_id, id)).run();
    }
    db.delete(byName.contracts.table).where(eq(byName.contracts.table.id, id)).run();
  });
}

module.exports = {
  contractsDDL,
  contractRelationsDDL,
  contractIndexesDDL,
  contractTableState,
  readContracts,
  upsertContract,
  deleteContract,
  validateContract,
  canonicalContract,
};
