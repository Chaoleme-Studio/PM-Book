import type {
  Contract,
  ContractModule,
  ContractScope,
  WorkItem,
  Worklog,
} from './types/pmbook.ts';

/**
 * Checks whether setting `nodeId.parentId = candidateParentId` is cycle-free.
 * Protects against self-parenting and arbitrary-depth cycles (`A -> B -> C -> A`).
 */
export function canSetParent(
  nodes: ReadonlyArray<{ id: string; parentId?: string | null }>,
  nodeId: string,
  candidateParentId: string | null | undefined
): boolean {
  if (!candidateParentId) return true;
  if (nodeId === candidateParentId) return false;
  const parentById = new Map<string, string | null>();
  for (const n of nodes) {
    parentById.set(n.id, n.parentId ?? null);
  }
  if (!parentById.has(candidateParentId)) return false;

  const visited = new Set<string>([nodeId]);
  let cursor: string | null = candidateParentId;
  while (cursor) {
    if (visited.has(cursor)) return false;
    visited.add(cursor);
    cursor = parentById.get(cursor) ?? null;
  }
  return true;
}

/** Efficiently checks multiple candidate parents for the same node. */
export function createParentValidator(
  nodes: ReadonlyArray<{ id: string; parentId?: string | null }>,
  nodeId: string
): (candidateParentId: string | null | undefined) => boolean {
  const parentById = new Map<string, string | null>();
  for (const node of nodes) parentById.set(node.id, node.parentId ?? null);
  const validPath = new Map<string, boolean>();
  return (candidateParentId) => {
    if (!candidateParentId) return true;
    if (!parentById.has(candidateParentId)) return false;
    const path: string[] = [];
    const seen = new Set<string>();
    let cursor: string | null = candidateParentId;
    while (cursor && cursor !== nodeId && !seen.has(cursor) && !validPath.has(cursor)) {
      seen.add(cursor);
      path.push(cursor);
      cursor = parentById.get(cursor) ?? null;
    }
    const valid = cursor === nodeId || (cursor && seen.has(cursor))
      ? false
      : cursor && validPath.has(cursor) ? validPath.get(cursor)! : true;
    for (const id of path) validPath.set(id, valid);
    return valid;
  };
}

export type WorkItemParentValidation =
  | { ok: true }
  | { ok: false; code: 'missing' | 'cycle' }
  | { ok: false; code: 'not-requirement'; parentType: WorkItem['type'] };

/** Shared parent rules, independent of how each entry point presents an error. */
export function validateWorkItemParent(
  allItems: ReadonlyArray<Pick<WorkItem, 'id' | 'parentId' | 'type'>>,
  itemId: string,
  candidateParentId: string | null | undefined
): WorkItemParentValidation {
  if (!candidateParentId) return { ok: true };
  const parent = allItems.find((item) => item.id === candidateParentId);
  if (!parent) return { ok: false, code: 'missing' };
  if (parent.type !== '需求') return { ok: false, code: 'not-requirement', parentType: parent.type };
  if (!canSetParent(allItems, itemId, candidateParentId)) return { ok: false, code: 'cycle' };
  return { ok: true };
}

/**
 * Enforces V2 rule: Only '需求' can contain child sub-requirements or tasks; '任务' is an execution leaf.
 */
export function canSetWorkItemParent(
  allItems: ReadonlyArray<WorkItem>,
  itemId: string,
  candidateParentId: string | null | undefined
): { ok: boolean; reason?: string } {
  const check = validateWorkItemParent(allItems, itemId, candidateParentId);
  if (check.ok) return check;
  if (check.code === 'missing') return { ok: false, reason: '未找到所选上级需求' };
  if (check.code === 'not-requirement') {
    return { ok: false, reason: '任务作为最小执行单元不能直接挂载下级，请先将该任务转换为「需求」' };
  }
  return { ok: false, reason: '不能将自身或下级节点设为父需求（已拦截循环嵌套）' };
}

export function getDirectChildItems(allItems: ReadonlyArray<WorkItem>, parentId: string): WorkItem[] {
  return allItems.filter((w) => w.parentId === parentId);
}

export interface FlattenedTreeNode<T> {
  node: T;
  depth: number;
  hasChildren: boolean;
  childCount: number;
  pathNames: string[];
}

type HierarchyNode = { id: string; parentId?: string | null };

/** Build the valid forest once, including the legacy behaviour for broken/cyclic paths. */
function buildHierarchyChildren<T extends HierarchyNode>(nodes: ReadonlyArray<T>): Map<string | null, T[]> {
  const byId = new Map<string, T>();
  const duplicates = new Set<string>();
  for (const node of nodes) {
    if (byId.has(node.id)) duplicates.add(node.id);
    byId.set(node.id, node);
  }

  // Every node that reaches a cycle is a root, matching canSetParent. Memoizing
  // these paths avoids rebuilding and walking the entire graph for every row.
  const safePath = new Map<string, boolean>();
  for (const node of nodes) {
    if (safePath.has(node.id)) continue;
    const path: string[] = [];
    const currentPath = new Set<string>();
    let cursor: string | null | undefined = node.id;
    while (cursor && byId.has(cursor) && !safePath.has(cursor) && !currentPath.has(cursor)) {
      path.push(cursor);
      currentPath.add(cursor);
      cursor = byId.get(cursor)?.parentId;
    }
    const safe = cursor && currentPath.has(cursor)
      ? false
      : cursor && safePath.has(cursor) ? safePath.get(cursor)! : true;
    for (const id of path) safePath.set(id, safe);
  }

  const children = new Map<string | null, T[]>();
  for (const node of nodes) {
    const parent = node.parentId ?? null;
    const valid = parent && byId.has(parent) &&
      (duplicates.has(node.id) ? canSetParent(nodes, node.id, parent) : safePath.get(node.id));
    const key = valid ? parent : null;
    const list = children.get(key) ?? [];
    list.push(node);
    children.set(key, list);
  }
  return children;
}

