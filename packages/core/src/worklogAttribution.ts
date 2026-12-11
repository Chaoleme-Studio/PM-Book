import type { Contract, ContractModule, ContractScope, WorkItem, Worklog, WorklogAttributionMode } from './types/pmbook.ts';
import { findContractAndModule, resolveWorklogAttribution } from './hierarchyRollup.ts';

/** Values written for a new worklog after an entry point has resolved its selection. */
export interface WorklogAttributionSelection {
  attributionMode: WorklogAttributionMode;
  contractId?: string;
  contractModuleId?: string;
  contractScope?: ContractScope;
}

/**
 * An absent scope means "follow the associated module/item". For an
 * explicitly unassigned worklog it resolves to out until a scope is chosen.
 * Entry points resolve/validate selections before calling this pure rule.
 */
export function createWorklogAttribution(selection: WorklogAttributionSelection): WorklogAttributionSelection {
  const { attributionMode, contractId, contractModuleId, contractScope } = selection;
  if (attributionMode === 'unassigned') {
    return {
      attributionMode,
      contractId: '',
      contractModuleId: '',
      ...(contractScope !== undefined ? { contractScope } : {}),
    };
  }
  return {
    attributionMode,
    ...(contractId ? { contractId } : {}),
    ...(attributionMode === 'custom' && contractModuleId ? { contractModuleId } : {}),
    ...(contractScope !== undefined ? { contractScope } : {}),
  };
}

export type WorklogContractSelection =
  | { ok: true; contract: Contract | null; module: ContractModule | null }
  | { ok: false; code: 'contract-not-found' | 'module-not-found' | 'module-contract-mismatch' };

export function describeWorklogContractSelectionError(
  code: 'contract-not-found' | 'module-not-found' | 'module-contract-mismatch',
  contractId: string | undefined,
  moduleId: string | undefined
): string {
  if (code === 'contract-not-found') return `合同不存在: ${contractId}`;
  if (code === 'module-not-found') return `合同功能模块不存在: ${moduleId}`;
  return `功能模块 ${moduleId} 不属于合同 ${contractId}`;
}

/** Resolve a selected module and reject an explicitly incompatible contract. */
export function resolveWorklogContractSelection(
  contracts: ReadonlyArray<Contract>,
  contractId: string | undefined,
  moduleId: string | undefined,
  explicitContract: boolean
): WorklogContractSelection {
  if (explicitContract && contractId && !contracts.some((contract) => contract.id === contractId)) {
    return { ok: false, code: 'contract-not-found' };
  }
  const { contract, module } = findContractAndModule(contracts, contractId, moduleId);
  if (moduleId && (!contract || !module)) return { ok: false, code: 'module-not-found' };
  if (explicitContract && contractId && module && contract?.id !== contractId) {
    return { ok: false, code: 'module-contract-mismatch' };
  }
  return { ok: true, contract, module };
}

export interface WorklogProjectTarget {
  projectId: string;
  relatedProjectIds?: readonly string[];
}

/** Validate a changed target without invalidating an untouched orphaned historic record. */
export function isValidWorklogTarget(
  nextItemId: string | undefined,
  nextMeetingId: string | undefined,
  nextItem: object | null | undefined,
  nextMeeting: object | null | undefined,
  targetChanged: boolean,
  previousItemId?: string,
  previousMeetingId?: string
): boolean {
  return !(
    (nextItemId && nextMeetingId) ||
    (targetChanged && !nextItemId && !nextMeetingId && (previousItemId || previousMeetingId)) ||
    (targetChanged && ((nextItemId && !nextItem) || (nextMeetingId && !nextMeeting)))
  );
}

export function isValidNewWorklogTarget(
  itemId: string | undefined,
  meetingId: string | undefined,
  item: object | null | undefined,
  meeting: object | null | undefined
): boolean {
  return Boolean(itemId) !== Boolean(meetingId) && (!itemId || Boolean(item)) && (!meetingId || Boolean(meeting));
}

export function resolveNewWorklogProject(requested: string | undefined, target?: WorklogProjectTarget | null): string {
  return requested || target?.projectId || '';
}

export function resolveUpdatedWorklogProject(
  requested: string | undefined,
  previous: string,
  targetChanged: boolean,
  target?: WorklogProjectTarget | null,
  requestedProvided = requested !== undefined
): string {
  return requestedProvided ? requested as string : (targetChanged ? target?.projectId || '' : previous);
}

export function isWorklogProjectCompatible(projectId: string, target?: WorklogProjectTarget | null): boolean {
  return !projectId || !target || projectId === target.projectId || (target.relatedProjectIds ?? []).includes(projectId);
}

/** Validate the resolved statistical attribution, including inherited modules. */
export function worklogContractProjectMismatch(
  worklog: Worklog,
  workItems: ReadonlyArray<WorkItem>,
  contracts: ReadonlyArray<Contract>
): { projectId: string; contractId: string } | null {
  const attribution = resolveWorklogAttribution(worklog, new Map(workItems.map((item) => [item.id, item])), contracts);
  const contract = contracts.find((entry) => entry.id === attribution.contractId);
  if (!attribution.projectId || !contract?.projectId || attribution.projectId === contract.projectId) return null;
  return { projectId: attribution.projectId, contractId: contract.id };
}

export function describeWorklogContractProjectMismatch(mismatch: { projectId: string; contractId: string }): string {
  return `工作记录项目 ${mismatch.projectId} 与合同 ${mismatch.contractId} 不一致，请选择本项目合同模块或明确不关联模块`;
}
