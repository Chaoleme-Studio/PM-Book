import type { Contract } from '@/types/pmbook';

/** Resolve the contract's own project so cross-project links open the intended contract. */
export function resolveContractNavigation(
  contracts: ReadonlyArray<Pick<Contract, 'id' | 'projectId'>>,
  contractId: string
): { contractId: string; projectId: string | null } | null {
  const contract = contracts.find((candidate) => candidate.id === contractId);
  return contract ? { contractId: contract.id, projectId: contract.projectId || null } : null;
}