export function flattenHierarchyTree<T extends { id: string; parentId?: string | null }>(
  nodes: ReadonlyArray<T>,
  getLabel: (n: T) => string,
  collapsedIds?: ReadonlySet<string>
): Array<FlattenedTreeNode<T>> {
  const childrenMap = buildHierarchyChildren(nodes);
  const out: Array<FlattenedTreeNode<T>> = [];
  const visited = new Set<string>();
  type Frame = { item: T; depth: number; ancestors: string[]; hidden: boolean };
  const stack: Frame[] = [];
  const roots = childrenMap.get(null) ?? [];
  for (let i = roots.length - 1; i >= 0; i--) {
    stack.push({ item: roots[i], depth: 0, ancestors: [], hidden: false });
  }
  while (stack.length) {
    const { item, depth, ancestors, hidden } = stack.pop()!;
    if (visited.has(item.id)) continue;
    visited.add(item.id);
    const kids = childrenMap.get(item.id) ?? [];
    const nextPath = hidden ? ancestors : [...ancestors, getLabel(item)];
    if (!hidden) {
      out.push({
        node: item,
        depth,
        hasChildren: kids.length > 0,
        childCount: kids.length,
        pathNames: nextPath,
      });
    }
    const hideChildren = hidden || Boolean(collapsedIds?.has(item.id));
    for (let i = kids.length - 1; i >= 0; i--) {
      stack.push({ item: kids[i], depth: depth + 1, ancestors: nextPath, hidden: hideChildren });
    }
  }

  // Append only true cycle-orphaned nodes (never collapsed descendants!) at root
  for (const n of nodes) {
    if (!visited.has(n.id)) {
      visited.add(n.id);
      out.push({
        node: n,
        depth: 0,
        hasChildren: false,
        childCount: 0,
        pathNames: [getLabel(n)],
      });
    }
  }
  return out;
}

export interface EffectiveWorkAttribution {
  projectId: string;
  contractId: string;
  contractModuleId: string;
  contractScope: ContractScope;
}

function findContractAndModuleShallow(
  contracts: ReadonlyArray<Contract>,
  contractId?: string,
  moduleId?: string
): { contract: Contract | null; module: ContractModule | null } {
  let targetContract: Contract | null = null;
  let targetModule: ContractModule | null = null;

  if (contractId) {
    targetContract = contracts.find((c) => c.id === contractId) ?? null;
  }
  if (moduleId) {
    if (targetContract) {
      targetModule = (targetContract.modules ?? []).find((m) => m.id === moduleId) ?? null;
    }
    if (!targetModule) {
      for (const c of contracts) {
        const hit = (c.modules ?? []).find((m) => m.id === moduleId);
        if (hit) {
          targetContract = c;
          targetModule = hit;
          break;
        }
      }
    }
  }

  return { contract: targetContract, module: targetModule };
}

export function findContractAndModule(
  contracts: ReadonlyArray<Contract>,
  contractId?: string,
  moduleId?: string
): { contract: Contract | null; module: ContractModule | null; moduleAncestors: ContractModule[] } {
  const { contract: targetContract, module: targetModule } = findContractAndModuleShallow(contracts, contractId, moduleId);
  const moduleAncestors: ContractModule[] = [];
  if (targetContract && targetModule) {
    const modMap = new Map<string, ContractModule>();
    for (const m of targetContract.modules ?? []) modMap.set(m.id, m);
    const seen = new Set<string>();
    let cur: ContractModule | undefined = targetModule;
    while (cur && !seen.has(cur.id)) {
      seen.add(cur.id);
      moduleAncestors.push(cur);
      cur = cur.parentId ? modMap.get(cur.parentId) : undefined;
    }
    moduleAncestors.reverse();
  }

  return { contract: targetContract, module: targetModule, moduleAncestors };
}

/**
 * Resolves a WorkItem's effective contract, functional module, and in/out scope.
 * IMPORTANT PRIORITY: Explicit `item.contractScope` ('in' | 'out') on the item (or nearest parent item)
 * ALWAYS overrides `module.scope` so an out-of-contract task under an in-contract module stays 'out'!
 */
