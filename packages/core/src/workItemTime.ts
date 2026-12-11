import type { WorkItemStatus } from './types/pmbook.ts';

export function isStrictYmdStr(val: string | undefined | null): val is string {
  return Boolean(val && /^\d{4}-\d{2}-\d{2}$/.test(val.trim().slice(0, 10)));
}

export type TodoTimeBucket = 'today' | 'this_week' | 'overdue' | 'unscheduled' | 'done' | 'terminated' | 'future';

/** Classify deadlines, including items without a scheduled date. */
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
