import type { WorkItem } from '@/types/pmbook';
import { isRecurringTaskEnded } from '@/utils/recurringTasks';

/** Periodic work has no ordinary workflow status; its series ends by date. */
export function isActiveWorkItem(item: WorkItem, asOf: string): boolean {
  return item.recurrence
    ? !isRecurringTaskEnded(item.recurrence, asOf)
    : item.status !== '已完成' && item.status !== '已终止';
}

export function workItemStatusLabel(item: WorkItem): string {
  return item.recurrence ? '周期任务' : item.status;
}

export function workItemTypeLabel(item: WorkItem): string {
  return item.recurrence ? '周期任务' : item.type === '需求' ? '需求' : '任务';
}