export function resolveItemAttribution(
  item: WorkItem,
  itemById: ReadonlyMap<string, WorkItem>,
  contracts: ReadonlyArray<Contract>
): EffectiveWorkAttribution {
  const visited = new Set<string>();
  let cur: WorkItem | undefined = item;
  let contractId = '';
  let contractModuleId = '';
  let explicitScope: ContractScope | undefined;

  while (cur && !visited.has(cur.id)) {
    visited.add(cur.id);
    if (cur.attributionMode === 'unassigned') {
      if (!explicitScope && (cur.contractScope === 'in' || cur.contractScope === 'out')) {
        explicitScope = cur.contractScope;
      }
      break;
    }
    if (!contractModuleId && cur.contractModuleId) {
      contractModuleId = cur.contractModuleId;
    }
    if (!contractId && (cur.contractId || cur.contractRef?.contractId)) {
      contractId = cur.contractId || cur.contractRef?.contractId || '';
    }
    if (!explicitScope && (cur.contractScope === 'in' || cur.contractScope === 'out')) {
      explicitScope = cur.contractScope;
    }
    if (cur.attributionBoundary === true) break;
    cur = cur.parentId ? itemById.get(cur.parentId) : undefined;
  }

  const { contract, module } = findContractAndModuleShallow(contracts, contractId, contractModuleId);
  const resolvedContractId = contract?.id ?? contractId;
  const resolvedModuleId = module?.id ?? '';
  const resolvedScope: ContractScope =
    explicitScope ?? module?.scope ?? (resolvedModuleId || resolvedContractId ? 'in' : 'out');

  return {
    projectId: item.projectId,
    contractId: resolvedContractId,
    contractModuleId: resolvedModuleId,
    contractScope: resolvedScope,
  };
}

/**
 * Resolves the SINGLE canonical statistical attribution for one Worklog.
 * Respects `wl.attributionMode`:
 * - 'unassigned': explicitly unlinked from any contract module (never re-inherits item's module!)
 * - 'custom': explicitly assigned to `wl.contractModuleId` / `wl.contractScope`
 * - 'inherit' (or undefined): inherits from `wl.itemId` unless explicitly overridden on `wl`.
 */
export function resolveWorklogAttribution(
  wl: Worklog,
  itemById: ReadonlyMap<string, WorkItem>,
  contracts: ReadonlyArray<Contract>
): EffectiveWorkAttribution {
  const linkedItem = wl.itemId ? itemById.get(wl.itemId) : undefined;
  const inherited = linkedItem
    ? resolveItemAttribution(linkedItem, itemById, contracts)
    : { projectId: wl.projectId, contractId: '', contractModuleId: '', contractScope: 'out' as ContractScope };

  const projectId = wl.projectId || inherited.projectId;

  if (wl.attributionMode === 'unassigned') {
    return {
      projectId,
      contractId: '',
      contractModuleId: '',
      contractScope: wl.contractScope === 'in' ? 'in' : 'out',
    };
  }

  if (wl.attributionMode === 'custom' || (wl.attributionMode === undefined && Boolean(wl.contractModuleId))) {
    const { contract, module } = findContractAndModuleShallow(contracts, wl.contractId || inherited.contractId, wl.contractModuleId);
    const finalContractId = contract?.id ?? wl.contractId ?? '';
    const finalModuleId = module?.id ?? '';
    const inheritedSameModuleScope =
      wl.attributionMode === undefined && linkedItem && inherited.contractModuleId === finalModuleId
        ? inherited.contractScope
        : undefined;
    const finalScope: ContractScope =
      wl.contractScope ?? inheritedSameModuleScope ?? module?.scope ?? (finalModuleId || finalContractId ? 'in' : 'out');
    return {
      projectId,
      contractId: finalContractId,
      contractModuleId: finalModuleId,
      contractScope: finalScope,
    };
  }

  // Default: 'inherit'
  const rawModuleId = inherited.contractModuleId;
  const rawContractId = wl.contractId || inherited.contractId;
  const explicitContract = wl.contractId ? contracts.find((entry) => entry.id === wl.contractId) : undefined;
  const inheritedContract = inherited.contractId ? contracts.find((entry) => entry.id === inherited.contractId) : undefined;
  // A directly selected, still-existing contract cannot own an inherited
  // module from a different contract. Keep that contract without a module.
  if (explicitContract && inherited.contractId && explicitContract.id !== inherited.contractId) {
    return {
      projectId,
      contractId: explicitContract.id,
      contractModuleId: '',
      contractScope: wl.contractScope ?? 'in',
    };
  }
  // Only automatic inheritance is bounded by the actual worklog project.
  // Unknown/missing contracts and explicit old selections retain their
  // previous interpretation because their original intent cannot be inferred.
  if (!wl.contractId && projectId && inheritedContract?.projectId && inheritedContract.projectId !== projectId) {
    return {
      projectId,
      contractId: '',
      contractModuleId: '',
      contractScope: wl.contractScope ?? 'out',
    };
  }
  const { contract, module } = findContractAndModuleShallow(contracts, rawContractId, rawModuleId);
  const finalContractId = contract?.id ?? rawContractId;
  const finalModuleId = module?.id ?? '';
  const finalScope: ContractScope =
    wl.contractScope ?? (linkedItem ? inherited.contractScope : module?.scope ?? (finalContractId ? 'in' : 'out'));

  return {
    projectId,
    contractId: finalContractId,
    contractModuleId: finalModuleId,
    contractScope: finalScope,
  };
}

export interface RollupBucket {
  directHours: number;
  descendantHours: number;
  cumulativeHours: number;
  directLogCount: number;
}

export interface HierarchyRollupResult {
  totalHours: number;
  plannedHours: number;
  inContractHours: number;
  outContractHours: number;
  unassignedModuleHours: number;
  byItemId: Map<string, RollupBucket>;
  byModuleId: Map<string, RollupBucket>;
  byContractId: Map<string, { totalHours: number; unassignedToModuleHours: number }>;
}

