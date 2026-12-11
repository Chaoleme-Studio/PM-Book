'use strict';

const { asc, inArray, sql } = require('drizzle-orm');
const { drizzleNodeSqlite } = require('./node-sqlite-driver.cjs');
const { workItemsTable: items } = require('./work-items.cjs');
const { contractTable: contractsTable, contractModulesTable: modulesTable } = require('./relational-contracts.cjs');
const { projectsTable } = require('./projects.cjs');
const { peopleTable } = require('./people.cjs');

function tableExists(db, name) {
  return Boolean(db.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = ?").get(name));
}

function batches(values, size = 400) {
  const result = [];
  for (let i = 0; i < values.length; i += size) result.push(values.slice(i, i + size));
  return result;
}

/**
 * Load only the item ancestry and contract/module fields that can influence the
 * supplied worklogs' attribution. When completeModules is set, include the
 * selected contracts' module trees for the existing hierarchy rollup.
 * The caller must hold the same read transaction used to select the worklogs.
 */
function loadAttributionContext(db, worklogs, { completeModules = false } = {}) {
  const orm = drizzleNodeSqlite(db);
  const itemById = new Map();
  const visited = new Set();
  let pending = [...new Set(worklogs.map((row) => row.itemId).filter(Boolean))];
  if (!tableExists(db, 'work_items')) pending = [];
  while (pending.length) {
    const current = pending.filter((id) => !visited.has(id));
    if (!current.length) break;
    for (const id of current) visited.add(id);
    pending = [];
    for (const ids of batches(current)) {
      const rows = orm.select({
        id: items.id, projectId: items.projectId, parentId: items.parentId,
        contractId: items.contractId, contractRefId: items.contractRefId,
        contractModuleId: items.contractModuleId, contractScope: items.contractScope,
        attributionMode: items.attributionMode, attributionBoundary: items.attributionBoundary,
      }).from(items).where(inArray(items.id, ids)).all();
      for (const row of rows) {
        const item = {
          id: row.id, projectId: row.projectId || '', parentId: row.parentId || undefined,
          contractId: row.contractId || undefined,
          contractRef: row.contractRefId ? { contractId: row.contractRefId } : undefined,
          contractModuleId: row.contractModuleId || undefined,
          contractScope: row.contractScope || undefined,
          attributionMode: row.attributionMode || undefined,
          attributionBoundary: Boolean(row.attributionBoundary),
        };
        itemById.set(item.id, item);
        if (item.parentId && !visited.has(item.parentId)) pending.push(item.parentId);
      }
    }
  }

  const contractIds = new Set();
  const moduleIds = new Set();
  for (const row of [...worklogs, ...itemById.values()]) {
    if (row.contractId) contractIds.add(row.contractId);
    if (row.contractRef?.contractId) contractIds.add(row.contractRef.contractId);
    if (row.contractModuleId) moduleIds.add(row.contractModuleId);
  }
  let moduleRows = [];
  if (tableExists(db, 'contract_modules')) {
    for (const ids of batches([...moduleIds])) {
      moduleRows.push(...orm.select().from(modulesTable).where(inArray(modulesTable.module_id, ids)).all());
    }
  }
  for (const module of moduleRows) contractIds.add(module.contract_id);
  const contractRows = [];
  if (tableExists(db, 'contracts')) {
    for (const ids of batches([...contractIds])) {
      contractRows.push(...orm.select({
        id: contractsTable.id, projectId: contractsTable.project_id,
        name: contractsTable.name, sortOrder: contractsTable.sort_order,
      }).from(contractsTable).where(inArray(contractsTable.id, ids)).all());
    }
  }
  contractRows.sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0));
  if (completeModules && contractRows.length && tableExists(db, 'contract_modules')) {
    moduleRows = [];
    for (const ids of batches(contractRows.map((row) => row.id))) {
      moduleRows.push(...orm.select().from(modulesTable)
        .where(inArray(modulesTable.contract_id, ids))
        .orderBy(asc(modulesTable.contract_id), asc(modulesTable.position), sql`rowid`).all());
    }
  }
  const modulesByContract = new Map();
  for (const module of moduleRows) {
    const list = modulesByContract.get(module.contract_id) || [];
    list.push({ id: module.module_id, contractId: module.contract_id, parentId: module.parent_id,
      code: module.code, name: module.name, scope: module.scope });
    modulesByContract.set(module.contract_id, list);
  }
  const contracts = contractRows.map((row) => ({
    id: row.id, projectId: row.projectId || '', name: row.name || '',
    modules: modulesByContract.get(row.id) || [],
  }));
  return { workItems: [...itemById.values()], contracts };
}

/** Load only names needed to label the selected worklogs. */
function loadAnalyticsNames(db, worklogs) {
  const orm = drizzleNodeSqlite(db);
  const projects = [];
  const people = [];
  if (tableExists(db, 'projects')) {
    for (const ids of batches([...new Set(worklogs.map((row) => row.projectId).filter(Boolean))])) {
      projects.push(...orm.select({ id: projectsTable.id, name: projectsTable.name })
        .from(projectsTable).where(inArray(projectsTable.id, ids)).all());
    }
  }
  if (tableExists(db, 'people')) {
    for (const ids of batches([...new Set(worklogs.map((row) => row.personId || 'U-ME'))])) {
      people.push(...orm.select({ id: peopleTable.id, name: peopleTable.name })
        .from(peopleTable).where(inArray(peopleTable.id, ids)).all());
    }
  }
  return { projects, people };
}

module.exports = { loadAttributionContext, loadAnalyticsNames };
