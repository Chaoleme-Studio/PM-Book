import type {
  CanonicalWorkItemType,
  PersistedWorkspaceData,
  WorkItemStatus,
} from '@/types/pmbook';
import {
  extractMentionedPersonIds,
  isStrictYmdStr,
  normalizeContractV2,
  normalizeWorkItemV2,
} from '../../packages/core/src/v2Migration.ts';

export {
  extractMentionedPersonIds,
  isStrictYmdStr,
  normalizeContractV2,
  normalizeWorkItemV2,
};

export const V2_WORK_ITEM_TYPES: readonly CanonicalWorkItemType[] = ['需求', '任务'] as const;

export const V2_LIFECYCLE_FOLDERS: readonly string[] = [
  '00 需求对接',
  '01 采购流程及文件',
  '02 合同材料',
  '03 人员管理',
  '04 工作记录',
  '05 会议纪要',
] as const;

export type TodoTimeBucket = 'today' | 'this_week' | 'overdue' | 'unscheduled' | 'done' | 'terminated' | 'future';

/**
 * Classifies an item's optional deadline into V2 todo management buckets.
 * Never rejects items without a dueDate; they enter `unscheduled` ('未安排时间').
 */
export function classifyTodoTimeBucket(
  dueDate: string | undefined,
  status: WorkItemStatus,
  today: string,
  weekStart: string,
  weekEnd: string
): TodoTimeBucket {
  if (status === '已完成') return 'done';
  if (status === '已终止') return 'terminated';
  if (!isStrictYmdStr(dueDate)) return 'unscheduled';
  const d = dueDate.trim().slice(0, 10);
  if (d < today) return 'overdue';
  if (d === today) return 'today';
  if (d >= weekStart && d <= weekEnd) return 'this_week';
  return 'future';
}

export function normalizeWorkspaceV2(data: Partial<PersistedWorkspaceData>): Partial<PersistedWorkspaceData> {
  const next: Partial<PersistedWorkspaceData> = { ...data };
  if (Array.isArray(data.workItems)) {
    next.workItems = data.workItems.map(normalizeWorkItemV2);
  }
  if (Array.isArray(data.contracts)) {
    next.contracts = data.contracts.map(normalizeContractV2);
  }
  return next;
}