/** Aggregate children in post-order without relying on the JavaScript call stack. */
function rollupTree<T extends HierarchyNode>(
  nodes: ReadonlyArray<T>,
  directValues: ReadonlyMap<string, { hours: number; count: number }>
): Map<string, RollupBucket> {
  const children = buildHierarchyChildren(nodes);
  const buckets = new Map<string, RollupBucket>();
  const visiting = new Set<string>();
  type Frame = { id: string; nextChild: number; descendants: number };

  for (const node of nodes) {
    if (buckets.has(node.id)) continue;
    const stack: Frame[] = [{ id: node.id, nextChild: 0, descendants: 0 }];
    visiting.add(node.id);
    while (stack.length) {
      const frame = stack[stack.length - 1];
      const childList = children.get(frame.id) ?? [];
      if (frame.nextChild < childList.length) {
        const childId = childList[frame.nextChild++].id;
        const cached = buckets.get(childId);
        if (cached) {
          frame.descendants += cached.cumulativeHours;
        } else if (visiting.has(childId)) {
          // Malformed duplicate IDs can still create a cycle. Count only this
          // node's direct hours, as the former recursive implementation did.
          frame.descendants += directValues.get(childId)?.hours ?? 0;
        } else {
          visiting.add(childId);
          stack.push({ id: childId, nextChild: 0, descendants: 0 });
        }
        continue;
      }
      const direct = directValues.get(frame.id) ?? { hours: 0, count: 0 };
      const bucket: RollupBucket = {
        directHours: direct.hours,
        descendantHours: frame.descendants,
        cumulativeHours: direct.hours + frame.descendants,
        directLogCount: direct.count,
      };
      buckets.set(frame.id, bucket);
      visiting.delete(frame.id);
      stack.pop();
      if (stack.length) stack[stack.length - 1].descendants += bucket.cumulativeHours;
    }
  }
  return buckets;
}

/**
 * Computes strictly deduplicated multi-level ACTUAL hours rollups from raw Worklogs.
 * - Excludes `planned` and `prefill` worklogs from actual hours (tracks them in `plannedHours` instead).
 * - Every unique `Worklog.id` is counted AT MOST ONCE.
 */
export function computeHierarchyRollup(params: {
  worklogs: ReadonlyArray<Worklog>;
  workItems: ReadonlyArray<WorkItem>;
  contracts: ReadonlyArray<Contract>;
}): HierarchyRollupResult {
  const { worklogs, workItems, contracts } = params;

  const itemById = new Map<string, WorkItem>();
  for (const w of workItems) itemById.set(w.id, w);

  const itemDirect = new Map<string, { hours: number; count: number }>();
  const moduleDirect = new Map<string, { hours: number; count: number }>();
  const contractTotals = new Map<string, { totalHours: number; unassignedToModuleHours: number }>();

  let totalHours = 0;
  let plannedHours = 0;
  let inContractHours = 0;
  let outContractHours = 0;
  let unassignedModuleHours = 0;

  const seenLogIds = new Set<string>();
  const attributionCache = new Map<string, EffectiveWorkAttribution>();
  for (const wl of worklogs) {
    if (!wl || seenLogIds.has(wl.id)) continue;
    seenLogIds.add(wl.id);
    const hrs = typeof wl.hours === 'number' && Number.isFinite(wl.hours) && wl.hours > 0 ? wl.hours : 0;
    if (hrs <= 0) continue;

    if (wl.entryType === 'planned' || wl.entryType === 'prefill') {
      plannedHours += hrs;
      continue;
    }

    totalHours += hrs;

    if (wl.itemId && itemById.has(wl.itemId)) {
      const prev = itemDirect.get(wl.itemId) ?? { hours: 0, count: 0 };
      itemDirect.set(wl.itemId, { hours: prev.hours + hrs, count: prev.count + 1 });
    }

    const attributionKey = JSON.stringify([
      wl.itemId, wl.projectId, wl.contractId, wl.contractModuleId, wl.contractScope,
      typeof wl.attributionMode, wl.attributionMode,
    ]);
    let attr = attributionCache.get(attributionKey);
    if (!attr) {
      attr = resolveWorklogAttribution(wl, itemById, contracts);
      attributionCache.set(attributionKey, attr);
    }
    if (attr.contractScope === 'in') inContractHours += hrs;
    else outContractHours += hrs;

    if (attr.contractId) {
      const cStat = contractTotals.get(attr.contractId) ?? { totalHours: 0, unassignedToModuleHours: 0 };
      cStat.totalHours += hrs;
      if (!attr.contractModuleId) cStat.unassignedToModuleHours += hrs;
      contractTotals.set(attr.contractId, cStat);
    }

    if (attr.contractModuleId) {
      const mPrev = moduleDirect.get(attr.contractModuleId) ?? { hours: 0, count: 0 };
      moduleDirect.set(attr.contractModuleId, { hours: mPrev.hours + hrs, count: mPrev.count + 1 });
    } else {
      unassignedModuleHours += hrs;
    }
  }

  const byItemId = rollupTree(workItems, itemDirect);

  const allModules: ContractModule[] = [];
  for (const c of contracts) {
    for (const m of c.modules ?? []) allModules.push(m);
  }
  const byModuleId = rollupTree(allModules, moduleDirect);

  return {
    totalHours,
    plannedHours,
    inContractHours,
    outContractHours,
    unassignedModuleHours,
    byItemId,
    byModuleId,
    byContractId: contractTotals,
  };
}

