'use strict';

// Shared by the desktop SQLite transaction and the standalone CLI. This
// module only transforms workspace JSON: it never accesses the filesystem.
function findContractAndModule(contracts, contractId, moduleId) {
  let contract = contracts.find((entry) => entry.id === contractId) || null;
  let module = contract?.modules?.find((entry) => entry.id === moduleId) || null;
  if (moduleId && !module) {
    for (const candidate of contracts) {
      const hit = (candidate.modules || []).find((entry) => entry.id === moduleId);
      if (hit) { contract = candidate; module = hit; break; }
    }
  }
  return { contract, module };
}

function itemAttribution(item, itemById, contracts) {
  const visited = new Set();
  let current = item;
  let contractId = '';
  let moduleId = '';
  let scope;
  while (current && !visited.has(current.id)) {
    visited.add(current.id);
    if (current.attributionMode === 'unassigned') {
      if (!scope && (current.contractScope === 'in' || current.contractScope === 'out')) scope = current.contractScope;
      break;
    }
    if (!moduleId && current.contractModuleId) moduleId = current.contractModuleId;
    if (!contractId && (current.contractId || current.contractRef?.contractId)) contractId = current.contractId || current.contractRef.contractId;
    if (!scope && (current.contractScope === 'in' || current.contractScope === 'out')) scope = current.contractScope;
    if (current.attributionBoundary === true) break;
    current = current.parentId ? itemById.get(current.parentId) : undefined;
  }
  const found = findContractAndModule(contracts, contractId, moduleId);
  contractId = found.contract?.id ?? contractId;
  moduleId = found.module?.id ?? '';
  return { projectId: item.projectId || '', contractId, contractModuleId: moduleId,
    contractScope: scope ?? found.module?.scope ?? (moduleId || contractId ? 'in' : 'out') };
}

function worklogAttribution(log, itemById, contracts) {
  const linked = log.itemId ? itemById.get(log.itemId) : undefined;
  const inherited = linked ? itemAttribution(linked, itemById, contracts)
    : { projectId: log.projectId, contractId: '', contractModuleId: '', contractScope: 'out' };
  const projectId = log.projectId || inherited.projectId || '';
  if (log.attributionMode === 'unassigned') return { projectId, contractId: '', contractModuleId: '', contractScope: log.contractScope === 'in' ? 'in' : 'out' };
  if (log.attributionMode === 'custom' || (log.attributionMode === undefined && Boolean(log.contractModuleId))) {
    const found = findContractAndModule(contracts, log.contractId || inherited.contractId, log.contractModuleId);
    const contractId = found.contract?.id ?? log.contractId ?? '';
    const contractModuleId = found.module?.id ?? '';
    const inheritedScope = log.attributionMode === undefined && linked && inherited.contractModuleId === contractModuleId
      ? inherited.contractScope : undefined;
    return { projectId, contractId, contractModuleId,
      contractScope: log.contractScope ?? inheritedScope ?? found.module?.scope ?? (contractModuleId || contractId ? 'in' : 'out') };
  }
  const found = findContractAndModule(contracts, log.contractId || inherited.contractId, inherited.contractModuleId);
  const contractId = found.contract?.id ?? (log.contractId || inherited.contractId);
  const contractModuleId = found.module?.id ?? '';
  return { projectId, contractId, contractModuleId,
    contractScope: log.contractScope ?? (linked ? inherited.contractScope : found.module?.scope ?? (contractId ? 'in' : 'out')) };
}

function workItemDeletionPreview(data, itemId) {
  const items = Array.isArray(data.workItems) ? data.workItems : [];
  const item = items.find((entry) => entry.id === itemId);
  if (!item) throw new Error('事项不存在，可能已被其他窗口删除');
  const descendants = new Set();
  const queue = [itemId];
  while (queue.length) {
    const parent = queue.shift();
    for (const child of items) {
      if (child.parentId !== parent) continue;
      if (child.id === itemId || descendants.has(child.id)) throw new Error('事项层级存在循环，已阻止删除');
      descendants.add(child.id);
      queue.push(child.id);
    }
  }
  const subtree = new Set([itemId, ...descendants]);
  const worklogs = (data.worklogs || []).filter((entry) => subtree.has(entry.itemId));
  const files = (data.files || []).filter((entry) => (entry.linkedItems || []).some((id) => subtree.has(id)));
  const candidates = (data.meetings || []).flatMap((entry) => entry.candidates || [])
    .filter((entry) => subtree.has(entry.targetItemId));
  return { itemId, title: item.title, childCount: items.filter((entry) => entry.parentId === itemId).length,
    descendantCount: descendants.size, itemWorklogCount: worklogs.filter((entry) => entry.itemId === itemId).length,
    subtreeWorklogCount: worklogs.length, fileCount: files.length, meetingCandidateCount: candidates.length,
    riskCount: (data.risks || []).filter((entry) => subtree.has(entry.linkedItemId)).length };
}

