import { isPlannedWorklog } from './itemActivity.ts';
import type { ActivityEntry, WorkItem, Worklog } from './types/pmbook.ts';

/** A worklog may omit hours; recorded hours must be finite and in (0, 24]. */
export function isValidWorklogHours(hours: unknown): hours is number | null {
  return hours === null || (typeof hours === 'number' && Number.isFinite(hours) && hours > 0 && hours <= 24);
}

type ProgressItem = Pick<WorkItem,
  'lastMovedAt' | 'nonWorklogMovedAt' | 'statusUpdatedAt' | 'completedAt' | 'activities' | 'assignments'
>;

// Historical desktop data has allowed surrounding whitespace. The CLI previously
// treated those dates as invalid, so callers retain their existing policy.
export type WorklogDatePolicy = 'trim' | 'exact';

function progressDate(value: unknown, policy: WorklogDatePolicy): string | undefined {
  if (typeof value !== 'string') return undefined;
  const candidate = policy === 'trim' ? value.trim() : value;
  return /^\d{4}-\d{2}-\d{2}$/.test(candidate) ? candidate : undefined;
}

/** Preserve a previously recorded non-worklog move before adding a newer worklog. */
export function preserveNonWorklogMove(item: ProgressItem, policy: WorklogDatePolicy): void {
  if (!progressDate(item.lastMovedAt, policy)) return;
  const explained = (item.activities ?? []).some((activity) => {
    const date = progressDate(activity?.date, policy);
    return Boolean(activity?.worklogId) && date !== undefined && date >= item.lastMovedAt;
  });
  if (!explained && (!item.nonWorklogMovedAt || item.lastMovedAt > item.nonWorklogMovedAt)) {
    item.nonWorklogMovedAt = item.lastMovedAt;
  }
}

/** Derive a stored move date after editing or removing a linked worklog. */
export function worklogLastMovedAt(
  item: ProgressItem,
  today: string,
  worklogs: ReadonlyMap<string, Pick<Worklog, 'entryType'>>,
  removedOrOldDate: string | undefined,
  policy: WorklogDatePolicy,
): string {
  if (removedOrOldDate && item.lastMovedAt && item.lastMovedAt > removedOrOldDate && item.lastMovedAt <= today) {
    return item.lastMovedAt;
  }
  const candidates: string[] = [];
  const add = (raw: unknown) => {
    const date = progressDate(raw, policy);
    if (date !== undefined && date <= today) candidates.push(date);
  };
  for (const activity of item.activities ?? []) {
    if (activity?.worklogId && isPlannedWorklog(worklogs.get(activity.worklogId))) continue;
    add(activity?.date);
  }
  for (const assignment of item.assignments ?? []) add(assignment?.updatedAt);
  add(item.statusUpdatedAt);
  add(item.completedAt);
  add(item.nonWorklogMovedAt);
  return candidates.sort().at(-1) ?? '';
}

/** Remove only this worklog's progress; unrelated activity and files stay intact. */
export function planWorklogProgressRemoval(
  item: ProgressItem,
  worklogId: string,
  oldDate: string | undefined,
  today: string,
  worklogs: ReadonlyMap<string, Pick<Worklog, 'entryType'>>,
  policy: WorklogDatePolicy,
): { activities: ActivityEntry[]; lastMovedAt: string } | null {
  if (!Array.isArray(item.activities) || !item.activities.some((activity) => activity.worklogId === worklogId)) return null;
  const activities = item.activities.filter((activity) => activity.worklogId !== worklogId);
  return {
    activities,
    lastMovedAt: worklogLastMovedAt({ ...item, activities }, today, worklogs, oldDate, policy),
  };
}
