import { isStrictYmd } from './itemActivity.ts';
import { computeExpectedWorkItemRelativeDir } from './hierarchyRollup.ts';
import type { Contract, PriorityLevel, WorkItem } from './types/pmbook.ts';

export function isPriorityLevel(value: unknown): value is PriorityLevel {
  return value === '高' || value === '中' || value === '低';
}

/** Shared validation, progress-date and directory rules. Each caller retains
 * its own existing activity, actor, source and mention side effects. */
export function applyWorkItemPriority(
  item: WorkItem,
  priority: PriorityLevel,
  today: string,
  itemById: ReadonlyMap<string, WorkItem>,
  contracts: ReadonlyArray<Contract>,
): void {
  if (!isPriorityLevel(priority)) throw new Error('优先级无效');
  item.priority = priority;
  if (isStrictYmd(today)) {
    if (!item.nonWorklogMovedAt || today > item.nonWorklogMovedAt) item.nonWorklogMovedAt = today;
    if (!item.lastMovedAt || today > item.lastMovedAt) item.lastMovedAt = today;
  }
  item.expectedFolderPath = computeExpectedWorkItemRelativeDir(item, itemById, contracts);
}
