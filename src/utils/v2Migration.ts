import type {
  CanonicalWorkItemType,
  MentionSourceKind,
  MentionTodo,
  PersistedWorkspaceData,
  WorkItemStatus,
} from '@/types/pmbook';
import {
  extractMentionedPersonIds,
  isStrictYmdStr,
  syncItemMentionParticipants,
  normalizeContractV2,
  normalizeWorkItemV2,
} from '../../packages/core/src/v2Migration.ts';

export {
  extractMentionedPersonIds,
  isStrictYmdStr,
  syncItemMentionParticipants,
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

/**
 * Synchronizes personal MentionTodos for a single source (item_body, activity, or meeting)
 * without duplicating actual WorkItems, preserving `done` status, and properly clearing `dueDate` when emptied!
 */
export function upsertMentionTodosForSource(params: {
  existingTodos: MentionTodo[];
  personIds: string[];
  projectId: string;
  sourceKind: MentionSourceKind;
  sourceRefId: string;
  text: string;
  dueDate?: string;
  targetItemId?: string;
  activityId?: string;
  meetingId?: string;
  today: string;
  allocateTodoId: () => string;
}): MentionTodo[] {
  const {
    existingTodos,
    personIds,
    projectId,
    sourceKind,
    sourceRefId,
    text,
    dueDate,
    targetItemId,
    activityId,
    meetingId,
    today,
    allocateTodoId,
  } = params;

  const cleanDue = typeof dueDate === 'string' && dueDate.trim() ? dueDate.trim() : undefined;
  const targetPersonSet = new Set(personIds.filter(Boolean));
  const next: MentionTodo[] = [];
  const seenPersons = new Set<string>();

  for (const todo of existingTodos) {
    if (todo.sourceKind === sourceKind && todo.sourceRefId === sourceRefId) {
      if (targetPersonSet.has(todo.personId) && !seenPersons.has(todo.personId)) {
        seenPersons.add(todo.personId);
        const updated: MentionTodo = {
          ...todo,
          projectId,
          text: text.trim(),
          ...(targetItemId !== undefined ? { targetItemId: targetItemId || undefined } : {}),
        };
        if (dueDate !== undefined) {
          if (cleanDue) updated.dueDate = cleanDue;
          else delete updated.dueDate;
        }
        next.push(updated);
      } else if (todo.status === 'done') {
        const preserved: MentionTodo = { ...todo };
        if (dueDate !== undefined) {
          if (cleanDue) preserved.dueDate = cleanDue;
          else delete preserved.dueDate;
        }
        next.push(preserved);
      }
    } else {
      next.push(todo);
    }
  }

  for (const pid of personIds) {
    if (!pid || seenPersons.has(pid)) continue;
    seenPersons.add(pid);
    next.unshift({
      id: allocateTodoId(),
      personId: pid,
      projectId,
      sourceKind,
      sourceRefId,
      ...(targetItemId ? { targetItemId } : {}),
      ...(activityId ? { activityId } : {}),
      ...(meetingId ? { meetingId } : {}),
      text: text.trim(),
      ...(cleanDue ? { dueDate: cleanDue } : {}),
      status: 'pending',
      createdAt: today,
    });
  }

  return next;
}

export function normalizeWorkspaceV2(data: Partial<PersistedWorkspaceData>): Partial<PersistedWorkspaceData> {
  const next: Partial<PersistedWorkspaceData> = { ...data };
  if (Array.isArray(data.workItems)) {
    next.workItems = data.workItems.map(normalizeWorkItemV2);
  }
  if (Array.isArray(data.contracts)) {
    next.contracts = data.contracts.map(normalizeContractV2);
  }
  if (!Array.isArray(data.mentionTodos)) {
    next.mentionTodos = [];
  }
  return next;
}
