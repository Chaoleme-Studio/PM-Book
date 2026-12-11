import type { WorkItem, WorkItemStatus } from './types/pmbook.ts';
import { createActivityId } from './activityId.ts';

export interface StatusTransitionInput {
  status: WorkItemStatus;
  date: string;
  actor: string;
  reason?: string;
  activityId?: string;
}

/** Apply the same status rules to a desktop or CLI work item before persistence. */
export function applyWorkItemStatusTransition(item: WorkItem, input: StatusTransitionInput): void {
  if (item.recurrence) throw new Error('周期任务没有普通流程状态，请记录某期完成');
  const reason = String(input.reason ?? '').trim();
  if (input.status === '已终止' && !reason) throw new Error('终止事项必须提供终止原因');
  const previous = item.status;
  item.status = input.status;
  if (!item.lastMovedAt || input.date > item.lastMovedAt) item.lastMovedAt = input.date;
  if (!item.nonWorklogMovedAt || input.date > item.nonWorklogMovedAt) item.nonWorklogMovedAt = input.date;
  item.statusUpdatedAt = input.date;
  if (input.status === '已完成') {
    if (previous !== '已完成') item.completedAt = input.date;
  } else if (previous === '已完成' || input.status === '已终止') {
    delete item.completedAt;
  }
  if (input.status === '已终止') {
    item.terminationReason = reason;
    item.nextFollowUpAt = '';
  }
  if (!Array.isArray(item.activities)) item.activities = [];
  item.activities.unshift({
    id: input.activityId || createActivityId(),
    date: input.date,
    actor: input.actor,
    kind: input.status === '已终止' ? 'terminated' : 'status',
    text: input.status === '已终止'
      ? `标记「已终止」：${reason}`
      : `状态由「${previous}」变更为「${input.status}」。`,
  });
}