function deleteWorkItemFromWorkspace(original, itemId, options) {
  if (typeof options?.deleteChildren !== 'boolean' || typeof options?.deleteWorklogs !== 'boolean') {
    throw new Error('必须明确指定子项和工作记录的删除选项');
  }
  const data = JSON.parse(JSON.stringify(original));
  const preview = workItemDeletionPreview(data, itemId);
  const items = data.workItems || [];
  const itemById = new Map(items.map((item) => [item.id, item]));
  const target = itemById.get(itemId);
  const subtree = new Set([itemId]);
  let changed = true;
  while (changed) {
    changed = false;
    for (const item of items) if (subtree.has(item.parentId) && !subtree.has(item.id)) {
      subtree.add(item.id); changed = true;
    }
  }
  const deleted = options.deleteChildren ? subtree : new Set([itemId]);
  const removedLogIds = new Set((data.worklogs || [])
    .filter((log) => options.deleteWorklogs && deleted.has(log.itemId)).map((log) => log.id));
  const affectedProjects = new Set((data.worklogs || [])
    .filter((log) => removedLogIds.has(log.id)).map((log) => log.projectId).filter(Boolean));
  const contracts = data.contracts || [];
  const survivingDescendants = [];
  if (!options.deleteChildren) {
    const queue = [itemId];
    while (queue.length) {
      const parentId = queue.shift();
      for (const child of items) {
        if (child.parentId !== parentId) continue;
        survivingDescendants.push({ item: child, before: itemAttribution(child, itemById, contracts) });
        queue.push(child.id);
      }
    }
  }
  // Freeze all surviving descendants' inherited attribution before the parent
  // changes, as well as worklogs whose own item is about to be removed.
  for (const log of data.worklogs || []) {
    if (removedLogIds.has(log.id) || !subtree.has(log.itemId)) continue;
    const attr = worklogAttribution(log, itemById, contracts);
    log.attributionMode = attr.contractId || attr.contractModuleId ? 'custom' : 'unassigned';
    log.projectId = attr.projectId;
    log.contractId = attr.contractId;
    log.contractModuleId = attr.contractModuleId;
    log.contractScope = attr.contractScope;
    if (deleted.has(log.itemId)) {
      log.itemTitle = itemById.get(log.itemId)?.title || log.itemId;
      log.itemId = '';
      log.syncToItemProgress = false;
    }
  }
  data.worklogs = (data.worklogs || []).filter((log) => !removedLogIds.has(log.id));
  const removedActivities = new Set();
  for (const item of items) {
    if (deleted.has(item.id)) {
      for (const activity of item.activities || []) if (activity.id) removedActivities.add(activity.id);
      continue;
    }
    if (item.parentId === itemId) item.parentId = target.parentId || null;
    if (Array.isArray(item.linkedItemIds)) item.linkedItemIds = item.linkedItemIds.filter((id) => !deleted.has(id));
    if (Array.isArray(item.activities)) {
      item.activities = item.activities.filter((activity) => {
        const remove = activity.worklogId && removedLogIds.has(activity.worklogId);
        if (remove && activity.id) removedActivities.add(activity.id);
        return !remove;
      });
    }
  }
  // A direct child can keep the same effective scope while a deeper child
  // with another module changes scope. Re-evaluate every retained descendant
  // in parent-first order against its original attribution.
  for (const { item, before } of survivingDescendants) {
    const after = itemAttribution(item, itemById, contracts);
    if (before.contractId !== after.contractId || before.contractModuleId !== after.contractModuleId || before.contractScope !== after.contractScope) {
      item.attributionMode = before.contractId || before.contractModuleId ? 'custom' : 'unassigned';
      item.contractId = before.contractId;
      item.contractModuleId = before.contractModuleId;
      item.contractScope = before.contractScope;
      item.attributionBoundary = true;
      if (!before.contractId) delete item.contractRef;
    }
  }
  data.workItems = items.filter((item) => !deleted.has(item.id));
  for (const file of data.files || []) {
    if (Array.isArray(file.linkedItems)) file.linkedItems = file.linkedItems.filter((id) => !deleted.has(id));
    if (removedActivities.has(file.activityId)) delete file.activityId;
  }
  for (const contract of contracts) for (const clause of contract.clauses || []) {
    if (Array.isArray(clause.linkedItemIds)) clause.linkedItemIds = clause.linkedItemIds.filter((id) => !deleted.has(id));
  }
  for (const meeting of data.meetings || []) for (const candidate of meeting.candidates || []) {
    if (!deleted.has(candidate.targetItemId)) continue;
    candidate.deletedTargetItemTitle = itemById.get(candidate.targetItemId)?.title || candidate.targetItemId;
    candidate.targetItemId = '';
    candidate.confirmed = false;
    candidate.mode = 'new';
  }
  for (const risk of data.risks || []) if (deleted.has(risk.linkedItemId)) delete risk.linkedItemId;
  data.mentionTodos = (data.mentionTodos || []).filter((todo) =>
    !(todo.sourceKind === 'item_body' && deleted.has(todo.sourceRefId)) &&
    !(todo.sourceKind === 'activity' && (removedActivities.has(todo.activityId) || removedActivities.has(todo.sourceRefId))));
  for (const todo of data.mentionTodos) if (deleted.has(todo.targetItemId)) delete todo.targetItemId;
  const hoursPerDay = Number(data.hoursPerDay) > 0 ? Number(data.hoursPerDay) : 8;
  for (const project of data.projects || []) {
    if (!affectedProjects.has(project.id)) continue;
    const total = data.worklogs.filter((log) => log.projectId === project.id && log.entryType !== 'planned' && log.entryType !== 'prefill' &&
      typeof log.hours === 'number' && Number.isFinite(log.hours)).reduce((sum, log) => sum + log.hours, 0);
    project.usedDays = Number((total / hoursPerDay).toFixed(2));
  }
  return { data, preview, deletedItemIds: [...deleted], deletedWorklogIds: [...removedLogIds] };
}

module.exports = { workItemDeletionPreview, deleteWorkItemFromWorkspace };