export function sanitizeFolderSegment(raw: string, fallback = '未命名'): string {
  const cleaned = String(raw ?? '')
    .replace(/[<>:"/\\|?*\p{Cc}]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/\.+$/, '');
  return (cleaned || fallback).slice(0, 48);
}

/**
 * Normalizes a bound folder path WITHOUT stripping the leading `/` on macOS/Linux POSIX absolute paths
 * or drive/UNC prefixes on Windows!
 */
export function normalizeBoundFolderPath(rawPath: string): string {
  const trimmed = String(rawPath ?? '').trim();
  if (!trimmed) return '';
  if (/^(?:\\\\|\/\/)/.test(trimmed)) {
    const body = trimmed.slice(2).replace(/[\\/]+/g, '/').replace(/^\/+|\/+$/g, '');
    return body ? `//${body}` : '//';
  }
  const slashNormalized = trimmed.replace(/\\+/g, '/');
  if (slashNormalized.startsWith('/')) {
    const collapsed = `/${slashNormalized.replace(/^\/+/, '').replace(/\/+$/g, '')}`;
    return collapsed;
  }
  if (/^[A-Za-z]:\//.test(slashNormalized)) {
    return slashNormalized.replace(/\/+$/g, '');
  }
  return slashNormalized.replace(/^\/+|\/+$/g, '');
}

/**
 * Computes the expected directory inside a project's root folder (or returns `boundFolderPath` intact):
 * - Guarantees EVERY distinct multi-level task/requirement gets a unique leaf directory (`${item.id} ${title}`)
 *   even at 3+ levels (`父需求 -> 子需求 -> WI-014 任务一` vs `WI-015 任务二`), preventing sibling folder collisions
 *   while capping total work segments to <= 3 levels for Windows MAX_PATH safety.
 */
export function computeExpectedWorkItemRelativeDir(
  item: WorkItem,
  itemById: ReadonlyMap<string, WorkItem>,
  contracts: ReadonlyArray<Contract>
): string {
  if (item.boundFolderPath && item.boundFolderPath.trim()) {
    return normalizeBoundFolderPath(item.boundFolderPath);
  }

  const itemChain: WorkItem[] = [];
  const seen = new Set<string>();
  let cur: WorkItem | undefined = item;
  while (cur && !seen.has(cur.id)) {
    seen.add(cur.id);
    itemChain.push(cur);
    cur = cur.parentId ? itemById.get(cur.parentId) : undefined;
  }
  itemChain.reverse();

  const leafSeg = sanitizeFolderSegment(`${item.id} ${item.title}`, item.id);
  let workSegs: string[];
  if (itemChain.length <= 1) {
    workSegs = [leafSeg];
  } else if (itemChain.length === 2) {
    workSegs = [sanitizeFolderSegment(itemChain[0].title, itemChain[0].id), leafSeg];
  } else {
    const rootItem = itemChain[0];
    const immediateParent = itemChain[itemChain.length - 2];
    workSegs = [
      sanitizeFolderSegment(rootItem.title, rootItem.id),
      sanitizeFolderSegment(immediateParent.title, immediateParent.id),
      leafSeg,
    ];
  }

  const attr = resolveItemAttribution(item, itemById, contracts);
  const { contract, moduleAncestors } = findContractAndModule(contracts, attr.contractId, attr.contractModuleId);

  if (contract && moduleAncestors.length > 0) {
    const contractSeg = sanitizeFolderSegment(contract.name, contract.id);
    const maxSegLen = moduleAncestors.length > 5 ? 28 : 48;
    const modSegs = moduleAncestors.map((m) =>
      sanitizeFolderSegment(m.code ? `${m.code} ${m.name}` : m.name, m.id).slice(0, maxSegLen)
    );
    return ['04 工作记录', contractSeg, ...modSegs, ...workSegs].join('/');
  }

  return ['04 工作记录', '未关联合同模块的工作', ...workSegs].join('/');
}

/**
 * Exports ContractModule tree as UTF-8 BOM CSV for direct opening in Microsoft Excel / WPS.
 */
export function exportContractModulesToCsv(modules: ReadonlyArray<ContractModule>): string {
  const byId = new Map<string, ContractModule>();
  for (const m of modules) byId.set(m.id, m);

  const flat = flattenHierarchyTree(modules, (m) => m.name);
  const esc = (v: string) => {
    const s = String(v ?? '');
    return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };

  const rows = ['模块编码,模块名称,上级模块编码,合同范围,说明'];
  for (const { node } of flat) {
    const parentCode = node.parentId ? byId.get(node.parentId)?.code ?? '' : '';
    const scopeText = node.scope === 'out' ? '合同外' : '合同内';
    rows.push(
      [esc(node.code), esc(node.name), esc(parentCode), esc(scopeText), esc(node.description ?? '')].join(',')
    );
  }
  return `\uFEFF${rows.join('\r\n')}\r\n`;
}

export interface ParsedModuleDraft {
  code: string;
  codeSource?: 'explicit' | 'auto';
  name: string;
  parentCode: string;
  scope: ContractScope;
  description: string;
  pathKey?: string;
  /** Workbook-local row identifiers: for hierarchy only, never database IDs. */
  transferKey?: string;
  parentTransferKey?: string;
}

/**
 * Full RFC-4180 multi-line CSV / TSV state-machine parser.
 * Properly keeps `\n` / `\r\n` inside double-quoted cells together in one cell instead of splitting records!
 */
export function parseCsvOrTsvRecords(rawText: string): string[][] {
  const clean = String(rawText ?? '').replace(/^\uFEFF/, '');
  if (!clean.trim()) return [];

  // Detect primary delimiter from the first line outside quotes
  let delimiter: ',' | '\t' = ',';
  let inQ = false;
  for (let i = 0; i < clean.length; i += 1) {
    const ch = clean[i];
    if (ch === '"') inQ = !inQ;
    else if (!inQ && ch === '\t') {
      delimiter = '\t';
      break;
    } else if (!inQ && (ch === '\n' || ch === '\r')) {
      break;
    }
  }

  const records: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let inQuotes = false;

  for (let i = 0; i < clean.length; i += 1) {
    const ch = clean[i];
    if (inQuotes) {
      if (ch === '"') {
        if (clean[i + 1] === '"') {
          cell += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        cell += ch;
      }
    } else if (ch === '"' && cell.trim() === '') {
      inQuotes = true;
      cell = '';
    } else if (ch === delimiter) {
      row.push(cell.trim());
      cell = '';
    } else if (ch === '\r' || ch === '\n') {
      if (ch === '\r' && clean[i + 1] === '\n') i += 1;
      row.push(cell.trim());
      cell = '';
      if (row.some((c) => c.length > 0)) {
        records.push(row);
      }
      row = [];
    } else {
      cell += ch;
    }
  }

  row.push(cell.trim());
  if (row.some((c) => c.length > 0)) {
    records.push(row);
  }
  return records;
}

function parseScopeValue(raw: string | undefined): ContractScope {
  const s = String(raw ?? '').trim().toLowerCase();
  if (s === '合同外' || s === 'out' || s === '增补' || s === '范围外') return 'out';
  return 'in';
}

/**
 * Converts 2D spreadsheet rows (from `.xlsx`, `.csv`, `.tsv`, or Excel copy-paste) into hierarchical `ParsedModuleDraft[]`.
 * Supports BOTH:
 * 1) Multi-level contract functional columns: `序号(可选) | 一级模块 | 二级模块 | 三级模块 [| 四级模块] | 需求内容/功能描述 | 合同范围 | 备注`
 *    (including blank merged-cell carry-forward across rows and automatic `01` / `01.01` / `01.01.01` code synthesis!)
 * 2) Standard exported/code table: `模块编码 | 模块名称 | 上级模块编码 | 合同范围 | 说明`
 */
export function parseContractModuleRows(rows: ReadonlyArray<ReadonlyArray<string>>): ParsedModuleDraft[] {
  if (rows.length === 0) return [];
  const header = rows[0].map((h) => String(h ?? '').trim());

  const isRowSeqHeader = (h: string): boolean => /^(序号|行号|no\.?|#)$/i.test(h.trim());
  const isExplicitCodeHeader = (h: string): boolean =>
    /^(模块编码|功能编码|模块编号|功能编号|编码|编号|code|module[_\s-]?code)$/i.test(h.trim());

  // Detect Multi-Level Columns header (e.g. contains "一级" and "二级", or "一级模块"/"一级功能")
  const levelCols: number[] = [];
  let codeCol = -1;
  let descCol = -1;
  let scopeCol = -1;
  let noteCol = -1;

  header.forEach((h, idx) => {
    const lower = h.toLowerCase();
    if (isExplicitCodeHeader(lower) && codeCol < 0) {
      codeCol = idx;
    } else if (isRowSeqHeader(lower)) {
      // Ignore positional row-number columns ("序号" / "No." / "#") so deleting rows never shifts module codes
    } else if (/(一级|二级|三级|四级|五级|六级|七级|八级|九级|十级|level\s*\d+|l[1-9]\d*)/i.test(lower)) {
      levelCols.push(idx);
    } else if (/(需求内容|功能描述|模块说明|功能说明|描述|说明|内容|description)/i.test(lower) && descCol < 0) {
      descCol = idx;
    } else if (/(合同范围|合同内外|范围|scope)/i.test(lower) && scopeCol < 0) {
      scopeCol = idx;
    } else if (/(备注|remark|note)/i.test(lower) && noteCol < 0) {
      noteCol = idx;
    }
  });

  if (levelCols.length >= 2) {
    const draftsByPath = new Map<string, ParsedModuleDraft>();
    const parentPathByPath = new Map<string, string>();
    const extraConflictDrafts: ParsedModuleDraft[] = [];
    const childCounters = new Map<string, number>();
    const carryNames: string[] = new Array<string>(levelCols.length).fill('');
    const explicitCodesInSheet = new Set<string>();
    const usedCodes = new Set<string>();
    // Only reserve codes from an explicit module-code column (never from a row-order "序号" column!)
    if (codeCol >= 0) {
      for (let rIdx = 1; rIdx < rows.length; rIdx += 1) {
        const exp = String(rows[rIdx]?.[codeCol] ?? '').trim();
        if (exp) {
          explicitCodesInSheet.add(exp);
          usedCodes.add(exp);
        }
      }
    }

    const isCodeInUse = (candidate: string): boolean => {
      if (usedCodes.has(candidate)) return true;
      for (const d of draftsByPath.values()) {
        if (d.code === candidate) return true;
      }
      for (const d of extraConflictDrafts) {
        if (d.code === candidate) return true;
      }
      return false;
    };

    const allocCode = (parentCode: string): string => {
      let nextNum = (childCounters.get(parentCode) ?? 0) + 1;
      let seg = String(nextNum).padStart(2, '0');
      let candidate = parentCode ? `${parentCode}.${seg}` : seg;
      while (isCodeInUse(candidate)) {
        nextNum += 1;
        seg = String(nextNum).padStart(2, '0');
        candidate = parentCode ? `${parentCode}.${seg}` : seg;
      }
      childCounters.set(parentCode, nextNum);
      usedCodes.add(candidate);
      return candidate;
    };

    const updateDirectChildrenParentCode = (targetPathKey: string, nextParentCode: string): void => {
      for (const child of draftsByPath.values()) {
        if (child.pathKey && parentPathByPath.get(child.pathKey) === targetPathKey) {
          child.parentCode = nextParentCode;
        }
      }
      for (const child of extraConflictDrafts) {
        if (child.pathKey && parentPathByPath.get(child.pathKey) === targetPathKey) {
          child.parentCode = nextParentCode;
        }
      }
    };

    const evictCollidingAutoCode = (targetExplicitCode: string, excludePathKey?: string): void => {
      usedCodes.add(targetExplicitCode);
      for (const draft of draftsByPath.values()) {
        if (draft.pathKey === excludePathKey) continue;
        if (draft.codeSource === 'auto' && draft.code === targetExplicitCode) {
          const replacementCode = allocCode(draft.parentCode);
          draft.code = replacementCode;
          if (draft.pathKey) {
            updateDirectChildrenParentCode(draft.pathKey, replacementCode);
          }
        }
      }
    };

    const releaseUnusedAutoCode = (oldAutoCode: string, parentCodeOfOld: string): void => {
      if (!oldAutoCode || explicitCodesInSheet.has(oldAutoCode)) return;
      for (const d of draftsByPath.values()) {
        if (d.code === oldAutoCode || d.code.startsWith(`${oldAutoCode}.`)) return;
      }
      for (const d of extraConflictDrafts) {
        if (d.code === oldAutoCode || d.code.startsWith(`${oldAutoCode}.`)) return;
      }
      usedCodes.delete(oldAutoCode);
      const curCounter = childCounters.get(parentCodeOfOld) ?? 0;
      if (curCounter > 0) {
        const curSeg = String(curCounter).padStart(2, '0');
        const expectedLast = parentCodeOfOld ? `${parentCodeOfOld}.${curSeg}` : curSeg;
        if (expectedLast === oldAutoCode) {
          childCounters.set(parentCodeOfOld, curCounter - 1);
        }
      }
    };

    for (let rIdx = 1; rIdx < rows.length; rIdx += 1) {
      const r = rows[rIdx];
      const rawLevels = levelCols.map((cIdx) => String(r[cIdx] ?? '').trim());
      if (rawLevels.every((v) => !v)) continue;

      // Update carry-forward state: when an upper level changes to a new non-empty value, reset deeper levels
      let deepestIdx = -1;
      for (let lvl = 0; lvl < rawLevels.length; lvl += 1) {
        if (rawLevels[lvl]) {
          if (rawLevels[lvl] !== carryNames[lvl]) {
            carryNames[lvl] = rawLevels[lvl];
            for (let deeper = lvl + 1; deeper < carryNames.length; deeper += 1) {
              carryNames[deeper] = '';
            }
          }
          deepestIdx = lvl;
        } else if (carryNames[lvl]) {
          // Inherit upper merged cell only if a deeper cell on this row is populated
          const hasDeeperOnThisRow = rawLevels.slice(lvl + 1).some(Boolean);
          if (!hasDeeperOnThisRow) {
            carryNames[lvl] = '';
          }
        }
      }
      if (deepestIdx < 0) continue;

      const rowScope = scopeCol >= 0 ? parseScopeValue(r[scopeCol]) : 'in';
      const descParts = [
        descCol >= 0 ? String(r[descCol] ?? '').trim() : '',
        noteCol >= 0 ? String(r[noteCol] ?? '').trim() : '',
      ].filter(Boolean);
      const rowDesc = descParts.join('\n');
      const explicitRowCode = codeCol >= 0 ? String(r[codeCol] ?? '').trim() : '';

      let parentPath = '';
      let parentCode = '';
      for (let lvl = 0; lvl <= deepestIdx; lvl += 1) {
        const segName = carryNames[lvl];
        if (!segName) continue;
        const curPath = parentPath ? `${parentPath}/${segName}` : segName;
        const isLeafOfRow = lvl === deepestIdx;
        if (!parentPathByPath.has(curPath)) {
          parentPathByPath.set(curPath, parentPath);
        }

        let existing = draftsByPath.get(curPath);
        if (!existing) {
          const useExplicitCode = isLeafOfRow && explicitRowCode ? explicitRowCode : '';
          if (useExplicitCode) {
            evictCollidingAutoCode(useExplicitCode);
          }
          const code = useExplicitCode || allocCode(parentCode);
          existing = {
            code,
            codeSource: useExplicitCode ? 'explicit' : 'auto',
            name: segName,
            parentCode,
            scope: isLeafOfRow ? rowScope : 'in',
            description: isLeafOfRow ? rowDesc : '',
            pathKey: curPath,
          };
          draftsByPath.set(curPath, existing);
        } else if (isLeafOfRow) {
          if (explicitRowCode && existing.codeSource === 'explicit' && existing.code !== explicitRowCode) {
            evictCollidingAutoCode(explicitRowCode);
            extraConflictDrafts.push({
              code: explicitRowCode,
              codeSource: 'explicit',
              name: segName,
              parentCode,
              scope: rowScope,
              description: rowDesc,
              pathKey: curPath,
            });
          } else {
            if (rowDesc && !existing.description) existing.description = rowDesc;
            else if (rowDesc && !existing.description.includes(rowDesc)) {
              existing.description = `${existing.description}\n${rowDesc}`;
            }
            if (scopeCol >= 0) existing.scope = rowScope;

            if (explicitRowCode && existing.codeSource === 'auto') {
              evictCollidingAutoCode(explicitRowCode, curPath);
              const oldAutoCode = existing.code;
              existing.code = explicitRowCode;
              existing.codeSource = 'explicit';
              updateDirectChildrenParentCode(curPath, explicitRowCode);
              releaseUnusedAutoCode(oldAutoCode, existing.parentCode);
            }
          }
        }
        parentPath = curPath;
        parentCode = existing.code;
      }
    }

    return [...draftsByPath.values(), ...extraConflictDrafts];
  }

  // Standard code / name / parentCode format
  const firstHeaderIsSeq = isRowSeqHeader(header[0] ?? '');
  const isHeaderRow =
    firstHeaderIsSeq ||
    isExplicitCodeHeader(header[0] ?? '') ||
    Boolean(header[0]?.includes('编码')) ||
    header[0]?.toLowerCase() === 'code' ||
    Boolean(header[1]?.includes('模块')) ||
    Boolean(header[1]?.includes('功能')) ||
    Boolean(header[1]?.includes('名称')) ||
    Boolean(header[0]?.includes('模块名称'));

  const startIdx = isHeaderRow ? 1 : 0;
  const transferKeyCol = isHeaderRow ? header.indexOf('导出行标识') : -1;
  const parentTransferKeyCol = isHeaderRow ? header.indexOf('上级导出行标识') : -1;
  const codeSourceCol = isHeaderRow ? header.indexOf('编码来源') : -1;
  const hasTransferColumns = transferKeyCol >= 0 || parentTransferKeyCol >= 0 || codeSourceCol >= 0;
  const validTransferColumns = header.filter((h) => h === '导出行标识').length === 1 &&
    header.filter((h) => h === '上级导出行标识').length === 1;
  const out: ParsedModuleDraft[] = [];

  for (let idx = startIdx; idx < rows.length; idx += 1) {
    const cols = rows[idx].map((c) => String(c ?? '').trim());
    if (cols.every((c) => !c)) continue;

    let code = '';
    let name: string;
    let parentCode = '';
    let scopeRaw = '';
    let description = '';

    const nonEmptyCount = cols.length;
    if (nonEmptyCount === 1) {
      const m = /^([0-9]+(?:\.[0-9]+)*)\s+(.+)$/.exec(cols[0]);
      if (m) {
        code = m[1];
        name = m[2].trim();
      } else {
        name = cols[0];
      }
    } else if (nonEmptyCount === 2) {
      code = cols[0];
      name = cols[1];
    } else if (
      nonEmptyCount === 3 &&
      (cols[2].includes('合同') || cols[2].toLowerCase() === 'in' || cols[2].toLowerCase() === 'out')
    ) {
      code = cols[0];
      name = cols[1];
      scopeRaw = cols[2];
    } else {
      code = cols[0] ?? '';
      name = cols[1] ?? '';
      parentCode = cols[2] ?? '';
      scopeRaw = cols[3] ?? '';
      description = cols[4] ?? '';
    }

    if (!name && code) {
      name = code;
      code = '';
    }
    if (!name) continue;

    if (!hasTransferColumns && !parentCode && code.includes('.')) {
      parentCode = code.slice(0, code.lastIndexOf('.'));
    }

    const codeSource = codeSourceCol >= 0 ? cols[codeSourceCol] : '';
    out.push({
      code,
      codeSource: codeSource === '自动' ? 'auto' : !firstHeaderIsSeq && code ? 'explicit' : 'auto',
      name,
      parentCode,
      scope: parseScopeValue(scopeRaw),
      description,
      ...(hasTransferColumns ? {
        transferKey: validTransferColumns ? cols[transferKeyCol] ?? '' : '',
        parentTransferKey: validTransferColumns ? cols[parentTransferKeyCol] ?? '' : '',
      } : {}),
    });
  }

  return out;
}

/**
 * Parses CSV / TSV / pasted Excel text into hierarchical module drafts (preserving multi-line quoted cells).
 */
export function parseContractModulesBatchText(rawText: string): ParsedModuleDraft[] {
  const records = parseCsvOrTsvRecords(rawText);
  return parseContractModuleRows(records);
}
